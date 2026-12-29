import { RESEARCH_JOB_SETTING } from '../brain/researchJobMeta'
import { withoutBoardDeviceState } from '../persistence/cardDeviceState'
import { clearSetting, hasSetting, withCardEnvelope } from '../persistence/settingsEnvelope'
import { recordedRunEnd } from './recordedRunEnd'
import type { Card, Output, RunRecord, SavedBoard } from './types'

export function sanitizeDuplicateExecutionState(
  board: SavedBoard,
  settledAt: string = new Date().toISOString(),
): SavedBoard {
  board = withoutBoardDeviceState(board)
  let cardsChanged = false
  const cards: Card[] = board.cards.map((card) => {
    if (!hasSetting(card, RESEARCH_JOB_SETTING)) return card
    cardsChanged = true
    return withCardEnvelope(card, clearSetting(card, RESEARCH_JOB_SETTING))
  })

  return withRunningRunsEnded(cardsChanged ? { ...board, cards } : board, settledAt)
}

export function withRunningRunsEnded(board: SavedBoard, settledAt: string): SavedBoard {
  const answered = new Set(board.outputs.flatMap(({ versions }) => (
    versions.filter(({ text }) => text.trim()).map(({ id }) => id)
  )))
  const settledVersionKinds = new Map<string, RunRecord['kind']>()
  const failed = new Set<string>()
  let runsChanged = false
  const runs: RunRecord[] = board.runs.map((run) => {
    if (run.status !== 'running') return run
    runsChanged = true
    const recorded = recordedRunEnd(run, board.intentLog, answered.has(run.producedVersionId ?? ''))
    if (recorded?.status === 'done') return recorded
    if (run.producedVersionId) {
      settledVersionKinds.set(run.producedVersionId, run.kind)
    }
    if (recorded?.status === 'failed' && run.producedVersionId) failed.add(run.producedVersionId)
    if (recorded) return recorded
    return {
      ...run,
      status: 'canceled',
      finishedAt: settledAt,
    }
  })

  if (!runsChanged) return board

  let outputsChanged = false
  const outputs: Output[] = settledVersionKinds.size === 0
    ? board.outputs
    : board.outputs.map((output) => {
        let versionChanged = false
        const versions = output.versions.map((version) => {
          if (!settledVersionKinds.has(version.id)) return version
          versionChanged = true
          const kind = settledVersionKinds.get(version.id)
          return {
            ...version,
            provisional: true,
            provisionalReason: failed.has(version.id) ? 'failed' as const : 'canceled' as const,
            ...(kind === 'conversation' && version.transcript
              ? { transcript: version.transcript.map((m) => ({ ...m, streaming: false })) }
              : {}),
          }
        })
        if (!versionChanged) return output
        outputsChanged = true
        return { ...output, versions }
      })

  return {
    ...board,
    runs,
    ...(outputsChanged ? { outputs } : {}),
  }
}
