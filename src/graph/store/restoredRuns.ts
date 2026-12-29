import type { RunRecord, SavedBoard } from '../types'

const runsCutByRestore = new Set<string>()
let stopConversations: (versionIds?: readonly string[]) => void = () => {}

export function registerConversationStopper(stopper: (versionIds?: readonly string[]) => void): void {
  stopConversations = stopper
}

export function stopConversationsWriting(versionIds: readonly string[]): void {
  stopConversations(versionIds)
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
