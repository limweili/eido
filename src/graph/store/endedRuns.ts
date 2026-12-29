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

function endOfCutOffRun(run: RunRecord, board: SavedBoard): RunRecord {
  return { ...run, status: 'failed', finishedAt: board.updatedAt, errorMessage: 'errEidoClosed' }
}

export function withRunsLeftRunningEnded(board: SavedBoard): SavedBoard {
  const stuck = runsLeftRunning.size
    ? board.runs.filter(({ id, status }) => status === 'running' && runsLeftRunning.has(id))
    : []
  if (!stuck.length) return board
  const versions = new Map(board.outputs.flatMap((output) => output.versions.map((version) => [version.id, version])))
  const ended = new Map<string, RunRecord>()
  const emptyAnswers = new Set<string>()
  for (const run of stuck) {
    const recorded = recordedEnd(run, board.intentLog ?? [])
    const answer = run.producedVersionId === undefined ? undefined : versions.get(run.producedVersionId)
    const hasText = Boolean(answer?.text.trim())
    const end = recorded && (recorded.status !== 'done' || hasText) ? recorded : endOfCutOffRun(run, board)
    ended.set(run.id, end)
    if (end !== recorded && answer && !hasText && run.kind !== 'conversation') emptyAnswers.add(answer.id)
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
    const versionsLeft = output.versions.filter(({ id }) => !emptyAnswers.has(id)).map(withMark)
    const { chosenVersionId, ...marked } = { ...output, versions: versionsLeft }
    if (chosenVersionId === undefined) return marked
    const chosen = versionsLeft.find(({ id }) => id === chosenVersionId)
    const staysChosen = chosen && (!cutShort.has(chosen.id) || !isCutOffVersion(chosen) || chosen.accepted)
    const nextChosenId = staysChosen ? chosenVersionId : versionToGoBackTo(marked, undefined)?.id
    return nextChosenId === undefined ? marked : { ...marked, chosenVersionId: nextChosenId }
  }
  return {
    ...board,
    runs: board.runs.map((run) => ended.get(run.id) ?? run),
    outputs: cutShort.size
      ? board.outputs.map(withEnds)
      : board.outputs,
  }
}
