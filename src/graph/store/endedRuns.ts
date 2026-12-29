import { isCutOffVersion, versionToGoBackTo } from '../graphHelpers'
import { recordedRunEnd } from '../recordedRunEnd'
import type { Output, OutputVersion, RunRecord, SavedBoard } from '../types'
import { versionOfEndedRun } from './runEndings'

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
  const stuck = runsLeftRunning.size
    ? board.runs.filter(({ id, status }) => status === 'running' && runsLeftRunning.has(id))
    : []
  if (!stuck.length) return board
  const versions = new Map(board.outputs.flatMap((output) => output.versions.map((version) => [version.id, version])))
  const ended = new Map<string, RunRecord>()
  const emptyAnswers = new Set<string>()
  for (const run of stuck) {
    const answer = run.producedVersionId === undefined ? undefined : versions.get(run.producedVersionId)
    const hasText = Boolean(answer?.text.trim())
    const recorded = recordedRunEnd(run, board.intentLog, hasText)
    const end = recorded ?? endOfCutOffRun(run, board)
    ended.set(run.id, end)
    if (!recorded && answer && !hasText && run.kind !== 'conversation') emptyAnswers.add(answer.id)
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
