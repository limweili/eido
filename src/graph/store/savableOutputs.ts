import { keepUnchangedCollections, type BoardCommitState, type RemovedOutput } from '../commitFunnel'
import { versionToGoBackTo } from '../graphHelpers'
import type { Output, OutputVersion, RunRecord } from '../types'

const runsTakenBack = new Map<string, string | undefined>()

export function markRunTakenBack(runId: string, versionChosenBefore?: string): void {
  runsTakenBack.set(runId, versionChosenBefore)
}

export function keepRun(runId: string): void {
  runsTakenBack.delete(runId)
}

const isRunTakenBack = (runId: string) => runsTakenBack.has(runId)

function runsStillAsked(runs: RunRecord[]): RunRecord[] {
  return runs.some(({ id }) => isRunTakenBack(id)) ? runs.filter(({ id }) => !isRunTakenBack(id)) : runs
}

function outputsStillAsked(outputs: Output[]): Output[] {
  const isLeft = ({ fromRunId }: OutputVersion) => !isRunTakenBack(fromRunId)
  if (outputs.every(({ versions }) => versions.every(isLeft))) return outputs
  return outputs.flatMap((output) => {
    const versions = output.versions.filter(isLeft)
    if (versions.length === output.versions.length) return output
    if (!versions.length) return []
    const dropped = output.versions.find((version) => version.id === output.chosenVersionId && !isLeft(version))
    const left = { ...output, versions }
    return dropped ? { ...left, chosenVersionId: versionToGoBackTo(left, runsTakenBack.get(dropped.fromRunId))?.id } : left
  })
}

export function withoutRunsTakenBack(board: BoardCommitState): BoardCommitState {
  const outputs = outputsStillAsked(board.outputs)
  const runs = runsStillAsked(board.runs)
  return outputs === board.outputs && runs === board.runs ? board : { ...board, outputs, runs }
}

const hasVersion = (output: Output, versionId: string | undefined) => output.versions.some(({ id }) => id === versionId)

export const choosesItsVersion = (output: Output) => (
  output.chosenVersionId === undefined || hasVersion(output, output.chosenVersionId)
)

function withVersionThatExists(output: Output, live: Output | undefined): Output {
  if (choosesItsVersion(output)) return output
  const { chosenVersionId: _missing, ...rest } = output
  const returned = live ? output.versions.filter(({ id, provisional }) => !provisional && !hasVersion(live, id)) : []
  const chosenVersionId = returned[returned.length - 1]?.id ?? (live && hasVersion(output, live.chosenVersionId)
    ? live.chosenVersionId
    : output.versions[output.versions.length - 1]?.id)
  if (chosenVersionId === undefined) return rest
  return live?.versions === output.versions && live.chosenVersionId === chosenVersionId
    ? live
    : { ...rest, chosenVersionId }
}

function withReturned(board: BoardCommitState, cardIds: ReadonlySet<string>, returning: readonly RemovedOutput[]): Output[] {
  const outputs = [...board.outputs]
  for (const { index, output } of returning) {
    const isTaken = outputs.some(({ id, resultCardId }) => id === output.id || resultCardId === output.resultCardId)
    if (cardIds.has(output.resultCardId) && !isTaken) outputs.splice(index, 0, output)
  }
  return outputs
}

export function withSavableOutputs(
  base: BoardCommitState,
  replayed: BoardCommitState,
  returning: readonly RemovedOutput[] = [],
): { board: BoardCommitState; removed: RemovedOutput[] } {
  const cardIds = new Set(replayed.cards.map(({ id }) => id))
  const outputs = outputsStillAsked(returning.length ? withReturned(replayed, cardIds, returning) : replayed.outputs)
  const orphans = outputs.flatMap((output, index) => cardIds.has(output.resultCardId) ? [] : [{ index, output }])
  const runs = runsStillAsked(replayed.runs)
  if (outputs === replayed.outputs && runs === replayed.runs && !orphans.length && outputs.every(choosesItsVersion)) {
    return { board: replayed, removed: [] }
  }
  const orphanVersionIds = new Set(orphans.flatMap(({ output }) => output.versions.map(({ id }) => id)))
  const unfinished = new Set(runs.flatMap(({ status, producedVersionId }) => (
    status === 'running' && producedVersionId !== undefined && orphanVersionIds.has(producedVersionId) ? [producedVersionId] : []
  )))
  const live = new Map(base.outputs.map((output) => [output.id, output]))
  return {
    board: keepUnchangedCollections(base, {
      ...replayed,
      outputs: outputs
        .filter(({ resultCardId }) => cardIds.has(resultCardId))
        .map((output) => withVersionThatExists(output, live.get(output.id))),
      runs: unfinished.size
        ? runs.filter(({ producedVersionId }) => producedVersionId === undefined || !unfinished.has(producedVersionId))
        : runs,
    }),
    removed: orphans.flatMap(({ index, output }) => {
      const versions = output.versions.filter(({ id }) => !unfinished.has(id))
      return versions.length ? [{ index, output: withVersionThatExists({ ...output, versions }, undefined) }] : []
    }),
  }
}
