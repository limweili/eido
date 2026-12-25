import { randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Data, Effect } from 'effect'
import { BrowserWindow } from 'electron'
import { callsFailingAs } from '../src/shared/promiseBoundary'
import type { LocalHtmlPageCapturer } from './localHtmlPreviewService'

const WIDTH = 1200
const HEIGHT = 675
const CAPTURE_TIMEOUT_MS = 8_000

type CaptureWindow = Readonly<{
  webContents: Readonly<{
    session: Readonly<{
      enableNetworkEmulation(options: { offline: boolean }): void
      setPermissionCheckHandler(handler: () => boolean): void
      setPermissionRequestHandler(handler: (
        contents: unknown,
        permission: string,
        callback: (allowed: boolean) => void,
      ) => void): void
      webRequest: Readonly<{
        onBeforeRequest(
          filter: { urls: string[] },
          listener: (details: { url: string }, callback: (decision: { cancel: boolean }) => void) => void,
        ): void
      }>
    }>
    on(event: 'will-navigate', listener: (event: { preventDefault(): void }) => void): void
    setWindowOpenHandler(handler: () => { action: 'deny' }): void
    capturePage(): Promise<Readonly<{
      getSize(): { width: number; height: number }
      toJPEG(quality: number): Buffer
    }>>
    getTitle(): string
  }>
  loadFile(path: string): Promise<void>
  isDestroyed(): boolean
  destroy(): void
}>

export class LocalHtmlCaptureTimedOut extends Data.TaggedError('LocalHtmlCaptureTimedOut') {
  override readonly message = 'Local HTML preview capture timed out'
}

export class LocalHtmlPageNotRendered extends Data.TaggedError('LocalHtmlPageNotRendered')<{
  cause: unknown
}> {}

class CaptureResourceUnreadable extends Data.TaggedError('CaptureResourceUnreadable')<{
  cause: unknown
}> {}

export function createElectronLocalHtmlPageCapturer({
  createWindow = (options) => new BrowserWindow(options as Electron.BrowserWindowConstructorOptions) as unknown as CaptureWindow,
  deadlineMs = CAPTURE_TIMEOUT_MS,
}: Readonly<{
  createWindow?: (options: unknown) => CaptureWindow
  deadlineMs?: number
}> = {}): LocalHtmlPageCapturer {
  const openWindow = Effect.sync(() => createWindow({
    show: false,
    width: WIDTH,
    height: HEIGHT,
    backgroundColor: '#ffffff',
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      javascript: false,
      spellcheck: false,
      webSecurity: true,
      offscreen: true,
      backgroundThrottling: false,
      partition: `local-html-preview-${randomUUID()}`,
    },
  }))
  const capture = Effect.fnUntraced(function* (window: CaptureWindow, sourcePath: string) {
    isolate(window, path.dirname(sourcePath))
    const image = yield* rendered(() => window.loadFile(sourcePath)).pipe(
      Effect.andThen(rendered(() => window.webContents.capturePage())),
      Effect.timeoutOrElse({
        duration: deadlineMs,
        orElse: () => Effect.fail(new LocalHtmlCaptureTimedOut()),
      }),
    )
    const size = image.getSize()
    const bytes = boundedJpeg(image)
    const title = window.webContents.getTitle().trim()
    return Object.freeze({
      bytes: Uint8Array.from(bytes),
      ...(title ? { title } : {}),
      width: size.width,
      height: size.height,
    })
  })
  return (sourcePath) => Effect.runPromise(Effect.acquireUseRelease(
    openWindow,
    (window) => capture(window, sourcePath),
    (window) => Effect.sync(() => {
      if (!window.isDestroyed()) window.destroy()
    }),
  ))
}

const rendered = callsFailingAs(LocalHtmlPageNotRendered)

function isolate(window: CaptureWindow, resourceRoot: string): void {
  const allowedResourceCache = new Map<string, Promise<boolean>>()
  const isolatedSession = window.webContents.session
  isolatedSession.enableNetworkEmulation({ offline: true })
  isolatedSession.setPermissionCheckHandler(() => false)
  isolatedSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  isolatedSession.webRequest.onBeforeRequest({ urls: ['<all_urls>', 'file:///*'] }, (details, callback) => {
    let decision = allowedResourceCache.get(details.url)
    if (!decision) {
      decision = Effect.runPromise(allowedCaptureResource(details.url, resourceRoot))
      allowedResourceCache.set(details.url, decision)
    }
    void decision.then((allowed) => callback({ cancel: !allowed }))
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
}

function boundedJpeg(image: Readonly<{ toJPEG(quality: number): Buffer }>): Buffer {
  let bytes = image.toJPEG(82)
  for (const quality of [70, 55, 40]) {
    if (bytes.byteLength <= 700_000) break
    bytes = image.toJPEG(quality)
  }
  return bytes
}

const allowedCaptureResource = (value: string, resourceRoot: string) => Effect.tryPromise({
  try: async () => {
    const url = new URL(value)
    if (url.protocol === 'data:' || url.protocol === 'about:') return true
    if (url.protocol !== 'file:') return false
    const canonicalPath = await realpath(fileURLToPath(url))
    const relative = path.relative(resourceRoot, canonicalPath)
    return relative === ''
      || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
  },
  catch: (cause) => new CaptureResourceUnreadable({ cause }),
}).pipe(Effect.orElseSucceed(() => false))
