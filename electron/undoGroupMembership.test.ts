import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createProfileRendererPersistence } from '../src/graph/profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../src/graph/store'
import type { Card } from '../src/graph/types'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import type { InstalledProfileBridge, RendererProfileProjection } from './profileBridgeContract'
import { acquireSqliteProfileOwner, type SqliteProfileOwnerCoordinator } from './sqliteProfileOwnerCoordinator'

const AT = '2026-07-19T00:00:00.000Z'
const PROFILE_ID = 'profile-undo-group'

let root: string
let owner: SqliteProfileOwnerCoordinator
let persistence: ReturnType<typeof createProfileRendererPersistence>

const store = () => useGraph.getState()
const cardById = (id: string) => store().cards.find((card) => card.id === id)

const note = (id: string, x: number): Card => ({
  id,
  kind: 'note',
  position: { x, y: 0 },
  size: { width: 200, height: 120 },
  blocks: [{ id: `${id}-block`, text: `Synthetic ${id}` }],
})

const profile = {
  profileId: PROFILE_ID,
  revision: 1,
  versions: PROFILE_CONTRACT_VERSIONS,
  activeIdeaId: 'board',
  ideas: [{ id: 'board', name: 'board', createdAt: AT, updatedAt: AT, lastOpenedAt: AT }],
  boards: {
    board: {
      version: 1,
      cards: [note('one', 0), note('two', 300), note('three', 3000)],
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

function bridge(): InstalledProfileBridge {
  let revision = 1
  let generation = 0
  return {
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
      generation += 1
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
    flush: async () => ({ ok: true, value: { generation, revision } }),
  } as unknown as InstalledProfileBridge
}

beforeEach(async () => {
  resetGraphPersistenceForTests()
  root = mkdtempSync(path.join(tmpdir(), 'eido-undo-group-'))
  const acquired = acquireSqliteProfileOwner({
    databasePath: path.join(root, 'profile.sqlite'),
    seed: profile,
    automaticRecoveryPoints: false,
  })
  if (!acquired.ok) throw new Error(acquired.message)
  owner = acquired.value
  persistence = createProfileRendererPersistence(bridge())
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await store().hydrate()
  expect(store().profileStartupState).toBe('ready')
})

afterEach(async () => {
  resetGraphPersistenceForTests()
  await owner.close()
  rmSync(root, { recursive: true, force: true })
})

const createGroup = () => store().createGroupFromSelection(['one', 'two'])!

const groupSteps: Record<string, () => string> = {
  'Create group': createGroup,
  'Duplicate cards': () => store().duplicateCards([createGroup()])[0]!,
  'Create card': () => store().addCard('group', { x: 0, y: 1500 }),
}

function dragOverThree(groupId: string) {
  const start = store().cards
  store().moveCard(groupId, { x: 2900, y: -60 }, { recordHistory: false })
  expect(cardById('three')!.groupId).toBe(groupId)
  return { release: () => store().recordCardStructuralChange('moveCard', start, store().cards) }
}

const memberships = (cards: Card[]) => cards.map(({ id, groupId }) => [id, groupId])

async function expectTypedTextToReachDisk(text: string, color: string) {
  store().setCardText('two', text)
  store().setCardHeaderColor('two', color)
  await persistence.flush()
  const saved = (await savedProfile()).boards.board!
  expect(saved.cards.find(({ id }) => id === 'two')!.blocks[0]!.text).toBe(text)
  expect(memberships(saved.cards)).toEqual(memberships(store().cards))
  expect(store().saveState).toBe('saved')
}

it.each(Object.keys(groupSteps))('keeps saving when "%s" is undone while its Group is dragged over a Card', async (label) => {
  const groupId = groupSteps[label]!()
  const drag = dragOverThree(groupId)

  store().undo()
  expect(cardById(groupId)).toBeUndefined()
  expect(cardById('three')).not.toHaveProperty('groupId')
  await expectTypedTextToReachDisk('Typed before the release', '#aabbcc')

  drag.release()
  store().undo()
  await expectTypedTextToReachDisk('Typed after a second Undo', '#bbccaa')
  while (store().redoStack.length) store().redo()
  await expectTypedTextToReachDisk('Typed after every Redo', '#ccaabb')
})

it('keeps saving when Delete group is redone after another Card joined the Group', async () => {
  const groupId = createGroup()
  store().deleteCard(groupId)
  store().undo()
  dragOverThree(groupId)

  store().redo()

  expect(cardById(groupId)).toBeUndefined()
  expect(store().cards.filter((card) => 'groupId' in card)).toEqual([])
  await expectTypedTextToReachDisk('Typed after the Redo', '#aabbcc')
})
