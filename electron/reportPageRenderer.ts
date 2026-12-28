import { BrowserWindow } from 'electron'
import {
  createReportPageAssets, isReportPageRequests, reportPageAddress, type ReportPageAnswers, type ReportPageSource,
} from './reportPageAssets'
import { MAX_RENDERED_PAGE } from './workspaceBridgeContract'

const DEADLINE_MS = 6_000
export const MAX_PAGE_MARKUP = 4 * 1024 * 1024
const NO_NAME_LOOKUPS = '--blink-settings=dnsPrefetchingEnabled=false'
const POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' report:; style-src 'unsafe-inline' report:; img-src data: blob: report:; font-src data:; base-uri 'none'; form-action 'none'"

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
    const local = url => /^(?:report|file):/i.test(url)
    const pictureUrl = node => {
      if (node.localName !== 'image') return node.currentSrc || node.src
      try { return new URL(node.href.baseVal, document.baseURI).href } catch { return '' }
    }
    const images = [...document.images, ...document.querySelectorAll('svg image')].slice(0, 2000).filter(node => local(pictureUrl(node)))
    const scripts = [...document.querySelectorAll('script[src]')].slice(0, 2000).filter(script => local(script.src))
    const css = [
      ...[...document.querySelectorAll('link[rel~="stylesheet" i][href]')].filter(link => !link.disabled && !link.relList.contains('alternate') && local(link.href)),
      ...[...document.querySelectorAll('style')].filter(style => /url\\(|@import/i.test(style.textContent)),
      ...document.querySelectorAll('[style*="url(" i]'),
    ].slice(0, 2000)
    const html = document.documentElement.outerHTML
    if (html.length > ${MAX_RENDERED_PAGE}) return done(undefined)
    if (!images.length && !scripts.length && !css.length) return done(html)
    globalThis.eidoPage = { images, scripts, css }
    done({
      size: html.length,
      images: images.map(pictureUrl),
      scripts: scripts.map(script => script.src),
      css: css.map(node => node.localName === 'link' ? { url: node.href }
        : { text: node.localName === 'style' ? node.textContent : node.getAttribute('style') }),
    })
  }, 50)
})`

const fillPage = (answers: ReportPageAnswers) => `(({ data, images, css, scripts }) => {
  const page = globalThis.eidoPage
  page.css.forEach((node, index) => {
    if (css[index] === null) return
    if (node.localName === 'style') node.textContent = css[index]
    else if (node.localName !== 'link') node.setAttribute('style', css[index])
    else {
      const style = document.createElement('style')
      if (node.media) style.media = node.media
      style.textContent = css[index]
      node.replaceWith(style)
    }
  })
  page.images.forEach((image, index) => {
    if (images[index] < 0) return
    image.removeAttribute(image.localName === 'image' ? 'xlink:href' : 'srcset')
    image.setAttribute(image.localName === 'image' ? 'href' : 'src', data[images[index]])
  })
  page.scripts.forEach((script, index) => { if (scripts[index]) script.remove() })
  const html = document.documentElement.outerHTML
  return html.length <= ${MAX_RENDERED_PAGE} ? html : undefined
})(${JSON.stringify(answers)})`

function markupLength(html: string): number {
  let length = html.length
  for (const { 0: data } of html.matchAll(/;base64,[a-z\d+/=]*/gi)) length -= data.length
  return length
}

type RenderSession = Readonly<{
  enableNetworkEmulation(options: { offline: boolean }): void
  setProxy(config: { mode: 'fixed_servers'; proxyRules: string; proxyBypassRules: string }): Promise<void>
  setPermissionCheckHandler(handler: () => boolean): void
  setPermissionRequestHandler(handler: (contents: unknown, permission: string, callback: (allowed: boolean) => void) => void): void
  on(event: 'will-download', listener: (event: { preventDefault(): void }) => void): void
  protocol: Readonly<{ handle(scheme: string, handler: (request: { url: string }) => Response | Promise<Response>): void }>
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

type ReportPage = { readonly address: string; html?: string; readonly assets: ReturnType<typeof createReportPageAssets> }

export function createReportPageRenderer({
  createWindow = options => new BrowserWindow(options as Electron.BrowserWindowConstructorOptions) as unknown as RenderWindow,
  deadlineMs = DEADLINE_MS,
}: Readonly<{ createWindow?: (options: unknown) => RenderWindow; deadlineMs?: number }> = {}) {
  const pages = new Map<string, ReportPage>()
  const pageOf = (url: string) => pages.get(/^report:\/\/page-\d+(?=\/)/.exec(url)?.[0] ?? '')
  let sealed: Promise<void> | undefined
  let count = 0
  let stop: (() => void) | undefined

  function seal(session: RenderSession) {
    session.enableNetworkEmulation({ offline: true })
    session.setPermissionCheckHandler(() => false)
    session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    session.on('will-download', event => event.preventDefault())
    session.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !pageOf(url) && !/^(?:data|blob):/i.test(url) }))
    session.protocol.handle('report', async ({ url }) => {
      const page = pageOf(url)
      if (page?.address === url && page.html !== undefined) {
        const { html } = page
        page.html = undefined
        return new Response(html, {
          headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': POLICY },
        })
      }
      const asset = await page?.assets.serve(url)
      return asset ? new Response(new Uint8Array(asset.bytes), { headers: { 'content-type': asset.mime } })
        : new Response(null, { status: 404 })
    })
    return session.setProxy({ mode: 'fixed_servers', proxyRules: '127.0.0.1:1', proxyBypassRules: '<-loopback>' })
  }

  return async (html: string, source?: ReportPageSource): Promise<string | undefined> => {
    stop?.()
    const origin = 'report://page-' + ++count
    const address = source ? reportPageAddress(origin, source.path) : origin + '/'
    const assets = createReportPageAssets(address, source, MAX_RENDERED_PAGE)
    let window: RenderWindow | undefined
    let timer: NodeJS.Timeout | undefined
    let finished = false
    const ended = new Promise<undefined>(resolve => {
      stop = () => resolve(undefined)
      timer = setTimeout(stop, deadlineMs)
    })
    const end = stop
    try {
      pages.set(origin, { address, html, assets })
      window = createWindow({
        show: false,
        width: 720,
        height: 4_000,
        webPreferences: {
          sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false,
          disableDialogs: true, spellcheck: false, offscreen: true, backgroundThrottling: false,
          partition: 'report-page', additionalArguments: [NO_NAME_LOOKUPS],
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
          const run = (code: string) => webContents.executeJavaScriptInIsolatedWorld(1_001, [{ code }])
          const read = await run(READ_PAGE)
          const result = isReportPageRequests(read) ? await run(fillPage(await assets.answer(read))) : read
          finished = true
          return result
        })(),
        ended,
      ])
      return typeof drawn === 'string' && drawn.length <= MAX_RENDERED_PAGE && markupLength(drawn) <= MAX_PAGE_MARKUP ? drawn : undefined
    } catch { return undefined }
    finally {
      clearTimeout(timer)
      if (stop === end) stop = undefined
      pages.delete(origin)
      assets.close()
      if (window && !window.isDestroyed()) {
        if (!finished) try { window.webContents.forcefullyCrashRenderer() } catch { }
        window.destroy()
      }
    }
  }
}
