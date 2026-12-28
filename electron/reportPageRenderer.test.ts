import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MAX_PAGE_MARKUP, createReportPageRenderer } from './reportPageRenderer'
import { MAX_RENDERED_PAGE } from './workspaceBridgeContract'

vi.mock('electron', () => ({ BrowserWindow: class {} }))

const page = '<h1>Report</h1><script>draw()</script>'

function fakeWindow(read: () => Promise<unknown>) {
  const events = new Map<string, (event: { preventDefault(): void }) => void>()
  const calls: string[] = []
  const fake: { served?: { allowed: boolean; status: number; text: string; policy: string | null } } = {}
  const seen: {
    options?: unknown
    request?: (details: { url: string }, callback: (decision: { cancel: boolean }) => void) => void
    serve?: (request: { url: string }) => Promise<Response>
    permission?: (contents: unknown, permission: string, callback: (allowed: boolean) => void) => void
    open?: () => { action: 'deny' }
  } = {}
  const session = {
    enableNetworkEmulation: vi.fn(),
    setProxy: vi.fn(async () => { calls.push('proxy') }),
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(handler => { seen.permission = handler }),
    on: vi.fn((name, listener) => { events.set(name, listener) }),
    protocol: { handle: vi.fn((_scheme, handler) => { seen.serve = handler }) },
    webRequest: { onBeforeRequest: vi.fn(listener => { seen.request = listener }) },
  }
  const window = {
    webContents: {
      session,
      on: vi.fn((name, listener) => { events.set(name, listener) }),
      setWindowOpenHandler: vi.fn(handler => { seen.open = handler }),
      setWebRTCIPHandlingPolicy: vi.fn(),
      setAudioMuted: vi.fn(),
      executeJavaScriptInIsolatedWorld: vi.fn(read),
      forcefullyCrashRenderer: vi.fn(),
    },
    loadURL: vi.fn(async (url: string) => {
      calls.push('load')
      let allowed = false
      seen.request!({ url }, ({ cancel }) => { allowed = !cancel })
      const response = await seen.serve!({ url })
      fake.served = { allowed, status: response.status, text: await response.text(), policy: response.headers.get('content-security-policy') }
    }),
    isDestroyed: () => false,
    destroy: vi.fn(),
  }
  const createWindow = vi.fn((options: unknown) => { seen.options = options; return window as never })
  Object.assign(fake, { window, session, events, calls, seen, createWindow })
  return fake as typeof fake & { window: typeof window; session: typeof session; events: typeof events; calls: typeof calls; seen: typeof seen; createWindow: typeof createWindow }
}

afterEach(() => { vi.useRealTimers() })

describe('drawing a saved report', () => {
  it('returns what the page drew, from a window that can reach nothing', async () => {
    const fake = fakeWindow(async () => '<html>drawn</html>')
    await expect(createReportPageRenderer({ createWindow: fake.createWindow })(page)).resolves.toBe('<html>drawn</html>')
    const { seen, session, window, events } = fake
    expect(seen.options).toMatchObject({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false },
    })
    expect(seen.options).not.toHaveProperty('webPreferences.preload')
    expect(seen.options).toHaveProperty('webPreferences.partition', 'report-page')
    expect(seen.options).toHaveProperty('webPreferences.additionalArguments', ['--blink-settings=dnsPrefetchingEnabled=false'])
    expect(session.enableNetworkEmulation).toHaveBeenCalledWith({ offline: true })
    expect(fake.calls).toEqual(['proxy', 'load'])
    expect(session.setProxy).toHaveBeenCalledWith({ mode: 'fixed_servers', proxyRules: '127.0.0.1:1', proxyBypassRules: '<-loopback>' })
    const address = (window.loadURL.mock.calls as unknown as string[][])[0][0]
    expect(address).toBe('report://page-1/')
    expect(fake.served).toMatchObject({ allowed: true, status: 200, text: page })
    expect(fake.served!.policy).toMatch(/^sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' report:; style-src 'unsafe-inline' report:; img-src data: blob: report:; font-src data:; base-uri 'none'; form-action 'none'$/)
    const allowed = (url: string) => { let cancel = false; seen.request!({ url }, decision => { cancel = decision.cancel }); return !cancel }
    for (const url of ['data:image/png;base64,AA', 'blob:null/1']) expect(allowed(url), url).toBe(true)
    for (const url of ['https://example.org/', 'http://127.0.0.1/', 'file:///etc/passwd', 'ws://example.org', 'eido://app/', address, 'report://page-2/']) {
      expect(allowed(url), url).toBe(false)
    }
    expect((await seen.serve!({ url: address })).status).toBe(404)
    const answer = vi.fn()
    seen.permission!(null, 'geolocation', answer)
    expect(answer).toHaveBeenCalledWith(false)
    expect(seen.open!()).toEqual({ action: 'deny' })
    for (const name of ['will-download', 'will-navigate', 'will-frame-navigate']) {
      const preventDefault = vi.fn()
      events.get(name)!({ preventDefault })
      expect(preventDefault, name).toHaveBeenCalledOnce()
    }
    expect(window.webContents.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith('disable_non_proxied_udp')
    expect(window.destroy).toHaveBeenCalledOnce()
    expect(window.webContents.forcefullyCrashRenderer).not.toHaveBeenCalled()
  })

  it('draws one page at a time and seals the shared session once', async () => {
    let finish: (html: string) => void = () => {}
    const fake = fakeWindow(() => new Promise(resolve => { finish = resolve as never }))
    const render = createReportPageRenderer({ createWindow: fake.createWindow })
    const first = render(page)
    await vi.waitFor(() => expect(fake.window.webContents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1))
    const second = render('<h1>Second</h1>')
    await expect(first).resolves.toBeUndefined()
    expect(fake.window.destroy).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(fake.window.webContents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(2))
    finish('<h1>Second</h1>')
    await expect(second).resolves.toBe('<h1>Second</h1>')
    expect(fake.session.setProxy).toHaveBeenCalledTimes(1)
    expect(fake.session.protocol.handle).toHaveBeenCalledTimes(1)
  })

  it('serves a page its own files and puts them in the drawn page', async () => {
    const page = path.resolve('My Report', 'pages', 'report.html')
    const folder = path.dirname(page)
    const logo = path.join(folder, 'logo.svg')
    const read = vi.fn(async (file: string) => file === logo ? { mime: 'image/svg+xml', bytes: Buffer.from('<svg/>') } : null)
    const at = (name: string) => 'report://page-1' + pathToFileURL(path.join(folder, name)).pathname
    const answers: unknown[] = [
      { size: 10, images: [at('logo.svg'), at('gone.png')], css: [], scripts: [at('gone.js')] },
      '<html>filled</html>',
    ]
    const served: number[] = []
    const fake = fakeWindow(async () => {
      for (const url of [at('logo.svg'), at('gone.png'), at('logo.svg').replace('page-1', 'page-2')]) {
        served.push((await fake.seen.serve!({ url })).status)
      }
      return answers.shift()
    })
    await expect(createReportPageRenderer({ createWindow: fake.createWindow })('<img src="logo.svg">', { path: page, read }))
      .resolves.toBe('<html>filled</html>')
    expect((fake.window.loadURL.mock.calls as unknown as string[][])[0][0]).toBe(at('report.html'))
    expect(served.slice(0, 3)).toEqual([200, 404, 404])
    expect(read.mock.calls.map(([file]) => file).sort()).toEqual([path.join(folder, 'gone.js'), path.join(folder, 'gone.png'), logo].sort())
    const scripts = fake.window.webContents.executeJavaScriptInIsolatedWorld.mock.calls as unknown as [number, { code: string }[]][]
    expect(scripts[1][1][0].code).toContain(JSON.stringify({
      data: ['data:image/svg+xml;base64,' + Buffer.from('<svg/>').toString('base64')], images: [0, -1], css: [], scripts: [false],
    }))
  })

  it('stops reading for a page once it is drawn', async () => {
    const file = path.resolve('site', 'index.html')
    const images = Array.from({ length: 40 }, (_, index) => 'report://page-1' + pathToFileURL(path.resolve('site', index + '.png')).pathname)
    const read = vi.fn(() => new Promise<null>(resolve => setTimeout(resolve, 60, null)))
    const fake = fakeWindow(async () => ({ size: 0, images, css: [], scripts: [] }))
    await expect(createReportPageRenderer({ createWindow: fake.createWindow, deadlineMs: 30 })(page, { path: file, read })).resolves.toBeUndefined()
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(read).toHaveBeenCalledTimes(8)
  })

  it('counts what a page is made of apart from the pictures in it', async () => {
    const picture = '<img src="data:image/png;base64,' + 'A'.repeat(MAX_PAGE_MARKUP) + '">'
    const draw = (html: string) => createReportPageRenderer({ createWindow: fakeWindow(async () => html).createWindow })(page)
    await expect(draw(picture)).resolves.toBe(picture)
    await expect(draw('<b>'.repeat(MAX_PAGE_MARKUP / 3 + 1))).resolves.toBeUndefined()
  })

  it('hands out the text of a page only once while it is drawn', async () => {
    const again: number[] = []
    const fake = fakeWindow(async () => {
      again.push((await fake.seen.serve!({ url: 'report://page-1/' })).status)
      return '<p>drawn</p>'
    })
    await createReportPageRenderer({ createWindow: fake.createWindow })(page)
    expect(again).toEqual([404])
  })

  it.each([
    { size: 0, images: [1], css: [], scripts: [] }, { size: 0, images: [], css: [{}], scripts: [] }, { images: [], css: [], scripts: [] }, null,
  ])('ignores a request for files that is not shaped like one: %j', async request => {
    const fake = fakeWindow(async () => request)
    await expect(createReportPageRenderer({ createWindow: fake.createWindow })(page)).resolves.toBeUndefined()
    expect(fake.window.webContents.executeJavaScriptInIsolatedWorld).toHaveBeenCalledTimes(1)
  })

  it('gives up on a page that never finishes and still closes its window', async () => {
    vi.useFakeTimers()
    const fake = fakeWindow(() => new Promise(() => {}))
    const result = createReportPageRenderer({ createWindow: fake.createWindow, deadlineMs: 50 })(page)
    await vi.advanceTimersByTimeAsync(50)
    await expect(result).resolves.toBeUndefined()
    expect(fake.window.webContents.forcefullyCrashRenderer).toHaveBeenCalledOnce()
    expect(fake.window.destroy).toHaveBeenCalledOnce()
  })

  it.each([
    ['is too large', async () => 'x'.repeat(MAX_RENDERED_PAGE + 1)],
    ['is not text', async () => ({ html: 'x' })],
    ['fails', async () => { throw Error('gone') }],
  ])('shows the page as written when the result %s', async (_, read) => {
    const fake = fakeWindow(read)
    await expect(createReportPageRenderer({ createWindow: fake.createWindow })(page)).resolves.toBeUndefined()
    expect(fake.window.destroy).toHaveBeenCalledOnce()
  })
})
