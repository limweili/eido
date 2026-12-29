import { useSyncExternalStore } from 'react'
import { isOpenRouterSlug, modelLabel } from './models'
import { MIN_PLAUSIBLE_WINDOW_TOKENS, syncModelWindowsFromCatalog } from './modelWindows'

export const OPENROUTER_MODELS_ENDPOINT = 'https://openrouter.ai/api/v1/models?sort=top-weekly'
export const OPENROUTER_CATALOG_STORAGE_KEY = 'eido-v3-openrouter-catalog'

export const CATALOG_REFRESH_INTERVAL_MS = 4 * 60 * 60 * 1000

export const CATALOG_RETRY_INTERVAL_MS = 30 * 60 * 1000
export const CATALOG_FETCH_TIMEOUT_MS = 10_000

export const NEW_MODEL_WINDOW_DAYS = 21
export const RECOMMENDED_MAX_MODELS = 12
export const NEW_MAX_MODELS = 8

const EXCLUDED_UTILITY_RE =
  /(?:^|\/|-)((?:llama-)?guard|safeguard|shieldgemma|content-safety|bodybuilder)(?:-|$)/i

const VENDOR_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic',
  google: 'Google',
  deepseek: 'DeepSeek',
  'x-ai': 'xAI',
  meta: 'Meta',
  'meta-llama': 'Meta',
  mistralai: 'Mistral',
  qwen: 'Qwen',
  moonshotai: 'Moonshot',
  'z-ai': 'Z.ai',
  minimax: 'MiniMax',
  amazon: 'Amazon',
  nvidia: 'NVIDIA',
  cohere: 'Cohere',
  perplexity: 'Perplexity',
  stepfun: 'StepFun',
  liquid: 'Liquid',
  scaledown: 'ScaleDown',
  recursive: 'Recursive',
  nousresearch: 'Nous',
  microsoft: 'Microsoft',
  ai21: 'AI21',
  inflection: 'Inflection',
  baidu: 'Baidu',
  bytedance: 'ByteDance',
  tencent: 'Tencent',
}

export type OpenRouterCatalogModel = Readonly<{
  id: string
  name: string
  vendor: string
  created: number
  contextLength: number
  promptPerMillion: number | null
  completionPerMillion: number | null
  supportsTools: boolean
  supportsReasoning: boolean
  supportsVision?: boolean
  isFree: boolean
  isVariant: boolean
  weeklyRank: number
  intelligenceIndex: number | null
}>

export type OpenRouterCatalogStatus = 'idle' | 'loading' | 'ready' | 'offline'

export type OpenRouterCatalogSnapshot = Readonly<{
  status: OpenRouterCatalogStatus
  lastRefreshFailed: boolean
  fetchedAt: number
  models: readonly OpenRouterCatalogModel[]
  byId: ReadonlyMap<string, OpenRouterCatalogModel>
  recommended: readonly OpenRouterCatalogModel[]
  newest: readonly OpenRouterCatalogModel[]
  newestIds: ReadonlySet<string>
  free: readonly OpenRouterCatalogModel[]
}>

type StoredCatalog = {
  version: typeof CATALOG_CACHE_VERSION
  fetchedAt: number
  attemptedAt: number
  models: OpenRouterCatalogModel[]
}

const CATALOG_CACHE_VERSION = 5
const CATALOG_VERSION_WITHOUT_UNKNOWN_IMAGE_INPUT = 4

let cache: StoredCatalog | null = null
let status: OpenRouterCatalogStatus = 'idle'
let lastRefreshFailed = false
let snapshot: OpenRouterCatalogSnapshot | null = null
let inFlight: Promise<void> | null = null
const listeners = new Set<() => void>()

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

function emitChange(): void {
  snapshot = null
  for (const listener of listeners) listener()
}

function stripVendorPrefix(rawName: string, slug: string): string {
  const trimmed = rawName.trim()
  if (!trimmed) return modelLabel(slug)
  const stripped = trimmed
    .replace(/^[^:]+:\s+/, '')
    .replace(/\s*\(free\)\s*$/i, '')
    .trim()
  return stripped || trimmed
}

function vendorFromSlug(slug: string): string {
  const normalized = slug.startsWith('~') ? slug.slice(1) : slug
  const slash = normalized.indexOf('/')
  return slash > 0 ? normalized.slice(0, slash).toLowerCase() : ''
}

export function vendorDisplayName(vendorOrSlug: string): string {
  const key = vendorOrSlug.includes('/')
    ? vendorFromSlug(vendorOrSlug)
    : vendorOrSlug.trim().toLowerCase()
  if (!key) return ''
  const known = VENDOR_DISPLAY_NAMES[key]
  if (known) return known
  return key
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

const STRICT_NON_NEGATIVE_NUMBER_RE = /^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/
const STRICT_ZERO_RE = /^\+?(?:0+(?:\.0*)?|\.0+)(?:[eE][+-]?\d+)?$/

function isStrictZeroPrice(raw: unknown): boolean {
  if (typeof raw === 'number') {
    return Object.is(raw, 0)
  }
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  return trimmed.length > 0 && STRICT_ZERO_RE.test(trimmed)
}

function parseStrictNonNegativeNumber(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0 || Object.is(raw, -0)) return null
    return raw
  }
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || !STRICT_NON_NEGATIVE_NUMBER_RE.test(trimmed)) return null
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed) || parsed < 0) return null
  if (parsed === 0 && !STRICT_ZERO_RE.test(trimmed)) return null
  return parsed
}

function parsePricePerMillion(raw: unknown): number | null {
  const perToken = parseStrictNonNegativeNumber(raw)
  return perToken === null ? null : perToken * 1_000_000
}

function parseOptionalFee(raw: unknown): number | null {
  if (raw === undefined || raw === null) return 0
  return parseStrictNonNegativeNumber(raw)
}

function hasOnlyZeroPricing(pricing: Record<string, unknown> | null): boolean {
  if (!pricing) return false
  if (!isStrictZeroPrice(pricing.prompt) || !isStrictZeroPrice(pricing.completion)) {
    return false
  }
  for (const [key, rawValue] of Object.entries(pricing)) {
    if (key === 'prompt' || key === 'completion') continue
    if (rawValue === undefined || rawValue === null) continue
    if (!isStrictZeroPrice(rawValue)) return false
  }
  return true
}

function parseIntelligenceIndex(entry: Record<string, unknown>): number | null {
  const benchmarks = entry.benchmarks
  if (!benchmarks || typeof benchmarks !== 'object') return null
  const aa = (benchmarks as Record<string, unknown>).artificial_analysis
  if (!aa || typeof aa !== 'object') return null
  const score = (aa as Record<string, unknown>).intelligence_index
  return typeof score === 'number' && Number.isFinite(score) ? score : null
}

function effectiveContextLength(entry: Record<string, unknown>): number {
  const candidates: number[] = []
  const push = (value: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      candidates.push(Math.floor(value))
    }
  }
  push(entry.context_length)
  const top = entry.top_provider
  if (top && typeof top === 'object') {
    push((top as { context_length?: unknown }).context_length)
  }
  return candidates.length > 0 ? Math.min(...candidates) : 0
}

function hasStringMember(list: unknown, value: string): boolean {
  return Array.isArray(list) && list.includes(value)
}

export function parseOpenRouterCatalogEntry(
  raw: unknown,
  weeklyRank = 9999,
  nowMs: number = Date.now(),
): {
  model: OpenRouterCatalogModel | null
  windowEntry: { slug: string; tokens: number } | null
} {
  if (!raw || typeof raw !== 'object') return { model: null, windowEntry: null }
  const entry = raw as Record<string, unknown>
  const id = typeof entry.id === 'string' ? entry.id.trim() : ''
  if (!id || !isOpenRouterSlug(id)) return { model: null, windowEntry: null }

  const contextLength = effectiveContextLength(entry)
  const windowEntry = contextLength >= MIN_PLAUSIBLE_WINDOW_TOKENS
    ? { slug: id, tokens: contextLength }
    : null

  if (id.endsWith(':batch') || id.endsWith(':tee')) return { model: null, windowEntry }
  if (id.startsWith('~') || id.startsWith('openrouter/')) return { model: null, windowEntry }

  if (Array.isArray(entry.endpoints)) {
    const endpoints = entry.endpoints.filter((e): e is string => typeof e === 'string')
    if (!endpoints.includes('/api/v1/chat/completions')) return { model: null, windowEntry }
    if (endpoints.some((e) => /\/(images|videos|audio|extractions)\b/.test(e))) {
      return { model: null, windowEntry }
    }
  }

  const architecture = (entry.architecture && typeof entry.architecture === 'object')
    ? (entry.architecture as Record<string, unknown>)
    : null
  if (architecture?.tokenizer === 'Router') return { model: null, windowEntry }

  const outputModalities = architecture?.output_modalities
  if (!Array.isArray(outputModalities) || outputModalities.length !== 1 || outputModalities[0] !== 'text') {
    return { model: null, windowEntry }
  }
  const inputModalities = architecture?.input_modalities
  if (Array.isArray(inputModalities) && !inputModalities.includes('text')) {
    return { model: null, windowEntry }
  }

  if (typeof entry.expiration_date === 'string' && entry.expiration_date.trim()) {
    const expiryMs = Date.parse(entry.expiration_date)
    if (Number.isFinite(expiryMs) && expiryMs <= nowMs) return { model: null, windowEntry }
  }

  const supportedParams = entry.supported_parameters
  if (!Array.isArray(supportedParams) || supportedParams.length === 0) {
    return { model: null, windowEntry }
  }
  if (EXCLUDED_UTILITY_RE.test(id)) return { model: null, windowEntry }

  const pricing = (entry.pricing && typeof entry.pricing === 'object')
    ? (entry.pricing as Record<string, unknown>)
    : null
  const requestFee = parseOptionalFee(pricing?.request)
  const imageOutputFee = parseOptionalFee(pricing?.image_output)
  const audioOutputFee = parseOptionalFee(pricing?.audio_output)
  if (requestFee !== null && requestFee > 0) return { model: null, windowEntry }
  if (imageOutputFee !== null && imageOutputFee > 0) return { model: null, windowEntry }
  if (audioOutputFee !== null && audioOutputFee > 0) return { model: null, windowEntry }

  const promptPerMillion = parsePricePerMillion(pricing?.prompt)
  const completionPerMillion = parsePricePerMillion(pricing?.completion)
  const isFree = hasOnlyZeroPricing(pricing)

  const created = typeof entry.created === 'number' && Number.isFinite(entry.created) && entry.created > 0
    ? Math.floor(entry.created)
    : 0
  const rawName = typeof entry.name === 'string' ? entry.name : ''
  const supportsTools = hasStringMember(supportedParams, 'tools')
  const supportsReasoning = hasStringMember(supportedParams, 'reasoning')
    || hasStringMember(supportedParams, 'include_reasoning')
  const supportsVision = Array.isArray(inputModalities) ? inputModalities.includes('image') : undefined
  const intelligenceIndex = parseIntelligenceIndex(entry)

  return {
    windowEntry,
    model: {
      id,
      name: stripVendorPrefix(rawName, id),
      vendor: vendorFromSlug(id),
      created,
      contextLength,
      promptPerMillion,
      completionPerMillion,
      supportsTools,
      supportsReasoning,
      supportsVision,
      isFree,
      isVariant: id.includes(':'),
      weeklyRank,
      intelligenceIndex,
    },
  }
}

export function isRecentCatalogModel(
  model: Pick<OpenRouterCatalogModel, 'created'>,
  nowMs: number = Date.now(),
  windowDays: number = NEW_MODEL_WINDOW_DAYS,
): boolean {
  if (!model.created || model.created <= 0) return false
  const ageSeconds = nowMs / 1000 - model.created
  return ageSeconds >= -86_400 && ageSeconds <= windowDays * 86_400
}

function compareByPopularity(left: OpenRouterCatalogModel, right: OpenRouterCatalogModel): number {
  if (left.weeklyRank !== right.weeklyRank) return left.weeklyRank - right.weeklyRank
  if (right.created !== left.created) return right.created - left.created
  return left.id.localeCompare(right.id)
}

function compareByNewest(left: OpenRouterCatalogModel, right: OpenRouterCatalogModel): number {
  if (right.created !== left.created) return right.created - left.created
  if (left.weeklyRank !== right.weeklyRank) return left.weeklyRank - right.weeklyRank
  return left.id.localeCompare(right.id)
}

function compareByIntelligence(left: OpenRouterCatalogModel, right: OpenRouterCatalogModel): number {
  const leftScore = left.intelligenceIndex ?? -1
  const rightScore = right.intelligenceIndex ?? -1
  if (rightScore !== leftScore) return rightScore - leftScore
  return compareByPopularity(left, right)
}

export function curateRecommendedModels(
  models: readonly OpenRouterCatalogModel[],
): OpenRouterCatalogModel[] {
  const canonical = models.filter((model) => !model.isVariant && !model.isFree)
  const scoredPopular = canonical.filter(
    (model) => model.intelligenceIndex !== null && model.weeklyRank <= 100,
  )

  if (scoredPopular.length === 0) {
    const byVendor = new Map<string, OpenRouterCatalogModel>()
    for (const model of [...canonical].sort(compareByPopularity)) {
      if (!byVendor.has(model.vendor)) byVendor.set(model.vendor, model)
    }
    return [...byVendor.values()]
      .sort(compareByPopularity)
      .slice(0, RECOMMENDED_MAX_MODELS)
  }

  const byVendor = new Map<string, OpenRouterCatalogModel[]>()
  for (const model of scoredPopular) {
    const list = byVendor.get(model.vendor) ?? []
    list.push(model)
    byVendor.set(model.vendor, list)
  }

  const selected: OpenRouterCatalogModel[] = []
  for (const list of byVendor.values()) {
    list.sort(compareByIntelligence)
    const flagship = list[0]
    if (!flagship) continue
    selected.push(flagship)

    const flagshipPrice = flagship.promptPerMillion
    if (flagshipPrice !== null && flagshipPrice > 0) {
      const dailyDriver = list.slice(1).find(
        (candidate) =>
          candidate.weeklyRank <= 20
          && (candidate.intelligenceIndex ?? 0) >= 50
          && candidate.promptPerMillion !== null
          && candidate.promptPerMillion <= flagshipPrice * 0.55,
      )
      if (dailyDriver) selected.push(dailyDriver)
    }
  }

  selected.sort(compareByIntelligence)
  return selected.slice(0, RECOMMENDED_MAX_MODELS)
}

export function curateNewModels(
  models: readonly OpenRouterCatalogModel[],
  nowMs: number = Date.now(),
): OpenRouterCatalogModel[] {
  const canonical = models.filter((model) => !model.isVariant && !model.isFree)
  const filterWindow = (days: number) =>
    canonical
      .filter((model) => {
        if (!isRecentCatalogModel(model, nowMs, days)) return false
        const ageDays = (nowMs / 1000 - model.created) / 86_400
        if (model.intelligenceIndex === null && /-pro(?:$|-)/.test(model.id) && model.weeklyRank > 100) {
          return false
        }
        return model.intelligenceIndex !== null || model.weeklyRank <= 150 || ageDays <= 7
      })
      .sort(compareByNewest)

  const recent21 = filterWindow(NEW_MODEL_WINDOW_DAYS)
  const list = recent21.length >= 5 ? recent21 : filterWindow(30)
  return list.slice(0, NEW_MAX_MODELS)
}

export function curateFreeModels(
  models: readonly OpenRouterCatalogModel[],
): OpenRouterCatalogModel[] {
  return models
    .filter((model) => model.isFree && model.promptPerMillion === 0 && model.completionPerMillion === 0)
    .sort((left, right) => {
      const leftScore = left.intelligenceIndex ?? -1
      const rightScore = right.intelligenceIndex ?? -1
      if (rightScore !== leftScore) return rightScore - leftScore
      return compareByPopularity(left, right)
    })
}

function formatDollarAmount(amount: number): string {
  if (amount <= 0) return '$0'
  if (amount < 0.01) return `$${amount.toFixed(3).replace(/0+$/, '')}`
  if (Math.abs(amount - Math.round(amount)) < 0.005) {
    return `$${Math.round(amount)}`
  }
  return `$${amount.toFixed(2)}`
}

export function formatModelPricing(
  promptPerMillion: number | null,
  completionPerMillion: number | null,
  isFree = false,
): string | null {
  if (isFree) return null
  const validPrompt = promptPerMillion !== null && Number.isFinite(promptPerMillion) && promptPerMillion >= 0
  const validCompletion = completionPerMillion !== null && Number.isFinite(completionPerMillion) && completionPerMillion >= 0
  if (validPrompt && validCompletion) {
    if (promptPerMillion === 0 && completionPerMillion === 0) return null
    return `${formatDollarAmount(promptPerMillion)} / ${formatDollarAmount(completionPerMillion)} per 1M`
  }
  if (validPrompt && promptPerMillion > 0) {
    return `${formatDollarAmount(promptPerMillion)} per 1M`
  }
  return null
}

export function catalogDisplayName(
  slug: string | undefined,
  byId?: ReadonlyMap<string, OpenRouterCatalogModel>,
): string {
  if (!slug) return modelLabel(slug)
  return byId?.get(slug)?.name ?? modelLabel(slug)
}

export function searchOpenRouterModels(
  models: readonly OpenRouterCatalogModel[],
  rawQuery: string,
  newestIds?: ReadonlySet<string>,
): OpenRouterCatalogModel[] {
  const tokens = rawQuery.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return [...models]

  const scored: Array<{ model: OpenRouterCatalogModel; score: number }> = []
  for (const model of models) {
    const idLower = model.id.toLowerCase()
    const nameLower = model.name.toLowerCase()
    const vendorLower = model.vendor.toLowerCase()
    const vendorLabelLower = vendorDisplayName(model.vendor).toLowerCase()

    let total = 0
    let matchedAll = true
    for (const token of tokens) {
      let best = 0
      if (idLower === token || nameLower === token) best = 100
      else if (idLower.startsWith(token) || nameLower.startsWith(token)) best = 80
      else if (vendorLower === token || vendorLabelLower === token) best = 70
      else if (vendorLower.startsWith(token) || vendorLabelLower.startsWith(token)) best = 65
      else if (nameLower.includes(` ${token}`) || idLower.includes(`/${token}`) || idLower.includes(`-${token}`)) best = 60
      else if (nameLower.includes(token) || idLower.includes(token)) best = 40
      else if (token === 'new' && newestIds?.has(model.id)) best = 35
      else if (token === 'free' && model.isFree) best = 35
      if (best === 0) {
        matchedAll = false
        break
      }
      total += best
    }
    if (!matchedAll) continue
    if (!model.isVariant) total += 5
    scored.push({ model, score: total })
  }

  scored.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score
    return compareByPopularity(left.model, right.model)
  })
  return scored.map((entry) => entry.model)
}

function sanitizeStoredModel(raw: unknown): OpenRouterCatalogModel | null {
  if (!raw || typeof raw !== 'object') return null
  const entry = raw as Record<string, unknown>
  if (typeof entry.id !== 'string' || !isOpenRouterSlug(entry.id)) return null
  if (typeof entry.name !== 'string' || !entry.name.trim()) return null
  const created = typeof entry.created === 'number' && Number.isFinite(entry.created) ? entry.created : 0
  const contextLength = typeof entry.contextLength === 'number' && Number.isFinite(entry.contextLength)
    ? Math.max(0, Math.floor(entry.contextLength))
    : 0
  const promptPerMillion = typeof entry.promptPerMillion === 'number' && Number.isFinite(entry.promptPerMillion)
    ? entry.promptPerMillion
    : null
  const completionPerMillion = typeof entry.completionPerMillion === 'number' && Number.isFinite(entry.completionPerMillion)
    ? entry.completionPerMillion
    : null
  const weeklyRank = typeof entry.weeklyRank === 'number' && Number.isFinite(entry.weeklyRank) && entry.weeklyRank > 0
    ? Math.floor(entry.weeklyRank)
    : 9999
  const intelligenceIndex = typeof entry.intelligenceIndex === 'number' && Number.isFinite(entry.intelligenceIndex)
    ? entry.intelligenceIndex
    : null
  return {
    id: entry.id,
    name: entry.name,
    vendor: typeof entry.vendor === 'string' ? entry.vendor : vendorFromSlug(entry.id),
    created,
    contextLength,
    promptPerMillion,
    completionPerMillion,
    supportsTools: entry.supportsTools === true,
    supportsReasoning: entry.supportsReasoning === true,
    supportsVision: typeof entry.supportsVision === 'boolean' ? entry.supportsVision : undefined,
    isFree: entry.isFree === true && promptPerMillion === 0 && completionPerMillion === 0,
    isVariant: entry.isVariant === true,
    weeklyRank,
    intelligenceIndex,
  }
}

function readCache(): StoredCatalog {
  if (cache) return cache
  cache = { version: CATALOG_CACHE_VERSION, fetchedAt: 0, attemptedAt: 0, models: [] }
  const storage = safeLocalStorage()
  if (!storage) return cache
  try {
    const raw = storage.getItem(OPENROUTER_CATALOG_STORAGE_KEY)
    if (!raw) return cache
    const parsed = JSON.parse(raw) as Record<string, unknown> | null
    const older = parsed?.version === CATALOG_VERSION_WITHOUT_UNKNOWN_IMAGE_INPUT
    if (!parsed || typeof parsed !== 'object' || (parsed.version !== CATALOG_CACHE_VERSION && !older)) {
      return cache
    }
    const fetchedAt = typeof parsed.fetchedAt === 'number' && Number.isFinite(parsed.fetchedAt)
      ? parsed.fetchedAt
      : 0
    const attemptedAt = typeof parsed.attemptedAt === 'number' && Number.isFinite(parsed.attemptedAt)
      ? parsed.attemptedAt
      : fetchedAt
    const models = Array.isArray(parsed.models)
      ? parsed.models
          .map(sanitizeStoredModel)
          .filter((item): item is OpenRouterCatalogModel => item !== null)
          .map((item) => older && !item.supportsVision ? { ...item, supportsVision: undefined } : item)
      : []
    models.sort(compareByPopularity)
    cache = { version: CATALOG_CACHE_VERSION, fetchedAt: older ? 0 : fetchedAt, attemptedAt: older ? 0 : attemptedAt, models }
    if (models.length > 0 && status === 'idle') status = 'ready'
  } catch {
  }
  return cache
}

function writeCache(next: StoredCatalog): void {
  cache = next
  const storage = safeLocalStorage()
  if (storage) {
    try {
      storage.setItem(OPENROUTER_CATALOG_STORAGE_KEY, JSON.stringify(next))
    } catch {
    }
  }
  emitChange()
}

export function getOpenRouterCatalogSnapshot(nowMs: number = Date.now()): OpenRouterCatalogSnapshot {
  const current = readCache()
  if (snapshot) return snapshot
  const byId = new Map<string, OpenRouterCatalogModel>()
  for (const model of current.models) byId.set(model.id, model)
  const recommended = curateRecommendedModels(current.models)
  const newest = curateNewModels(current.models, nowMs)
  const newestIds = new Set(newest.map((model) => model.id))
  const free = curateFreeModels(current.models)
  snapshot = {
    status: inFlight ? 'loading' : status,
    lastRefreshFailed,
    fetchedAt: current.fetchedAt,
    models: current.models,
    byId,
    recommended,
    newest,
    newestIds,
    free,
  }
  return snapshot
}

export function subscribeOpenRouterCatalog(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useOpenRouterCatalog(): OpenRouterCatalogSnapshot {
  return useSyncExternalStore(
    subscribeOpenRouterCatalog,
    getOpenRouterCatalogSnapshot,
    getOpenRouterCatalogSnapshot,
  )
}

const isWithin = (time: number, now: number, interval: number) => time > 0 && time <= now && now - time < interval

export function ensureOpenRouterCatalogFresh(
  options: Readonly<{ force?: boolean; now?: number }> = {},
): Promise<void> {
  const now = options.now ?? Date.now()
  const force = options.force === true
  if (inFlight) return inFlight

  const current = readCache()
  if (!force) {
    if (current.models.length > 0 && isWithin(current.fetchedAt, now, CATALOG_REFRESH_INTERVAL_MS)) {
      return Promise.resolve()
    }
    if (isWithin(current.attemptedAt, now, CATALOG_RETRY_INTERVAL_MS)) {
      return Promise.resolve()
    }
  }

  status = 'loading'
  emitChange()

  inFlight = fetchOpenRouterCatalog(now).finally(() => {
    inFlight = null
    emitChange()
  })
  return inFlight
}

async function fetchOpenRouterCatalog(now: number): Promise<void> {
  const prior = readCache()
  writeCache({ ...prior, attemptedAt: now })

  let payload: unknown
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  let timeoutId: ReturnType<typeof setTimeout> | null = null
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        controller?.abort()
        reject(new Error('OpenRouter catalog request timed out'))
      }, CATALOG_FETCH_TIMEOUT_MS)
    })
    const res = await Promise.race([
      fetch(OPENROUTER_MODELS_ENDPOINT, {
        redirect: 'error',
        headers: { 'X-Title': 'Eido' },
        ...(controller ? { signal: controller.signal } : {}),
      }),
      timeoutPromise,
    ])
    if (!res.ok) {
      lastRefreshFailed = true
      status = prior.models.length > 0 ? 'ready' : 'offline'
      return
    }
    payload = await Promise.race([res.json(), timeoutPromise])
  } catch {
    lastRefreshFailed = true
    status = prior.models.length > 0 ? 'ready' : 'offline'
    return
  } finally {
    if (timeoutId !== null) clearTimeout(timeoutId)
  }

  const list = (payload as { data?: unknown } | null)?.data
  if (!Array.isArray(list)) {
    lastRefreshFailed = true
    status = prior.models.length > 0 ? 'ready' : 'offline'
    return
  }

  const models: OpenRouterCatalogModel[] = []
  const windows: Record<string, number> = {}
  const seen = new Set<string>()
  for (let index = 0; index < list.length; index += 1) {
    const { model, windowEntry } = parseOpenRouterCatalogEntry(list[index], index + 1, now)
    if (!model) continue
    if (!seen.has(model.id)) {
      seen.add(model.id)
      models.push(model)
    }
    if (windowEntry && !(model.id in windows)) {
      windows[model.id] = windowEntry.tokens
    }
  }

  if (models.length === 0) {
    lastRefreshFailed = true
    status = prior.models.length > 0 ? 'ready' : 'offline'
    return
  }

  if (Object.keys(windows).length > 0) {
    syncModelWindowsFromCatalog(windows, now, { preserveFreshness: true })
  }

  models.sort(compareByPopularity)
  lastRefreshFailed = false
  status = 'ready'
  writeCache({
    version: CATALOG_CACHE_VERSION,
    fetchedAt: now,
    attemptedAt: now,
    models,
  })
}

export function seedOpenRouterCatalogForTests(
  models: readonly OpenRouterCatalogModel[],
  fetchedAt: number = Date.now(),
): void {
  const sorted = [...models].sort(compareByPopularity)
  lastRefreshFailed = false
  status = sorted.length > 0 ? 'ready' : 'idle'
  writeCache({
    version: CATALOG_CACHE_VERSION,
    fetchedAt,
    attemptedAt: fetchedAt,
    models: sorted,
  })
}

export function resetOpenRouterCatalogForTests(): void {
  cache = null
  status = 'idle'
  lastRefreshFailed = false
  snapshot = null
  inFlight = null
  const storage = safeLocalStorage()
  if (storage) {
    try {
      storage.removeItem(OPENROUTER_CATALOG_STORAGE_KEY)
    } catch {
    }
  }
  emitChange()
}
