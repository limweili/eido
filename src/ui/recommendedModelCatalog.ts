import {
  DEFAULT_MODEL_SLUGS,
  cleanModelSlug,
  isOpenRouterSlug,
} from '../brain/models'
import { isProfileReviewExecution } from '../shared/profileReviewPolicy'
import { DEVICE_SETTINGS_STORAGE_KEY } from './theme'

export const RECOMMENDED_MODEL_CATALOG_SETTINGS_FIELD = 'recommendedModelCatalog'
export const RECOMMENDED_MODEL_CATALOG_EXPLICIT_FIELD = 'recommendedModelCatalogExplicit'

type DeviceSettingsStorage = Pick<Storage, 'getItem' | 'setItem'>

export type RecommendedModelCatalogState = Readonly<{
  models: string[]
  explicit: boolean
}>

export function migrateLegacyRecommendedModelCatalog(
  value: unknown,
  state: RecommendedModelCatalogState,
  storage: DeviceSettingsStorage | null = browserStorage(),
): RecommendedModelCatalogState {
  if (isProfileReviewExecution()
    || state.explicit
    || !value
    || typeof value !== 'object'
    || Array.isArray(value)) return state
  const saved = value as Record<string, unknown>
  const candidates: string[] = []
  const collect = (raw: unknown): void => {
    const list = structurallyValidLegacyModelList(raw)
    if (list) candidates.push(...list)
  }

  const providerModels = saved.providerModels
  if (providerModels && typeof providerModels === 'object' && !Array.isArray(providerModels)) {
    const openrouter = (providerModels as Record<string, unknown>).openrouter
    if (openrouter && typeof openrouter === 'object' && !Array.isArray(openrouter)) {
      collect((openrouter as Record<string, unknown>).models)
    }
  }
  if (saved.provider === undefined || saved.provider === 'openrouter') {
    collect(saved.models)
  }
  if (candidates.length === 0) return state

  const models = normalizeRecommendedModelCatalog([...state.models, ...candidates])
  if (sameModelList(models, state.models)) return state
  saveMigratedRecommendedModelCatalog(models, storage)
  return { models, explicit: false }
}

function browserStorage(): DeviceSettingsStorage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function normalizeRecommendedModelCatalog(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
        .filter((candidate): candidate is string => typeof candidate === 'string')
        .map(cleanModelSlug)
        .filter(isOpenRouterSlug)
    : []
  const models = Array.from(new Set(values))
  return models.length > 0 ? models : [...DEFAULT_MODEL_SLUGS]
}

export function loadRecommendedModelCatalogState(
  storage: DeviceSettingsStorage | null = browserStorage(),
): RecommendedModelCatalogState {
  const defaults = (): RecommendedModelCatalogState => ({
    models: [...DEFAULT_MODEL_SLUGS],
    explicit: false,
  })
  if (!storage) return defaults()
  try {
    const raw = storage.getItem(DEVICE_SETTINGS_STORAGE_KEY)
    if (!raw) return defaults()
    const saved = JSON.parse(raw) as Record<string, unknown>
    const hasCatalog = Object.prototype.hasOwnProperty.call(saved, RECOMMENDED_MODEL_CATALOG_SETTINGS_FIELD)
    if (!hasCatalog) {
      const providerModels = saved.providerModels
      const openrouter = providerModels && typeof providerModels === 'object' && !Array.isArray(providerModels)
        ? (providerModels as Record<string, unknown>).openrouter
        : undefined
      const legacyModels = openrouter && typeof openrouter === 'object' && !Array.isArray(openrouter)
        ? (openrouter as Record<string, unknown>).models
        : undefined
      const migrated = isProfileReviewExecution()
        ? null
        : structurallyValidLegacyModelList(legacyModels)
      if (migrated && !sameModelList(migrated, DEFAULT_MODEL_SLUGS)) {
        writeRecommendedModelCatalog(migrated, storage, false)
        return { models: migrated, explicit: false }
      }
    }
    return {
      models: normalizeRecommendedModelCatalog(saved[RECOMMENDED_MODEL_CATALOG_SETTINGS_FIELD]),
      explicit: hasCatalog && saved[RECOMMENDED_MODEL_CATALOG_EXPLICIT_FIELD] === true,
    }
  } catch {
    return defaults()
  }
}

function sameModelList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((model, index) => model === right[index])
}

function structurallyValidLegacyModelList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length < 2) return null
  const models = value.map((candidate) => (
    typeof candidate === 'string' ? cleanModelSlug(candidate) : ''
  )).filter(isOpenRouterSlug)
  const unique = Array.from(new Set(models))
  return unique.length >= 2 ? unique : null
}

export function saveRecommendedModelCatalog(
  models: unknown,
  storage: DeviceSettingsStorage | null = browserStorage(),
): boolean {
  return writeRecommendedModelCatalog(models, storage, true)
}

export function saveMigratedRecommendedModelCatalog(
  models: unknown,
  storage: DeviceSettingsStorage | null = browserStorage(),
): boolean {
  if (!storage) return false
  let explicit = false
  try {
    const raw = storage.getItem(DEVICE_SETTINGS_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        explicit = (parsed as Record<string, unknown>)[RECOMMENDED_MODEL_CATALOG_EXPLICIT_FIELD] === true
      }
    }
  } catch {
  }
  return writeRecommendedModelCatalog(models, storage, explicit)
}

function writeRecommendedModelCatalog(
  models: unknown,
  storage: DeviceSettingsStorage | null,
  explicit: boolean,
): boolean {
  if (!storage) return false
  try {
    const raw = storage.getItem(DEVICE_SETTINGS_STORAGE_KEY)
    let saved: Record<string, unknown> = {}
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as unknown
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          saved = parsed as Record<string, unknown>
        }
      } catch {
      }
    }
    storage.setItem(
      DEVICE_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        ...saved,
        [RECOMMENDED_MODEL_CATALOG_SETTINGS_FIELD]: normalizeRecommendedModelCatalog(models),
        [RECOMMENDED_MODEL_CATALOG_EXPLICIT_FIELD]: explicit,
      }),
    )
    return true
  } catch {
    return false
  }
}
