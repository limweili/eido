import { resolve4, resolve6 } from 'node:dns/promises'
import { EventEmitter } from 'node:events'
import { request, type RequestOptions } from 'node:https'
import { PassThrough } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createLinkPreviewService } from './linkPreviewService'

vi.mock('node:dns/promises', () => ({ resolve4: vi.fn(), resolve6: vi.fn() }))
vi.mock('node:http', () => ({ request: vi.fn() }))
vi.mock('node:https', () => ({ request: vi.fn() }))

const PUBLIC = '93.184.216.34'
const ICON = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64',
)

type Page = Readonly<{ type?: string; body?: string | Buffer; redirect?: string }>

function serve(pages: Record<string, Page>) {
  const visited: RequestOptions[] = []
  vi.mocked(request).mockImplementation(((options: RequestOptions, answer: (incoming: unknown) => void) => {
    visited.push(options)
    const page = pages[`${options.servername}${options.path}`]
    const incoming = Object.assign(new PassThrough(), {
      statusCode: page?.redirect ? 302 : page ? 200 : 404,
      headers: { 'content-type': page?.type ?? 'text/html', location: page?.redirect },
    })
    incoming.end(page?.body)
    return Object.assign(new EventEmitter(), {
      setTimeout: vi.fn(),
      destroy: vi.fn(),
      end: () => queueMicrotask(() => answer(incoming)),
    })
  }) as never)
  return visited
}

const pageTitled = (title: string) => `<head><title>${title}</title><link rel="icon" href="/icon.png"></head>`

beforeEach(() => {
  vi.mocked(request).mockReset()
  vi.mocked(resolve4).mockReset().mockResolvedValue([PUBLIC] as never)
  vi.mocked(resolve6).mockReset().mockResolvedValue([] as never)
})

describe('what a pasted link can make this computer contact', () => {
  it.each([
    ['only a private address', ['192.168.1.1'], []],
    ['a private address beside a public one', [PUBLIC, '10.0.0.5'], []],
    ['this computer over IPv6', [PUBLIC], ['::1']],
  ])('contacts nothing when a public name leads to %s', async (_case, four, six) => {
    const visited = serve({ 'example.com/': { body: pageTitled('Router settings') } })
    vi.mocked(resolve4).mockResolvedValue(four as never)
    vi.mocked(resolve6).mockResolvedValue(six as never)

    expect(JSON.stringify(await createLinkPreviewService().load('https://example.com/'))).not.toContain('Router settings')
    expect(visited).toEqual([])
  })

  it('does not follow a public page to a private address', async () => {
    const visited = serve({
      'example.com/': { redirect: 'https://inside.example/' },
      'inside.example/': { body: pageTitled('Router settings') },
    })
    vi.mocked(resolve4).mockImplementation((async (name: string) => (
      name === 'inside.example' ? ['127.0.0.1'] : [PUBLIC]
    )) as never)

    expect(JSON.stringify(await createLinkPreviewService().load('https://example.com/'))).not.toContain('Router settings')
    expect(visited.map(({ servername }) => servername)).not.toContain('inside.example')
  })

  it('does not follow a public page to a port that websites do not use', async () => {
    const visited = serve({
      'example.com/': { redirect: 'https://example.com:8443/admin' },
      'example.com/admin': { body: pageTitled('Admin panel') },
    })

    expect(JSON.stringify(await createLinkPreviewService().load('https://example.com/'))).not.toContain('Admin panel')
    expect(visited.map(({ path }) => path)).toEqual(['/'])
  })

  it('connects to the address it checked, so a second name lookup cannot swap it', async () => {
    const visited = serve({ 'example.com/': { body: pageTitled('Example') } })

    await expect(createLinkPreviewService().load('https://example.com/')).resolves.toMatchObject({ title: 'Example' })
    expect(new Set(visited.map(({ hostname }) => hostname))).toEqual(new Set([PUBLIC]))
  })
})

describe('how much of a website a preview keeps', () => {
  it('keeps the title of a very long page, but drops an icon that is too large', async () => {
    const long = (icon: Buffer) => serve({
      'example.com/': { body: pageTitled('Long page') + 'x'.repeat(1_100_000) },
      'example.com/icon.png': { type: 'image/png', body: icon },
    })

    long(ICON)
    const kept = await createLinkPreviewService().load('https://example.com/')
    expect(kept).toMatchObject({ title: 'Long page' })
    expect(JSON.stringify(kept)).toContain('data:image/png;base64,')

    long(Buffer.concat([ICON, Buffer.alloc(100_000)]))
    const dropped = await createLinkPreviewService().load('https://example.com/')
    expect(dropped).toMatchObject({ title: 'Long page' })
    expect(JSON.stringify(dropped)).not.toContain('data:image/png;base64,')
  })
})
