// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { materializeFollowUpInput } from '../../brain/followUpInputs'
import { runFollowUp, type FollowUpStream } from '../../brain/followUpRunner'
import { profileRoomUsed } from '../../persistence/profileRoom'
import { profileServiceFailure } from '../../persistence/profileServiceContract'
import {
  ProfileRendererPersistenceError,
  type ProfileRendererPersistence,
  type ProfileRendererStateSink,
} from '../profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../store'
import type { Card, CardAsset, IntentLogEvent, SavedBoard } from '../types'
import { UNREADABLE_KEY } from '../unreadable'

vi.mock('../../persistence/profileRoom', async (original) => ({
  ...await original<typeof import('../../persistence/profileRoom')>(),
  PROFILE_ROOM_BYTES: { warning: 350_000, newFiles: 450_000, undo: 950_000 },
}))

const at = '2026-07-20T00:00:00.000Z'
const open = { id: 'open', name: 'Open', createdAt: at, updatedAt: at, lastOpenedAt: at }
const other = { ...open, id: 'other', name: 'Other' }

const file = (id: string, size: number): CardAsset => ({
  id, kind: 'file', name: `${id}.pdf`, mimeType: 'application/pdf',
  dataUrl: `data:application/pdf;base64,${'A'.repeat(size)}`, size, createdAt: at,
})
const card = (id: string, ...assets: CardAsset[]): Card => ({
  id, kind: 'note', blocks: [], position: { x: 0, y: 0 }, ...(assets.length ? { assets } : {}),
})
const board = (cards: Card[], intentLog: IntentLogEvent[] = []): SavedBoard => ({
  version: 1, cards, connections: [], outputs: [], runs: [], intentLog, updatedAt: at,
})
const deletedCard = (id: string, size: number) => ({
  id: `event-${id}`, type: 'card.deleted', at, cardId: id, data: { card: card(id, file(`file-${id}`, size)) },
}) as unknown as IntentLogEvent

const duplicateIdea = vi.fn()
const deleteIdea = vi.fn(async () => { throw new Error('not deleted') })
const importIdeaClosure = vi.fn()
const restoreRecovery = vi.fn()

let stateSink: ProfileRendererStateSink | undefined
let agentEdit: Promise<void> | undefined

function openProfile(boards: { open: SavedBoard; other: SavedBoard }) {
  configureGraphPersistence({
    kind: 'packaged-profile',
    persistence: {
      connectStateSink: (sink: ProfileRendererStateSink) => {
        stateSink = sink
        sink.applyHydration({
          intentActorId: 'actor-1', idea: open, board: boards.open, ideas: [open, other], userModTemplates: [], modOrigins: {},
        })
        sink.admitHydration()
      },
      getCachedBoards: () => boards,
      schedule: () => 1,
      captureAuthoritativeMutationProgress: () => false,
      waitForProfileOperation: () => agentEdit,
      flush: async () => ({ generation: 1, nativeGeneration: 1, revision: 2 }),
      duplicateIdea,
      deleteIdea,
      importIdeaClosure,
      restoreRecovery,
    } as unknown as ProfileRendererPersistence,
  })
}

const store = () => useGraph.getState()
const assetIds = (id: string) => store().cards.find((item) => item.id === id)?.assets?.map((asset) => asset.id) ?? []

beforeEach(() => resetGraphPersistenceForTests())
afterEach(() => {
  vi.clearAllMocks()
  agentEdit = undefined
  resetGraphPersistenceForTests()
  useGraph.setState({ profileRoomNotice: null })
})

it('adds a file without a word while there is enough room', () => {
  openProfile({ open: board([card('note')]), other: board([]) })
  expect(store().admitNewContent(100_000)).toBe(true)
  expect(store().profileRoomNotice).toBeNull()
})

it('still adds a file but warns when the Boards become nearly full', () => {
  openProfile({ open: board([card('note')]), other: board([card('far', file('old', 300_000))]) })
  expect(store().admitNewContent(100_000)).toBe(true)
  expect(store().profileRoomNotice?.kind).toBe('nearly-full')
})

it('warns once when the Boards open nearly full, and counts text more than files', () => {
  const long = (size: number) => ({ ...card('long'), blocks: [{ id: 'text', text: 'w'.repeat(size) }] })
  openProfile({ open: board([long(50_000)]), other: board([card('far', file('old', 100_000))]) })
  store().warnWhenNearlyFull()
  expect(store().profileRoomNotice).toBeNull()

  resetGraphPersistenceForTests()
  openProfile({ open: board([long(75_000)]), other: board([long(75_000)]) })
  store().warnWhenNearlyFull()
  const told = store().profileRoomNotice
  expect(told?.kind).toBe('nearly-full')
  store().warnWhenNearlyFull()
  expect(store().profileRoomNotice).toBe(told)
})

it('refuses pasted Cards with files and copies when the Boards are full, and still saves text and deletes', async () => {
  openProfile({ open: board([card('note'), card('picture', file('mine', 100_000))]), other: board([card('far', file('old', 300_000))]) })

  store().copyCards(['picture'])
  expect(store().pasteCards({ x: 0, y: 0 })).toEqual([])
  expect(store().duplicateCard('picture')).toEqual([])
  expect(store().cards).toHaveLength(2)

  expect(store().profileRoomNotice?.kind).toBe('full')
  await store().duplicateIdea('other')
  expect(duplicateIdea).not.toHaveBeenCalled()

  store().setCardTitle('note', 'typed when full')
  expect(store().cards.find(({ id }) => id === 'note')?.title).toBe('typed when full')
  expect(store().duplicateCard('note')).toHaveLength(1)
  store().deleteCard('picture')
  expect(store().cards.some(({ id }) => id === 'picture')).toBe(false)
})

it('refuses a copy that no longer fits after the restore that it waited for', async () => {
  const boards = { open: board([card('note')]), other: board([card('far', file('old', 100_000))]) }
  openProfile(boards)
  let finishRestore!: () => void
  restoreRecovery.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => { finishRestore = resolve })
    boards.other = board([card('far', file('larger', 400_000))])
    return { hydration: { modOrigins: {} } }
  })

  const restore = store().restoreEarlierCopy('larger')
  const copy = store().duplicateIdea('other')
  expect(store().profileRoomNotice).toBeNull()
  await vi.waitFor(() => expect(finishRestore).toBeDefined())
  finishRestore()

  expect(await restore).toBe(true)
  await copy
  expect(duplicateIdea).not.toHaveBeenCalled()
  expect(store().profileRoomNotice?.kind).toBe('full')
})

it('refuses a copy that no longer fits after the agent edit that it waited for', async () => {
  const boards = { open: board([card('note')]), other: board([card('far', file('old', 100_000))]) }
  openProfile(boards)
  let finishAgentEdit!: () => void
  agentEdit = new Promise((resolve) => { finishAgentEdit = resolve })

  const copy = store().duplicateIdea('other')
  expect(store().profileRoomNotice).toBeNull()
  await new Promise((resolve) => { setTimeout(resolve) })
  boards.other = board([card('far', file('larger', 400_000))])
  finishAgentEdit()

  await copy
  expect(duplicateIdea).not.toHaveBeenCalled()
  expect(store().profileRoomNotice?.kind).toBe('full')
})

it('counts the files of deleted Cards, because history keeps them', () => {
  openProfile({ open: board([card('note')], [deletedCard('gone', 450_000)]), other: board([]) })
  expect(store().admitNewContent(100_000)).toBe(false)
  expect(store().profileRoomNotice?.kind).toBe('full')
})

it('says that a file is too large to import, and that the Boards are still saved', async () => {
  openProfile({ open: board([card('note')]), other: board([]) })
  importIdeaClosure.mockRejectedValueOnce(
    new ProfileRendererPersistenceError('Import failed', profileServiceFailure('idea-remap-too-large')),
  )
  expect(await store().importIdeaFromNative()).toBe(false)
  expect(store()).toMatchObject({
    profileRoomNotice: { kind: 'full' }, saveState: 'saved', nativeTransferError: null,
  })

  importIdeaClosure.mockResolvedValueOnce({ cancelled: true })
  await store().importIdeaFromNative()
  const [first, second] = importIdeaClosure.mock.calls.map(([request]) => request.operationId)
  expect(second).not.toBe(first)
})

it('says that an earlier copy is too large to restore, and that the Boards are still saved', async () => {
  openProfile({ open: board([card('note')]), other: board([]) })
  restoreRecovery.mockRejectedValueOnce(
    new ProfileRendererPersistenceError('Restore failed', profileServiceFailure('idea-remap-too-large')),
  )
  expect(await store().restoreEarlierCopy('large')).toBe(false)
  expect(store()).toMatchObject({
    profileRoomNotice: { kind: 'full' }, saveState: 'saved', nativeTransferError: null, cards: [{ id: 'note' }],
  })
})

it('does not copy the files of a damaged Card when the Boards are full', () => {
  const damaged: Card = {
    ...card('damaged', file('mine', 100_000)),
    meta: { [UNREADABLE_KEY]: { reason: 'unsupported', records: [] } },
  }
  openProfile({ open: board([damaged]), other: board([]) })
  expect(store().convertUnreadableCard('damaged')).toBeDefined()
  expect(store().convertUnreadableCard('damaged')).toBeUndefined()
  expect(store().cards).toHaveLength(2)
  expect(store().profileRoomNotice?.kind).toBe('full')
})

it('does not copy Cards with much text when the Boards are full, but still copies a short one', () => {
  const long: Card = { ...card('long'), blocks: [{ id: 'text', text: 'w'.repeat(500_000) }] }
  openProfile({ open: board([long, card('short')]), other: board([]) })
  expect(store().duplicateCard('long')).toHaveLength(0)
  expect(store().profileRoomNotice?.kind).toBe('full')
  expect(store().duplicateCard('short')).toHaveLength(1)
})

it('shows no preview picture when the Boards are full', () => {
  const page: Card = { ...card('page'), localHtmlPreview: { sourceId: 'source', name: 'page.html', status: 'loading' } }
  openProfile({ open: board([page]), other: board([]) })
  expect(store().settleLocalHtmlPreview('page', {
    sourceId: 'source', mimeType: 'image/jpeg', imageDataUrl: file('shot', 500_000).dataUrl, size: 1, capturedAt: at,
    width: 10, height: 10,
  } as never)).toBe(false)
  expect(assetIds('page')).toEqual([])
  expect(store().cards[0]?.localHtmlPreview?.status).toBe('unavailable')
  expect(store().profileRoomNotice?.kind).toBe('full')
})

it('tells the difference between a change that has no room and other save failures', () => {
  openProfile({ open: board([card('note')]), other: board([]) })
  const fail = (code: 'idea-remap-too-large' | 'internal') => stateSink!.applyTerminalFailure({
    kind: 'terminal', error: new ProfileRendererPersistenceError('Save failed', profileServiceFailure(code)),
  })
  fail('internal')
  expect(store()).toMatchObject({ profileStartupState: 'failed', profileStartupErrorKind: null })
  fail('idea-remap-too-large')
  expect(store()).toMatchObject({ profileStartupState: 'failed', profileStartupErrorKind: 'too-large' })
})

it('stops an undo that would bring back more than Eido can open', () => {
  openProfile({ open: board([card('picture', file('mine', 200_000))]), other: board([card('far', file('old', 600_000))]) })
  store().deleteCard('picture')
  expect(store().cards).toHaveLength(0)
  store().undo()
  expect(store().cards).toHaveLength(0)
  expect(store().profileRoomNotice?.kind).toBe('full')
  expect(store().undoStack).toHaveLength(1)
})

it('undoes a delete as usual when there is room', () => {
  openProfile({ open: board([card('picture', file('mine', 200_000))]), other: board([]) })
  store().deleteCard('picture')
  store().undo()
  expect(assetIds('picture')).toEqual(['mine'])
})

it.each([[800_000, 'full'], [0, undefined]] as const)('checks the room before an undo of an agent delete, with %i bytes elsewhere', (size, notice) => {
  openProfile({ open: board([card('picture', file('mine', 200_000))]), other: board([card('far', file('old', size))]) })
  const state = (saved: SavedBoard) => ({
    intentActorId: 'actor-1', idea: open, board: saved, ideas: [open, other], userModTemplates: [], modOrigins: {},
  })
  const transition = { previous: state(store().snapshot()), next: state({ ...store().snapshot(), cards: [] }) }
  expect(store().applyAuthoritativeProfileUpdate({
    previousRevision: 1, revision: 2, ...transition, authoritativeTransition: transition,
  })).toEqual({ status: 'applied', revision: 2 })
  expect(store().cards).toEqual([])

  store().undo()

  expect(assetIds('picture')).toEqual(notice ? [] : ['mine'])
  expect(store().profileRoomNotice?.kind).toBe(notice)
  expect([store().undoStack.length, store().redoStack.length]).toEqual(notice ? [1, 0] : [0, 1])
})

const answeredBoard = (picture: Card): SavedBoard => ({
  ...board([{ ...card('ask'), kind: 'askAi' }, { ...card('result'), kind: 'result' }, picture]),
  connections: [{ id: 'c1', from: { cardId: picture.id }, to: { cardId: 'ask' }, role: 'feeds', strength: 'strong', polarity: 'helps' }],
  runs: [{
    id: 'r1', startedAt: at, askAiCardId: 'ask', model: 'default/model', provider: 'openrouter', usedCardIds: [],
    usedConnectionIds: [], modIds: [], appliedMods: [], compiledInstruction: 'x', producedVersionId: 'v1', status: 'done',
  }],
  outputs: [{
    id: 'o1', resultCardId: 'result', chosenVersionId: 'v1',
    versions: [{ id: 'v1', number: 1, text: 'answer', fromRunId: 'r1', createdAt: at }],
  }],
})

function replyWith(cardId: string | undefined, stream: FollowUpStream) {
  useGraph.setState({
    settings: { apiKey: 'test-key', model: 'default/model', models: ['default/model'], reasoningEffort: 'medium' },
  })
  if (!cardId) return runFollowUp('v1', 'again', { stream })
  const chosen = materializeFollowUpInput(store().snapshot(), 'v1', cardId, { resend: true })
  if (!chosen.ok) throw new Error(chosen.reason)
  return runFollowUp('v1', 'again', { inputs: [chosen.input], stream })
}

const answer = () => vi.fn<FollowUpStream>(async () => ({ text: 'ok' }) as never)
const savedReplies = () => store().outputs[0]!.versions[0]!.followUpThread?.messages ?? []

it('refuses a reply that would save more files than there is room for, and still sends one without files', async () => {
  openProfile({ open: answeredBoard(card('picture', file('mine', 100_000))), other: board([card('far', file('old', 300_000))]) })
  const stream = answer()
  expect(await replyWith('picture', stream)).toMatchObject({ ok: false, message: 'profileFull' })
  expect(stream).not.toHaveBeenCalled()
  expect(savedReplies()).toEqual([])
  expect(store().profileRoomNotice?.kind).toBe('full')

  expect(await replyWith(undefined, stream)).toMatchObject({ ok: true, status: 'done' })
  expect(savedReplies()).toHaveLength(2)
})

it('sends a reply with files while there is room, and counts both saved copies', async () => {
  openProfile({ open: answeredBoard(card('picture', file('mine', 100_000))), other: board([card('far', file('old', 120_000))]) })
  const size = () => profileRoomUsed(store().outputs) + profileRoomUsed(store().intentLog)
  const before = size()
  expect(await replyWith('picture', answer())).toMatchObject({ ok: true, status: 'done' })
  expect(size() - before).toBeGreaterThan(200_000)
  expect(store().profileRoomNotice?.kind).toBe('nearly-full')
})

it('counts the files of replies when an undo brings an Answer back', async () => {
  openProfile({ open: answeredBoard(card('picture', file('mine', 60_000))), other: board([card('far', file('old', 100_000))]) })
  await replyWith('picture', answer())
  await replyWith('picture', answer())
  const bringBack = () => {
    store().deleteCard('result')
    store().undo()
    return store().cards.some(({ id }) => id === 'result')
  }
  let undone = 0
  while (undone < 10 && bringBack()) undone += 1
  expect(undone).toBeGreaterThan(0)
  expect(undone).toBeLessThan(10)
  expect(store().profileRoomNotice?.kind).toBe('full')
  expect(profileRoomUsed(store().snapshot()) + 100_000).toBeLessThan(950_000 + 5_000)
  expect(store().undoStack.length).toBeGreaterThan(0)
})

it.each([[430_000, false], [460_000, true]])('with %i bytes of files, deletes a Board in one save: %s', async (size, inOneSave) => {
  openProfile({ open: board([card('note')]), other: board([card('far', file('old', size))]) })
  await store().deleteIdea('other')
  expect(deleteIdea).toHaveBeenCalledWith('other', { inOneSave })
})
