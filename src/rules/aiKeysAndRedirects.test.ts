import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fetchPage, resumeResearch, runResearch, searchWeb } from '../brain/linkup'
import { ensureModelWindowsFresh, resetModelWindowsForTests } from '../brain/modelWindows'
import { ensureOpenRouterCatalogFresh, resetOpenRouterCatalogForTests } from '../brain/openRouterCatalog'

const requests: { url: string; init: RequestInit }[] = []

beforeEach(() => {
  requests.length = 0
  resetModelWindowsForTests()
  resetOpenRouterCatalogForTests()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    requests.push({ url: String(input), init })
    throw new TypeError('redirect refused')
  }))
})

afterEach(() => {
  resetModelWindowsForTests()
  resetOpenRouterCatalogForTests()
  vi.unstubAllGlobals()
})

const linkup = { apiKey: 'linkup-test-key' }

it.each([
  ['a web search', () => searchWeb('capital of France', { ...linkup, depth: 'fast' })],
  ['a page read', () => fetchPage('https://example.com/page', linkup)],
  ['a paid research job', () => runResearch('compare the two', {
    ...linkup, mode: 'answer', reasoningDepth: 'S',
  })],
])('never lets the Linkup key or the question of %s follow a redirect', async (_name, send) => {
  await expect(send()).rejects.toThrow()

  expect(requests).toHaveLength(1)
  expect(requests[0].url).toMatch(/^https:\/\/api\.linkup\.so\//)
  expect(requests[0].init.redirect).toBe('error')
})

it('never lets the Linkup key follow a redirect while it waits for a paid report', async () => {
  const stop = new AbortController()
  const waiting = resumeResearch('job-1', { ...linkup, signal: stop.signal })
  await vi.waitFor(() => expect(requests).toHaveLength(1))
  stop.abort()
  await expect(waiting).rejects.toThrow()

  expect(requests[0].init.redirect).toBe('error')
})

it('never lets the OpenRouter key follow a redirect when it asks for model sizes', async () => {
  await ensureModelWindowsFresh('openrouter-test-key')

  expect(requests).toHaveLength(1)
  expect(requests[0].init.redirect).toBe('error')
})

it('asks for the public model list without a key and without following a redirect', async () => {
  await ensureOpenRouterCatalogFresh()

  expect(requests).toHaveLength(1)
  expect(requests[0].url).toMatch(/^https:\/\/openrouter\.ai\//)
  expect(JSON.stringify(requests[0].init.headers)).not.toMatch(/authorization|bearer/i)
  expect(requests[0].init.redirect).toBe('error')
})
