import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createProfileRendererPersistence } from '../src/graph/profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../src/graph/store'
import type { Card, SavedBoard } from '../src/graph/types'
import { GUI_PROFILE_PROJECTION_VERSION } from '../src/persistence/profileGuiProjection'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import type { InstalledProfileBridge, RendererProfileProjection } from './profileBridgeContract'
import { acquireSqliteProfileOwner, type SqliteProfileOwnerCoordinator } from './sqliteProfileOwnerCoordinator'

const AT = '2026-07-19T00:00:00.000Z'
const PROFILE_ID = 'profile-undo-saved-mods'

let root: string
let owner: SqliteProfileOwnerCoordinator
let persistence: ReturnType<typeof createProfileRendererPersistence>
let generation = 0
let revision = 1
let refusedSaves: string[] = []
let duringNextSave: (() => void) | undefined

const store = () => useGraph.getState()

const cardOf = (id: string, kind: Card['kind'], x: number): Card => (
  { id, kind, position: { x, y: 0 }, blocks: [{ id: `${id}-block`, text: `Synthetic ${id}` }] }
)

const boardOf = (id: string): SavedBoard => ({
  version: 1,
  cards: [cardOf(`${id}-note`, 'note', 0), cardOf(`${id}-ask`, 'askAi', 900)],
  connections: [],
  outputs: [],
  runs: [],
  intentLog: [],
  updatedAt: AT,
})

const seed = (): ProfileSnapshot => ({
  profileId: PROFILE_ID,
  revision: 1,
  versions: PROFILE_CONTRACT_VERSIONS,
  activeIdeaId: 'first',
  ideas: ['first', 'second'].map((id) => ({ id, name: id, createdAt: AT, updatedAt: AT, lastOpenedAt: AT })),
  boards: { first: boardOf('first'), second: boardOf('second') },
  modTemplates: [],
  modInstances: [],
  profileSettings: [],
  migrationLedger: [],
  recoveryPoints: [],
  compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
}) as ProfileSnapshot

async function savedProfile(): Promise<ProfileSnapshot> {
  const snapshot = await owner.snapshot()
  if (!snapshot.ok) throw new Error(snapshot.message)
  return snapshot.value
}

function commit(projection: RendererProfileProjection) {
  generation += 1
  return owner.commitGuiProjection({
    generation,
    expectedRevision: revision,
    clientTxnId: `txn-${generation}`,
    idempotencyKey: `key-${generation}`,
    committedAt: new Date().toISOString(),
    context: { trustedActorId: 'actor-owner', ordinaryNewIdeas: [] },
    projection: { ...structuredClone(projection), profileId: PROFILE_ID, profileSettings: [] },
  })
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
    const saving = commit(projection)
    await Promise.resolve()
    duringNextSave?.()
    duringNextSave = undefined
    const committed = await saving
    if (!committed.ok) {
      refusedSaves.push(committed.message)
      return committed
    }
    revision = committed.value.revision
    return { ok: true, value: { generation, revision, durable: true, dirty: false } }
  },
  flush: async () => ({ ok: true, value: { generation, revision } }),
} as unknown as InstalledProfileBridge

async function startEido(preferBoardDeltas: boolean, firstSeed?: ProfileSnapshot) {
  const acquired = acquireSqliteProfileOwner({
    databasePath: path.join(root, 'profile.sqlite'),
    ...(firstSeed ? { seed: firstSeed } : {}),
    automaticRecoveryPoints: false,
  })
  if (!acquired.ok) throw new Error(acquired.message)
  owner = acquired.value
  resetGraphPersistenceForTests()
  persistence = createProfileRendererPersistence(bridge, { preferBoardDeltas })
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await store().hydrate()
  expect(store().profileStartupState).toBe('ready')
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'eido-undo-saved-mods-'))
  refusedSaves = []
  duringNextSave = undefined
})

afterEach(async () => {
  resetGraphPersistenceForTests()
  await owner.close()
  rmSync(root, { recursive: true, force: true })
})

const modsOf = (cards: readonly Card[]) => (
  Object.fromEntries(cards.flatMap(({ id, modV2 }) => modV2 ? [[id, modV2]] : []))
)

const savedInstanceIds = async () => (
  new Map((await savedProfile()).modInstances.map(({ parentId, recordId }) => [parentId, recordId]))
)

async function restartEido(preferBoardDeltas: boolean) {
  const ideaId = store().currentIdeaId!
  store().setCardHeaderColor(`${ideaId}-note`, '#aabbcc')
  await persistence.flush().catch(() => undefined)
  expect(refusedSaves).toEqual([])
  const mods = modsOf(store().cards)
  await owner.close()
  await startEido(preferBoardDeltas)
  expect(store().currentIdeaId).toBe(ideaId)
  expect(store().cards.find(({ id }) => id === `${ideaId}-note`)?.headerColor).toBe('#aabbcc')
  expect(modsOf(store().cards)).toEqual(mods)
}

async function addSavedMod() {
  const id = store().addCard('mod', { x: 0, y: 900 })
  await persistence.flush()
  return { id, instanceId: (await savedInstanceIds()).get(id)! }
}

describe.each([['whole Boards', false], ['Board changes', true]])('Mods with saves as %s', (_kind, deltas) => {
  beforeEach(() => startEido(deltas, seed()))

  it('keeps saving after a saved Mod is deleted and brought back while a save is running', async () => {
    const { id, instanceId } = await addSavedMod()
    store().setCardText('first-note', 'Typed before the duplicate')
    store().duplicateCard(id)
    store().undo()
    store().deleteCard(id)
    store().undo()

    await restartEido(deltas)
    expect(Object.keys(modsOf(store().cards))).toEqual([id])
    expect(await savedInstanceIds()).toEqual(new Map([[id, instanceId]]))
  })

  it('keeps saving after a saved Mod is deleted and brought back while an answer is being stored', async () => {
    const { id, instanceId } = await addSavedMod()
    const { runId, versionId } = store().beginRun('first-ask', {
      text: 'Synthetic instruction',
      model: 'synthetic-model',
      usedCardIds: ['first-ask'],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    store().appendVersionText(versionId, 'Synthetic answer')
    await persistence.flush()
    duringNextSave = () => {
      store().deleteCard(id)
      store().undo()
    }
    await store().finishRun(runId, 'first')
    expect(duringNextSave).toBeUndefined()

    await restartEido(deltas)
    expect(await savedInstanceIds()).toEqual(new Map([[id, instanceId]]))
  })

  it('still sends the origin of a Mod whose deletion was already saved', async () => {
    const { id, instanceId } = await addSavedMod()
    store().deleteCard(id)
    await persistence.flush()
    expect(await savedInstanceIds()).toEqual(new Map())
    store().undo()

    await restartEido(deltas)
    expect(await savedInstanceIds()).toEqual(new Map([[id, instanceId]]))
  })

  it.each([1, 2, 3, 4, 5, 6])('keeps saving after mixed Mod edits, undo and redo, order %i', async (order) => {
    let state = order * 48_271
    const next = (limit: number) => {
      state = (state * 48_271) % 2_147_483_647
      return state % limit
    }
    const instanceIds = new Map<string, string>()
    for (let step = 1; step <= 60; step += 1) {
      const mods = store().cards.filter(({ modV2 }) => modV2)
      const mod = mods[next(Math.max(1, mods.length))]
      const choice = next(20)
      if (choice < 2) store().addCard('mod', { x: 0, y: step * 300 })
      else if (choice < 3) store().addModFromLibrary('builtin-mod-slider', { x: 900, y: step * 300 })
      else if (choice < 5 && mod) store().duplicateCard(mod.id)
      else if (choice < 6 && mod) {
        store().copyCards([mod.id])
        store().pasteCards({ x: 1800, y: step * 300 })
      } else if (choice < 9 && mod) store().deleteCard(mod.id)
      else if (choice < 14) store().undo()
      else if (choice < 16) store().redo()
      else if (choice < 17) store().setCardText(`${store().currentIdeaId!}-note`, `Typed ${step}`)
      else if (choice < 19) await new Promise((resolve) => { setTimeout(resolve, next(8)) })
      else await persistence.flush().catch(() => undefined)
      if (step === 30) await store().loadIdea('second')
      if (step % 20 !== 0) continue
      await restartEido(deltas)
      for (const [cardId, instanceId] of await savedInstanceIds()) {
        expect(instanceIds.get(cardId) ?? instanceId).toBe(instanceId)
        instanceIds.set(cardId, instanceId)
      }
    }
  })
})

it('leaves the Profile service refusing an origin for a Mod that it already holds', async () => {
  await startEido(false, seed())
  const { id } = await addSavedMod()
  const { ideas, boards } = await savedProfile()
  const commitWith = (newModOrigins: RendererProfileProjection['newModOrigins']) => commit({
    projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
    activeIdeaId: 'first',
    ideas,
    boardReplacements: { first: boards.first! },
    userModTemplates: [],
    newModOrigins,
  })

  expect(await commitWith({ [id]: { kind: 'direct', instanceId: 'other-instance' } }))
    .toMatchObject({ ok: false, code: 'invalid' })
  expect(await commitWith({})).toMatchObject({ ok: true })
})
