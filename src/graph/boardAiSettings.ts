import { AI_PROVIDERS } from '../brain/aiProviderTypes'
import type { AiProvider, ProviderModelSettingsMap } from '../brain/aiProviderTypes'
import { DEFAULT_MODEL, DEFAULT_MODEL_SLUGS } from '../brain/models'
import {
  defineChoiceSetting,
  defineSetting,
  foreignEnvelopeKeys,
  isSettingsEnvelope,
  mergeForeignEnvelopeKeys,
  resolveEnvelope,
} from '../persistence/settingsEnvelope'
import type { SettingContract, SettingsEnvelope } from '../persistence/settingsEnvelope'
import {
  COMPACTION_MODES,
  DEFAULT_CHAIN_CONFIRM_THRESHOLD,
  DEFAULT_COMPACTION_MODE,
  REASONING_EFFORTS,
} from './types'
import type { BoardAiSettings, CompactionMode, ReasoningEffort } from './types'

const RETIRED_PERSISTED_PROVIDER_IDS = ['gemini'] as const
const PERSISTED_PROVIDER_IDS: readonly string[] = [
  ...AI_PROVIDERS,
  ...RETIRED_PERSISTED_PROVIDER_IDS,
]

export const DEFAULT_BOARD_AI_MODEL = DEFAULT_MODEL
export const DEFAULT_BOARD_AI_MODELS: readonly string[] = DEFAULT_MODEL_SLUGS
export const DEFAULT_BOARD_AI_PROVIDER: AiProvider = 'openrouter'
export const DEFAULT_BOARD_AI_REASONING_EFFORT: ReasoningEffort = 'medium'

export const BOARD_AI_MODEL_SETTING = defineSetting<string>({
  key: 'model',
  fallback: DEFAULT_BOARD_AI_MODEL,
  required: true,
  accepts: (value) => typeof value === 'string' && value.trim().length > 0,
})

export const BOARD_AI_MODELS_SETTING = defineSetting<string[]>({
  key: 'models',
  fallback: [...DEFAULT_BOARD_AI_MODELS],
  required: true,
  accepts: (value) => Array.isArray(value) && value.every((entry) => typeof entry === 'string'),
})

export const BOARD_AI_REASONING_EFFORT_SETTING = defineChoiceSetting<ReasoningEffort>({
  key: 'reasoningEffort',
  fallback: DEFAULT_BOARD_AI_REASONING_EFFORT,
  required: true,
  choices: REASONING_EFFORTS,
})

export const BOARD_AI_PROVIDER_SETTING = defineSetting<AiProvider>({
  key: 'provider',
  fallback: DEFAULT_BOARD_AI_PROVIDER,
  accepts: (value) => typeof value === 'string' && PERSISTED_PROVIDER_IDS.includes(value),
})

export const BOARD_AI_PROVIDER_MODELS_SETTING = defineSetting<ProviderModelSettingsMap | undefined>({
  key: 'providerModels',
  fallback: undefined,
  accepts: (value) => isSettingsEnvelope(value),
})

export const BOARD_AI_SYSTEM_PROMPT_SETTING = defineSetting<string>({
  key: 'systemPrompt',
  fallback: '',
  accepts: (value) => typeof value === 'string',
})

export const BOARD_AI_CHAIN_CONFIRM_THRESHOLD_SETTING = defineSetting<number>({
  key: 'chainConfirmThreshold',
  fallback: DEFAULT_CHAIN_CONFIRM_THRESHOLD,
  accepts: (value) => Number.isSafeInteger(value) && Number(value) >= 0 && !Object.is(value, -0),
})

export const BOARD_AI_COMPACTION_MODE_SETTING = defineChoiceSetting<CompactionMode>({
  key: 'compactionMode',
  fallback: DEFAULT_COMPACTION_MODE,
  choices: COMPACTION_MODES,
})

export const BOARD_AI_SETTING_CONTRACTS: readonly SettingContract<unknown>[] = [
  BOARD_AI_MODEL_SETTING,
  BOARD_AI_MODELS_SETTING,
  BOARD_AI_REASONING_EFFORT_SETTING,
  BOARD_AI_PROVIDER_SETTING,
  BOARD_AI_PROVIDER_MODELS_SETTING,
  BOARD_AI_SYSTEM_PROMPT_SETTING,
  BOARD_AI_CHAIN_CONFIRM_THRESHOLD_SETTING,
  BOARD_AI_COMPACTION_MODE_SETTING,
]

export function boardAiSettingsOf(
  board: { aiSettings?: unknown } | undefined,
): BoardAiSettings | undefined {
  const stored = board?.aiSettings
  if (stored === undefined) return undefined
  return resolveEnvelope(stored, BOARD_AI_SETTING_CONTRACTS) as unknown as BoardAiSettings
}

export function foreignBoardAiSettings(stored: unknown): SettingsEnvelope {
  const foreign = foreignEnvelopeKeys(stored, BOARD_AI_SETTING_CONTRACTS)
  const providerModels = foreignProviderModelEntries(stored)
  if (providerModels !== undefined) {
    foreign[BOARD_AI_PROVIDER_MODELS_SETTING.key] = providerModels
  }
  return foreign
}

export function mergeForeignBoardAiSettings(
  own: BoardAiSettings,
  foreign: SettingsEnvelope,
): BoardAiSettings {
  const merged = mergeForeignEnvelopeKeys(
    own as unknown as SettingsEnvelope,
    foreign,
    BOARD_AI_SETTING_CONTRACTS,
  )
  const foreignProviderModels = foreign[BOARD_AI_PROVIDER_MODELS_SETTING.key]
  if (isSettingsEnvelope(foreignProviderModels) && own.providerModels !== undefined) {
    merged[BOARD_AI_PROVIDER_MODELS_SETTING.key] = {
      ...foreignProviderModels,
      ...own.providerModels,
    }
  }
  return merged as unknown as BoardAiSettings
}

function foreignProviderModelEntries(stored: unknown): SettingsEnvelope | undefined {
  const map = isSettingsEnvelope(stored)
    ? stored[BOARD_AI_PROVIDER_MODELS_SETTING.key]
    : undefined
  if (!isSettingsEnvelope(map)) return undefined
  const owned: readonly string[] = AI_PROVIDERS
  const foreign: SettingsEnvelope = {}
  for (const key of Object.keys(map)) {
    if (!owned.includes(key)) foreign[key] = map[key]
  }
  return Object.keys(foreign).length > 0 ? foreign : undefined
}
