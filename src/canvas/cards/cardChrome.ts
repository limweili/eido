import { contextLabel } from '../../brain/compiler'
import type { OutputVersion } from '../../graph/types'
import { partialVersionKept, words } from '../../shared/words'
import { boardSnapshotNow } from '../graphSelectors'

export function provisionalReasonLabel(reason?: 'canceled' | 'failed'): string {
  return reason === 'failed' ? words.provisionalFailed : words.provisionalCanceled
}

const RUN_FAILURE_KEYS = [
  'errTooLong',
  'errCouldNotReach',
  'errNoConnection',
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

type RunFailureKey = (typeof RUN_FAILURE_KEYS)[number]

function isKnownFailure(key?: string): key is RunFailureKey {
  return RUN_FAILURE_KEYS.some((known) => known === key)
}

function runFailureText(key?: string): string {
  return isKnownFailure(key) ? words[key] : words.resultFailureNextStep
}

export function shownFailureText(
  key: string | undefined,
  shown: 'earlier' | 'nothing',
  kept?: OutputVersion,
): string {
  const reason = runFailureText(key)
  if (shown === 'nothing' || !isKnownFailure(key)) return reason
  return [words.earlierVersionShown, kept && partialVersionKept(kept.number), reason].filter(Boolean).join(' ')
}

export function incompleteFailureText(
  key: string | undefined,
  { withheld = false, newestFailure }: Readonly<{ withheld?: boolean; newestFailure?: { key?: string } }> = {},
): string {
  return [
    words.incompleteText,
    withheld && words.incompleteTextWithheld,
    newestFailure && words.newestRunFailedToo,
    runFailureText(newestFailure ? newestFailure.key : key),
  ].filter(Boolean).join(' ')
}

export function makeBudgetLabel(): (cardId: string) => string {
  return (cardId: string) => {
    const board = boardSnapshotNow()
    const source = board.cards.find((c) => c.id === cardId)
    return source ? contextLabel(board, source) : cardId
  }
}
