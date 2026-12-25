import type { Card } from '../graph/types'
import { defineChoiceSetting, readSetting } from '../persistence/settingsEnvelope'
import type { ResearchReasoningDepth } from './linkup'

export const RESEARCH_DEPTH_META_KEY = 'researchDepth'

export const RESEARCH_DEPTHS = ['S', 'M', 'L', 'XL'] as const satisfies
  readonly ResearchReasoningDepth[]

export const DEFAULT_RESEARCH_DEPTH: ResearchReasoningDepth = 'S'

export const RESEARCH_DEPTH_SETTING = defineChoiceSetting<ResearchReasoningDepth>({
  key: RESEARCH_DEPTH_META_KEY,
  fallback: DEFAULT_RESEARCH_DEPTH,
  choices: RESEARCH_DEPTHS,
})

export const RESEARCH_DEPTH_PRICE_CENTS: Readonly<Record<ResearchReasoningDepth, number>> = {
  S: 25,
  M: 50,
  L: 150,
  XL: 250,
}

export const RESEARCH_DEPTH_PRICES: Readonly<Record<ResearchReasoningDepth, string>> = {
  S: '$0.25',
  M: '$0.50',
  L: '$1.50',
  XL: '$2.50',
}

export function researchDepthPrice(depth: ResearchReasoningDepth): string {
  return RESEARCH_DEPTH_PRICES[depth]
}

export function formatResearchTotalUsd(depths: readonly ResearchReasoningDepth[]): string {
  let totalCents = 0
  for (const depth of depths) {
    totalCents += RESEARCH_DEPTH_PRICE_CENTS[depth]
  }
  return `$${(totalCents / 100).toFixed(2)}`
}

export function researchDepthOf(card: Pick<Card, 'meta'> | undefined): ResearchReasoningDepth {
  return readSetting(card, RESEARCH_DEPTH_SETTING)
}
