import type { AiProvider } from './aiProviderTypes'
import { isOpenRouterSlug } from './models'

const CONTEXT_WINDOW_FALLBACK_TOKENS = 128_000
const BUDGET_WINDOW_SHARE = 0.8
const BUDGET_CAP_TOKENS = 256_000

const WINDOWS_STORAGE_KEY = 'eido-v3-model-windows'
const MODELS_ENDPOINT = 'https://openrouter.ai/api/v1/models'

export const WINDOWS_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000

export const WINDOWS_RETRY_INTERVAL_MS = 30 * 60 * 1000

export const MIN_PLAUSIBLE_WINDOW_TOKENS = 8_192

type WindowCorrection = { tokens: number; catalogTokens: number }

type WindowCache = {
  fetchedAt: number
  attemptedAt: number
  windows: Record<string, number>
  corrections: Record<string, WindowCorrection>
}

let cache: WindowCache | null = null
let inFlight: Promise<void> | null = null

function readCache(): WindowCache {
  if (cache) return cache
  cache = { fetchedAt: 0, attemptedAt: 0, windows: {}, corrections: {} }
  try {
    const raw = localStorage.getItem(WINDOWS_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : null
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      const stored = (typeof record.windows === 'object' && record.windows !== null
        ? record.windows
        : record) as Record<string, unknown>
      const corrections = (typeof record.corrections === 'object' && record.corrections !== null
        ? record.corrections
        : {}) as Record<string, unknown>
      const fetchedAt = typeof record.fetchedAt === 'number' ? record.fetchedAt : 0
      cache = {
        fetchedAt,
        attemptedAt: typeof record.attemptedAt === 'number' ? record.attemptedAt : fetchedAt,
        windows: sanitizeWindows(stored),
        corrections: sanitizeCorrections(corrections),
      }
    }
  } catch {
  }
  return cache
}

function sanitizeCorrections(raw: Record<string, unknown>): Record<string, WindowCorrection> {
  const clean: Record<string, WindowCorrection> = {}
  for (const [slug, value] of Object.entries(raw)) {
    if (typeof value !== 'object' || value === null) continue
    const entry = value as { tokens?: unknown; catalogTokens?: unknown }
    if (typeof entry.tokens !== 'number' || !Number.isFinite(entry.tokens)) continue
    if (entry.tokens < MIN_PLAUSIBLE_WINDOW_TOKENS) continue
    clean[slug] = {
      tokens: Math.floor(entry.tokens),
      catalogTokens: typeof entry.catalogTokens === 'number' ? Math.floor(entry.catalogTokens) : 0,
    }
  }
  return clean
}

function sanitizeWindows(raw: Record<string, unknown>): Record<string, number> {
  const clean: Record<string, number> = {}
  for (const [slug, value] of Object.entries(raw)) {
    if (!isOpenRouterSlug(slug)) continue
    if (typeof value === 'number' && Number.isFinite(value) && value >= MIN_PLAUSIBLE_WINDOW_TOKENS) {
      clean[slug] = Math.floor(value)
    }
  }
  return clean
}

function writeCache(next: WindowCache): void {
  cache = next
  try {
    localStorage.setItem(WINDOWS_STORAGE_KEY, JSON.stringify(next))
  } catch {
  }
}

export function contextWindowFor(model: string, provider: AiProvider = 'openrouter'): number {
  const cached = readCache()
  const corrected = cached.corrections[model]
  if (corrected) return corrected.tokens
  const stored = cached.windows[model]
  if (typeof stored === 'number' && stored > 0) return stored
  if (provider === 'antigravity') return 1_000_000
  if (provider === 'codex') return 256_000
  if (provider === 'claude-code') return 200_000
  return CONTEXT_WINDOW_FALLBACK_TOKENS
}

export function budgetFor(model: string, provider: AiProvider = 'openrouter'): number {
  return Math.min(Math.floor(contextWindowFor(model, provider) * BUDGET_WINDOW_SHARE), BUDGET_CAP_TOKENS)
}

function windowFromCatalogEntry(entry: unknown): { slug: string; tokens: number } | null {
  if (typeof entry !== 'object' || entry === null) return null
  const record = entry as { id?: unknown; context_length?: unknown; top_provider?: unknown }
  const slug = typeof record.id === 'string' ? record.id.trim() : ''
  if (!slug || !isOpenRouterSlug(slug)) return null
  const candidates: number[] = []
  const push = (value: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) candidates.push(Math.floor(value))
  }
  push(record.context_length)
  const top = record.top_provider as { context_length?: unknown } | null | undefined
  if (top && typeof top === 'object') push(top.context_length)
  if (candidates.length === 0) return null
  const tokens = Math.min(...candidates)
  if (tokens < MIN_PLAUSIBLE_WINDOW_TOKENS) return null
  return { slug, tokens }
}

export function recordModelWindow(model: string, tokens: number): void {
  if (!model || !Number.isFinite(tokens)) return
  const limit = Math.floor(tokens)
  if (limit < MIN_PLAUSIBLE_WINDOW_TOKENS) return
  if (limit >= contextWindowFor(model)) return
  const current = readCache()
  writeCache({
    ...current,
    corrections: {
      ...current.corrections,
      [model]: { tokens: limit, catalogTokens: current.windows[model] ?? 0 },
    },
  })
}

export function ensureModelWindowsFresh(
  apiKey: string | undefined,
  now: number = Date.now(),
): Promise<void> {
  if (!apiKey) return Promise.resolve()
  if (inFlight) return inFlight
  const cached = readCache()
  if (now - cached.fetchedAt < WINDOWS_REFRESH_INTERVAL_MS) return Promise.resolve()
  if (now - cached.attemptedAt < WINDOWS_RETRY_INTERVAL_MS) return Promise.resolve()
  inFlight = refreshModelWindows(apiKey, now).finally(() => {
    inFlight = null
  })
  return inFlight
}

async function refreshModelWindows(apiKey: string, now: number): Promise<void> {
  writeCache({ ...readCache(), attemptedAt: now })
  let payload: unknown
  try {
    const res = await fetch(MODELS_ENDPOINT, {
      redirect: 'error',
      headers: { Authorization: `Bearer ${apiKey}`, 'X-Title': 'Eido' },
    })
    if (!res.ok) return
    payload = await res.json()
  } catch {
    return
  }
  const list = (payload as { data?: unknown } | null)?.data
  if (!Array.isArray(list)) return
  const fetched: Record<string, number> = {}
  for (const entry of list) {
    const read = windowFromCatalogEntry(entry)
    if (read && !(read.slug in fetched)) fetched[read.slug] = read.tokens
  }
  if (Object.keys(fetched).length === 0) return
  syncModelWindowsFromCatalog(fetched, now)
}

export type SyncModelWindowsOptions = Readonly<{
  preserveFreshness?: boolean
}>

export function syncModelWindowsFromCatalog(
  fetched: Readonly<Record<string, number>>,
  now: number = Date.now(),
  options: SyncModelWindowsOptions = {},
): void {
  const sanitized = sanitizeWindows(fetched)
  if (Object.keys(sanitized).length === 0) return
  const current = readCache()
  if (options.preserveFreshness && current.fetchedAt >= now) return
  const mergedWindows: Record<string, number> = { ...current.windows, ...sanitized }
  const corrections: Record<string, WindowCorrection> = {}
  for (const [slug, correction] of Object.entries(current.corrections)) {
    const published = sanitized[slug]
    if (published === undefined) {
      corrections[slug] = correction
      continue
    }
    if (correction.catalogTokens === 0) {
      corrections[slug] = { tokens: correction.tokens, catalogTokens: published }
      continue
    }
    if (published !== correction.catalogTokens) continue
    if (correction.tokens >= published) continue
    corrections[slug] = correction
  }
  writeCache({
    fetchedAt: options.preserveFreshness ? current.fetchedAt : now,
    attemptedAt: options.preserveFreshness ? current.attemptedAt : now,
    windows: mergedWindows,
    corrections,
  })
}

export function resetModelWindowsForTests(): void {
  cache = null
  inFlight = null
  try {
    localStorage.removeItem(WINDOWS_STORAGE_KEY)
  } catch {
  }
}
