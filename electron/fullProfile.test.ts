import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createProfileRendererPersistence } from '../src/graph/profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../src/graph/store'
import { flushDeferredPackagedProfileState } from '../src/graph/store/profileCapture'
import type { Card, SavedBoard } from '../src/graph/types'
import { PROFILE_ROOM_BYTES } from '../src/persistence/profileRoom'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import { createInstalledProfileRouter } from './installedProfileRouter'
import { createInstalledProfileBridge, type ProfileBridgeRequest } from './profileBridgeContract'
import type { ProfileUtilityClient } from './profileUtilityClient'
import { createProfileUtilityHost } from './profileUtilityHost'
import { createProfileUtilityRequest, type ProfileUtilityOperation } from './profileUtilityProtocol'
import { acquireSqliteProfileOwner, type SqliteProfileOwnerCoordinator } from './sqliteProfileOwnerCoordinator'
import { measureProfileRoom } from './sqliteProfileRoom'
import { openSqliteRuntime } from './sqliteRuntime'

vi.mock('../src/persistence/profileRoom', async (original) => ({
  ...await original<typeof import('../src/persistence/profileRoom')>(),
  PROFILE_ROOM_BYTES: { warning: 1e9, newFiles: 1e9, undo: 1e9, largeSave: 1e9, anySave: 1e9, opens: 1e9 },
  PROFILE_LARGE_SAVE_BYTES: 20_000,
  PROFILE_SPARE_ROOM_BYTES: 20_000,
}))

const limits = PROFILE_ROOM_BYTES as Record<'largeSave' | 'anySave' | 'opens', number>
const AT = '2026-07-19T00:00:00.000Z'
const roots: string[] = []
const owners: SqliteProfileOwnerCoordinator[] = []
const store = () => useGraph.getState()

const note = (id: string, text: string, extra: Partial<Card> = {}): Card => (
  { id, kind: 'note', blocks: [{ id: `${id}-text`, text }], position: { x: 0, y: 0 }, ...extra }
)
const picture = () => {
  const bytes = Buffer.alloc(3_000, 7)
  bytes.write('89504e470d0a1a0a', 'hex')
  return {
    id: 'image', kind: 'image' as const, name: 'p.png', mimeType: 'image/png', size: bytes.length, createdAt: AT,
    dataUrl: `data:image/png;base64,${bytes.toString('base64')}`,
  }
}
const board = (cards: Card[], extra: object = {}) => (
  { version: 1, cards, connections: [], outputs: [], runs: [], intentLog: [], updatedAt: AT, ...extra } as SavedBoard
)
const answering = board([
  { id: 'ask', kind: 'askAi', blocks: [{ id: 'ask-text', text: 'Question' }], position: { x: 0, y: 0 } },
  { id: 'result', kind: 'result', blocks: [], position: { x: 400, y: 0 } },
], {
  outputs: [{
    id: 'output', resultCardId: 'result',
    versions: [{ id: 'version', number: 1, text: 'Start', createdAt: AT, fromRunId: 'run' }],
  }],
  runs: [{
    id: 'run', kind: 'ask', startedAt: AT, askAiCardId: 'ask', model: 'synthetic-model', usedCardIds: ['ask'],
    usedConnectionIds: [], modIds: [], appliedMods: [], compiledInstruction: 'Synthetic', status: 'running',
    producedVersionId: 'version',
  }],
})

afterEach(async () => {
  resetGraphPersistenceForTests()
  Object.assign(limits, { largeSave: 1e9, anySave: 1e9, opens: 1e9 })
  for (const owner of owners.splice(0)) await owner.close()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function roomUsed(root: string): number {
  const databasePath = path.join(root, 'profile.sqlite')
  const runtime = openSqliteRuntime(databasePath)
  try {
    return measureProfileRoom(runtime, databasePath)
  } finally {
    runtime.close()
  }
}

async function start(root: string, boards: Record<string, SavedBoard>) {
  resetGraphPersistenceForTests()
  const ids = Object.keys(boards)
  const seed: ProfileSnapshot = {
    profileId: 'profile-synthetic', revision: 1, versions: PROFILE_CONTRACT_VERSIONS, activeIdeaId: ids[0]!,
    ideas: ids.map((id) => ({ id, name: id, createdAt: AT, updatedAt: AT, lastOpenedAt: AT })),
    boards, modTemplates: [], modInstances: [], profileSettings: [], migrationLedger: [], recoveryPoints: [],
    compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
  }
  let owner!: SqliteProfileOwnerCoordinator
  const host = createProfileUtilityHost({
    acquireProfileOwner: (options) => {
      const acquired = acquireSqliteProfileOwner({ ...options, seed, automaticRecoveryPoints: false })
      if (acquired.ok) owners.push(owner = acquired.value)
      return acquired
    },
  })
  const ready = await host.initialize({
    route: 'active-owner', databasePath: path.join(root, 'profile.sqlite'), portableTempRoot: path.join(root, 'portable'),
  })
  if (ready.kind !== 'ready') throw new Error('Expected a Profile')
  let count = 0
  const nextId = (kind: string) => `${kind}-${Date.now()}-${count += 1}`
  const router = await createInstalledProfileRouter({
    client: {
      ready: async () => ready,
      request: async (operation: ProfileUtilityOperation, payload: never) => (
        (await host.handle(createProfileUtilityRequest(nextId('request'), operation, payload))).result
      ),
      onTerminalLoss: () => () => {},
    } as unknown as ProfileUtilityClient,
    trustedActorId: 'actor-trusted-owner',
    createHydrationEpoch: () => nextId('epoch'),
    createIdentity: () => ({ clientTxnId: nextId('txn'), idempotencyKey: nextId('key'), committedAt: new Date().toISOString() }),
  })
  const persistence = createProfileRendererPersistence(
    createInstalledProfileBridge((_channel, request) => router.route(request as ProfileBridgeRequest)),
  )
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle', profileStartupErrorKind: null })
  await store().hydrate()
  expect(store().profileStartupState).toBe('ready')
  const save = async () => {
    if (store().profileStartupState === 'ready') flushDeferredPackagedProfileState(persistence)
    await persistence.flush().catch(() => undefined)
    return store().profileStartupErrorKind
  }
  return {
    save,
    saved: async () => {
      const snapshot = await owner.snapshot()
      if (!snapshot.ok) throw new Error(snapshot.message)
      return snapshot.value
    },
    close: async () => {
      await save()
      resetGraphPersistenceForTests()
      await owner.close()
      return roomUsed(root)
    },
  }
}

async function savedProfile(boards: Record<string, SavedBoard>, edit = () => {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-full-'))
  roots.push(root)
  const eido = await start(root, boards)
  edit()
  return { root, used: await eido.close() }
}

function limitTo(room: number) {
  Object.assign(limits, { largeSave: room, anySave: room, opens: room + 100_000 })
}

async function typeUntilRefused(eido: Awaited<ReturnType<typeof start>>, id: string) {
  for (let step = 1; step <= 40; step += 1) {
    store().setCardTitle(id, 't'.repeat(step * 1_000))
    if (await eido.save() === 'too-large') return
  }
  throw new Error('Expected a refused save')
}

it.each([-8_000, 0, 60])('starts again and again with %i bytes of room, and can delete a Board', async (room) => {
  const cards = [
    note('picture', 'https://example.com/page'),
    note('page', 'x', { localHtmlPreview: { sourceId: 'source', name: 'page.html', status: 'loading' } }),
  ]
  const boards = { open: board(cards), other: board([note('long', 'w'.repeat(5_000))]) }
  const { root, used } = await savedProfile(boards, () => store().addCardAssets('picture', [picture()]))
  limitTo(used + room)

  for (let restart = 0; restart < 3; restart += 1) {
    const eido = await start(root, boards)
    store().growCardForAttachmentPanels('picture', ['images'], 'already-there')
    store().ensureNoteLinkPreview('picture', 'https://example.com/page')
    store().failLocalHtmlPreview('page', 'source')
    expect(await eido.save()).toBeNull()
    expect(store()).toMatchObject({ profileStartupState: 'ready', saveState: 'saved' })
    await eido.close()
  }

  const eido = await start(root, boards)
  await store().deleteIdea('other')
  expect(await eido.save()).toBeNull()
  expect(Object.keys((await eido.saved()).boards)).toEqual(['open'])
  expect(await eido.close()).toBeLessThan(used)
}, 60_000)

it('can delete the only Board after a change was refused', async () => {
  const boards = { only: board([note('long', 'w'.repeat(5_000)), note('typed', 'x')]) }
  const { root, used } = await savedProfile(boards)
  limitTo(used + 5_000)
  const full = await start(root, boards)
  await typeUntilRefused(full, 'typed')
  expect(store().profileStartupState).toBe('failed')
  await full.close()

  const eido = await start(root, boards)
  await store().deleteIdea('only')
  expect(await eido.save()).toBeNull()
  const saved = await eido.saved()
  expect(saved.ideas).toMatchObject([{ id: saved.activeIdeaId, name: 'Untitled idea' }])
  expect(saved.boards[saved.activeIdeaId]!.cards).toEqual([])
  expect(await eido.close()).toBeLessThan(used)
}, 60_000)

it('keeps the saved part of an AI answer when the rest is refused, and starts again', async () => {
  const boards = { open: answering }
  const { root, used } = await savedProfile(boards)
  limitTo(used + 5_000)
  const full = await start(root, boards)
  store().appendVersionText('version', ' and more')
  store().addCard('note', { x: 0, y: 400 })
  expect(await full.save()).toBeNull()
  store().appendVersionText('version', 'a'.repeat(40_000))
  await store().finishRun('run').catch(() => undefined)
  expect(await full.save()).toBe('too-large')
  await full.close()

  const eido = await start(root, boards)
  expect(store().outputs[0]!.versions[0]!.text).toBe('Start and more')
  await store().cancelRun('run')
  expect(await eido.save()).toBeNull()
  expect(store()).toMatchObject({ profileStartupState: 'ready', runs: [{ status: 'canceled' }] })
}, 60_000)

it('never grows past the size that opens, however often Eido starts again', async () => {
  const boards = { only: board([note('typed', 'x')]) }
  const { root, used } = await savedProfile(boards)
  limitTo(used)
  limits.opens = used + 30_000
  let previous = used
  for (let restart = 0; restart < 5; restart += 1) {
    const eido = await start(root, boards)
    store().addCard('note', { x: 0, y: 0 })
    await typeUntilRefused(eido, store().cards.at(-1)!.id)
    const now = await eido.close()
    expect(now).toBeGreaterThanOrEqual(previous)
    previous = now
  }
  const eido = await start(root, boards)
  const opened = Buffer.byteLength(JSON.stringify(await eido.saved()))
  expect(opened).toBeGreaterThan(used)
  expect(opened).toBeLessThanOrEqual(limits.opens)
}, 60_000)
