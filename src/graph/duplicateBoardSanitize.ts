import { RESEARCH_JOB_SETTING } from '../brain/researchJobMeta'
import { withoutBoardDeviceState } from '../persistence/cardDeviceState'
import { clearSetting, hasSetting, withCardEnvelope } from '../persistence/settingsEnvelope'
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

  const settledVersionKinds = new Map<string, RunRecord['kind']>()
  let runsChanged = false
  const runs: RunRecord[] = board.runs.map((run) => {
    if (run.status !== 'running') return run
    runsChanged = true
    if (run.producedVersionId) {
      settledVersionKinds.set(run.producedVersionId, run.kind)
    }
    return {
      ...run,
      status: 'canceled',
      finishedAt: settledAt,
    }
  })

  if (!cardsChanged && !runsChanged) return board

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
            provisionalReason: 'canceled' as const,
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
    ...(cardsChanged ? { cards } : {}),
    ...(runsChanged ? { runs } : {}),
    ...(outputsChanged ? { outputs } : {}),
  }
}
