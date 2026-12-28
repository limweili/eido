// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLI_PAGE_DEADLINE_MS, cleanCliPage } from './cleanCliPage'

const page = (content: string) => ({ kind: 'html', name: 'report.html', content }) as const
const frame = () => document.querySelector('iframe')

function openFrame() {
  const postMessage = vi.fn()
  Object.defineProperty(frame()!, 'contentWindow', { value: { postMessage } })
  frame()!.dispatchEvent(new Event('load'))
  const [sent, , [port]] = postMessage.mock.calls[0] as [unknown, string, [MessagePort]]
  return { sent, port }
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('cleaning a page away from the app window', () => {
  it('gives the page to a frame that cannot reach the app', () => {
    const stop = cleanCliPage(page('<h1>Report</h1>'), vi.fn())
    expect(frame()?.getAttribute('sandbox')).toBe('allow-scripts')
    expect(frame()?.srcdoc).toContain("default-src 'none'; style-src 'unsafe-inline'; script-src http://localhost:3000/assets/cli-page-cleaner.js\"")
    expect(frame()?.srcdoc).not.toContain('Report')
    expect(frame()?.hidden).toBe(false)
    const { sent, port } = openFrame()
    expect(sent).toEqual(page('<h1>Report</h1>'))
    port.close()
    stop()
  })

  it('returns the cleaned page and removes the frame', async () => {
    const answer = new Promise(resolve => cleanCliPage(page('<h1>Report</h1>'), resolve))
    openFrame().port.postMessage({ html: '<p>Clean</p>', needsBrowser: true })
    expect(await answer).toEqual({ html: '<p>Clean</p>', needsBrowser: true })
    expect(frame()).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([null, undefined, 'text', {}, { html: 1 }])('refuses the answer %j', async answer => {
    const result = new Promise(resolve => cleanCliPage(page('<h1>Report</h1>'), resolve))
    openFrame().port.postMessage(answer)
    expect(await result).toBeNull()
    expect(frame()).toBeNull()
  })

  it('gives up when the frame never opens', () => {
    const done = vi.fn()
    cleanCliPage(page('<p>Report</p>'), done)
    vi.advanceTimersByTime(CLI_PAGE_DEADLINE_MS)
    expect(done).toHaveBeenCalledExactlyOnceWith(null)
    expect(frame()).toBeNull()
  })

  it('gives up on a page that never finishes, counting from when the frame is ready', () => {
    const done = vi.fn()
    cleanCliPage(page('<div>'.repeat(9)), done)
    vi.advanceTimersByTime(CLI_PAGE_DEADLINE_MS - 1)
    openFrame()
    vi.advanceTimersByTime(CLI_PAGE_DEADLINE_MS - 1)
    expect(done).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(done).toHaveBeenCalledExactlyOnceWith(null)
    expect(frame()).toBeNull()
  })

  it('stops without an answer when the preview closes', () => {
    const done = vi.fn()
    cleanCliPage(page('<p>Report</p>'), done)()
    vi.advanceTimersByTime(CLI_PAGE_DEADLINE_MS)
    expect(done).not.toHaveBeenCalled()
    expect(frame()).toBeNull()
  })
})
