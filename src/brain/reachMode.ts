import type { Card } from '../graph/types'
import { defineChoiceSetting, readSetting } from '../persistence/settingsEnvelope'

export const REACH_MODES = ['web', 'research'] as const
export type ReachMode = (typeof REACH_MODES)[number]

export const DEFAULT_REACH_MODE: ReachMode = 'web'

export const REACH_MODE_META_KEY = 'reachMode'

export const REACH_MODE_SETTING = defineChoiceSetting<ReachMode>({
  key: REACH_MODE_META_KEY,
  fallback: DEFAULT_REACH_MODE,
  choices: REACH_MODES,
})

export function reachModeOf(card: Pick<Card, 'meta'> | undefined): ReachMode {
  return readSetting(card, REACH_MODE_SETTING)
}
