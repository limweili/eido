import { withRunsEnded } from '../endRuns'
import type { RunRecord, SavedBoard } from '../types'

type LeftBy = 'closing' | 'restore'

const runsLeftRunning = new Map<string, LeftBy>()
let started = false

function remember(boards: Iterable<SavedBoard>, leftBy: LeftBy): void {
  for (const board of boards) {
    for (const { id, status } of board.runs) {
      if (status === 'running') runsLeftRunning.set(id, leftBy)
    }
  }
}

export function rememberRunsLeftRunning(boards: Iterable<SavedBoard>): void {
  if (started) return
  started = true
  remember(boards, 'closing')
}

export function rememberRunsOfRestoredBoards(boards: Iterable<SavedBoard>): void {
  remember(boards, 'restore')
}

export function forgetRunLeftRunning(runId: string): void {
  runsLeftRunning.delete(runId)
}

export function forgetRunsLeftRunning(): void {
  runsLeftRunning.clear()
  started = false
}

function endOfCutOffRun(run: RunRecord, board: SavedBoard): RunRecord {
  const end = { ...run, finishedAt: board.updatedAt }
  return runsLeftRunning.get(run.id) === 'restore'
    ? { ...end, status: 'canceled' }
    : { ...end, status: 'failed', errorMessage: 'errEidoClosed' }
}

export function withRunsLeftRunningEnded(board: SavedBoard): SavedBoard {
  if (!runsLeftRunning.size) return board
  const left = board.runs.filter(({ id, status }) => status === 'running' && runsLeftRunning.has(id))
  return withRunsEnded(board, left, (run) => endOfCutOffRun(run, board))
}
