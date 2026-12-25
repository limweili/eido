import { contextLabel } from '../../brain/compiler'
import { words } from '../../shared/words'
import { boardSnapshotNow } from '../graphSelectors'

export function provisionalReasonLabel(reason?: 'canceled' | 'failed'): string {
  return reason === 'failed' ? words.provisionalFailed : words.provisionalCanceled
}

export function makeBudgetLabel(): (cardId: string) => string {
  return (cardId: string) => {
    const board = boardSnapshotNow()
    const source = board.cards.find((c) => c.id === cardId)
    return source ? contextLabel(board, source) : cardId
  }
}
