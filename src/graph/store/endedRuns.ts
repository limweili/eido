import { isCutOffVersion, versionToGoBackTo } from '../graphHelpers'
import type { IntentLogEvent, Output, OutputVersion, RunRecord, SavedBoard } from '../types'
import { versionOfEndedRun } from './runEndings'

const END_STATUS = { 'run.completed': 'done', 'run.failed': 'failed', 'run.canceled': 'canceled' } as const

const runsLeftRunning = new Set<string>()
let started = false

export function rememberRunsLeftRunning(boards: Iterable<SavedBoard>): void {
  if (started) return
  started = true
  for (const board of boards) {
    for (const { id, status } of board.runs) {
      if (status === 'running') runsLeftRunning.add(id)
    }
  }
}

export function forgetRunsLeftRunning(): void {
  runsLeftRunning.clear()
  started = false
}

function recordedEnd(run: RunRecord, log: readonly IntentLogEvent[]): RunRecord | null {
  for (let index = log.length - 1; index >= 0; index -= 1) {
    const event = log[index]!
    if (!('runId' in event) || event.runId !== run.id) continue
    if (event.type === 'run.started' || event.type === 'run.continued') return null
    if (event.type !== 'run.completed' && event.type !== 'run.failed' && event.type !== 'run.canceled') continue
    const { finishedAt, errorMessage } = event.data.run
    return {
      ...run,
      status: END_STATUS[event.type],
      finishedAt: finishedAt ?? event.at,
      ...(errorMessage === undefined ? {} : { errorMessage }),
    }
  }
  return null
}

export function withRecordedRunEnds(board: SavedBoard): SavedBoard {
  const stuck = runsLeftRunning.size
    ? board.runs.filter(({ id, status }) => status === 'running' && runsLeftRunning.has(id))
    : []
  if (!stuck.length) return board
  const versions = new Map(board.outputs.flatMap((output) => output.versions.map((version) => [version.id, version])))
  const ended = new Map<string, RunRecord>()
  for (const run of stuck) {
    const end = recordedEnd(run, board.intentLog ?? [])
    const answer = run.producedVersionId === undefined ? undefined : versions.get(run.producedVersionId)
    if (end && (end.status !== 'done' || answer?.text.trim())) ended.set(run.id, end)
  }
  const cutShort = new Map([...ended.values()]
    .filter(({ status }) => status !== 'done')
    .map((run) => [run.producedVersionId, run]))
  const withMark = (version: OutputVersion) => {
    const run = cutShort.get(version.id)
    if (!run) return version
    const marked = versionOfEndedRun(version, run)
    return run.kind === 'conversation' && run.status === 'failed' && run.errorMessage !== undefined
      ? { ...marked, provisionalMessage: run.errorMessage }
      : marked
  }
  const withEnds = (output: Output): Output => {
    if (!output.versions.some(({ id }) => cutShort.has(id))) return output
    const marked = { ...output, versions: output.versions.map(withMark) }
    const chosen = marked.versions.find(({ id }) => id === output.chosenVersionId && cutShort.has(id))
    return isCutOffVersion(chosen) && !chosen?.accepted
      ? { ...marked, chosenVersionId: versionToGoBackTo(marked, undefined)?.id }
      : marked
  }
  return {
    ...board,
    runs: board.runs.map((run) => ended.get(run.id) ?? run),
    outputs: cutShort.size
      ? board.outputs.map(withEnds)
      : board.outputs,
  }
}
