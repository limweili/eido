import type { RunRecord, SavedBoard } from '../types'

const runsCutByRestore = new Set<string>()

export function cutRunsAtRestore(boards: Iterable<SavedBoard>): void {
  runsCutByRestore.clear()
  for (const board of boards) {
    for (const run of board.runs) {
      if (run.status === 'running') runsCutByRestore.add(run.id)
    }
  }
}

export function forgetRestoredRunCut(runId?: string): void {
  if (runId === undefined) runsCutByRestore.clear()
  else runsCutByRestore.delete(runId)
}

export function isRunCutByRestore(runId: string | undefined): boolean {
  return runId !== undefined && runsCutByRestore.has(runId)
}

export function isRunWritable(run: RunRecord): boolean {
  return run.status === 'running' && !runsCutByRestore.has(run.id)
}
