import path from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { createLivePages } from './livePages'
import type { ReportPageSource } from './reportPageAssets'

const folder = path.resolve('site')

type Listener = (...values: any[]) => unknown

function emitter() {
  const listeners = new Map<string, Listener>()
  return {
    on: (event: string, listener: Listener) => listeners.set(event, listener),
    emit: (event: string, ...values: unknown[]) => listeners.get(event)?.(...values),
  }
}

function prevented(values: object = {}) {
  return { ...values, preventDefault: vi.fn() }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 5))

function desk(files: Record<string, [mime: string, text: string]> = {}) {
  const events = emitter()
  const serve = { request: undefined as unknown as (request: { url: string }) => Promise<Response> }
  const filter = { request: undefined as unknown as (details: { url: string; webContentsId?: number }, done: (decision: { cancel: boolean }) => void) => void }
  const session = {
    on: events.on,
    enableNetworkEmulation: vi.fn(),
    setProxy: vi.fn(async () => undefined),
    clearStorageData: vi.fn(async (_options: { origin: string }) => undefined),
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    protocol: { handle: (_scheme: string, handler: typeof serve.request) => { serve.request = handler } },
    webRequest: { onBeforeRequest: (listener: typeof filter.request) => { filter.request = listener } },
  }
  const confirmOpenLink = vi.fn(async (_url: string) => true)
  const openExternal = vi.fn(async (_url: string) => undefined)
  const clock = { now: 10_000, memory: 100, processes: [] as { pid: number; memory: { workingSetSize: number; privateBytes?: number } }[] }
  const pages = createLivePages({ session, confirmOpenLink, openExternal, processes: () => clock.processes, now: () => clock.now, memory: () => clock.memory * 1024 * 1024 })
  const host = Object.assign(emitter(), { sendInputEvent: vi.fn() })
  pages.guard(host)
  const source = {
    path: path.join(folder, 'page.html'),
    read: async (file: string) => {
      const found = files[path.relative(folder, file).split(path.sep).join('/')]
      return found ? { mime: found[0], bytes: Buffer.from(found[1]) } : null
    },
  }
  const attach = (params: Record<string, string>, preferences: Record<string, unknown> = {}) => {
    const event = prevented()
    host.emit('will-attach-webview', event, preferences, params)
    return { refused: event.preventDefault.mock.calls.length > 0, preferences }
  }
  let views = 0
  const open = async (address: string, sendCommand = async (_method: string, _parameters?: { source?: string }, _worker?: string): Promise<unknown> => undefined) => {
    const guestEvents = emitter()
    const debuggerEvents = emitter()
    const handlers = { popup: undefined as unknown as (details: { url: string }) => { action: string } }
    const steps: string[] = []
    const scripts: string[] = []
    const commands: [method: string, parameters?: object, worker?: string][] = []
    const guest = {
      mainFrame: { processId: 7 },
      id: views += 1, on: guestEvents.on, getURL: () => address, isDestroyed: () => false,
      debugger: {
        attach: () => { steps.push('attach') }, on: debuggerEvents.on,
        sendCommand: async (method: string, parameters?: { source?: string }, worker?: string) => {
          await sendCommand(method, parameters, worker)
          steps.push(worker ? worker + ' ' + method : method)
          commands.push([method, parameters, worker])
          if (parameters?.source) scripts.push(parameters.source)
        },
      },
      forcefullyCrashRenderer: vi.fn(), getOSProcessId: () => 70, navigationHistory: { clear: vi.fn() },
      loadURL: vi.fn(async (url: string) => { steps.push(url) }), setWebRTCIPHandlingPolicy: vi.fn(),
      setWindowOpenHandler: (handler: typeof handlers.popup) => { handlers.popup = handler },
    }
    attach({ partition: 'report-page', src: address })
    host.emit('did-attach-webview', {}, guest)
    await settle()
    return {
      guest, steps, scripts, commands, startWorker: (sessionId: string) => debuggerEvents.emit('message', {}, 'Target.attachedToTarget', { sessionId }), emit: guestEvents.emit, detach: () => debuggerEvents.emit('detach'),
      key: (key: string, more = {}) => guestEvents.emit('before-input-event', {}, { type: 'keyDown', key, ...more }),
      press: (type = 'mouseUp') => guestEvents.emit('input-event', {}, { type }),
      move: () => guestEvents.emit('input-event', {}, { type: 'mouseMove' }),
      follow: async (url: string) => {
        const event = prevented({ url })
        guestEvents.emit('will-navigate', event)
        await settle()
        return event.preventDefault.mock.calls.length > 0
      },
      popup: async (url: string) => {
        const answer = handlers.popup({ url })
        await settle()
        return answer
      },
    }
  }
  const allowed = (url: string, webContentsId?: number) => new Promise<boolean>(resolve => {
    filter.request({ url, webContentsId }, decision => resolve(!decision.cancel))
  })
  const show = async (html: string, from?: ReportPageSource) => {
    const address = await pages.show(html, from)
    const view = await open(address)
    expect(await allowed(address, view.guest.id)).toBe(true)
    return { address, view }
  }
  return { host, show, settle, pages, session, events, source, attach, open, allowed, clock, confirmOpenLink, openExternal, get: (url: string) => serve.request({ url }) }
}

describe('the sealed place where a page runs', () => {
  it('has no network, no permissions, and no downloads', async () => {
    const { session, events, allowed, show } = desk()
    expect(session.enableNetworkEmulation).toHaveBeenCalledWith({ offline: true })
    expect(session.setProxy).toHaveBeenCalledWith({ mode: 'fixed_servers', proxyRules: '127.0.0.1:1', proxyBypassRules: '<-loopback>' })
    expect(session.setPermissionCheckHandler.mock.calls[0]![0]()).toBe(false)
    const answer = vi.fn()
    session.setPermissionRequestHandler.mock.calls[0]![0]({}, 'geolocation', answer)
    expect(answer).toHaveBeenCalledWith(false)
    const download = prevented()
    events.emit('will-download', download)
    expect(download.preventDefault).toHaveBeenCalledOnce()
    const other = await show('<h1>B</h1>')
    const { address, view: { guest: { id } } } = await show('<h1>A</h1>')
    for (const url of [address, address + 'a.css', 'data:text/css,a{}', 'blob:null/1']) expect(await allowed(url, id), url).toBe(true)
    for (const url of [address, 'data:text/css,a{}']) expect(await allowed(url), url).toBe(false)
    for (const url of [
      'https://example.test/', 'http://127.0.0.1/', 'ws://example.test/', 'file:///C:/secret.txt', 'eido://app/index.html',
      'report://page-' + '0'.repeat(32) + '/', 'report://page-1/', address.replace('report:', 'https:'), other.address,
    ]) expect(await allowed(url, id), url).toBe(false)
  })

  it('waits for the closed proxy before it shows a page', async () => {
    let close: (() => void) | undefined
    const { session } = desk()
    session.setProxy.mockReturnValue(new Promise(resolve => { close = () => resolve(undefined) }))
    const pages = createLivePages({ session, confirmOpenLink: async () => true, openExternal: async () => undefined, processes: () => [] })
    const shown = vi.fn()
    const showing = pages.show('<h1>A</h1>').then(shown)
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(shown).not.toHaveBeenCalled()
    close!()
    await showing
    expect(shown).toHaveBeenCalledOnce()
  })

  it('serves the page, its own files and missing files with a policy that names no web address', async () => {
    const { show, source, get } = desk({ 'css/a.css': ['text/css', 'a{}'], 'two.html': ['text/html', '<h1>Two</h1>'] })
    const { address } = await show('<h1>One</h1>', source)
    const page = await get(address)
    expect(await page.text()).toBe('<h1>One</h1>')
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    for (const url of [address, new URL('css/a.css', address).href, new URL('two.html', address).href, new URL('gone.html', address).href]) {
      const found = await get(url)
      const policy = found.headers.get('content-security-policy')!
      expect(found.headers.get('permissions-policy')).toBe('usb=(), hid=(), serial=(), bluetooth=()')
      expect(policy.split('; ')).toEqual([
        'sandbox allow-scripts allow-forms allow-popups allow-same-origin', "default-src 'none'",
        "script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
        "font-src 'self' data:", 'media-src data: blob:', 'worker-src blob:', "frame-src 'self'", "base-uri 'none'", "form-action 'none'",
      ])
      expect(found.headers.get('x-content-type-options')).toBe('nosniff')
      expect(found.headers.get('connection-allowlist')).toBe('(response-origin)')
    }
    expect(await (await get(new URL('css/a.css', address).href)).text()).toBe('a{}')
    expect((await get(new URL('gone.css', address).href)).status).toBe(404)
  })

  it('gives an answer page no files at all', async () => {
    const { show, get } = desk({ 'a.css': ['text/css', 'a{}'] })
    const { address } = await show('<h1>A</h1>')
    expect(await (await get(address)).text()).toBe('<h1>A</h1>')
    expect((await get(address + 'a.css')).status).toBe(404)
  })

  it('forgets older pages once nothing shows them, so they can no longer read files', async () => {
    const { pages, show, source, get, attach } = desk({ 'a.css': ['text/css', 'a{}'] })
    const first = await show('<h1>0</h1>', source)
    const style = new URL('a.css', first.address).href
    const more = async (count: number) => { for (let index = 0; index < count; index += 1) await pages.show('<h1>' + index + '</h1>', source) }
    await more(20)
    expect((await get(style)).status).toBe(200)
    first.view.emit('destroyed')
    expect((await get(style)).status).toBe(404)
    await more(7)
    expect(attach({ partition: 'report-page', src: first.address }).refused).toBe(false)
    await more(1)
    expect((await get(style)).status).toBe(404)
    expect(attach({ partition: 'report-page', src: first.address }).refused).toBe(true)
  })

  it('hands over nothing for a file that arrives after its page is closed', async () => {
    const { show, get } = desk()
    let arrive: (() => void) | undefined
    const read = () => new Promise<{ mime: string; bytes: Buffer }>(resolve => { arrive = () => resolve({ mime: 'text/css', bytes: Buffer.from('a{}') }) })
    const { address, view } = await show('<h1>A</h1>', { path: path.join(folder, 'page.html'), read })
    const late = get(new URL('a.css', address).href)
    view.emit('destroyed')
    arrive!()
    expect((await late).status).toBe(404)
  })

  it('reads the files of a page anew when it is loaded again later', async () => {
    const files: Record<string, [string, string]> = { 'a.css': ['text/css', 'old'] }
    const { show, source, get, clock } = desk(files)
    const { address, view } = await show('<h1>A</h1>', source)
    const load = (isMainFrame: boolean, isSameDocument: boolean) => view.emit('did-start-navigation', { isMainFrame, isSameDocument })
    const style = async () => (await get(new URL('a.css', address).href)).text()
    expect(await style()).toBe('old')
    files['a.css'] = ['text/css', 'new']
    load(true, false)
    expect(await style()).toBe('old')
    clock.now += 5_001
    load(false, false)
    load(true, true)
    await get(address)
    expect(await style()).toBe('old')
    load(true, false)
    expect(await style()).toBe('new')
  })

  it('makes Chromium forget its own copies of the files, but only when they are read anew', async () => {
    const { show, source, clock } = desk({ 'two.html': ['text/html', '<h1>Two</h1>'] })
    const { address, view } = await show('<h1>A</h1>', source)
    const forgotten = () => view.commands.filter(([method]) => method === 'Network.setCacheDisabled').map(([, parameters]) => parameters)
    const reload = () => view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    reload()
    await settle()
    expect(forgotten()).toEqual([])
    clock.now += 5_001
    reload()
    reload()
    await settle()
    expect(forgotten()).toEqual([{ cacheDisabled: true }, { cacheDisabled: false }])
    clock.now += 5_001
    await view.follow(new URL('two.html', address).href)
    reload()
    await settle()
    expect(forgotten()).toHaveLength(4)
  })

  it('reads a linked page once, also when that takes longer than files stay fresh', async () => {
    const { show, get, clock } = desk()
    const read = vi.fn(async () => {
      clock.now += 6_000
      return { mime: 'text/html', bytes: Buffer.from('<h1>Two</h1>') }
    })
    const { address, view } = await show('<h1>A</h1>', { path: path.join(folder, 'page.html'), read })
    const two = new URL('two.html', address).href
    clock.now += 5_001
    await view.follow(two)
    view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect((await get(two)).status).toBe(200)
    expect(read).toHaveBeenCalledOnce()
  })

  it('starts no more reads once its page is closed, and reads again when that page opens again', async () => {
    const { show, open, get, clock } = desk()
    const waiting: (() => void)[] = []
    const read = vi.fn(() => new Promise<{ mime: string; bytes: Buffer }>(resolve => { waiting.push(() => resolve({ mime: 'image/png', bytes: Buffer.from('png') })) }))
    const { address, view } = await show('<h1>A</h1>', { path: path.join(folder, 'page.html'), read })
    const ask = (set: number) => Array.from({ length: 30 }, (_, index) => get(new URL(`${set}-${index}.png`, address).href))
    const asked = [...ask(0)]
    for (let set = 1; set < 5; set += 1) {
      clock.now += 5_001
      view.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
      asked.push(...ask(set))
    }
    await settle()
    view.emit('destroyed')
    const started = read.mock.calls.length
    expect(started).toBeGreaterThan(8)
    asked.push(...ask(5))
    for (let round = 0; round < 40; round += 1) {
      for (const arrive of waiting.splice(0)) arrive()
      await settle()
    }
    expect(read).toHaveBeenCalledTimes(started)
    expect((await Promise.all(asked)).every(({ status }) => status === 404)).toBe(true)
    await open(address)
    const again = get(new URL('again.png', address).href)
    await settle()
    for (const arrive of waiting.splice(0)) arrive()
    expect((await again).status).toBe(200)
  })

  it('opens again with its files when it was closed while a link was still being read', async () => {
    const { show, open, get, clock } = desk()
    let arrive: (() => void) | undefined
    const read = (file: string) => file.endsWith('.html')
      ? new Promise<null>(resolve => { arrive = () => resolve(null) })
      : Promise.resolve({ mime: 'image/png', bytes: Buffer.from('png') })
    const { address, view } = await show('<h1>A</h1>', { path: path.join(folder, 'page.html'), read })
    clock.now += 5_001
    await view.follow(new URL('slow.html', address).href)
    Object.assign(view.guest, { isDestroyed: () => true })
    view.emit('destroyed')
    arrive!()
    await settle()
    await open(address)
    expect((await get(new URL('a.png', address).href)).status).toBe(200)
  })

  it('still hands over a file that it was reading when a link led nowhere', async () => {
    const { show, get, clock } = desk()
    let arrive: (() => void) | undefined
    const read = (file: string) => file.endsWith('.png')
      ? new Promise<{ mime: string; bytes: Buffer }>(resolve => { arrive = () => resolve({ mime: 'image/png', bytes: Buffer.from('png') }) })
      : Promise.resolve(null)
    const { address, view } = await show('<h1>A</h1>', { path: path.join(folder, 'page.html'), read })
    const slow = get(new URL('slow.png', address).href)
    clock.now += 5_001
    await view.follow(new URL('gone.html', address).href)
    arrive!()
    expect((await slow).status).toBe(200)
  })

  it('opens a linked page that was made after the first try', async () => {
    const files: Record<string, [string, string]> = {}
    const { show, source, clock } = desk(files)
    const { address, view } = await show('<h1>A</h1>', source)
    const next = new URL('next.html', address).href
    await view.follow(next)
    files['next.html'] = ['text/html', '<h1>Next</h1>']
    clock.now += 5_001
    await view.follow(next)
    expect(view.guest.loadURL).toHaveBeenLastCalledWith(next)
  })
})

describe('what is in place before a page runs', () => {
  it('loads the page only after its protection is set', async () => {
    const { pages, open, allowed, get, attach } = desk()
    const address = await pages.show('<h1>A</h1>')
    const params = { partition: 'report-page', src: address }
    attach(params)
    expect(params.src).toBe('about:blank')
    expect((await get(address)).status).toBe(404)
    const { steps, guest } = await open(address)
    expect(steps).toEqual(['attach', 'Page.enable', 'Page.addScriptToEvaluateOnNewDocument', 'Target.setAutoAttach', address])
    expect(guest.navigationHistory.clear).toHaveBeenCalledOnce()
    expect(await allowed(address, guest.id)).toBe(true)
    expect((await get(address)).status).toBe(200)
  })

  it('never serves a page whose protection fails or is taken away', async () => {
    const { pages, open, allowed, get } = desk()
    const address = await pages.show('<h1>A</h1>')
    const failed = await open(address, async () => { throw new Error('closed') })
    expect(failed.guest.loadURL).not.toHaveBeenCalled()
    expect(failed.guest.forcefullyCrashRenderer).toHaveBeenCalledOnce()
    expect(await allowed(address, failed.guest.id)).toBe(false)
    expect((await get(address)).status).toBe(404)
    const view = await open(address)
    expect(view.guest.forcefullyCrashRenderer).not.toHaveBeenCalled()
    view.detach()
    expect(view.guest.forcefullyCrashRenderer).toHaveBeenCalledOnce()
  })

  it('takes away calls, which could look up a name with text in it, and the log', async () => {
    const { pages, open } = desk()
    const { scripts } = await open(await pages.show('<h1>A</h1>'))
    const log = vi.fn()
    const page = createContext({ console: { log, warn: log, memory: 1 }, RTCPeerConnection: class {}, webkitRTCPeerConnection: class {}, RTCDataChannel: class {}, SharedWorker: class {}, showOpenFilePicker: log, showSaveFilePicker: log, showDirectoryPicker: log, AbortController })
    for (const script of scripts) runInContext(script, page)
    runInContext('console.log("a"); console.warn("b")', page)
    expect(log).not.toHaveBeenCalled()
    expect(Object.keys(page)).toEqual(['console', 'AbortController'])
    for (const name of ['Navigator', 'WorkerNavigator']) {
      const place = createContext({ console: {} })
      runInContext(`globalThis.${name} = class { get locks() { return 1 } }`, place)
      runInContext(scripts[0], place)
      expect(runInContext(`new ${name}().locks`, place), name).toBeUndefined()
    }
  })

  it('holds a worker, and a worker of a worker, until it has the same protection as its page', async () => {
    const { pages, open, settle } = desk()
    const { startWorker, steps, scripts, commands } = await open(await pages.show('<h1>A</h1>'))
    const held = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }
    expect(commands).toContainEqual(['Target.setAutoAttach', held, undefined])
    steps.length = 0
    startWorker('one')
    await settle()
    expect(steps).toEqual(['one Runtime.evaluate', 'one Target.setAutoAttach', 'one Runtime.runIfWaitingForDebugger'])
    expect(commands).toContainEqual(['Runtime.evaluate', { expression: scripts[0] }, 'one'])
    expect(commands).toContainEqual(['Target.setAutoAttach', held, 'one'])
  })

  it('lets a sound or paint worklet run, although it cannot have workers of its own', async () => {
    const { pages, open, settle } = desk()
    const { startWorker, steps, guest } = await open(await pages.show('<h1>A</h1>'), async (method, _parameters, worker) => {
      if (method === 'Target.setAutoAttach' && worker) throw new Error('not found')
    })
    steps.length = 0
    startWorker('sound')
    await settle()
    expect(steps).toEqual(['sound Runtime.evaluate', 'sound Runtime.runIfWaitingForDebugger'])
    expect(guest.forcefullyCrashRenderer).not.toHaveBeenCalled()
  })

  it('stops a page that fills the memory of Eido or starts workers without end', async () => {
    const { pages, open, clock, settle } = desk()
    const filling = await open(await pages.show('<h1>A</h1>'))
    const wait = () => new Promise(resolve => setTimeout(resolve, 120))
    clock.memory += 699
    await wait()
    expect(filling.guest.forcefullyCrashRenderer).not.toHaveBeenCalled()
    clock.memory += 2
    await wait()
    expect(filling.guest.forcefullyCrashRenderer).toHaveBeenCalled()
    const starting = await open(await pages.show('<h1>B</h1>'))
    for (let index = 0; index < 5_001; index += 1) starting.startWorker('w' + index)
    await settle()
    expect(starting.guest.forcefullyCrashRenderer).toHaveBeenCalled()
  })

  it.each([
    ['memory of its own', (used: number) => ({ workingSetSize: 1, privateBytes: used })],
    ['memory in use, where its own is not known', (used: number) => ({ workingSetSize: used })],
  ])('stops a page that holds over 1 GB of %s, and no other page', async (_, memory) => {
    const { pages, open, clock } = desk()
    const { guest } = await open(await pages.show('<h1>A</h1>'))
    const wait = () => new Promise(resolve => setTimeout(resolve, 120))
    clock.processes = [{ pid: 71, memory: memory(9_000_000) }, { pid: 70, memory: memory(1024 * 1024) }]
    await wait()
    expect(guest.forcefullyCrashRenderer).not.toHaveBeenCalled()
    clock.processes = [{ pid: 70, memory: memory(1024 * 1024 + 1) }]
    await wait()
    expect(guest.forcefullyCrashRenderer).toHaveBeenCalled()
  })

  it('throws away what a page stored once nothing shows it, before the page can open again', async () => {
    const { pages, open, settle, session } = desk()
    const address = await pages.show('<h1>A</h1>')
    const [first, second] = [await open(address), await open(address)]
    first.emit('destroyed')
    expect(session.clearStorageData).not.toHaveBeenCalled()
    let empty: (() => void) | undefined
    session.clearStorageData.mockReturnValueOnce(new Promise(resolve => { empty = () => resolve(undefined) }))
    second.emit('destroyed')
    expect(session.clearStorageData.mock.calls).toEqual([[{ origin: address.slice(0, -1) }]])
    const again = await open(address)
    expect(again.guest.loadURL).not.toHaveBeenCalled()
    empty!()
    await settle()
    expect(again.guest.loadURL).toHaveBeenCalledWith(address)
    session.clearStorageData.mockRejectedValueOnce(new Error('closed'))
    again.emit('destroyed')
    expect((await open(address)).guest.loadURL).toHaveBeenCalledWith(address)
  })

  it('stops a page when one of its frames runs in another process, where its protection does not reach', async () => {
    const { pages, open } = desk()
    const { emit, guest } = await open(await pages.show('<h1>A</h1>'))
    emit('did-frame-navigate', {}, 'about:srcdoc', 200, '', false, 7)
    emit('did-frame-navigate', {}, 'report://page', 200, '', true, 8)
    expect(guest.forcefullyCrashRenderer).not.toHaveBeenCalled()
    emit('did-frame-navigate', {}, 'about:srcdoc', 200, '', false, 8)
    expect(guest.forcefullyCrashRenderer).toHaveBeenCalledOnce()
  })

  it('stops a page that goes back to a file that is gone, so a person can start again', async () => {
    const { pages, open } = desk()
    const { emit, guest } = await open(await pages.show('<h1>A</h1>'))
    emit('did-frame-navigate', {}, 'report://page/gone.html', 404, '', false, 7)
    expect(guest.forcefullyCrashRenderer).not.toHaveBeenCalled()
    emit('did-frame-navigate', {}, 'report://page/gone.html', 404, '', true, 7)
    expect(guest.forcefullyCrashRenderer).toHaveBeenCalledOnce()
  })

  it('stops a page that moves to its own address with huge texts behind it', async () => {
    const { pages, open } = desk()
    const address = await pages.show('<h1>A</h1>')
    const view = await open(address)
    for (let index = 0; index < 51; index += 1) expect(await view.follow(address + '#' + 'x'.repeat(200_000))).toBe(false)
    expect(view.guest.forcefullyCrashRenderer).toHaveBeenCalled()
  })

  it('stops a page that keeps Eido late, but not for one pause such as sleep', async () => {
    const { pages, open, clock } = desk()
    const address = await pages.show('<h1>A</h1>')
    vi.useFakeTimers()
    try {
      const opening = open(address)
      await vi.advanceTimersByTimeAsync(5)
      const { guest, emit } = await opening
      const tick = (took: number) => { clock.now += took; vi.advanceTimersByTime(50) }
      for (let index = 0; index < 100; index += 1) tick(200)
      tick(3_600_000)
      for (let index = 0; index < 50; index += 1) tick(50)
      tick(400)
      expect(guest.forcefullyCrashRenderer).not.toHaveBeenCalled()
      tick(400)
      expect(guest.forcefullyCrashRenderer).toHaveBeenCalledOnce()
      emit('destroyed')
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  it.each([
    ['titles', ['page-title-updated', {}, 'title']], ['errors', ['console-message', { message: 'error' }]], ['icons', ['page-favicon-updated', {}, ['a.png']]],
    ['loading', ['did-start-loading']], ['new addresses', ['did-start-navigation', { isMainFrame: false, isSameDocument: false }]], ['colors', ['did-change-theme-color']], ['link hints', ['update-target-url', {}, 'a']],
    ['leaving', ['will-navigate', { url: 'https://example.test/', preventDefault() {} }]],
  ] as [string, [string, ...unknown[]]][])('stops a page that floods Eido with %s, and leaves a busy one alone', async (_, event) => {
    const { pages, open, clock } = desk()
    const { emit, guest } = await open(await pages.show('<h1>A</h1>'))
    for (let second = 0; second < 10; second += 1) {
      for (let index = 0; index < 900; index += 1) emit(...event)
      clock.now += 1_000
    }
    expect(guest.forcefullyCrashRenderer).not.toHaveBeenCalled()
    for (let index = 0; index < 5_001; index += 1) emit(...event)
    expect(guest.forcefullyCrashRenderer).toHaveBeenCalled()
  })

  it('stops a page that sends a few huge texts or too many requests', async () => {
    const { show, allowed } = desk()
    const { view } = await show('<h1>A</h1>')
    for (let index = 0; index < 51; index += 1) view.emit('console-message', { message: 'x'.repeat(200_000) })
    expect(view.guest.forcefullyCrashRenderer).toHaveBeenCalled()
    const { view: { guest } } = await show('<h1>B</h1>')
    await Promise.all(Array.from({ length: 5_001 }, (_, index) => allowed('https://example.test/' + index, guest.id)))
    expect(guest.forcefullyCrashRenderer).toHaveBeenCalled()
  })

  it('shows a page with thousands of pictures', async () => {
    const { show, allowed } = desk()
    const { address, view: { guest } } = await show('<h1>A</h1>')
    await Promise.all(Array.from({ length: 2_000 }, (_, index) => allowed(address + index + '.png', guest.id)))
    expect(guest.forcefullyCrashRenderer).not.toHaveBeenCalled()
  })

  it('stops a page that keeps asking for permissions', async () => {
    const { show, session } = desk()
    const ask = [
      (contents: object | null) => session.setPermissionCheckHandler.mock.calls[0][0](contents),
      (contents: object | null) => session.setPermissionRequestHandler.mock.calls[0][0](contents, 'geolocation', () => undefined),
    ]
    for (const again of ask) {
      const { view: { guest } } = await show('<h1>A</h1>')
      again(null)
      for (let index = 0; index < 5_001; index += 1) again(guest)
      expect(guest.forcefullyCrashRenderer).toHaveBeenCalled()
    }
  })

  it('stops a page that Chromium refused to let go to another address, so that it can start again', async () => {
    const { pages, open } = desk()
    const { emit, guest } = await open(await pages.show('<h1>A</h1>'))
    emit('did-fail-load', {}, -3, 'ERR_ABORTED', 'https://example.test/', true)
    emit('did-fail-load', {}, -33, 'ERR_NETWORK_ACCESS_REVOKED', 'https://example.test/', false)
    expect(guest.forcefullyCrashRenderer).not.toHaveBeenCalled()
    emit('did-fail-load', {}, -33, 'ERR_NETWORK_ACCESS_REVOKED', 'https://example.test/', true)
    expect(guest.forcefullyCrashRenderer).toHaveBeenCalledOnce()
  })

  it('hands Escape to the window, so that it can close the panel', async () => {
    const { pages, open, host } = desk()
    const view = await open(await pages.show('<h1>A</h1>'))
    view.key('a')
    view.key('Escape', { isComposing: true })
    expect(host.sendInputEvent).not.toHaveBeenCalled()
    view.key('Escape')
    expect(host.sendInputEvent.mock.calls).toEqual([[{ type: 'keyDown', keyCode: 'Escape' }], [{ type: 'keyUp', keyCode: 'Escape' }]])
  })
})

describe('which page views Eido lets in', () => {
  it('refuses every view that is not a page Eido just opened', async () => {
    const { pages, attach } = desk()
    const address = await pages.show('<h1>A</h1>')
    expect(attach({ partition: 'report-page', src: address }).refused).toBe(false)
    for (const params of [
      {}, { src: address }, { partition: 'report-page' }, { partition: '', src: address }, { partition: 'persist:report-page', src: address },
      { partition: 'report-page', src: 'https://example.test/' }, { partition: 'report-page', src: 'eido://app/index.html' },
      { partition: 'report-page', src: 'report://page-' + 'a'.repeat(32) + '/' }, { partition: 'report-page', src: ' ' + address },
    ] as Record<string, string>[]) expect(attach(params).refused, JSON.stringify(params)).toBe(true)
  })

  it('drops every setting the view asked for and applies its own', async () => {
    const { pages, attach } = desk()
    const { preferences } = attach({ partition: 'report-page', src: await pages.show('<h1>A</h1>') }, {
      preload: 'C:/evil.js', nodeIntegration: true, contextIsolation: false, sandbox: false, webSecurity: false, webviewTag: true,
      enableBlinkFeatures: 'X', session: {}, partition: 'persist:other',
    })
    expect(preferences).toEqual({
      partition: 'report-page', sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false, disableDialogs: true,
      disablePopups: false, navigateOnDragDrop: false, spellcheck: false, additionalArguments: ['--blink-settings=dnsPrefetchingEnabled=false'],
    })
  })
})

describe('links in a page', () => {
  it('sends a web address to the question before Chromium can refuse it, and leaves its own addresses alone', async () => {
    const { pages, open } = desk()
    const address = await pages.show('<h1>A</h1>')
    const { scripts } = await open(address)
    const asked = vi.fn()
    let go: Listener = () => undefined
    let press: Listener = () => undefined
    const place = createContext({ console: {}, open: asked, addEventListener: (_event: string, listener: Listener) => { press = listener }, navigation: { addEventListener: (_event: string, listener: Listener) => { go = listener } } })
    runInContext('globalThis.top = globalThis', place)
    runInContext(scripts[0], place)
    for (const url of ['https://example.test/a', 'mailto:a@example.test', 'report://example.test/a', 'report://page-' + 'a'.repeat(32) + '/b.html', address.slice(0, -1) + ':81/']) {
      const event = prevented({ destination: { url } })
      go(event)
      expect(event.preventDefault).toHaveBeenCalledOnce()
      expect(asked).toHaveBeenLastCalledWith(url)
    }
    for (const url of [address + 'b.html', 'about:srcdoc', 'blob:report://page-1/2', 'data:text/html,a']) {
      const event = prevented({ destination: { url } })
      go(event)
      expect(event.preventDefault, url).not.toHaveBeenCalled()
    }
    expect(asked).toHaveBeenCalledTimes(5)
    runInContext('globalThis.top = {}', place)
    for (const [isTrusted, pressed, timeStamp, asks] of [[true, 0, 1_001, false], [false, 2_000, 2_000, false], [true, 2_000, 2_900, true]] as const) {
      press({ isTrusted, timeStamp: pressed })
      const event = prevented({ destination: { url: 'https://example.test/video' }, userInitiated: false, timeStamp })
      go(event)
      expect(event.preventDefault).toHaveBeenCalledTimes(asks ? 1 : 0)
    }
    go(prevented({ destination: { url: 'https://example.test/link' }, userInitiated: true }))
    expect(asked.mock.calls.slice(5)).toEqual([['https://example.test/video'], ['https://example.test/link']])
  })

  it('keeps calls from showing the address of this computer', async () => {
    const { pages, open } = desk()
    expect((await open(await pages.show('<h1>A</h1>'))).guest.setWebRTCIPHandlingPolicy).toHaveBeenCalledWith('disable_non_proxied_udp')
  })

  it('asks before a web link opens in the browser, and never opens it in the page', async () => {
    const { pages, open, confirmOpenLink, openExternal } = desk()
    const view = await open(await pages.show('<h1>A</h1>'))
    view.press()
    expect(await view.follow('https://example.test/a')).toBe(true)
    expect(openExternal.mock.calls).toEqual([['https://example.test/a']])
    confirmOpenLink.mockResolvedValueOnce(false)
    view.press()
    expect(await view.popup('https://example.test/b')).toEqual({ action: 'deny' })
    expect(confirmOpenLink).toHaveBeenLastCalledWith('https://example.test/b')
    expect(openExternal).toHaveBeenCalledOnce()
    expect(view.guest.loadURL).toHaveBeenCalledOnce()
  })

  it('ignores a web link unless the person just pressed something, once for each press', async () => {
    const { pages, open, clock, confirmOpenLink } = desk()
    const view = await open(await pages.show('<h1>A</h1>'))
    expect(await view.follow('https://example.test/?secret')).toBe(true)
    view.move()
    view.key('a')
    view.key('Enter', { isAutoRepeat: true })
    await view.popup('https://example.test/?secret')
    view.press()
    clock.now += 1_001
    await view.follow('https://example.test/?secret')
    expect(confirmOpenLink).not.toHaveBeenCalled()
    view.press()
    await view.follow('https://example.test/')
    await view.follow('https://example.test/?again')
    view.key('Enter')
    await view.follow('https://example.test/key')
    for (const touch of ['touchEnd', 'gestureTap']) {
      view.press(touch)
      await view.follow('https://example.test/' + touch)
    }
    expect(confirmOpenLink.mock.calls).toEqual([
      ['https://example.test/'], ['https://example.test/key'], ['https://example.test/touchEnd'], ['https://example.test/gestureTap'],
    ])
  })

  it('asks one question at a time', async () => {
    const { pages, open, confirmOpenLink } = desk()
    confirmOpenLink.mockReturnValue(new Promise(() => undefined))
    const view = await open(await pages.show('<h1>A</h1>'))
    view.press()
    await view.follow('https://example.test/a')
    view.press()
    await view.follow('https://example.test/b')
    expect(confirmOpenLink).toHaveBeenCalledOnce()
  })

  it('never hands other kinds of address to the computer', async () => {
    const { pages, open, confirmOpenLink, openExternal } = desk()
    const view = await open(await pages.show('<h1>A</h1>'))
    for (const url of ['file:///C:/Windows/notepad.exe', 'ms-settings:about', 'eido://app/index.html', 'javascript:alert(1)', 'https://user:word@example.test/']) {
      view.press()
      await view.follow(url)
      await view.popup(url)
    }
    expect(confirmOpenLink).not.toHaveBeenCalled()
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('opens a linked page from the same folder, lets the page go back to it, and stays put when it is missing, not a page, or from another preview', async () => {
    const { source, show } = desk({ 'two.html': ['text/html', '<h1>Two</h1>'], 'a.css': ['text/css', 'a{}'] })
    const { address: other } = await show('<h1>Other</h1>', source)
    const { address, view } = await show('<h1>One</h1>', source)
    const near = (name: string, from = address) => new URL(name, from).href
    for (const url of [near('gone.html'), near('a.css'), near('two.html', other)]) expect(await view.follow(url), url).toBe(true)
    expect(view.guest.loadURL).toHaveBeenCalledOnce()
    expect(await view.follow(near('two.html'))).toBe(true)
    expect(view.guest.loadURL.mock.calls).toEqual([[address], [near('two.html')]])
    for (const url of [address, near('two.html'), near('two.html') + '#part', near('two.html') + '?a#part', near('.//two.html'), near('%74wo.html')]) expect(await view.follow(url), url).toBe(false)
    for (const url of [near('gone.html'), near('two.html', other)]) expect(await view.follow(url), url).toBe(true)
    expect(view.guest.loadURL).toHaveBeenCalledTimes(2)
  })
})
