import { Data, Deferred, Effect } from 'effect'
import type {
  LocalHtmlPreviewCapture,
  LocalHtmlPreviewSource,
} from './linkPreviewContract'
import type { LocalHtmlPreviewSourceStore } from './localHtmlPreviewSourceStore'
import { createTaskGate } from './taskGate'
import {
  hasJpegEnvelope,
  LOCAL_HTML_PREVIEW_IMAGE_LIMITS,
} from '../src/shared/localHtmlPreview'

const MAX_CACHE_BYTES = 16_000_000
const MAX_CONCURRENT_CAPTURES = 2
const MAX_QUEUED_CAPTURES = 16

export type LocalHtmlPageCapture = Readonly<{
  bytes: Uint8Array
  title?: string
  width: number
  height: number
}>

export type LocalHtmlPageCapturer = (path: string) => Promise<LocalHtmlPageCapture>

export type LocalHtmlPreviewService = Readonly<{
  recognize(text: string): Promise<LocalHtmlPreviewSource | null>
  load(sourceId: string, refresh?: boolean): Promise<LocalHtmlPreviewCapture>
  open(sourceId: string): Promise<boolean>
  close(): void
}>

class LocalHtmlSourceUnavailable extends Data.TaggedError('LocalHtmlSourceUnavailable') {
  override readonly message = 'Local HTML preview source is unavailable'
}

class LocalHtmlSourceNotRead extends Data.TaggedError('LocalHtmlSourceNotRead')<{
  cause: unknown
}> {}

class LocalHtmlSourceNotOpened extends Data.TaggedError('LocalHtmlSourceNotOpened')<{
  cause: unknown
}> {}

class LocalHtmlCaptureFailed extends Data.TaggedError('LocalHtmlCaptureFailed')<{
  cause: unknown
}> {}

class LocalHtmlCaptureSuperseded extends Data.TaggedError('LocalHtmlCaptureSuperseded') {
  override readonly message = 'Local HTML preview capture was superseded'
}

class LocalHtmlCaptureInvalid extends Data.TaggedError('LocalHtmlCaptureInvalid') {
  override readonly message = 'Local HTML preview capture is invalid'
}

class LocalHtmlPreviewClosed extends Data.TaggedError('LocalHtmlPreviewClosed') {
  override readonly message = 'Local HTML preview service is closed'
}

class LocalHtmlPreviewQueueFull extends Data.TaggedError('LocalHtmlPreviewQueueFull') {
  override readonly message = 'Local HTML preview queue is full'
}

export type LocalHtmlLoadFailure =
  | LocalHtmlSourceUnavailable
  | LocalHtmlSourceNotRead
  | LocalHtmlCaptureFailed
  | LocalHtmlCaptureSuperseded
  | LocalHtmlCaptureInvalid
  | LocalHtmlPreviewClosed
  | LocalHtmlPreviewQueueFull

type SharedLoads = Map<string, Deferred.Deferred<LocalHtmlPreviewCapture, LocalHtmlLoadFailure>>

export function createLocalHtmlPreviewService({
  sources,
  capture,
  openPath,
  now = () => new Date().toISOString(),
}: Readonly<{
  sources: LocalHtmlPreviewSourceStore
  capture: LocalHtmlPageCapturer
  openPath: (path: string) => Promise<string>
  now?: () => string
}>): LocalHtmlPreviewService {
  const gate = createTaskGate<LocalHtmlPreviewQueueFull | LocalHtmlPreviewClosed>(
    MAX_CONCURRENT_CAPTURES,
    MAX_QUEUED_CAPTURES,
    () => new LocalHtmlPreviewQueueFull(),
  )
  const cache = new Map<string, LocalHtmlPreviewCapture>()
  const inFlight: SharedLoads = new Map()
  const forcedRefreshes: SharedLoads = new Map()
  const latestKey = new Map<string, string>()
  let cacheBytes = 0
  let refreshSequence = 0

  const removeCached = (cacheKey: string) => {
    const cached = cache.get(cacheKey)
    if (cached) cacheBytes -= cached.imageDataUrl.length
    cache.delete(cacheKey)
  }
  const removeSourceCache = (sourceId: string) => {
    const prefix = `${sourceId}:`
    for (const cacheKey of cache.keys()) {
      if (cacheKey.startsWith(prefix)) removeCached(cacheKey)
    }
  }
  const keep = (cacheKey: string, loaded: LocalHtmlPreviewCapture) => {
    removeCached(cacheKey)
    cache.set(cacheKey, loaded)
    cacheBytes += loaded.imageDataUrl.length
    while (cacheBytes > MAX_CACHE_BYTES) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      removeCached(oldest)
    }
  }
  const resolveSource = (sourceId: string) => Effect.tryPromise({
    try: () => sources.resolve(sourceId),
    catch: (cause) => new LocalHtmlSourceNotRead({ cause }),
  })
  const loadCapture = Effect.fnUntraced(function* (
    sourceId: string,
    refresh: boolean,
  ): Effect.fn.Return<LocalHtmlPreviewCapture, LocalHtmlLoadFailure> {
    const resolved = yield* resolveSource(sourceId)
    if (!resolved) return yield* new LocalHtmlSourceUnavailable()
    const cacheKey = `${sourceId}:${resolved.size}:${resolved.modifiedAtMs}`
    const requestKey = refresh ? `${cacheKey}:refresh:${++refreshSequence}` : cacheKey
    const cached = refresh ? undefined : cache.get(cacheKey)
    if (cached) {
      cache.delete(cacheKey)
      cache.set(cacheKey, cached)
      return cached
    }
    const takeCapture = Effect.gen(function* () {
      const result = yield* Effect.tryPromise({
        try: () => capture(resolved.path),
        catch: (cause) => new LocalHtmlCaptureFailed({ cause }),
      })
      if (latestKey.get(sourceId) !== requestKey) return yield* new LocalHtmlCaptureSuperseded()
      if (!isUsableCapture(result)) return yield* new LocalHtmlCaptureInvalid()
      const loaded: LocalHtmlPreviewCapture = Object.freeze({
        sourceId,
        ...(result.title?.trim() ? { title: result.title.trim().slice(0, 300) } : {}),
        imageDataUrl: `data:image/jpeg;base64,${Buffer.from(result.bytes).toString('base64')}`,
        mimeType: 'image/jpeg',
        size: result.bytes.byteLength,
        width: result.width,
        height: result.height,
        capturedAt: now(),
      })
      keep(cacheKey, loaded)
      return loaded
    })
    return yield* sharedLoad(inFlight, requestKey, gate.run(
      takeCapture,
      () => latestKey.set(sourceId, requestKey),
    ))
  })
  const load = (sourceId: string, refresh: boolean) => Effect.suspend(() => {
    if (refresh) {
      return sharedLoad(forcedRefreshes, sourceId, Effect.suspend(() => {
        removeSourceCache(sourceId)
        return loadCapture(sourceId, true)
      }))
    }
    const forced = forcedRefreshes.get(sourceId)
    return forced ? Deferred.await(forced) : loadCapture(sourceId, false)
  })
  const open = Effect.fnUntraced(function* (sourceId: string) {
    const resolved = yield* resolveSource(sourceId)
    if (!resolved) return false
    return yield* Effect.tryPromise({
      try: () => openPath(resolved.path),
      catch: (cause) => new LocalHtmlSourceNotOpened({ cause }),
    }).pipe(
      Effect.map((problem) => problem === ''),
      Effect.orElseSucceed(() => false),
    )
  })

  return Object.freeze({
    recognize: (text) => sources.recognize(text),
    load: (sourceId, refresh = false) => Effect.runPromise(load(sourceId, refresh)),
    open: (sourceId) => Effect.runPromise(open(sourceId)),
    close() {
      cache.clear()
      inFlight.clear()
      forcedRefreshes.clear()
      latestKey.clear()
      gate.close(new LocalHtmlPreviewClosed())
      sources.close()
    },
  })
}

const sharedLoad = (
  loads: SharedLoads,
  key: string,
  load: Effect.Effect<LocalHtmlPreviewCapture, LocalHtmlLoadFailure>,
) => Effect.suspend(() => {
  const running = loads.get(key)
  if (running) return Deferred.await(running)
  const shared = Deferred.makeUnsafe<LocalHtmlPreviewCapture, LocalHtmlLoadFailure>()
  loads.set(key, shared)
  return Effect.onExit(load, (exit) => Effect.sync(() => {
    if (loads.get(key) === shared) loads.delete(key)
    Deferred.doneUnsafe(shared, exit)
  }))
})

function isUsableCapture({ bytes, width, height }: LocalHtmlPageCapture): boolean {
  return hasJpegEnvelope(bytes)
    && bytes.byteLength <= LOCAL_HTML_PREVIEW_IMAGE_LIMITS.maxBytes
    && Number.isSafeInteger(width) && width > 0
    && width <= LOCAL_HTML_PREVIEW_IMAGE_LIMITS.maxWidth
    && Number.isSafeInteger(height) && height > 0
    && height <= LOCAL_HTML_PREVIEW_IMAGE_LIMITS.maxHeight
}
