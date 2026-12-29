import { expect, it } from 'vitest'
import type { IntentLogEvent, IntentLogEventDraft, SavedBoard } from '../types'
import { latestTimeOnBoard, withEventsOnClosedBoard } from './closedBoardHistory'

const EARLY = '2026-07-19T00:00:00.000Z'
const LATE = '2026-07-19T00:01:00.000Z'
const NEXT = '2026-07-19T00:02:00.000Z'

const event = (at: string, seq: number) => (
  { id: `event-${seq}`, type: 'card.moved', at, seq, data: { cardId: 'note' } } as unknown as IntentLogEvent
)
const draft = { type: 'card.moved', data: { cardId: 'note' } } as unknown as IntentLogEventDraft
const boardOf = (updatedAt: string, intentLog?: IntentLogEvent[]): SavedBoard => ({
  version: 1, cards: [], connections: [], outputs: [], runs: [], updatedAt, ...(intentLog ? { intentLog } : {}),
})

it.each([
  ['its last event', boardOf(EARLY, [event(LATE, 1)])],
  ['its last change', boardOf(LATE, [event(EARLY, 1)])],
  ['its last change when it has no history', boardOf(LATE)],
])('takes the time of a Board from %s', (_name, board) => {
  expect(latestTimeOnBoard(board)).toBe(LATE)
})

it('adds events after the history that a closed Board has, as one change', () => {
  const board = boardOf(EARLY, [event(EARLY, 7), event(LATE, 3)])
  const next = withEventsOnClosedBoard(board, [draft, draft], NEXT, 'board')
  expect(next.intentLog!.slice(0, 2)).toEqual(board.intentLog)
  expect(next.intentLog!.slice(2)).toMatchObject([{ seq: 8, at: NEXT, ideaId: 'board' }, { seq: 9, at: NEXT, ideaId: 'board' }])
  expect(next.intentLog![2]!.commitId).toBe(next.intentLog![3]!.commitId)
  expect(next.updatedAt).toBe(NEXT)
  expect(board.intentLog).toHaveLength(2)
})

it('keeps the history as it is when a change has no events', () => {
  const board = boardOf(EARLY, [event(EARLY, 1)])
  expect(withEventsOnClosedBoard(board, [], NEXT, 'board')).toEqual({ ...board, updatedAt: NEXT })
})
