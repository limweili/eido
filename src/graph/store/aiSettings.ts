import { DEFAULT_MODEL, DEFAULT_MODEL_SLUGS } from '../../brain/models'
import {
  AI_PROVIDERS,
  DEFAULT_LOCAL_HARNESS_SETTINGS,
  defaultModelsForProvider,
  isAiProvider,
  replacementForRetiredProvider,
  type AiProvider,
  type LocalHarnessId,
  type LocalHarnessSettingsMap,
  type ProviderModelSettings,
  type ProviderModelSettingsMap,
} from '../../brain/aiProviderTypes'
import { CARD_AI_PROVIDER_SETTING } from '../../brain/cardAiSettings'
import {
  hasSetting,
  withCardEnvelope,
  writeSetting,
  type SettingsEnvelope,
} from '../../persistence/settingsEnvelope'
import { mergeForeignBoardAiSettings } from '../boardAiSettings'
import { isProfileReviewExecution, PROFILE_REVIEW_MODEL } from '../../shared/profileReviewPolicy'
import {
  REASONING_EFFORTS,
  nearestReasoningEffort,
  COMPACTION_MODES,
  DEFAULT_CHAIN_CONFIRM_THRESHOLD,
  DEFAULT_COMPACTION_MODE,
  type BoardAiSettings,
  type CompactionMode,
  type Card,
  type ReasoningEffort,
} from '../types'
import {
  loadRecommendedModelCatalogState,
  migrateLegacyRecommendedModelCatalog,
  normalizeRecommendedModelCatalog,
} from '../../ui/recommendedModelCatalog'
import type { GuiUserModTemplate } from '../../persistence/profileGuiProjection'
import type { Settings } from './types'

export function pinInheritedAiSelection(card: Card, settings: Settings): Card {
  if ((card.kind !== 'askAi' && card.kind !== 'group') || hasSetting(card, CARD_AI_PROVIDER_SETTING)) return card
  return withCardEnvelope(
    { ...card, model: card.model || settings.model },
    writeSetting(card, CARD_AI_PROVIDER_SETTING, settings.provider ?? 'openrouter'),
  )
}

const SETTINGS_KEY = 'eido-v3-settings'

function normalizeReasoningEffort(value: unknown): ReasoningEffort {
  if (REASONING_EFFORTS.includes(value as ReasoningEffort)) {
    return value as ReasoningEffort
  }
  return 'medium'
}

type NormalizedAiSettings = BoardAiSettings & {
  provider: AiProvider
  providerModels: ProviderModelSettingsMap
  systemPrompt: string
}

type LegacyBoardAiSettings = Partial<BoardAiSettings> & {
  openrouterModelListFormat?: unknown
}

function defaultProviderModelSettings(
  recommendedModelCatalog: readonly string[] = DEFAULT_MODEL_SLUGS,
): ProviderModelSettingsMap {
  return Object.fromEntries(AI_PROVIDERS.map((provider) => {
    const models = provider === 'openrouter' ? [...recommendedModelCatalog] : defaultModelsForProvider(provider)
    return [provider, { model: models[0] ?? DEFAULT_MODEL, models }]
  })) as unknown as ProviderModelSettingsMap
}

function normalizeProviderModelSettings(
  value: unknown,
  fallback: ProviderModelSettings,
): ProviderModelSettings {
  const saved = (value ?? {}) as Partial<ProviderModelSettings>
  const rawModels = Array.isArray(saved.models)
    ? saved.models
        .filter((model): model is string => typeof model === 'string' && Boolean(model.trim()))
        .map((model) => model.trim())
    : []
  const models = Array.from(new Set(rawModels.length > 0 ? rawModels : fallback.models))
  const model = typeof saved.model === 'string' && saved.model.trim()
    ? saved.model.trim()
    : fallback.model
  if (!models.includes(model)) models.unshift(model)
  return { model, models }
}

const SUPERSEDED_HARNESS_MODELS: Readonly<Record<LocalHarnessId, readonly (readonly string[])[]>> = {
  'claude-code': [['sonnet', 'opus', 'haiku']],
  codex: [['default']],
  antigravity: [['auto'], ['auto', 'pro', 'flash'], ['pro', 'flash', 'auto']],
}

export function sameModelList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((model, index) => model === right[index])
}

function refreshedProviderCatalog(
  provider: AiProvider,
  selection: ProviderModelSettings,
): ProviderModelSettings {
  if (provider === 'openrouter') return selection
  const untouched = SUPERSEDED_HARNESS_MODELS[provider].some((list) => sameModelList(list, selection.models))
  if (!untouched) return selection
  const models = defaultModelsForProvider(provider)
  return { model: models.includes(selection.model) ? selection.model : models[0]!, models }
}

export function normalizeProviderModelSettingsMap(
  value: unknown,
  fallback: ProviderModelSettingsMap = defaultProviderModelSettings(),
): ProviderModelSettingsMap {
  const saved = (value ?? {}) as Partial<Record<AiProvider, unknown>>
  return Object.fromEntries(AI_PROVIDERS.map((provider) => [
    provider,
    refreshedProviderCatalog(provider, normalizeProviderModelSettings(saved[provider], fallback[provider])),
  ])) as ProviderModelSettingsMap
}

function defaultAiSettings(
  recommendedModelCatalog: readonly string[] = DEFAULT_MODEL_SLUGS,
): NormalizedAiSettings {
  return applyProfileReviewAiSettings({
    provider: 'openrouter',
    providerModels: defaultProviderModelSettings(recommendedModelCatalog),
    model: DEFAULT_MODEL,
    models: [...recommendedModelCatalog],
    reasoningEffort: 'medium',
    systemPrompt: '',
    chainConfirmThreshold: DEFAULT_CHAIN_CONFIRM_THRESHOLD,
    compactionMode: DEFAULT_COMPACTION_MODE,
  })
}

function applyProfileReviewAiSettings(settings: NormalizedAiSettings): NormalizedAiSettings {
  return isProfileReviewExecution()
    ? {
        ...settings,
        provider: 'openrouter',
        model: PROFILE_REVIEW_MODEL,
        models: [PROFILE_REVIEW_MODEL],
        providerModels: {
          ...settings.providerModels,
          openrouter: {
            model: PROFILE_REVIEW_MODEL,
            models: [PROFILE_REVIEW_MODEL],
          },
        },
      }
    : settings
}

export function normalizeChainConfirmThreshold(value: unknown, fallback: number | undefined): number {
  const candidate = typeof value === 'number' ? value : fallback
  if (typeof candidate !== 'number' || !Number.isFinite(candidate)) return DEFAULT_CHAIN_CONFIRM_THRESHOLD
  return Math.max(0, Math.floor(candidate))
}

export function normalizeCompactionMode(value: unknown, fallback: CompactionMode | undefined): CompactionMode {
  if (COMPACTION_MODES.includes(value as CompactionMode)) return value as CompactionMode
  if (fallback && COMPACTION_MODES.includes(fallback)) return fallback
  return DEFAULT_COMPACTION_MODE
}

export function normalizeAiSettings(
  value: unknown,
  fallback: BoardAiSettings = defaultAiSettings(),
): NormalizedAiSettings {
  const saved = (value ?? {}) as LegacyBoardAiSettings & { thinking?: unknown }
  const retired = replacementForRetiredProvider(saved.provider)
  const provider = isAiProvider(saved.provider) ? saved.provider : retired ?? 'openrouter'
  const fallbackProviderModels = normalizeProviderModelSettingsMap(fallback.providerModels)
  const savedProviderModels = normalizeProviderModelSettingsMap(saved.providerModels, fallbackProviderModels)
  const providerFallback = savedProviderModels[provider]
  const fallbackModels = providerFallback.models.length > 0 ? providerFallback.models : DEFAULT_MODEL_SLUGS
  const rawModels =
    !retired && Array.isArray(saved.models) && saved.models.length > 0
      ? saved.models
          .filter((model): model is string => typeof model === 'string' && Boolean(model.trim()))
          .map((model) => model.trim())
      : fallbackModels
  const savedModels = Array.from(new Set(rawModels.length > 0 ? rawModels : fallbackModels))
  const rawModel = typeof saved.model === 'string' ? saved.model.trim() : ''
  const savedModel = (retired ? '' : rawModel) || providerFallback.model || savedModels[0] || DEFAULT_MODEL
  if (!savedModels.includes(savedModel)) savedModels.unshift(savedModel)
  const active = refreshedProviderCatalog(provider, { model: savedModel, models: savedModels })
  const model = active.model
  const models = [...active.models]

  const providerModels = {
    ...savedProviderModels,
    [provider]: { model, models: [...models] },
  } as ProviderModelSettingsMap
  return applyProfileReviewAiSettings({
    provider,
    providerModels,
    model,
    models,
    reasoningEffort: nearestReasoningEffort(
      provider,
      normalizeReasoningEffort(saved.reasoningEffort ?? saved.thinking ?? fallback.reasoningEffort),
      model,
    ),
    systemPrompt:
      typeof saved.systemPrompt === 'string'
        ? saved.systemPrompt
        : typeof fallback.systemPrompt === 'string'
          ? fallback.systemPrompt
          : '',
    chainConfirmThreshold: normalizeChainConfirmThreshold(saved.chainConfirmThreshold, fallback.chainConfirmThreshold),
    compactionMode: normalizeCompactionMode(saved.compactionMode, fallback.compactionMode),
  })
}

function withRecommendedModelCatalog(
  settings: NormalizedAiSettings,
  catalog: readonly string[],
): NormalizedAiSettings {
  if (isProfileReviewExecution()) return settings
  const models = normalizeRecommendedModelCatalog(catalog)
  const savedOpenRouterModel = settings.providerModels.openrouter.model
  const openRouterModel = settings.provider === 'openrouter'
    ? settings.model
    : savedOpenRouterModel
  const openRouterModels = normalizeRecommendedModelCatalog([...models, openRouterModel])
  const activeModels = settings.provider === 'openrouter' ? openRouterModels : settings.models
  return {
    ...settings,
    models: activeModels,
    providerModels: {
      ...settings.providerModels,
      openrouter: {
        model: openRouterModel,
        models: [...openRouterModels],
      },
    },
  }
}

type DeviceCatalogResolution = Readonly<{
  catalog: string[]
  explicit: boolean
}>

function resolveDeviceCatalogForBoard(
  catalog: readonly string[],
  explicit: boolean,
): DeviceCatalogResolution {
  const normalizedCatalog = normalizeRecommendedModelCatalog(catalog)
  return { catalog: normalizedCatalog, explicit }
}

function resolveBoardAiSettings(
  value: unknown,
  fallback: BoardAiSettings,
  catalog: readonly string[],
  catalogExplicit: boolean,
): Readonly<{
  settings: NormalizedAiSettings
  catalog: string[]
  explicit: boolean
}> {
  const normalized = normalizeAiSettings(value, fallback)
  const migrated = migrateLegacyRecommendedModelCatalog(
    value,
    { models: [...catalog], explicit: catalogExplicit },
  )
  const deviceCatalog = resolveDeviceCatalogForBoard(migrated.models, migrated.explicit)
  const settings = withRecommendedModelCatalog(
    normalized,
    deviceCatalog.catalog,
  )
  return {
    settings,
    catalog: [...deviceCatalog.catalog],
    explicit: deviceCatalog.explicit,
  }
}

export function stripDeviceOpenRouterCatalog(
  settings: BoardAiSettings,
): BoardAiSettings {
  const normalized = normalizeAiSettings(settings)
  const { systemPrompt, ...withoutSystemPrompt } = normalized
  const activeOpenRouterModel = normalized.provider === 'openrouter'
    ? normalized.model
    : normalized.providerModels.openrouter.model
  const providerModels = {
    ...withoutSystemPrompt.providerModels,
    openrouter: {
      model: activeOpenRouterModel,
      models: [activeOpenRouterModel],
    },
  } as ProviderModelSettingsMap
  return {
    ...withoutSystemPrompt,
    models: normalized.provider === 'openrouter' ? [normalized.model] : [...normalized.models],
    providerModels,
    ...(systemPrompt ? { systemPrompt } : {}),
  }
}

export function boardAiSettingsFrom(
  settings: Settings,
  foreign: SettingsEnvelope = {},
): BoardAiSettings {
  const normalized = normalizeAiSettings({
    provider: settings.provider,
    providerModels: settings.providerModels,
    model: settings.model,
    models: settings.models,
    reasoningEffort: settings.reasoningEffort,
    systemPrompt: settings.systemPrompt,
    chainConfirmThreshold: settings.chainConfirmThreshold,
    compactionMode: settings.compactionMode,
  })
  const { systemPrompt, ...rest } = normalized
  const persisted = stripDeviceOpenRouterCatalog(rest)
  return mergeForeignBoardAiSettings(
    systemPrompt ? { ...persisted, systemPrompt } : persisted,
    foreign,
  )
}

export function boardAiSettingsFallback(settings: Settings): BoardAiSettings {
  const fallback = boardAiSettingsFrom(settings)
  const { systemPrompt: _systemPrompt, ...withoutPrompt } = fallback
  return withoutPrompt
}

export function settingsWithResolvedBoardAiSettings(
  current: Settings,
  value: unknown,
  profileModLibrary?: readonly GuiUserModTemplate[],
): Settings {
  const catalog = current.recommendedModelCatalog ?? DEFAULT_MODEL_SLUGS
  const catalogExplicit = current.recommendedModelCatalogExplicit === true
  const fallback = value === undefined || value === null
    ? boardAiSettingsFallback(current)
    : defaultAiSettings(catalog)
  const resolved = resolveBoardAiSettings(
    value,
    fallback,
    catalog,
    catalogExplicit,
  )
  return {
    ...current,
    ...resolved.settings,
    recommendedModelCatalog: resolved.catalog,
    recommendedModelCatalogExplicit: resolved.explicit,
    ...(profileModLibrary === undefined ? {} : { profileModLibrary: [...profileModLibrary] }),
  }
}

export function normalizeHarnesses(value: unknown): LocalHarnessSettingsMap {
  const saved = (value ?? {}) as Partial<Record<LocalHarnessId, { command?: unknown; paused?: unknown }>>
  return Object.fromEntries(AI_PROVIDERS.slice(1).map((provider) => {
    const command = saved[provider as LocalHarnessId]?.command
    return [provider, {
      ...(saved[provider as LocalHarnessId]?.paused === true ? { paused: true } : {}),
      command: typeof command === 'string' && command.trim()
        ? command.trim()
        : DEFAULT_LOCAL_HARNESS_SETTINGS[provider as LocalHarnessId].command,
    }]
  })) as LocalHarnessSettingsMap
}

export function loadSettings(_includeModLibrary = true): Settings {
  const recommendedModelCatalogState = loadRecommendedModelCatalogState()
  const recommendedModelCatalog = recommendedModelCatalogState.models
  const base: Settings = {
    apiKey: '',
    linkupKey: '',
    harnesses: DEFAULT_LOCAL_HARNESS_SETTINGS,
    ...defaultAiSettings(recommendedModelCatalog),
    recommendedModelCatalog,
    recommendedModelCatalogExplicit: recommendedModelCatalogState.explicit,
  }
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Settings> & { thinking?: unknown }
      const normalized = normalizeAiSettings(saved, base)
      const deviceCatalog = normalizeRecommendedModelCatalog(recommendedModelCatalog)
      const resolved = withRecommendedModelCatalog(
        normalized,
        deviceCatalog,
      )
      return {
        apiKey: base.apiKey,
        linkupKey: base.linkupKey,
        harnesses: normalizeHarnesses(saved.harnesses),
        ...resolved,
        recommendedModelCatalog: deviceCatalog,
        recommendedModelCatalogExplicit: recommendedModelCatalogState.explicit,
      }
    }
  } catch {
    try {
      localStorage.removeItem(SETTINGS_KEY)
    } catch {
    }
  }
  return base
}

export function saveLocalHarnessSettings(harnesses: LocalHarnessSettingsMap): void {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY)
    const saved = raw ? JSON.parse(raw) as Record<string, unknown> : {}
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      ...saved,
      harnesses,
    }))
  } catch {
  }
}

export function linkupKeyOf(settings: Readonly<{ linkupKey?: string }>): string {
  return settings.linkupKey?.trim() ?? ''
}

export function hasLinkupKey(settings: Readonly<{ linkupKey?: string }>): boolean {
  return linkupKeyOf(settings).length > 0
}
