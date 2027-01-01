import type { AiProvider } from '../brain/aiProviderTypes'
import { nearestReasoningEffort, reasoningEffortsFor, type ReasoningEffort } from '../graph/types'
import { words } from '../shared/words'
import type { SegmentedOption } from './primitives'

const REASONING_LABELS: Readonly<Record<ReasoningEffort, string>> = {
  none: words.reasoningNone,
  minimal: words.reasoningMinimal,
  low: words.reasoningLow,
  medium: words.reasoningMedium,
  high: words.reasoningHigh,
  veryHigh: words.reasoningVeryHigh,
  xhigh: words.reasoningXHigh,
}

export function selectedReasoningOption(
  provider: AiProvider,
  effort: ReasoningEffort,
  model?: string,
): ReasoningEffort {
  const nearest = nearestReasoningEffort(provider, effort, model)
  return reasoningEffortsFor(provider, model).includes(nearest) ? nearest : 'xhigh'
}

export function reasoningOptionsFor(
  provider: AiProvider,
  model?: string,
  compact = false,
): SegmentedOption<ReasoningEffort>[] {
  return reasoningEffortsFor(provider, model).map((value) => {
    let label =
      provider === 'antigravity' && value === 'xhigh'
        ? words.reasoningDeep
        : provider === 'codex' && value === 'xhigh'
          ? words.reasoningVeryHigh
          : REASONING_LABELS[value]
    if (compact && value === 'medium') label = 'Med'
    return { value, label }
  })
}
