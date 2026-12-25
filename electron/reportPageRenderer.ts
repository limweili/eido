import { BrowserWindow } from 'electron'

const DEADLINE_MS = 6_000
const MAX_RENDERED = 4 * 1024 * 1024
const POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'"

const READ_PAGE = `new Promise(done => {
  const start = performance.now()
  let changed = start
  new MutationObserver(() => { changed = performance.now() })
    .observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  const drawings = document.getElementsByTagName('canvas')
  const timer = setInterval(() => {
    const now = performance.now()
    if (now - start < 3000 && (now - changed < 250 || (drawings.length && now - start < 1500))) return
    clearInterval(timer)
    for (const canvas of [...drawings]) {
      try {
        const image = document.createElement('img')
        const box = canvas.getBoundingClientRect()
        image.src = canvas.toDataURL('image/png')
        image.alt = canvas.getAttribute('aria-label') || canvas.textContent.trim() || 'Chart'
        image.className = canvas.className
        image.style.cssText = canvas.style.cssText
        image.style.width = box.width + 'px'
        image.style.height = 'auto'
        canvas.replaceWith(image)
      } catch {}
    }
    const html = document.documentElement.outerHTML
    done(html.length <= ${MAX_RENDERED} ? html : undefined)
  }, 50)
})`

type RenderSession = Readonly<{
  enableNetworkEmulation(options: { offline: boolean }): void
  setProxy(config: { mode: 'fixed_servers'; proxyRules: string; proxyBypassRules: string }): Promise<void>
  setPermissionCheckHandler(handler: () => boolean): void
  setPermissionRequestHandler(handler: (contents: unknown, permission: string, callback: (allowed: boolean) => void) => void): void
  on(event: 'will-download', listener: (event: { preventDefault(): void }) => void): void
  protocol: Readonly<{ handle(scheme: string, handler: (request: { url: string }) => Response): void }>
  webRequest: Readonly<{
    onBeforeRequest(listener: (details: { url: string }, callback: (decision: { cancel: boolean }) => void) => void): void
  }>
}>

type RenderWindow = Readonly<{
  webContents: Readonly<{
    session: RenderSession
    on(event: 'will-navigate' | 'will-frame-navigate', listener: (event: { preventDefault(): void }) => void): void
    setWindowOpenHandler(handler: () => { action: 'deny' }): void
    setWebRTCIPHandlingPolicy(policy: 'disable_non_proxied_udp'): void
    setAudioMuted(muted: boolean): void
    executeJavaScriptInIsolatedWorld(worldId: number, scripts: { code: string }[]): Promise<unknown>
    forcefullyCrashRenderer(): void
  }>
  loadURL(url: string): Promise<void>
  isDestroyed(): boolean
  destroy(): void
}>

export function createReportPageRenderer({
  createWindow = options => new BrowserWindow(options as Electron.BrowserWindowConstructorOptions) as unknown as RenderWindow,
  deadlineMs = DEADLINE_MS,
}: Readonly<{ createWindow?: (options: unknown) => RenderWindow; deadlineMs?: number }> = {}) {
  const pages = new Map<string, string>()
  let sealed: Promise<void> | undefined
  let count = 0
  let stop: (() => void) | undefined

  function seal(session: RenderSession) {
    session.enableNetworkEmulation({ offline: true })
    session.setPermissionCheckHandler(() => false)
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    session.on('will-download', event => event.preventDefault())
    session.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !pages.has(url) && !/^(?:data|blob):/i.test(url) }))
    session.protocol.handle('report', ({ url }) => new Response(pages.get(url) ?? null, {
      status: pages.has(url) ? 200 : 404,
      headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': POLICY },
    }))
    return session.setProxy({ mode: 'fixed_servers', proxyRules: '127.0.0.1:1', proxyBypassRules: '<-loopback>' })
  }

  return async (html: string): Promise<string | undefined> => {
    stop?.()
    const address = 'report://page-' + ++count + '/'
    let window: RenderWindow | undefined
    let timer: NodeJS.Timeout | undefined
    let finished = false
    const ended = new Promise<undefined>(resolve => {
      stop = () => resolve(undefined)
      timer = setTimeout(stop, deadlineMs)
    })
    const end = stop
    try {
      pages.set(address, html)
      window = createWindow({
        show: false,
        width: 720,
        height: 4_000,
        webPreferences: {
          sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false,
          disableDialogs: true, spellcheck: false, offscreen: true, backgroundThrottling: false,
          partition: 'report-page',
        },
      })
      const { webContents } = window
      webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
      webContents.setAudioMuted(true)
      webContents.on('will-navigate', event => event.preventDefault())
      webContents.on('will-frame-navigate', event => event.preventDefault())
      const open = window
      const drawn = await Promise.race([
        (async () => {
          await (sealed ??= seal(webContents.session))
          await open.loadURL(address)
          const result = await webContents.executeJavaScriptInIsolatedWorld(1_001, [{ code: READ_PAGE }])
          finished = true
          return result
        })(),
        ended,
      ])
      return typeof drawn === 'string' && drawn.length <= MAX_RENDERED ? drawn : undefined
    } catch { return undefined }
    finally {
      clearTimeout(timer)
      if (stop === end) stop = undefined
      pages.delete(address)
      if (window && !window.isDestroyed()) {
        if (!finished) try { window.webContents.forcefullyCrashRenderer() } catch { }
        window.destroy()
      }
    }
  }
}
