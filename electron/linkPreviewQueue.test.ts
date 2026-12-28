// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createInstalledLinkPreviewMainSession } from './installedLinkPreviewMainSession'
import { createInstalledLinkPreviewBridge } from './linkPreviewContract'
import { createLinkPreviewService, type LinkPreviewResourceReader } from './linkPreviewService'

function installLinkPreviews(readResource: LinkPreviewResourceReader) {
  const frame = { url: 'eido://app/' }
  const target = { mainFrame: frame }
  const session = createInstalledLinkPreviewMainSession({
    service: createLinkPreviewService({ readResource }),
    localService: { recognize: vi.fn(), load: vi.fn(), open: vi.fn(), close: vi.fn() },
    target,
  })
  const bridge = createInstalledLinkPreviewBridge((_channel, request) => (
    session.route({ sender: target, senderFrame: frame }, [request])
  ))
  Object.defineProperty(window, 'eidoLinkPreviews', { configurable: true, value: bridge })
  return bridge
}

function slowWebsites() {
  let active = 0
  const seen = { peak: 0, pages: [] as string[] }
  const readResource: LinkPreviewResourceReader = async (request) => {
    if (request.accept === 'image') throw new Error('No icon')
    active += 1
    seen.peak = Math.max(seen.peak, active)
    seen.pages.push(request.url)
    await new Promise((resolve) => setTimeout(resolve, 100))
    active -= 1
    return {
      finalUrl: request.url,
      mimeType: 'text/html',
      bytes: new TextEncoder().encode(`<title>${request.url}</title>`),
    }
  }
  return { seen, readResource }
}

const urlsFrom = (site: string, count: number) => (
  Array.from({ length: count }, (_, index) => `https://${site}-${index}.example/`)
)

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(window, 'eidoLinkPreviews')
})

describe('many link previews asked for at once', () => {
  it.each([30, 60, 540])('loads all %i without reading more than eight pages at a time', async (count) => {
    const { seen, readResource } = slowWebsites()
    installLinkPreviews(readResource)
    const { loadLinkPreview } = await import('../src/shared/loadLinkPreview')
    const urls = urlsFrom('board', count)

    const loading = Promise.all(urls.map((url) => loadLinkPreview(url)))
    await vi.advanceTimersByTimeAsync(60_000)

    expect((await loading).map(({ title }) => title)).toEqual(urls)
    expect(seen.pages).toEqual(urls)
    expect(seen.peak).toBe(8)
  })

  it('asks again when the queue was full, instead of remembering a failure', async () => {
    const { readResource } = slowWebsites()
    const bridge = installLinkPreviews(readResource)
    const earlierWindow = urlsFrom('earlier-window', 24).map((url) => bridge.load(url))
    const { cachedLinkPreview, loadLinkPreview } = await import('../src/shared/loadLinkPreview')
    const url = 'https://late.example/'

    const loading = loadLinkPreview(url)
    await vi.advanceTimersByTimeAsync(5_000)

    await expect(loading).resolves.toMatchObject({ status: 'ready', title: url })
    expect(cachedLinkPreview(url)).toMatchObject({ status: 'ready' })
    await Promise.all(earlierWindow)
  })

  it('skips waiting pages that no Card wants any more', async () => {
    const { seen, readResource } = slowWebsites()
    installLinkPreviews(readResource)
    const { cachedLinkPreview, loadLinkPreview } = await import('../src/shared/loadLinkPreview')
    const closedBoard = new AbortController()
    const openBoard = new AbortController()
    const urls = urlsFrom('closed-board', 60)
    const shared = urls[40]!

    for (const url of urls) void loadLinkPreview(url, closedBoard.signal)
    closedBoard.abort()
    const stillWanted = loadLinkPreview(shared, openBoard.signal)
    await vi.advanceTimersByTimeAsync(5_000)

    await expect(stillWanted).resolves.toMatchObject({ status: 'ready', title: shared })
    expect(seen.pages).toEqual([...urls.slice(0, 8), shared])
    expect(cachedLinkPreview(urls[20]!)).toBeUndefined()

    const reopened = loadLinkPreview(urls[20]!, openBoard.signal)
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(reopened).resolves.toMatchObject({ status: 'ready' })
  })

  it('keeps loading the rest after some pages fail', async () => {
    const { readResource } = slowWebsites()
    installLinkPreviews(async (request) => {
      if (/broken/.test(request.url)) throw new Error('Site is down')
      return readResource(request)
    })
    const { loadLinkPreview } = await import('../src/shared/loadLinkPreview')
    const urls = [...urlsFrom('broken', 20), ...urlsFrom('working', 20)]

    const loading = Promise.all(urls.map((url) => loadLinkPreview(url)))
    await vi.advanceTimersByTimeAsync(5_000)

    expect((await loading).map(({ status }) => status)).toEqual([
      ...Array.from({ length: 20 }, () => 'fallback'),
      ...Array.from({ length: 20 }, () => 'ready'),
    ])
  })
})
