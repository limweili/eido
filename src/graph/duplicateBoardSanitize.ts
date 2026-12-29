import { RESEARCH_JOB_SETTING } from '../brain/researchJobMeta'
import { withoutBoardDeviceState } from '../persistence/cardDeviceState'
import { clearSetting, hasSetting, withCardEnvelope } from '../persistence/settingsEnvelope'
import { withRunsEnded } from './endRuns'
import type { Card, SavedBoard } from './types'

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
  return withRunsEnded(
    board,
    board.runs.filter(({ status }) => status === 'running'),
    (run) => ({ ...run, status: 'canceled', finishedAt: settledAt }),
  )
}
