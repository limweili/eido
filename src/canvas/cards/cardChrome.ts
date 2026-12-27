import { contextLabel } from '../../brain/compiler'
import { words } from '../../shared/words'
import { boardSnapshotNow } from '../graphSelectors'

export function provisionalReasonLabel(reason?: 'canceled' | 'failed'): string {
  return reason === 'failed' ? words.provisionalFailed : words.provisionalCanceled
}

const RUN_FAILURE_KEYS = [
  'errTooLong',
  'errCouldNotReach',
  'errNoKey',
  'errKeyRefused',
  'errRequestBlocked',
  'errOutOfCredit',
  'errRateLimited',
  'errProviderTrouble',
  'errAnswerCutOff',
  'errConnectionLost',
  'errAnswerSilent',
  'errHarnessPaused',
  'errHarnessFailed',
  'errHarnessUnavailable',
  'errResearchNotStarted',
  'errResearchInterrupted',
  'errResearchUncertain',
  'errResearchFailed',
  'errResearchNoLinkupKey',
  'webSearchErrorBadKey',
  'webSearchErrorOutOfCredit',
  'webSearchErrorNoKey',
] as const

export function runFailureText(key?: string): string {
  const known = RUN_FAILURE_KEYS.find((candidate) => candidate === key)
  return known ? words[known] : words.resultFailureNextStep
}

export function makeBudgetLabel(): (cardId: string) => string {
  return (cardId: string) => {
    const board = boardSnapshotNow()
    const source = board.cards.find((c) => c.id === cardId)
    return source ? contextLabel(board, source) : cardId
  }
}
