import {
  LINK_PREVIEW_MAX_CONCURRENT,
  explicitWebUrlFromClipboardText,
  isLoadedLinkPreview,
  linkPreviewFallback,
  localHtmlPathFromClipboardText,
  mightBeSchemeLessWebUrl,
  type LoadedLinkPreview,
} from './linkPreview'
import type { LocalHtmlPreviewCapture, LocalHtmlPreviewSource } from './localHtmlPreview'

type PendingLoad = Readonly<{
  request: Promise<LoadedLinkPreview>
  askers: (AbortSignal | undefined)[]
}>

const inFlight = new Map<string, PendingLoad>()
const waitingTurns: (() => void)[] = []
let activeLoads = 0
const loadedCache = new Map<string, LoadedLinkPreview>()
const LOADED_CACHE_BYTE_LIMIT = 16_000_000
const LINK_RECOGNITION_DEADLINE_MS = 750
const BUSY_RETRY_DELAY_MS = 1_000
let loadedCacheBytes = 0

export async function linkPreviewUrlFromClipboardText(value: string): Promise<string | null> {
  const explicit = explicitWebUrlFromClipboardText(value)
  if (explicit) return explicit
  if (!mightBeSchemeLessWebUrl(value)) return null

  const text = value.trim()
  const bridge = window.eidoLinkPreviews
  if (bridge) {
    try {
      return await withinDeadline(bridge.recognize(text), null)
    } catch {
      return null
    }
  }
  if (window.eidoDesktop) return null

  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), LINK_RECOGNITION_DEADLINE_MS)
  try {
    const response = await fetch(`/api/eido/link-preview-url?text=${encodeURIComponent(text)}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) return null
    const candidate = await response.json() as unknown
    return isRecord(candidate)
      && (candidate.url === null || typeof candidate.url === 'string')
      && (candidate.url === null || explicitWebUrlFromClipboardText(candidate.url) === candidate.url)
      ? candidate.url
      : null
  } catch {
    return null
  } finally {
    window.clearTimeout(timeout)
  }
}

export async function localHtmlPreviewSourceFromClipboardText(
  value: string,
): Promise<LocalHtmlPreviewSource | null> {
  if (!localHtmlPathFromClipboardText(value) || !window.eidoLinkPreviews) return null
  try {
    return await withinDeadline(window.eidoLinkPreviews.recognizeLocal(value), null)
  } catch {
    return null
  }
}

export function loadLocalHtmlPreview(
  sourceId: string,
  refresh = false,
): Promise<LocalHtmlPreviewCapture> {
  if (!window.eidoLinkPreviews) {
    throw new Error('Local HTML previews require the installed desktop app')
  }
  return window.eidoLinkPreviews.loadLocal(sourceId, refresh)
}

async function withinDeadline<T>(request: Promise<T>, fallback: T): Promise<T> {
  let timeout: number | undefined
  try {
    return await Promise.race([
      request,
      new Promise<T>((resolve) => {
        timeout = window.setTimeout(() => resolve(fallback), LINK_RECOGNITION_DEADLINE_MS)
      }),
    ])
  } finally {
    if (timeout !== undefined) window.clearTimeout(timeout)
  }
}

export function cachedLinkPreview(url: string): LoadedLinkPreview | undefined {
  return loadedCache.get(url)
}

export function loadLinkPreview(url: string, signal?: AbortSignal): Promise<LoadedLinkPreview> {
  const existing = inFlight.get(url)
  if (existing) {
    existing.askers.push(signal)
    return existing.request
  }
  const askers = [signal]
  const request = inTurn(async () => {
    while (askers.some((asker) => !asker?.aborted)) {
      const preview = await loadLinkPreviewOnce(url)
      if (preview) return preview
      await new Promise((resolve) => window.setTimeout(resolve, BUSY_RETRY_DELAY_MS))
    }
    inFlight.delete(url)
    return null
  })
    .catch(() => linkPreviewFallback(url))
    .then((preview) => {
      if (!preview) return linkPreviewFallback(url)
      const replaced = loadedCache.get(url)
      if (replaced) loadedCacheBytes -= previewCacheBytes(replaced)
      loadedCache.delete(url)
      loadedCache.set(url, preview)
      loadedCacheBytes += previewCacheBytes(preview)
      while (loadedCacheBytes > LOADED_CACHE_BYTE_LIMIT) {
        const oldest = loadedCache.keys().next().value
        if (oldest === undefined) break
        const evicted = loadedCache.get(oldest)
        if (evicted) loadedCacheBytes -= previewCacheBytes(evicted)
        loadedCache.delete(oldest)
      }
      return preview
    })
    .finally(() => {
      if (inFlight.get(url)?.request === request) inFlight.delete(url)
    })
  inFlight.set(url, { request, askers })
  return request
}

async function inTurn<T>(task: () => Promise<T>): Promise<T> {
  if (activeLoads < LINK_PREVIEW_MAX_CONCURRENT) activeLoads += 1
  else await new Promise<void>((resolve) => waitingTurns.push(resolve))
  try {
    return await task()
  } finally {
    const next = waitingTurns.shift()
    if (next) next()
    else activeLoads -= 1
  }
}

function previewCacheBytes(preview: LoadedLinkPreview): number {
  return (preview.imageDataUrl?.length ?? 0)
    + (preview.faviconDataUrl?.length ?? 0)
    + (preview.title?.length ?? 0)
    + (preview.description?.length ?? 0)
    + (preview.siteName?.length ?? 0)
    + preview.url.length
}

async function loadLinkPreviewOnce(url: string): Promise<LoadedLinkPreview | null> {
  const bridge = window.eidoLinkPreviews
  if (bridge) {
    const preview = await bridge.load(url)
    if (preview === null) return null
    return isLoadedLinkPreview(preview) && preview.url === url
      ? preview
      : linkPreviewFallback(url)
  }
  if (window.eidoDesktop) return linkPreviewFallback(url)

  const response = await fetch(`/api/eido/link-preview?url=${encodeURIComponent(url)}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
  })
  if (response.status === 503) return null
  if (!response.ok) return linkPreviewFallback(url)
  const candidate = await response.json() as unknown
  if (!isRecord(candidate)
    || !isLoadedLinkPreview(candidate.preview)
    || candidate.preview.url !== url) {
    return linkPreviewFallback(url)
  }
  return candidate.preview
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
