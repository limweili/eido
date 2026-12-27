import type { RunRecord, SavedBoard } from '../types'

const runsCutByRestore = new Set<string>()
let stopConversations = () => {}

export function registerConversationStopper(stopper: () => void): void {
  stopConversations = stopper
}

export function cutRunsAtRestore(boards: Iterable<SavedBoard>): void {
  for (const board of boards) {
    for (const run of board.runs) {
      if (run.status === 'running') runsCutByRestore.add(run.id)
    }
  }
  stopConversations()
}

export function forgetRestoredRunCut(runId?: string): void {
  if (runId === undefined) runsCutByRestore.clear()
  else runsCutByRestore.delete(runId)
}

export function isRunCutByRestore(runId: string): boolean {
  return runsCutByRestore.has(runId)
}

export function isRunWritable(run: RunRecord): boolean {
  return run.status === 'running' && !runsCutByRestore.has(run.id)
}
