import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { registerProfileAgentMutationBarrierHandler } from '../src/desktop/profileAgentMutationBarrier'
import { createProfileRendererPersistence } from '../src/graph/profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../src/graph/store'
import { captureCurrentProfileRendererCommitState } from '../src/graph/store/profileCapture'
import type { Card, SavedBoard } from '../src/graph/types'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import {
  PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT,
  PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT,
  type InstalledProfileBridge,
  type ProfileRendererAgentBarrierAck,
  type ProfileRendererAgentBarrierRequest,
  type RendererProfileProjection,
} from './profileBridgeContract'
import { acquireSqliteProfileOwner, type SqliteProfileOwnerCoordinator } from './sqliteProfileOwnerCoordinator'

const AT = '2026-07-19T00:00:00.000Z'
const PROFILE_ID = 'profile-create-group'

let root: string
let owner: SqliteProfileOwnerCoordinator
let persistence: ReturnType<typeof createProfileRendererPersistence>
let barrier: EventTarget
let disposeBarrier: () => void
let sequence = 0
let revision = 1

const store = () => useGraph.getState()

const note = (id: string, x: number): Card => ({
  id, kind: 'note', position: { x, y: 0 }, blocks: [{ id: `${id}-block`, text: `Synthetic ${id}` }],
})

const profile = {
  profileId: PROFILE_ID,
  revision: 1,
  versions: PROFILE_CONTRACT_VERSIONS,
  activeIdeaId: 'first',
  ideas: [{ id: 'first', name: 'first', createdAt: AT, updatedAt: AT, lastOpenedAt: AT }],
  boards: {
    first: {
      version: 1,
      cards: [note('one', 0), note('two', 400)],
      connections: [],
      outputs: [],
      runs: [],
      intentLog: [],
      updatedAt: AT,
    },
  },
  modTemplates: [],
  modInstances: [],
  profileSettings: [],
  migrationLedger: [],
  recoveryPoints: [],
  compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
} as ProfileSnapshot

async function savedProfile(): Promise<ProfileSnapshot> {
  const snapshot = await owner.snapshot()
  if (!snapshot.ok) throw new Error(snapshot.message)
  return snapshot.value
}

const bridge = {
  hydrate: async () => {
    const snapshot = await savedProfile()
    revision = snapshot.revision
    return {
      ok: true,
      value: { intentActorId: 'actor-owner', snapshot, acknowledgement: { epoch: `epoch-${revision}`, revision } },
    }
  },
  ackHydration: async (epoch: string, acknowledged: number) => (
    { ok: true, value: { acknowledged: true, epoch, revision: acknowledged } }
  ),
  commitGuiProjection: async (projection: RendererProfileProjection) => {
    const generation = ++sequence
    const committed = await owner.commitGuiProjection({
      generation,
      expectedRevision: revision,
      clientTxnId: `txn-${generation}`,
      idempotencyKey: `key-${generation}`,
      committedAt: new Date().toISOString(),
      context: { trustedActorId: 'actor-owner', ordinaryNewIdeas: [] },
      projection: { ...structuredClone(projection), profileId: PROFILE_ID, profileSettings: [] },
    })
    if (!committed.ok) return committed
    revision = committed.value.revision
    return { ok: true, value: { generation, revision, durable: true, dirty: false } }
  },
  flush: async () => ({ ok: true, value: { generation: sequence, revision } }),
} as unknown as InstalledProfileBridge

async function openProfile() {
  resetGraphPersistenceForTests()
  persistence = createProfileRendererPersistence(bridge)
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await store().hydrate()
  expect(store().profileStartupState).toBe('ready')
  barrier = new EventTarget()
  disposeBarrier = registerProfileAgentMutationBarrierHandler(
    barrier, bridge, persistence, captureCurrentProfileRendererCommitState,
  )
}

async function askApp(request: ProfileRendererAgentBarrierRequest) {
  await new Promise((resolve) => setTimeout(resolve, 0))
  return new Promise<ProfileRendererAgentBarrierAck>((resolve) => {
    barrier.addEventListener(
      PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT,
      (event) => resolve((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail),
      { once: true },
    )
    barrier.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, { detail: request }))
  })
}

async function agentWrites(text: string) {
  const token = `agent-${++sequence}`
  expect(await askApp({ token, phase: 'begin' })).toMatchObject({ ok: true })
  const applied = await owner.applyAgentCommandBatch({
    version: 1,
    schemaVersion: 1,
    expectedRevision: revision,
    idempotencyKey: token,
    dryRun: false,
    commands: [{
      version: 1,
      id: token,
      name: 'card.update-content',
      payload: { ideaId: 'first', cardId: 'one', blockId: 'one-block', text },
    }],
  }, 'cli', { client: 'codex', sessionId: 'agent-session' })
  if (!applied.ok) throw new Error(applied.message)
  revision = applied.value.revision
  expect(await askApp({ token, phase: 'complete', revision })).toMatchObject({ ok: true })
}

const outline = ({ cards, intentLog }: Pick<SavedBoard, 'cards' | 'intentLog'>) => ({
  cards: cards.map(({ id, groupId, headerColor, position, size }) => ({ id, groupId, headerColor, position, size })),
  events: intentLog?.map(({ id, type }) => ({ id, type })),
})

async function expectDiskToMatchScreen() {
  await persistence.flush()
  expect(store().saveState).toBe('saved')
  expect(outline((await savedProfile()).boards.first!)).toEqual(outline(store()))
}

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'eido-create-group-'))
  const acquired = acquireSqliteProfileOwner({
    databasePath: path.join(root, 'profile.sqlite'),
    seed: profile,
    automaticRecoveryPoints: false,
  })
  if (!acquired.ok) throw new Error(acquired.message)
  owner = acquired.value
  await openProfile()
})

afterEach(async () => {
  disposeBarrier()
  resetGraphPersistenceForTests()
  await owner.close()
  rmSync(root, { recursive: true, force: true })
})

it('keeps saving and accepts agent edits after the same two Cards are grouped twice', async () => {
  const first = store().createGroupFromSelection(['one', 'two'])
  const second = store().createGroupFromSelection(['one', 'two'])
  expect(store().cards.map(({ groupId }) => groupId)).toEqual([first, first, undefined, undefined])
  expect(store().intentLog).toStrictEqual(JSON.parse(JSON.stringify(store().intentLog)))
  store().setCardHeaderColor('two', '#aabbcc')
  await expectDiskToMatchScreen()

  await agentWrites('First agent edit')
  await agentWrites('Second agent edit')
  expect(store().cards.find(({ id }) => id === 'one')?.blocks[0]?.text).toBe('Second agent edit')
  await expectDiskToMatchScreen()

  disposeBarrier()
  await openProfile()
  expect(store().cards.map(({ id }) => id)).toEqual(['one', 'two', first, second])
})

it('saves everything again when the open Board already holds an empty membership value', async () => {
  const group = store().createGroupFromSelection(['one', 'two'])
  await expectDiskToMatchScreen()
  const again = store().createGroupFromSelection(['one', 'two'])
  useGraph.setState(({ intentLog }) => ({
    intentLog: intentLog.map((event) => event.type === 'group.created' && event.cardId === again
      ? { ...event, data: { ...event.data, memberChanges: undefined } }
      : event),
  }))

  store().setCardHeaderColor('two', '#aabbcc')
  await expectDiskToMatchScreen()
  await agentWrites('Agent edit')

  const saved = (await savedProfile()).boards.first!
  expect(saved.cards.map(({ id }) => id)).toEqual(['one', 'two', group, again])
  expect(saved.intentLog?.filter(({ type }) => type === 'group.created').map(({ data }) => (
    'memberChanges' in data ? data.memberChanges : 'none'
  ))).toEqual([{ one: { to: group }, two: { to: group } }, 'none'])
  await expectDiskToMatchScreen()
})
