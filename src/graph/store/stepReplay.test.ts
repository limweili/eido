import { expect, it } from 'vitest'
import {
  applyRingPatches,
  captureCommitPatches,
  withItemIds,
  type BoardCommitState,
  type PatchUndoEntry,
} from '../commitFunnel'
import type { RunRecord } from '../types'
import { replayStepOnLiveBoard } from './stepReplay'

function boardWith(...runIds: string[]): BoardCommitState {
  return {
    cards: [],
    connections: [],
    outputs: [],
    runs: runIds.map((id) => ({
      id, kind: 'ask', cardId: 'card', status: 'done', model: 'made-up-model', instruction: '', usedCardIds: [], startedAt: '2026-01-01T00:00:00.000Z',
    }) as unknown as RunRecord),
    highlights: [],
    highlightTags: [],
    compactionSummaries: [],
  }
}

function step(before: BoardCommitState, change: (board: BoardCommitState) => void): PatchUndoEntry {
  const { next, forwardPatches, inversePatches } = captureCommitPatches(before, change)
  return {
    kind: 'patches', id: 'step', commitId: 'commit', label: 'Made-up step', createdAt: '2026-01-01T00:00:00.000Z',
    forwardPatches: withItemIds(before, forwardPatches, next),
    inversePatches: withItemIds(before, inversePatches, next),
  }
}

function replay(board: BoardCommitState, entry: PatchUndoEntry, direction: 'undo' | 'redo') {
  const { patches, entry: replayed } = replayStepOnLiveBoard(board, entry, direction)
  return { board: applyRingPatches(board, patches), entry: replayed }
}

const idsIn = (board: BoardCommitState) => board.runs.map(({ id }) => id)
const added = boardWith('b').runs[0]!

it('removes and adds the item of its step when another item in front of it is gone', () => {
  const undone = replay(boardWith('b'), step(boardWith('a'), ({ runs }) => { runs.push(added) }), 'undo')
  expect(idsIn(undone.board)).toEqual([])
  const redone = replay(undone.board, undone.entry, 'redo')
  expect(idsIn(redone.board)).toEqual(['b'])
  expect(idsIn(replay(redone.board, redone.entry, 'undo').board)).toEqual([])
})

it('changes back the item of its step when another item in front of it is gone', () => {
  const entry = step(boardWith('a', 'b'), ({ runs }) => { runs[1] = { ...runs[1]!, status: 'canceled' } })
  const before = { ...boardWith('b'), runs: [{ ...added, status: 'canceled' as const }] }
  const undone = replay(before, entry, 'undo')
  expect(undone.board.runs).toEqual([added])
  expect(replay(undone.board, undone.entry, 'redo').board.runs).toEqual(before.runs)
})

it('adds no item that is already there', () => {
  const entry = step(boardWith('a'), ({ runs }) => { runs.push(added) })
  expect(idsIn(replay(boardWith('a', 'b'), entry, 'redo').board)).toEqual(['a', 'b'])
})

it('puts an item back that was removed in front of others', () => {
  const entry = step(boardWith('a', 'b', 'c'), ({ runs }) => { runs.splice(0, 1) })
  const undone = replay(boardWith('b', 'c'), entry, 'undo')
  expect(idsIn(undone.board)).toEqual(['a', 'b', 'c'])
  expect(idsIn(replay(undone.board, undone.entry, 'redo').board)).toEqual(['b', 'c'])
})
