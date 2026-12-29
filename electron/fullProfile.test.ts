import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createProfileRendererPersistence } from '../src/graph/profileRendererPersistence'
import {
  captureCurrentProfileRendererCommitState,
  configureGraphPersistence,
  resetGraphPersistenceForTests,
  useGraph,
} from '../src/graph/store'
import { rememberRunsLeftRunning } from '../src/graph/store/endedRuns'
import { flushDeferredPackagedProfileState, profileRendererCheckpointPersistence } from '../src/graph/store/profileCapture'
import { runConversation } from '../src/brain/conversationRunner'
import { ASK_V3_META_KEY } from '../src/brain/askMode'
import type { Card, SavedBoard } from '../src/graph/types'
import { PROFILE_OPENING_MARGIN_BYTES, PROFILE_ROOM_BYTES, profileRoomUsed } from '../src/persistence/profileRoom'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import { noteLinkPreviews } from '../src/shared/linkPreview'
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
  PROFILE_SMALL_SPARE_ROOM_BYTES: 8_000,
  PROFILE_SMALL_SAVES_ONLY_BYTES: 30_000,
  PROFILE_OPENING_MARGIN_BYTES: 5_000,
}))

const limits = PROFILE_ROOM_BYTES as Record<'newFiles' | 'largeSave' | 'anySave' | 'opens', number>
const AT = '2026-07-19T00:00:00.000Z'
const roots: string[] = []
const owners: SqliteProfileOwnerCoordinator[] = []
let backupPath: string | undefined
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
  Object.assign(limits, { newFiles: 1e9, largeSave: 1e9, anySave: 1e9, opens: 1e9 })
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
    choosePortableExportPath: async () => backupPath,
    choosePortableRestorePath: async () => backupPath,
    createHydrationEpoch: () => nextId('epoch'),
    createIdentity: () => ({ clientTxnId: nextId('txn'), idempotencyKey: nextId('key'), committedAt: new Date().toISOString() }),
  })
  const persistence = createProfileRendererPersistence(
    createInstalledProfileBridge((_channel, request) => router.route(request as ProfileBridgeRequest)),
  )
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  rememberRunsLeftRunning([])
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
    agentEdit: async (edit = () => {}) => {
      await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
      edit()
      await persistence.sealAuthoritativeMutation(captureCurrentProfileRendererCommitState())
      await persistence.finishAuthoritativeMutation()
    },
    quit: async () => {
      await profileRendererCheckpointPersistence().runSerializedCheckpoint!(captureCurrentProfileRendererCommitState)
      resetGraphPersistenceForTests()
      await owner.close()
      return roomUsed(root)
    },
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
  Object.assign(limits, { newFiles: room - 10_000, largeSave: room, anySave: room, opens: room + 100_000 })
}

async function openedBytes(root: string, boards: Record<string, SavedBoard>) {
  const eido = await start(root, boards)
  const bytes = Buffer.byteLength(JSON.stringify(await eido.saved()))
  await eido.close()
  return bytes
}

function writeAutomaticMarks() {
  store().growCardForAttachmentPanels('picture', ['images'], 'already-there')
  store().ensureNoteLinkPreview('picture', 'https://example.com/page')
  store().setLinkPreview('picture', { url: 'https://example.com/page', status: 'fallback' })
  store().failLocalHtmlPreview('page', 'source')
}

async function typeUntilRefused(eido: Awaited<ReturnType<typeof start>>, id: string) {
  for (let step = 1; step <= 40; step += 1) {
    store().setCardTitle(id, 't'.repeat(step * 1_000))
    if (await eido.save() === 'too-large') return
  }
  throw new Error('Expected a refused save')
}

const boardsWithMarksToWrite = () => ({
  open: board([
    note('picture', 'https://example.com/page'),
    note('page', 'x', { localHtmlPreview: { sourceId: 'source', name: 'page.html', status: 'loading' } }),
  ]),
  other: board([note('long', 'w'.repeat(100_000))]),
})

it.each([
  ['past the save limit', -8_000],
  ['at the save limit', 0],
  ['60 bytes below the save limit', 60],
])('starts again and again %s, and can delete a Board', async (_where, room) => {
  const boards = boardsWithMarksToWrite()
  const { root, used } = await savedProfile(boards, () => store().addCardAssets('picture', [picture()]))
  limitTo(used + room)
  for (let restart = 0; restart < 3; restart += 1) {
    const eido = await start(root, boards)
    writeAutomaticMarks()
    expect(await eido.save()).toBeNull()
    await store().loadIdea('other')
    await store().loadIdea('open')
    await eido.agentEdit(writeAutomaticMarks)
    expect(noteLinkPreviews(store().cards.find(({ id }) => id === 'picture'))).toMatchObject([{ status: 'fallback' }])
    expect(store().profileStartupState).toBe('ready')
    await eido.quit()
  }

  const eido = await start(root, boards)
  await store().deleteIdea('other')
  expect(await eido.save()).toBeNull()
  expect(Object.keys((await eido.saved()).boards)).toEqual(['open'])
  expect(await eido.quit()).toBeLessThan(used)
}, 60_000)

const askWithStoppedReply = (): Card => ({
  id: 'ask', kind: 'askAi', blocks: [{ id: 'ask-text', text: 'Question' }], position: { x: 0, y: 0 },
  meta: { [ASK_V3_META_KEY]: {
    versions: [{ id: 'version', messages: [{ id: 'reply', role: 'assistant', text: 'Part', streaming: true }] }],
  } },
})

it.each([
  ['marks to write', () => boardsWithMarksToWrite().open],
  ['no saved AI settings', () => board([note('plain', 'x')])],
  ['a reply that was cut off', () => board([askWithStoppedReply()])],
  ['old highlighted text', () => board([note('old', 'some ==marked== text')])],
])('starts, takes agent edits and closes after changes were refused, on a Board with %s', async (_what, make) => {
  const boards = { first: board([note('typed', 'x')]), untouched: make() }
  const { root, used } = await savedProfile(boards)
  const opens = 40_000 + await openedBytes(root, boards)
  limitTo(used - 8_000)
  limits.opens = opens
  for (let restart = 0; restart < 5; restart += 1) {
    const full = await start(root, boards)
    store().addCard('note', { x: 0, y: 0 })
    await typeUntilRefused(full, store().cards.at(-1)!.id)
    await full.close()
  }
  for (let restart = 0; restart < 3; restart += 1) {
    const eido = await start(root, boards)
    await store().loadIdea('untouched')
    writeAutomaticMarks()
    expect(await eido.save()).toBeNull()
    await eido.agentEdit(writeAutomaticMarks)
    await eido.quit()
  }
  const eido = await start(root, boards)
  store().addCard('note', { x: 0, y: 0 })
  expect(await eido.save()).toBeNull()
  await eido.quit()
}, 60_000)

it('tells the person when an answer for a closed Board does not fit any more', async () => {
  const boards = { talking: board([note('typed', 'x')]), other: board([note('long', 'w'.repeat(1_000))]) }
  const { root, used } = await savedProfile(boards)
  const eido = await start(root, boards)
  useGraph.setState(({ settings }) => ({
    settings: { ...settings, apiKey: 'synthetic-key', model: 'synthetic-model', models: ['synthetic-model'] },
  }))
  const conversation = store().addCard('conversation', { x: 0, y: 500 })
  const speaker = store().addCard('askAi', { x: 500, y: 500 })
  store().setCardTitle(speaker, 'One')
  useGraph.setState({ connections: [{
    id: 'speaks', from: { cardId: speaker }, to: { cardId: conversation }, strength: 'strong', polarity: 'helps', role: 'feeds',
  }] })
  let requests = 0
  const outcome = await runConversation(conversation, {
    rounds: 3,
    stream: async (_instruction, { onChunk }) => {
      requests += 1
      if (requests === 1) await store().loadIdea('other')
      else limitTo(used)
      onChunk('w'.repeat(requests === 1 ? 10 : 200_000))
      return ''
    },
  })
  expect(outcome).toMatchObject({ status: 'canceled' })
  expect(requests).toBe(2)
  expect(store()).toMatchObject({ profileStartupState: 'failed', profileStartupErrorKind: 'too-large' })
  expect(JSON.stringify((await eido.saved()).boards.talking!.outputs)).toContain('wwwwwwwwww')
})

it('can delete the only Board at the exact size that opens', async () => {
  const boards = { only: board([note('long', 'w'.repeat(5_000))]) }
  const { root, used } = await savedProfile(boards)
  const opens = await openedBytes(root, boards)
  limitTo(used - 1_000)
  limits.opens = opens
  const eido = await start(root, boards)
  await store().deleteIdea('only')
  expect(await eido.save()).toBeNull()
  const saved = await eido.saved()
  expect(saved.ideas).toMatchObject([{ id: saved.activeIdeaId, name: 'Untitled idea' }])
  expect(store()).toMatchObject({ currentIdeaId: saved.activeIdeaId, cards: [], profileStartupState: 'ready' })
  store().addCard('note', { x: 0, y: 0 })
  expect(await eido.save()).toBeNull()
  expect(await eido.close()).toBeLessThan(used)
}, 60_000)

it('takes small edits close to the size that opens, also with much text', async () => {
  const boards = { open: board([note('typed', 'x')]), other: board([note('long', 'w'.repeat(200_000))]) }
  const { root, used } = await savedProfile(boards)
  const opens = 9_000 + await openedBytes(root, boards)
  limitTo(used - 8_000)
  limits.opens = opens
  const eido = await start(root, boards)
  store().setCardTitle('typed', 'typed when full')
  expect(await eido.save()).toBeNull()
  store().setCardTitle('typed', 't'.repeat(4_000))
  expect(await eido.save()).toBe('too-large')
  await eido.close()
  expect(await openedBytes(root, boards)).toBeLessThanOrEqual(opens)
  await start(root, boards)
  expect(store().cards[0]!.title).toBe('typed when full')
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

it.each([
  ['delete the open Board', 'open', ['other', 'third']],
  ['delete another Board', 'other', ['open', 'third']],
])('has a way out when what Eido adds by itself is refused at each start: %s', async (_name, deleted, left) => {
  const links = Array.from({ length: 30 }, (_, index) => note(`link-${index}`, `https://example.com/${index}`))
  const boards = {
    open: board(links), other: board([note('long', 'w'.repeat(100_000))]), third: board([note('small', 'x')]),
  }
  const markLinks = () => links.forEach(({ id }, index) => {
    const url = `https://example.com/${index}`
    store().ensureNoteLinkPreview(id, url)
    store().setLinkPreview(id, { url, status: 'fallback' })
  })
  const { root, used } = await savedProfile(boards)
  const opened = await openedBytes(root, boards)
  limitTo(used - 1_000)
  limits.opens = opened + PROFILE_OPENING_MARGIN_BYTES + 1_000

  const refused = await start(root, boards)
  markLinks()
  await store().deleteIdea(deleted)
  expect(store().profileStartupErrorKind).toBe('too-large')
  await refused.close()

  const stopped = await start(root, boards)
  markLinks()
  expect(await stopped.save()).toBe('too-large')
  expect(store().boardsToDeleteForRoom()).toMatchObject([
    { id: 'other', cardCount: 1, lastOpen: false },
    { id: 'open', cardCount: 30, lastOpen: true },
    { id: 'third', cardCount: 1, lastOpen: false },
  ])
  expect(store().boardsToDeleteForRoom()[0]!.roomUsed).toBeGreaterThan(250_000)
  const pressedTwice = [store().deleteBoardAfterRefusedSave(deleted), store().deleteBoardAfterRefusedSave('third')]
  expect(await Promise.all(pressedTwice)).toEqual([true, false])
  expect(store()).toMatchObject({ profileStartupState: 'failed', hydrated: false })
  await stopped.close()

  const eido = await start(root, boards)
  expect(store().ideas.map(({ id }) => id)).toEqual(left)
  if (deleted !== 'open') markLinks()
  expect(await eido.save()).toBeNull()
  expect((await eido.saved()).activeIdeaId).toBe(left[0])
}, 60_000)

it('lists the Boards to delete as they are saved, without the refused change', async () => {
  const boards = {
    open: board([note('typed', 'x'), note('removed', 'y')]), other: board([note('long', 'w'.repeat(5_000))]),
  }
  const { root, used } = await savedProfile(boards)
  limitTo(used + 5_000)
  const full = await start(root, boards)
  store().setCardTitle('typed', 'saved')
  expect(await full.save()).toBeNull()
  let shown: ReturnType<ReturnType<typeof store>['boardsToDeleteForRoom']> | undefined
  const stopWatching = useGraph.subscribe((state) => {
    if (state.profileStartupErrorKind === 'too-large') shown ??= state.boardsToDeleteForRoom()
  })
  store().deleteCard('removed')
  store().setCardTitle('typed', 't'.repeat(60_000))
  store().deleteCard('typed')
  expect(await full.save()).toBe('too-large')
  expect(store().cards).toEqual([])
  const { boards: onDisk } = await full.saved()
  expect(onDisk.open!.cards.length).toBeGreaterThan(0)
  stopWatching()
  expect(shown).toEqual(store().boardsToDeleteForRoom())
  expect(shown).toMatchObject(['other', 'open'].map((id) => ({
    id, name: id, updatedAt: onDisk[id]!.updatedAt, cardCount: onDisk[id]!.cards.length, lastOpen: id === 'open',
  })))
  for (const { id, roomUsed } of shown!) {
    expect(Math.abs(roomUsed - profileRoomUsed(onDisk[id]!))).toBeLessThan(1_000)
  }
}, 60_000)

it('saves a full backup of every Board after a refused change, then still deletes one', async () => {
  const boards = {
    first: board([note('typed', 'x')]),
    other: board([note('long', 'w'.repeat(5_000), { assets: [picture()] })]),
  }
  const { root, used } = await savedProfile(boards)
  limitTo(used + 5_000)
  const full = await start(root, boards)
  expect(await store().backUpAfterRefusedSave()).toBe('failed')
  await typeUntilRefused(full, 'typed')
  backupPath = undefined
  expect(await store().backUpAfterRefusedSave()).toBe('cancelled')
  backupPath = path.join(root, 'kept.eido')
  expect(await store().backUpAfterRefusedSave()).toEqual({ missingFiles: 0 })
  rmSync(path.join(root, 'profile.sqlite.blobs', 'sha256'), { recursive: true })
  backupPath = path.join(root, 'without-picture.eido')
  expect(await store().backUpAfterRefusedSave()).toEqual({ missingFiles: 1 })
  backupPath = path.join(root, 'kept.eido')
  expect(await store().deleteBoardAfterRefusedSave('other')).toBe(true)
  await full.close()

  const eido = await start(root, boards)
  expect(store().ideas.map(({ id }) => id)).toEqual(['first'])
  expect(await store().restoreFullBackupFromNative()).toBe(true)
  const restored = await eido.saved()
  expect(Object.keys(restored.boards).sort()).toEqual(['first', 'other'])
  expect(restored.boards.other!.cards[0]!.blocks[0]!.text).toBe('w'.repeat(5_000))
}, 60_000)

it('can delete one Board after another, and the only Board, after a refused change', async () => {
  const boards = { first: board([note('typed', 'x')]), other: board([note('long', 'w'.repeat(5_000))]) }
  const { root, used } = await savedProfile(boards)
  limitTo(used + 5_000)
  const full = await start(root, boards)
  expect(await store().deleteBoardAfterRefusedSave('other')).toBe(false)
  expect(store()).toMatchObject({ profileStartupState: 'ready', saveState: 'saved' })
  await typeUntilRefused(full, 'typed')
  expect(await store().deleteBoardAfterRefusedSave('other')).toBe(true)
  const forgetBoardFolders = vi.fn(async () => undefined)
  vi.stubGlobal('window', { eidoWorkspaces: { forgetBoardFolders } })
  const deletedFirst = await store().deleteBoardAfterRefusedSave('first').finally(() => vi.unstubAllGlobals())
  expect(deletedFirst).toBe(true)
  expect(forgetBoardFolders.mock.calls).toEqual([['first']])
  await full.close()

  const one = { only: board([note('typed', 'x'), note('long', 'w'.repeat(5_000))]) }
  const single = await savedProfile(one)
  limitTo(single.used - 5_000)
  limits.opens = await openedBytes(single.root, one) + 100
  const stopped = await start(single.root, one)
  store().setCardTitle('typed', 'more')
  expect(await stopped.save()).toBe('too-large')
  expect(await store().deleteBoardAfterRefusedSave('only')).toBe(true)
  await stopped.close()

  const eido = await start(root, boards)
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
  const opens = 37_000 + await openedBytes(root, boards)
  limitTo(used)
  limits.opens = opens
  let previous = used
  for (let restart = 0; restart < 16; restart += 1) {
    const eido = await start(root, boards)
    store().addCard('note', { x: 0, y: 0 })
    await typeUntilRefused(eido, store().cards.at(-1)!.id)
    const now = await eido.close()
    expect(now).toBeGreaterThanOrEqual(previous)
    previous = now
  }
  for (let restart = 0; restart < 2; restart += 1) {
    const refusedBefore = await start(root, boards)
    await refusedBefore.agentEdit()
    await refusedBefore.quit()
  }
  const eido = await start(root, boards)
  const opened = Buffer.byteLength(JSON.stringify(await eido.saved()))
  expect(opened).toBeGreaterThan(opens - PROFILE_OPENING_MARGIN_BYTES - 2_000)
  expect(opened).toBeLessThanOrEqual(limits.opens - PROFILE_OPENING_MARGIN_BYTES)
}, 60_000)
