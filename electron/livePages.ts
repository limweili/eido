import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { createReportPageAssets, reportPageAddress, reportPageFile, type ReportPageSource } from './reportPageAssets'
import { externalUrlForWindowOpen } from './security'
import { NO_NAME_LOOKUPS_ARGUMENT } from './shellPolicy'

export const LIVE_PAGE_PARTITION = 'report-page'
const KEPT_PAGES = 8
const RENEW_FILES_AFTER_MS = 5_000
const LINK_AFTER_INPUT_MS = 1_000
const WORK_PER_SECOND = 1_000
const MAX_WORK_AT_ONCE = 5_000
const LETTERS_PER_WORK = 2_000
const CHECK_EVERY_MS = 50
const LATE_MS = 250
const LATE_TWICE_WITHIN_MS = 2_000
const MAX_MEMORY_GROWTH = 700 * 1024 * 1024
const MAX_PAGE_MEMORY = 1024 * 1024 * 1024
const ADDRESS_REFUSED = -33
const beforeEachPage = (origin: string) => `(() => {
  for (const name of Object.getOwnPropertyNames(globalThis)) if (/^(?:webkit)?RTC/.test(name)) delete globalThis[name];
  for (const name of Object.keys(console)) if (typeof console[name] === 'function') console[name] = () => {};
  for (const name of ['SharedWorker', 'showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker']) delete globalThis[name];
  for (const name of ['Navigator', 'WorkerNavigator']) if (globalThis[name]) delete globalThis[name].prototype.locks;
  const ask = globalThis.open;
  let pressedAt = -Infinity;
  for (const press of ['pointerup', 'click', 'keydown']) globalThis.addEventListener?.(press, event => { if (event.isTrusted) pressedAt = event.timeStamp }, true);
  globalThis.navigation?.addEventListener('navigate', event => {
    const { url } = event.destination;
    if (/^(?:about|blob|data):/i.test(url) || url.startsWith('${origin}/')) return;
    if (globalThis.top !== globalThis && !event.userInitiated && event.timeStamp - pressedAt > ${LINK_AFTER_INPUT_MS}) return;
    event.preventDefault();
    ask(url);
  });
})()`
const ATTACH_WORKERS = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }
const POLICY = [
  'sandbox allow-scripts allow-forms allow-popups allow-same-origin',
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  'media-src data: blob:',
  'worker-src blob:',
  "frame-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')
const LIMITS = {
  'content-security-policy': POLICY,
  'connection-allowlist': '(response-origin)',
  'permissions-policy': 'usb=(), hid=(), serial=(), bluetooth=()',
  'x-content-type-options': 'nosniff',
}

const SEALED = Object.freeze({
  partition: LIVE_PAGE_PARTITION,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  disableDialogs: true,
  disablePopups: false,
  navigateOnDragDrop: false,
  spellcheck: false,
})

type Preventable = { preventDefault(): void }

type PageRequest = { url: string; webContentsId?: number }

type PageSession = Readonly<{
  enableNetworkEmulation(options: { offline: boolean }): void
  setProxy(config: { mode: 'fixed_servers'; proxyRules: string; proxyBypassRules: string }): Promise<void>
  clearStorageData(options: { origin: string }): Promise<void>
  setPermissionCheckHandler(handler: (contents: { id: number } | null) => boolean): void
  setPermissionRequestHandler(handler: (contents: { id: number } | null, permission: string, callback: (allowed: boolean) => void) => void): void
  on(event: 'will-download', listener: (event: Preventable) => void): unknown
  protocol: Readonly<{ handle(scheme: string, handler: (request: { url: string }) => Promise<Response>): void }>
  webRequest: Readonly<{
    onBeforeRequest(listener: (details: PageRequest, callback: (decision: { cancel: boolean }) => void) => void): void
  }>
}>

type PageInput = Readonly<{ type: string; key: string; isAutoRepeat?: boolean; isComposing?: boolean }>

type PageGuest = Readonly<{
  id: number
  mainFrame: Readonly<{ processId: number }>
  debugger: Readonly<{
    attach(version: string): void
    sendCommand(method: string, parameters?: object, sessionId?: string): Promise<unknown>
    on(event: 'message', listener: (event: unknown, method: string, parameters: { sessionId?: string }) => void): unknown
    on(event: 'detach', listener: () => void): unknown
  }>
  forcefullyCrashRenderer(): void
  getOSProcessId(): number
  navigationHistory: Readonly<{ clear(): void }>
  getURL(): string
  loadURL(url: string): Promise<void>
  isDestroyed(): boolean
  setWebRTCIPHandlingPolicy(policy: 'disable_non_proxied_udp'): void
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void
  on(event: 'will-navigate', listener: (event: Preventable & { url: string }) => void): unknown
  on(event: 'input-event', listener: (event: unknown, input: { type: string }) => void): unknown
  on(event: 'before-input-event', listener: (event: unknown, input: PageInput) => void): unknown
  on(event: 'console-message', listener: (details: { message: string }) => void): unknown
  on(event: 'page-title-updated' | 'update-target-url', listener: (event: unknown, text: string) => void): unknown
  on(event: 'page-favicon-updated', listener: (event: unknown, icons: string[]) => void): unknown
  on(event: 'did-frame-navigate', listener: (
    event: unknown, url: string, status: number, statusText: string, isMainFrame: boolean, processId: number,
  ) => void): unknown
  on(event: 'did-fail-load', listener: (event: unknown, error: number, text: string, url: string, isMainFrame: boolean) => void): unknown
  on(event: 'did-start-navigation', listener: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void): unknown
  on(event: 'did-start-loading' | 'did-change-theme-color' | 'destroyed', listener: () => void): unknown
}>

type PageHost = Readonly<{
  on(event: 'will-attach-webview', listener: (event: Preventable, preferences: object, params: Record<string, string>) => void): unknown
  on(event: 'did-attach-webview', listener: (event: unknown, guest: PageGuest) => void): unknown
  sendInputEvent(input: { type: 'keyDown' | 'keyUp'; keyCode: string }): void
}>

type LivePage = {
  readonly html: string
  readonly source?: ReportPageSource
  assets: ReturnType<typeof createReportPageAssets>
  olderAssets?: ReturnType<typeof createReportPageAssets>
  renewedAt: number
  safe: boolean
  emptied?: Promise<void>
}

type ProcessMemory = Readonly<{ pid: number; memory: Readonly<{ workingSetSize: number; privateBytes?: number }> }>

type PageView = { origin: string; ready: Promise<boolean>; settle(safe: boolean): void; stop?(): void; countedAt: number; work: number }

export function createLivePages({ session, confirmOpenLink, openExternal, processes, now = Date.now, memory = () => process.memoryUsage.rss() }: Readonly<{
  session: PageSession
  confirmOpenLink(url: string): Promise<boolean>
  openExternal(url: string): Promise<void>
  processes(): readonly ProcessMemory[]
  now?: () => number
  memory?: () => number
}>) {
  const pages = new Map<string, LivePage>()
  const views = new Map<number, PageView>()
  const originOf = (url: string) => /^report:\/\/page-[0-9a-f]{32}(?=\/)/.exec(url)?.[0] ?? ''

  session.enableNetworkEmulation({ offline: true })
  session.setPermissionCheckHandler(contents => {
    countFor(contents)
    return false
  })
  session.setPermissionRequestHandler((contents, _permission, callback) => {
    countFor(contents)
    callback(false)
  })
  session.on('will-download', event => event.preventDefault())
  session.webRequest.onBeforeRequest((request, callback) => {
    void allow(request).then(allowed => callback({ cancel: !allowed }), () => callback({ cancel: true }))
  })
  session.protocol.handle('report', async ({ url }) => await respond(url) ?? new Response(null, { status: 404, headers: LIMITS }))
  const sealed = session.setProxy({ mode: 'fixed_servers', proxyRules: '127.0.0.1:1', proxyBypassRules: '<-loopback>' })

  function viewOf(id: number): PageView {
    const known = views.get(id)
    if (known) return known
    let settle: (safe: boolean) => void = () => undefined
    const ready = new Promise<boolean>(resolve => { settle = resolve })
    const view = { origin: '', ready, settle, countedAt: now(), work: 0 }
    views.set(id, view)
    return view
  }

  function count(view: PageView, letters = 0) {
    const done = (now() - view.countedAt) / 1_000 * WORK_PER_SECOND
    view.countedAt = now()
    view.work = Math.max(0, view.work - done) + 1 + letters / LETTERS_PER_WORK
    if (view.work > MAX_WORK_AT_ONCE) view.stop?.()
  }

  function countFor(contents: { id: number } | null) {
    const view = contents && views.get(contents.id)
    if (view) count(view)
  }

  function pageMemory(guest: PageGuest) {
    if (guest.isDestroyed()) return 0
    const id = guest.getOSProcessId()
    const used = processes().find(({ pid }) => pid === id)?.memory
    return used ? (used.privateBytes ?? used.workingSetSize) * 1024 : 0
  }

  function stopWhenTooHeavy(guest: PageGuest, stop: () => void) {
    let checkedAt = now()
    let lateAt = -Infinity
    const memoryBefore = memory()
    const timer = setInterval(() => {
      const late = now() - checkedAt - CHECK_EVERY_MS > LATE_MS
      const again = checkedAt - lateAt < LATE_TWICE_WITHIN_MS
      checkedAt = now()
      if (memory() - memoryBefore > MAX_MEMORY_GROWTH || pageMemory(guest) > MAX_PAGE_MEMORY) stop()
      if (!late) return
      if (again) stop()
      lateAt = checkedAt
    }, CHECK_EVERY_MS)
    return () => clearInterval(timer)
  }

  async function allow({ url, webContentsId }: PageRequest): Promise<boolean> {
    if (webContentsId === undefined) return false
    const view = viewOf(webContentsId)
    count(view)
    if (/^(?:data|blob):/i.test(url)) return true
    const origin = originOf(url)
    const page = pages.get(origin)
    if (!page || view.origin !== origin) return false
    if (!await view.ready) return false
    page.safe = true
    return true
  }

  function renewWhenOld(page: LivePage | undefined): boolean {
    if (!page || now() - page.renewedAt <= RENEW_FILES_AFTER_MS) return false
    renew(page)
    return true
  }

  function closeFiles(page: LivePage) {
    page.assets.close()
    page.olderAssets?.close()
    page.renewedAt = -Infinity
  }

  function renew(page: LivePage) {
    page.olderAssets?.close()
    page.olderAssets = page.assets
    page.assets = createReportPageAssets(page.source)
    page.renewedAt = now()
  }

  function forgetOldPages() {
    const shown = new Set([...views.values()].map(view => view.origin))
    for (const [origin, page] of [...pages].filter(([origin]) => !shown.has(origin)).slice(0, -KEPT_PAGES)) {
      closeFiles(page)
      pages.delete(origin)
    }
  }

  async function respond(url: string): Promise<Response | undefined> {
    const page = pages.get(originOf(url))
    if (!page?.safe) return undefined
    const isPage = page.source ? reportPageFile(url) === path.resolve(page.source.path) : new URL(url).pathname === '/'
    const asset = isPage ? undefined : await page.assets.serve(url)
    if (!isPage && !asset) return undefined
    return new Response(asset ? new Uint8Array(asset.bytes) : page.html, {
      headers: { ...LIMITS, 'content-type': asset?.mime ?? 'text/html; charset=utf-8' },
    })
  }

  function protect(guest: PageGuest, host: PageHost, address: string) {
    let touchedAt = -Infinity
    let asking = false
    const view = viewOf(guest.id)
    const fileOf = (url: string) => originOf(url) + ' ' + (reportPageFile(url) ?? url.replace(/[?#].*/s, ''))
    const opened = new Set([fileOf(address)])
    view.origin = originOf(address)
    const stop = () => {
      view.settle(false)
      if (!guest.isDestroyed()) guest.forcefullyCrashRenderer()
    }
    view.stop = stop
    renewWhenOld(pages.get(view.origin))
    const freshen = () => {
      const renewed = renewWhenOld(pages.get(view.origin))
      if (renewed) for (const cacheDisabled of [true, false]) void guest.debugger.sendCommand('Network.setCacheDisabled', { cacheDisabled }).catch(() => undefined)
      return renewed
    }
    const endCheck = stopWhenTooHeavy(guest, stop)
    const sealWorker = async (worker: string) => {
      try {
        await guest.debugger.sendCommand('Runtime.evaluate', { expression: beforeEachPage(view.origin) }, worker)
        await guest.debugger.sendCommand('Target.setAutoAttach', ATTACH_WORKERS, worker)
      } finally {
        await guest.debugger.sendCommand('Runtime.runIfWaitingForDebugger', {}, worker)
      }
    }
    const seal = async () => {
      guest.debugger.on('detach', stop)
      guest.debugger.on('message', (_event, method, { sessionId }) => {
        if (method !== 'Target.attachedToTarget' || !sessionId) return
        count(view)
        void sealWorker(sessionId).catch(() => undefined)
      })
      guest.debugger.attach('1.3')
      await guest.debugger.sendCommand('Page.enable')
      await guest.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: beforeEachPage(view.origin) })
      await guest.debugger.sendCommand('Target.setAutoAttach', ATTACH_WORKERS)
      await pages.get(view.origin)?.emptied
      view.settle(true)
      await guest.loadURL(address).catch(() => undefined)
      if (!guest.isDestroyed()) guest.navigationHistory.clear()
    }
    void seal().catch(stop)
    guest.on('destroyed', () => {
      endCheck()
      view.settle(false)
      views.delete(guest.id)
      const page = pages.get(view.origin)
      if (!page || [...views.values()].some(({ origin }) => origin === view.origin)) return
      closeFiles(page)
      page.emptied = session.clearStorageData({ origin: view.origin }).catch(() => undefined)
      pages.delete(view.origin)
      pages.set(view.origin, page)
      forgetOldPages()
    })
    guest.on('did-frame-navigate', (_event, _url, status, _statusText, isMainFrame, processId) => {
      if (isMainFrame ? status === 404 : processId !== guest.mainFrame.processId) stop()
    })
    guest.on('did-fail-load', (_event, error, _text, _url, isMainFrame) => { if (isMainFrame && error === ADDRESS_REFUSED) stop() })
    guest.on('console-message', ({ message }) => count(view, message.length))
    for (const event of ['page-title-updated', 'update-target-url'] as const) guest.on(event, (_event, text) => count(view, text.length))
    guest.on('page-favicon-updated', (_event, icons) => count(view, icons.join('').length))
    guest.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      count(view)
      if (isMainFrame && !isSameDocument) freshen()
    })
    for (const event of ['did-start-loading', 'did-change-theme-color'] as const) guest.on(event, () => count(view))
    const follow = async (url: string) => {
      if (originOf(url)) {
        if (originOf(url) !== originOf(guest.getURL())) return
        const page = pages.get(view.origin)
        const renewed = freshen()
        const found = await respond(url)
        if (page && renewed && !guest.isDestroyed()) page.renewedAt = now()
        if (!found?.headers.get('content-type')?.startsWith('text/html') || guest.isDestroyed()) return
        opened.add(fileOf(url))
        return guest.loadURL(url)
      }
      const link = externalUrlForWindowOpen(url)
      if (!link || asking || now() - touchedAt > LINK_AFTER_INPUT_MS) return
      asking = true
      try {
        if (await confirmOpenLink(link)) await openExternal(link)
      } finally {
        asking = false
        touchedAt = -Infinity
      }
    }
    const open = (url: string) => {
      count(view, url.length)
      void follow(url).catch(() => undefined)
    }
    guest.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    guest.on('input-event', (_event, { type }) => { if (/^(?:mouseUp|touchEnd|gestureTap)$/.test(type)) touchedAt = now() })
    guest.on('before-input-event', (_event, { type, key, isAutoRepeat, isComposing }) => {
      if (type !== 'keyDown' || isAutoRepeat || isComposing) return
      if (key === 'Enter') touchedAt = now()
      if (key === 'Escape') for (const type of ['keyDown', 'keyUp'] as const) host.sendInputEvent({ type, keyCode: 'Escape' })
    })
    guest.on('will-navigate', event => {
      if (opened.has(fileOf(event.url))) return count(view, event.url.length)
      event.preventDefault()
      open(event.url)
    })
    guest.setWindowOpenHandler(({ url }) => {
      open(url)
      return { action: 'deny' }
    })
  }

  return {
    async show(html: string, source?: ReportPageSource): Promise<string> {
      await sealed
      const origin = 'report://page-' + randomBytes(16).toString('hex')
      pages.set(origin, { html, source, assets: createReportPageAssets(source), renewedAt: now(), safe: false })
      forgetOldPages()
      return source ? reportPageAddress(origin, source.path) : origin + '/'
    },
    guard(host: PageHost) {
      const waiting: string[] = []
      host.on('will-attach-webview', (event, preferences, params) => {
        if (params.partition !== LIVE_PAGE_PARTITION || !pages.has(originOf(params.src ?? ''))) return event.preventDefault()
        for (const key of Object.keys(preferences)) Reflect.deleteProperty(preferences, key)
        Object.assign(preferences, SEALED, { additionalArguments: [NO_NAME_LOOKUPS_ARGUMENT] })
        waiting.push(params.src!)
        params.src = 'about:blank'
      })
      host.on('did-attach-webview', (_event, guest) => protect(guest, host, waiting.shift() ?? ''))
    },
  }
}
