import { expect, it } from 'vitest'
import type { BoardCommitState } from '../commitFunnel'
import type { Card, Output, OutputVersion, RunRecord } from '../types'
import { keepRun, markRunTakenBack, withSavableOutputs } from './savableOutputs'

const AT = '2026-01-01T00:00:00.000Z'

const versionOf = (id: string): OutputVersion => ({
  id, number: 1, text: id, createdAt: AT, fromRunId: `run-${id}`,
}) as OutputVersion

const boardOf = (chosenVersionId: string, versionIds: string[], runIds: string[] = []): BoardCommitState => ({
  cards: [{ id: 'group', kind: 'group', blocks: [], position: { x: 0, y: 0 } } as Card],
  connections: [],
  outputs: [{ id: 'output', resultCardId: 'group', chosenVersionId, versions: versionIds.map(versionOf) } as Output],
  runs: runIds.map((id) => ({ id, kind: 'group', status: 'done', startedAt: AT }) as unknown as RunRecord),
  highlights: [],
  highlightTags: [],
  compactionSummaries: [],
})

const chosenAfter = (live: BoardCommitState, replayed: BoardCommitState) => (
  withSavableOutputs(live, replayed).board.outputs[0]!.chosenVersionId
)

it('keeps the Version chosen now when a step chooses one that is gone and brings none back', () => {
  expect(chosenAfter(boardOf('one', ['one', 'two']), boardOf('gone', ['one', 'two']))).toBe('one')
})

it('chooses the Version that a step brings back when the one it chose is gone', () => {
  expect(chosenAfter(boardOf('one', ['one']), boardOf('gone', ['two', 'one']))).toBe('two')
})

it('leaves the record of a run that was taken back away', () => {
  const live = boardOf('one', ['one'])
  markRunTakenBack('run-half')
  try {
    const { board } = withSavableOutputs(live, boardOf('one', ['one'], ['run-one', 'run-half']))
    expect(board.runs.map(({ id }) => id)).toEqual(['run-one'])
  } finally {
    keepRun('run-half')
  }
})
