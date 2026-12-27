import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLinkPreviewService } from './linkPreviewService'

const site = vi.hoisted(() => ({ port: 0 }))

vi.mock('node:dns/promises', () => ({
  resolve4: async () => ['93.184.216.34'],
  resolve6: async () => [],
}))

vi.mock('node:http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:http')>()
  return {
    ...actual,
    request: (options: http.RequestOptions, respond: (response: http.IncomingMessage) => void) => (
      actual.request({ ...options, hostname: '127.0.0.1', port: site.port }, respond)
    ),
  }
})

const cutOff: string[] = []

const server = http.createServer((request, response) => {
  const path = request.url ?? ''
  response.on('close', () => {
    if (!response.writableFinished) cutOff.push(path)
  })
  if (path === '/silent') return
  response.writeHead(path === '/refused' ? 500 : 200, { 'content-type': 'text/html' })
  if (path === '/stalled' || path === '/refused') response.write('<title>Half a page')
  else if (path === '/long') response.write(`<title>Long page</title>${'x'.repeat(1_000_001)}`)
  else if (path === '/picture-stalls') {
    response.end('<title>Kept title</title><meta property="og:image" content="/silent">')
  } else response.end('<title>&#1114112;</title>')
})

describe('link preview clean-up', () => {
  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    site.port = (server.address() as AddressInfo).port
  })
  beforeEach(() => {
    cutOff.length = 0
  })
  afterAll(() => {
    server.closeAllConnections()
    server.close()
  })

  it.each(['/silent', '/stalled'])('closes the connection to %s at the deadline', async (path) => {
    const service = createLinkPreviewService({ requestDeadlineMs: 300 })
    await expect(service.load(`http://example.com${path}`)).resolves.toMatchObject({
      status: 'fallback',
    })
    await vi.waitFor(() => expect(cutOff).toEqual([path]))
  })

  it('keeps the title and closes the connection to a picture that never arrives', async () => {
    await expect(createLinkPreviewService({ requestDeadlineMs: 600 })
      .load('http://example.com/picture-stalls')).resolves.toMatchObject({
      status: 'ready',
      title: 'Kept title',
    })
    await vi.waitFor(() => expect(cutOff).toEqual(['/silent']))
  })

  it('closes the connection to a site that refuses the page', async () => {
    const loading = createLinkPreviewService({ requestDeadlineMs: 20_000 })
      .load('http://example.com/refused')
    await vi.waitFor(() => expect(cutOff).toEqual(['/refused']))
    await expect(loading).resolves.toMatchObject({ status: 'fallback' })
  })

  it('stops reading a page at the byte limit and keeps what it read', async () => {
    await expect(createLinkPreviewService({ requestDeadlineMs: 2_000 })
      .load('http://example.com/long')).resolves.toMatchObject({ title: 'Long page' })
    await vi.waitFor(() => expect(cutOff).toContain('/long'))
  })

  it('falls back when a page holds text that cannot be decoded', async () => {
    await expect(createLinkPreviewService().load('http://example.com/unreadable')).resolves.toEqual({
      url: 'http://example.com/unreadable',
      status: 'fallback',
    })
  })
})
