import { expect, it } from 'vitest'
import { readAskV3State, writeAskV3Meta, type RoomVersion } from '../../brain/askMode'
import { UNDO_RING_LIMIT, type BoardCommitState, type SendUndoEntry } from '../commitFunnel'
import type { Card } from '../types'
import {
  isSendUnwritten,
  newSend,
  putSendBack,
  takeSendBack,
  undoStacksWithOpenSend,
  undoStacksWithSend,
  undoStacksWithoutUnsentSend,
} from './askSends'

const versionOf = (id: string, number: number, accepted?: boolean): RoomVersion => ({
  id, number, ...(accepted ? { accepted } : {}),
  messages: [{ id: `${id}-question`, role: 'user', text: id, createdAt: '2026-01-01T00:00:00.000Z' }],
})

const askWith = (...versions: RoomVersion[]): Card => ({
  id: 'ask', kind: 'askAi', blocks: [{ id: 'block', text: 'Name three fruits' }], position: { x: 0, y: 0 },
  meta: writeAskV3Meta(undefined, { versions, activeVersionId: versions[versions.length - 1]?.id, standaloneParticipants: [] }),
})

const boardOf = (card: Card) => ({
  cards: [card], connections: [], outputs: [], runs: [], highlights: [], highlightTags: [], compactionSummaries: [],
}) as BoardCommitState

const versionsOf = (board: BoardCommitState) => readAskV3State(board.cards[0]!.meta).versions

function takenBack(second: RoomVersion) {
  const [before, after] = [askWith(versionOf('one', 1)), askWith(versionOf('one', 1), second)]
  const { undoStack } = undoStacksWithSend({ undoStack: [], redoStack: [] }, newSend(), before, after, [])
  const { next, entry } = takeSendBack(boardOf(after), undoStack[0] as SendUndoEntry)
  expect(versionsOf(next).map(({ id }) => id)).toEqual(['one'])
  return entry!
}

it('gives a Version that Redo brings back a new number when its number is taken', () => {
  const entry = takenBack(versionOf('two', 2))
  const board = boardOf(askWith(versionOf('one', 1), versionOf('other', 2)))

  expect(versionsOf(putSendBack(board, entry).next).map(({ id, number }) => [id, number]))
    .toEqual([['one', 1], ['other', 2], ['two', 3]])
  expect(versionsOf(putSendBack(boardOf(askWith(versionOf('one', 1))), entry).next)[1]).toMatchObject({ id: 'two', number: 2 })
})

it('brings a kept Version back as kept only when no other Version is kept now', () => {
  const entry = takenBack(versionOf('two', 2, true))
  const kept = (first: RoomVersion) => versionsOf(putSendBack(boardOf(askWith(first)), entry).next)
    .filter(({ accepted }) => accepted).map(({ id }) => id)

  expect(kept(versionOf('one', 1, true))).toEqual(['one'])
  expect(kept(versionOf('one', 1))).toEqual(['two'])
})

it('says after Redo that a question was not asked again, unless it has an answer', () => {
  const question = versionOf('two', 2)
  const answer = { id: 'answer', role: 'assistant' as const, text: 'Pear', createdAt: '2026-01-01T00:00:00.000Z' }
  const noticeFor = (version: RoomVersion) => (
    putSendBack(boardOf(askWith(versionOf('one', 1))), takenBack(version)).notice
  )

  expect(noticeFor(question)).toBe('redoDidNotAsk')
  expect(noticeFor({ ...question, messages: [...question.messages, answer] })).toBeUndefined()
})

it('gives Redo back after a Send that could not start only when the stacks were left alone', () => {
  const [before, after] = [askWith(versionOf('one', 1)), askWith(versionOf('one', 1), versionOf('two', 2))]
  const redoStack = [takenBack(versionOf('later', 2))]
  const send = newSend()
  const board = boardOf(before)
  const stacks = undoStacksWithSend({ undoStack: [], redoStack }, send, before, after, board.outputs)

  expect(undoStacksWithoutUnsentSend(stacks, send, board)).toEqual({ undoStack: [], redoStack })
  expect(undoStacksWithoutUnsentSend({ ...stacks, undoStack: [...stacks.undoStack] }, send, board))
    .toEqual({ undoStack: [], redoStack: [] })
  expect(undoStacksWithoutUnsentSend(stacks, send, { ...board, outputs: [] })).toEqual({ undoStack: [], redoStack: [] })
})

it('keeps the step of a Send that could not go on when something of it was written', () => {
  const [before, after] = [askWith(versionOf('one', 1)), askWith(versionOf('one', 1), versionOf('two', 2))]
  const send = newSend()
  const stacks = undoStacksWithSend({ undoStack: [], redoStack: [] }, send, before, after, [])
  expect(undoStacksWithoutUnsentSend(stacks, send, boardOf(after))).toBe(stacks)
})

it('gives Redo back after a Send that could not start, also when a Send that was taken back writes late', () => {
  const [before, after] = [askWith(versionOf('one', 1)), askWith(versionOf('one', 1), versionOf('two', 2))]
  const [earlier, unsent] = [newSend(), newSend()]
  const { undoStack } = undoStacksWithSend({ undoStack: [], redoStack: [] }, earlier, before, after, [])
  const board = { ...boardOf(before), outputs: [] }
  const redoStack = [takeSendBack(boardOf(after), undoStack[0] as SendUndoEntry).entry!]
  const opened = undoStacksWithOpenSend({ undoStack: [], redoStack }, unsent, board.outputs)
  const written = undoStacksWithSend(opened, earlier, before, after, board.outputs)
  expect(undoStacksWithoutUnsentSend(written, unsent, board)).toEqual({ undoStack: [], redoStack })
})

it('keeps the details of an answer that ended after a later Send, when Undo takes that Send back', () => {
  const answer = { id: 'answer', role: 'assistant' as const, text: 'Pear', createdAt: '2026-01-01T00:00:00.000Z' }
  const [first, second] = [versionOf('one', 1).messages[0]!, versionOf('two', 2).messages[0]!]
  const writing = askWith({ id: 'one', number: 1, messages: [first, { ...answer, streaming: true }] })
  const sent = askWith({ id: 'one', number: 1, messages: [first, second, { ...answer, streaming: true }] })
  const ended = askWith({ id: 'one', number: 1, model: 'made-up/model', messages: [first, answer, second] })
  const { undoStack } = undoStacksWithSend({ undoStack: [], redoStack: [] }, newSend(), writing, sent, [])
  const { next } = takeSendBack(boardOf(ended), undoStack[0] as SendUndoEntry)
  expect(versionsOf(next)).toMatchObject([{ model: 'made-up/model', messages: [{ id: first.id }, { id: 'answer' }] }])
})

it('keeps one step from the press of Send, and knows when nothing was written yet', () => {
  const [before, after] = [askWith(versionOf('one', 1)), askWith(versionOf('one', 1), versionOf('two', 2))]
  const send = newSend()
  const opened = undoStacksWithOpenSend({ undoStack: [], redoStack: [] }, send, [])
  expect(isSendUnwritten(opened, send)).toBe(true)
  expect(undoStacksWithOpenSend(opened, send, [])).toEqual(opened)
  const written = undoStacksWithSend(opened, send, before, after, [])
  expect(written.undoStack).toHaveLength(1)
  expect(isSendUnwritten(written, send)).toBe(false)
  expect(undoStacksWithSend({ undoStack: [], redoStack: [] }, send, before, after, []).undoStack).toEqual([])
})

it('goes back to the Version that was open before the Send, not to the newest one', () => {
  const opened = (...ids: string[]): Card => ({
    ...askWith(),
    meta: writeAskV3Meta(undefined, {
      versions: ids.map((id, index) => versionOf(id, index + 1)),
      activeVersionId: ids.length === 2 ? 'one' : 'three',
      standaloneParticipants: [],
    }),
  })
  const after = opened('one', 'two', 'three')
  const { undoStack } = undoStacksWithSend({ undoStack: [], redoStack: [] }, newSend(), opened('one', 'two'), after, [])
  const { next } = takeSendBack(boardOf(after), undoStack[0] as SendUndoEntry)
  expect(readAskV3State(next.cards[0]!.meta)).toMatchObject({ activeVersionId: 'one', versions: [{ id: 'one' }, { id: 'two' }] })
})

it('brings the details of the later answer back with Redo', () => {
  const answerOf = (id: string) => ({ id, role: 'assistant' as const, text: id, createdAt: '2026-01-01T00:00:00.000Z' })
  const [first, second] = [versionOf('one', 1).messages[0]!, versionOf('two', 2).messages[0]!]
  const before = askWith({ id: 'one', number: 1, model: 'made-up/first', messages: [first, answerOf('pear')] })
  const after = askWith({
    id: 'one', number: 1, model: 'made-up/second', messages: [first, answerOf('pear'), second, answerOf('apple')],
  })
  const { undoStack } = undoStacksWithSend({ undoStack: [], redoStack: [] }, newSend(), before, after, [])
  const { next, entry } = takeSendBack(boardOf(after), undoStack[0] as SendUndoEntry)
  expect(versionsOf(next)).toEqual(versionsOf(boardOf(before)))
  expect(versionsOf(putSendBack(next, entry!).next)).toEqual(versionsOf(boardOf(after)))
})

it('drops the oldest step when a Send goes past the number of steps that Eido keeps', () => {
  const send = newSend()
  const older = Array.from({ length: UNDO_RING_LIMIT }, () => undoStacksWithOpenSend({ undoStack: [], redoStack: [] }, newSend(), []).undoStack[0]!)
  const { undoStack } = undoStacksWithOpenSend({ undoStack: older, redoStack: [] }, send, [])
  expect(undoStack.map(({ id }) => id)).toEqual([...older.slice(1).map(({ id }) => id), send.id])
})
