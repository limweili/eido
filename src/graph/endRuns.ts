import { isCutOffVersion } from './graphHelpers'
import { recordedRunEnd } from './recordedRunEnd'
import type { Output, OutputVersion, RunRecord, SavedBoard } from './types'

export function versionOfEndedRun(version: OutputVersion, run: RunRecord): OutputVersion {
  return {
    ...version,
    provisional: true,
    provisionalReason: run.status === 'failed' ? 'failed' : 'canceled',
    ...(version.transcript
      ? { transcript: version.transcript.map((message) => ({ ...message, streaming: false })) }
      : {}),
  }
}

export function withRunsEnded(
  board: SavedBoard,
  runs: readonly RunRecord[],
  endWithoutRecord: (run: RunRecord) => RunRecord,
): SavedBoard {
  if (!runs.length) return board
  const versions = new Map(board.outputs.flatMap((output) => output.versions.map((version) => [version.id, version])))
  const ended = new Map<string, RunRecord>()
  const emptyAnswers = new Set<string>()
  const brokenOff = new Set<string>()
  for (const run of runs) {
    const answer = run.producedVersionId === undefined ? undefined : versions.get(run.producedVersionId)
    const hasText = Boolean(answer?.text.trim())
    const recorded = recordedRunEnd(run, board.intentLog, hasText)
    ended.set(run.id, recorded ?? endWithoutRecord(run))
    const isUsed = hasText || answer?.accepted || answer?.followUpThread?.messages.length
    if (!answer || run.kind === 'conversation') continue
    if (!recorded && !isUsed) emptyAnswers.add(answer.id)
    if (!answer.accepted && (!recorded || recorded.status === 'failed')) brokenOff.add(answer.id)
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
    const staysChosen = versionsLeft.some(({ id }) => id === chosenVersionId && !brokenOff.has(id))
    if (staysChosen) return { ...marked, chosenVersionId }
    const whole = versionsLeft.filter((version) => !brokenOff.has(version.id) && !isCutOffVersion(version))
    const kept = versionsLeft.filter(({ accepted }) => accepted)
    const nextChosenId = (whole[whole.length - 1] ?? kept[kept.length - 1] ?? versionsLeft[versionsLeft.length - 1])?.id
    return nextChosenId === undefined ? marked : { ...marked, chosenVersionId: nextChosenId }
  }
  return {
    ...board,
    runs: board.runs.map((run) => ended.get(run.id) ?? run),
    outputs: cutShort.size ? board.outputs.map(withEnds) : board.outputs,
  }
}
