import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createProfileRendererPersistence } from '../src/graph/profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../src/graph/store'
import type { Card, SavedBoard } from '../src/graph/types'
import { GUI_PROFILE_PROJECTION_VERSION } from '../src/persistence/profileGuiProjection'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import type { InstalledProfileBridge, RendererProfileProjection } from './profileBridgeContract'
import { createProfileLegacyIdeaSource } from './profilePortableSource'
import { acquireSqliteProfileOwner, type SqliteProfileOwnerCoordinator } from './sqliteProfileOwnerCoordinator'

const AT = '2026-07-19T00:00:00.000Z'
const PROFILE_ID = 'profile-undo-on-copy'
const DAMAGE_REFUSAL = { ok: false, code: 'corrupt-or-recovery-required' }

let root: string
let owner: SqliteProfileOwnerCoordinator
let persistence: ReturnType<typeof createProfileRendererPersistence>
let generation = 0
let revision = 1
let refusals: string[] = []

const store = () => useGraph.getState()
const databasePath = () => path.join(root, 'profile.sqlite')

const cardOf = (id: string, kind: Card['kind'], x: number): Card => (
  { id, kind, position: { x, y: 0 }, blocks: [{ id: `${id}-block`, text: `Synthetic ${id}` }] }
)

const PICTURE = {
  id: 'picture',
  kind: 'image' as const,
  name: 'synthetic.png',
  mimeType: 'image/png',
  dataUrl: 'data:image/png;base64,c3ludGhldGljLXBpY3R1cmU=',
  size: 17,
  createdAt: AT,
}

const boardOf = (id: string, pictures: readonly (typeof PICTURE)[] = []): SavedBoard => ({
  version: 1,
  cards: [
    cardOf(`${id}-ask`, 'askAi', 900),
    cardOf(`${id}-first`, 'note', 0),
    { ...cardOf(`${id}-second`, 'note', 300), ...(pictures.length ? { assets: [...pictures] } : {}) },
    cardOf(`${id}-third`, 'note', 600),
  ],
  connections: [],
  outputs: [],
  runs: [],
  intentLog: [],
  updatedAt: AT,
}) as SavedBoard

const seed = (): ProfileSnapshot => ({
  profileId: PROFILE_ID,
  revision: 1,
  versions: PROFILE_CONTRACT_VERSIONS,
  activeIdeaId: 'original',
  ideas: [{ id: 'original', name: 'original', createdAt: AT, updatedAt: AT, lastOpenedAt: AT }],
  boards: { original: boardOf('original') },
  modTemplates: [],
  modInstances: [],
  profileSettings: [],
  migrationLedger: [],
  recoveryPoints: [],
  compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
}) as ProfileSnapshot

const valueOf = <Value>(result: { ok: true; value: Value } | { ok: false; message: string }): Value => {
  if (!result.ok) throw new Error(result.message)
  return result.value
}

async function commit(projection: RendererProfileProjection) {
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
  if (committed.ok) revision = committed.value.revision
  else refusals.push(committed.message)
  return committed
}

async function hydrate() {
  const snapshot = await owner.snapshot()
  if (!snapshot.ok) {
    refusals.push(snapshot.message)
    return snapshot
  }
  revision = snapshot.value.revision
  return {
    ok: true,
    value: {
      intentActorId: 'actor-owner',
      snapshot: snapshot.value,
      acknowledgement: { epoch: `epoch-${revision}`, revision },
    },
  }
}

const bridge = {
  hydrate,
  ackHydration: async (epoch: string, acknowledged: number) => (
    { ok: true, value: { acknowledged: true, epoch, revision: acknowledged } }
  ),
  commitGuiProjection: async (projection: RendererProfileProjection) => {
    const committed = await commit(projection)
    return committed.ok ? { ok: true, value: { generation, revision, durable: true, dirty: false } } : committed
  },
  duplicateIdea: async (request: Parameters<SqliteProfileOwnerCoordinator['duplicateIdea']>[0]) => {
    const duplicated = await owner.duplicateIdea(request)
    if (!duplicated.ok) refusals.push(duplicated.message)
    return duplicated
  },
  importIdeaClosure: async (request: Parameters<InstalledProfileBridge['importIdeaClosure']>[0]) => {
    const imported = await owner.importIdeaClosure({
      ...request,
      source: createProfileLegacyIdeaSource(boardOf('file', [PICTURE])),
    })
    if (!imported.ok) refusals.push(imported.message)
    return imported
  },
  flush: async () => ({ ok: true, value: { generation, revision } }),
} as unknown as InstalledProfileBridge

async function startEido(firstSeed?: ProfileSnapshot) {
  owner = valueOf(acquireSqliteProfileOwner({
    databasePath: databasePath(),
    ...(firstSeed ? { seed: firstSeed } : {}),
    automaticRecoveryPoints: false,
  }))
  resetGraphPersistenceForTests()
  persistence = createProfileRendererPersistence(bridge)
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await store().hydrate()
  expect(refusals).toEqual([])
  expect(store().profileStartupState).toBe('ready')
}

async function save() {
  await persistence.flush().catch(() => undefined)
  expect(refusals).toEqual([])
}

const shownBoard = () => {
  const { currentIdeaId, cards, connections } = store()
  return structuredClone({
    currentIdeaId,
    cards: cards.map(({ createdBy: _createdBy, lastModifiedBy: _lastModifiedBy, ...card }) => card),
    connections,
  })
}

async function restartEido() {
  await save()
  const before = shownBoard()
  await owner.close()
  await startEido()
  expect(shownBoard()).toEqual(before)
}

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'eido-undo-on-copy-'))
  refusals = []
  await startEido(seed())
})

afterEach(async () => {
  resetGraphPersistenceForTests()
  await owner.close()
  rmSync(root, { recursive: true, force: true })
})

const cardNamed = (name: string) => (
  store().cards.find(({ blocks }) => blocks[0]?.text.endsWith(`-${name}`))!.id
)

function completeBoard(withMod = true) {
  if (withMod) store().addCard('mod', { x: 0, y: 900 })
  expect(store().addConnection(cardNamed('first'), cardNamed('ask'))).toBe(true)
  expect(store().createGroupFromSelection([cardNamed('second'), cardNamed('third')])).toBeTruthy()
}

async function openBoard(kind: 'duplicated' | 'imported' | 'ordinary') {
  store().addCardAssets('original-second', [PICTURE])
  completeBoard()
  await save()
  if (kind === 'duplicated') await store().duplicateIdea('original')
  if (kind === 'imported') {
    expect(await store().importIdeaFromNative()).toBe(true)
    completeBoard()
    await save()
  }
  expect(store().currentIdeaId === 'original').toBe(kind === 'ordinary')
}

const cardOfKind = (kind: Card['kind']) => store().cards.find((card) => card.kind === kind)!.id

const DELETIONS: ReadonlyArray<readonly [string, () => void]> = [
  ['a Note', () => store().deleteCard(cardNamed('first'))],
  ['a Note with a picture', () => store().deleteCard(cardNamed('second'))],
  ['an Ask AI Card and its Connection', () => store().deleteCard(cardNamed('ask'))],
  ['a Mod', () => store().deleteCard(cardOfKind('mod'))],
  ['a Group', () => store().deleteCard(cardOfKind('group'))],
  ['a Connection', () => store().deleteConnection(store().connections[0]!.id)],
]

describe.each(['duplicated', 'imported', 'ordinary'] as const)('Undo on a Board that is %s', (kind) => {
  it.each(DELETIONS)('opens again after the deletion of %s was saved and undone', async (_name, remove) => {
    await openBoard(kind)
    const complete = shownBoard()
    remove()
    await save()
    const reduced = shownBoard()
    expect(reduced).not.toEqual(complete)
    store().undo()
    expect(shownBoard()).toEqual(complete)
    await restartEido()
    remove()
    await save()
    store().undo()
    await save()
    store().redo()
    expect(shownBoard()).toEqual(reduced)
    await save()
    store().undo()
    await restartEido()
    expect(shownBoard()).toEqual(complete)
  })
})

async function commandLineDeletes(cardId: string) {
  generation += 1
  const deleted = valueOf(await owner.applyAgentCommandBatch({
    version: 1,
    schemaVersion: 1,
    expectedRevision: revision,
    idempotencyKey: `command-${generation}`,
    dryRun: false,
    commands: [{
      version: 1,
      id: `command-${generation}`,
      name: 'card.delete',
      payload: { ideaId: store().currentIdeaId!, cardId },
    }],
  }, 'cli'))
  revision = deleted.revision
}

async function bringBackSavedBoard(ideaId: string, saved: ProfileSnapshot) {
  const { ideas, activeIdeaId, boards } = valueOf(await owner.snapshot())
  const { cards, connections } = saved.boards[ideaId]!
  return valueOf(await commit({
    projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
    activeIdeaId,
    ideas,
    boardReplacements: { [ideaId]: { ...boards[ideaId]!, cards, connections, updatedAt: new Date().toISOString() } },
    userModTemplates: [],
    newModOrigins: {},
  }))
}

describe('a Card deleted from the command line', () => {
  it.each(['duplicated', 'imported', 'ordinary'] as const)('can be added again on a Board that is %s', async (kind) => {
    await openBoard(kind)
    const saved = valueOf(await owner.snapshot())
    const ideaId = store().currentIdeaId!
    const complete = shownBoard()
    for (let round = 0; round < 2; round += 1) {
      await commandLineDeletes(cardNamed('ask'))
      await bringBackSavedBoard(ideaId, saved)
      await owner.close()
      await startEido()
      expect(shownBoard()).toEqual(complete)
    }
    await commandLineDeletes(cardNamed('ask'))
    await owner.close()
    await startEido()
    expect(shownBoard().cards).toHaveLength(complete.cards.length - 1)
  })
})

it.each(['duplicated', 'imported'] as const)('opens after a deleted picture is added again on a Board that is %s', async (kind) => {
  await openBoard(kind)
  const { id: cardId, assets } = store().cards.find((card) => card.assets?.length)!
  store().deleteCard(cardId)
  await save()
  valueOf(await owner.applyAssetCommandBatch({
    version: PROFILE_CONTRACT_VERSIONS.command,
    schemaVersion: PROFILE_CONTRACT_VERSIONS.schema,
    expectedRevision: revision,
    actor: { id: 'actor-owner', kind: 'user', transport: 'test' },
    clientTxnId: 'txn-picture',
    idempotencyKey: 'key-picture',
    dryRun: false,
    commands: [{
      version: PROFILE_CONTRACT_VERSIONS.command,
      id: 'command-picture',
      name: 'card.asset.add',
      payload: { ideaId: store().currentIdeaId!, cardId: cardNamed('first'), asset: assets![0]! },
    }],
  }))
  await owner.close()
  await startEido()
  expect(store().cards.find(({ id }) => id === cardNamed('first'))?.assets).toEqual(assets)
})

describe('damage to a duplicated Board', () => {
  const edit = (sql: string, ...values: Array<string | number>) => {
    const database = new DatabaseSync(databasePath())
    try {
      return Number(database.prepare(sql).run(...values).changes)
    } finally {
      database.close()
    }
  }

  async function restoredNote() {
    await openBoard('duplicated')
    const duplicatedAt = revision
    const id = cardNamed('first')
    const untouchedId = cardNamed('third')
    store().deleteCard(id)
    await save()
    const deletedAt = revision
    store().undo()
    await save()
    const restoredAt = revision
    await store().duplicateIdea(store().currentIdeaId!)
    const duplicatedAgainAt = revision
    store().setCardHeaderColor(cardNamed('ask'), '#aabbcc')
    await save()
    const moments = [duplicatedAt, deletedAt, restoredAt, duplicatedAgainAt, revision]
    expect([...new Set(moments)].sort((left, right) => left - right)).toEqual(moments)
    await owner.close()
    return { id, untouchedId, duplicatedAt, deletedAt, restoredAt, duplicatedAgainAt, editedAt: revision }
  }

  const stamp = (id: string, created: number, updated = created) => (
    edit('UPDATE profile_records SET created_revision = ?, updated_revision = ? WHERE record_id = ?', created, updated, id)
  )

  const openAnswer = async () => {
    owner = valueOf(acquireSqliteProfileOwner({ databasePath: databasePath(), automaticRecoveryPoints: false }))
    return owner.snapshot()
  }

  it('opens the Profile when nothing was changed', async () => {
    await restoredNote()
    expect(await openAnswer()).toMatchObject({ ok: true })
  })

  it.each(['duplicatedAt', 'deletedAt', 'duplicatedAgainAt', 'editedAt'] as const)(
    'refuses a restored Card whose creation is moved to %s',
    async (moment) => {
      const history = await restoredNote()
      expect(stamp(history.id, history[moment])).toBe(1)
      expect(await openAnswer()).toMatchObject(DAMAGE_REFUSAL)
    },
  )

  it.each(['deletedAt', 'restoredAt', 'duplicatedAgainAt', 'editedAt'] as const)(
    'refuses a Card that was never deleted when its creation is moved to %s',
    async (moment) => {
      const history = await restoredNote()
      expect(stamp(history.untouchedId, history[moment])).toBe(1)
      expect(await openAnswer()).toMatchObject(DAMAGE_REFUSAL)
    },
  )

  it('refuses a Card whose edit was turned into a second creation without a deletion', async () => {
    await openBoard('duplicated')
    const id = cardNamed('first')
    store().setCardHeaderColor(id, '#aabbcc')
    await save()
    await owner.close()
    expect(edit(
      `UPDATE profile_gui_projection_record_changes SET change_kind = 'insert', before_digest = NULL
       WHERE record_id = ? AND revision = ?`,
      id,
      revision,
    )).toBe(1)
    expect(await openAnswer()).toMatchObject({ ok: true })
    await owner.close()
    expect(stamp(id, revision)).toBe(1)
    expect(await openAnswer()).toMatchObject(DAMAGE_REFUSAL)
  })

  const recordsOf = (id: string) => {
    const database = new DatabaseSync(databasePath(), { readOnly: true })
    try {
      return database.prepare('SELECT * FROM profile_records WHERE record_id = ? OR parent_id = ?').all(id, id)
    } finally {
      database.close()
    }
  }

  it.each([
    ['was never restored', false],
    ['was restored and deleted again', true],
  ])('refuses a Card that %s and is back without a saved change that added it', async (_name, restoredOnce) => {
    await openBoard('duplicated')
    const id = store().addCard('note', { x: 1200, y: 0 })
    await save()
    await store().duplicateIdea(store().currentIdeaId!)
    const copiedId = store().cards.at(-1)!.id
    expect(copiedId).not.toBe(id)
    const records = recordsOf(copiedId)
    expect(records.length).toBeGreaterThan(1)
    store().deleteCard(copiedId)
    await save()
    if (restoredOnce) {
      store().undo()
      await save()
      store().redo()
      await save()
    }
    expect(recordsOf(copiedId)).toEqual([])
    await store().duplicateIdea('original')
    await owner.close()
    for (const record of records) {
      const row = { ...record, created_revision: revision, updated_revision: revision } as Record<string, string | number>
      const columns = Object.keys(row)
      edit(
        `INSERT INTO profile_records (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
        ...Object.values(row),
      )
    }
    expect(await openAnswer()).toMatchObject(DAMAGE_REFUSAL)
  })

  it('refuses a restored Card whose saved addition was turned into an edit', async () => {
    const { id, restoredAt } = await restoredNote()
    expect(edit(
      `UPDATE profile_gui_projection_record_changes SET change_kind = 'update', before_digest = after_digest
       WHERE record_id = ? AND revision = ? AND change_kind = 'insert'`,
      id,
      restoredAt,
    )).toBe(1)
    expect(await openAnswer()).toMatchObject(DAMAGE_REFUSAL)
  })
})

it.each([1, 2, 3, 4, 5, 6])('opens after every restart in a mixed order of steps, order %i', async (order) => {
  let state = order * 48_271
  const next = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647
    return state % limit
  }
  const withMods = order % 2 === 0
  completeBoard(withMods)
  await save()
  let copies = 0
  for (let step = 1; step <= 50; step += 1) {
    const { cards, connections, ideas } = store()
    const choice = next(24)
    if (choice < 6) {
      if (cards.length > 0) store().deleteCard(cards[next(cards.length)]!.id)
    } else if (choice < 7) {
      if (connections.length > 0) store().deleteConnection(connections[next(connections.length)]!.id)
    } else if (choice < 13) store().undo()
    else if (choice < 15) store().redo()
    else if (choice < 16) store().addCard(withMods ? 'mod' : 'note', { x: 900, y: step * 300 })
    else if (choice < 17) await store().loadIdea(ideas[next(ideas.length)]!.id)
    else if (choice < 18 && copies < 6) {
      copies += 1
      if (next(3) === 0) expect(await store().importIdeaFromNative()).toBe(true)
      else await store().duplicateIdea(store().currentIdeaId!)
    } else if (choice < 22) await save()
    else await restartEido()
    if (withMods) await save()
  }
  await restartEido()
}, 60_000)
