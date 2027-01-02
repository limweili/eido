import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { createReportPageAssets, reportPageAddress, reportPageFile } from './reportPageAssets'

const folder = path.resolve('site')
const origin = 'report://page-' + '1'.repeat(32)
const url = (file: string) => origin + pathToFileURL(path.join(folder, file)).pathname

function assets(files: Record<string, [mime: string, text: string]>) {
  const read = vi.fn(async (file: string) => {
    const found = files[path.relative(folder, file).split(path.sep).join('/')]
    return found ? { mime: found[0], bytes: Buffer.from(found[1]) } : null
  })
  return { read, page: createReportPageAssets({ path: path.join(folder, 'index.html'), read }) }
}

describe('files a live page refers to', () => {
  it('serves a file beside the page, and nothing for a missing one', async () => {
    const { page } = assets({ 'a b/c#1.css': ['text/css', 'a{}'] })
    await expect(page.serve(url('a b/c#1.css'))).resolves.toEqual({ mime: 'text/css', bytes: Buffer.from('a{}') })
    await expect(page.serve(url('gone.css'))).resolves.toBeNull()
  })

  it('reads only for the address of a page, never for the web, a file address, or Eido itself', async () => {
    const { page, read } = assets({ 'a.png': ['image/png', 'A'] })
    for (const address of [
      pathToFileURL(path.join(folder, 'a.png')).href, 'https://example.test/a.png', 'file://server/share/a.png', 'eido://app/a.png',
      url('a.png').replace('page-', 'other-'), url('a.png').replace('1'.repeat(32), '1'),
    ]) await expect(page.serve(address), address).resolves.toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('finds the page again from its own address', () => {
    const file = path.join(folder, "my page's #1.html")
    expect(reportPageFile(reportPageAddress(origin, file))).toBe(file)
  })

  it('reads nothing for a page that has no folder', async () => {
    await expect(createReportPageAssets(undefined).serve(url('a.png'))).resolves.toBeNull()
  })

  it('reads one file once however its address is spelled, and never past the page budget', async () => {
    const size = 7 * 1024 * 1024
    let reading = 0
    let most = 0
    let held = 0
    const read = vi.fn(async (_file: string, limit: number) => {
      reading += 1
      held += limit
      most = Math.max(most, reading)
      expect(held).toBeLessThanOrEqual(64 * 1024 * 1024)
      await new Promise(resolve => setTimeout(resolve, 1))
      reading -= 1
      held -= limit - (size <= limit ? size : 0)
      return size <= limit ? { mime: 'image/png', bytes: Buffer.alloc(size) } : null
    })
    const page = createReportPageAssets({ path: path.join(folder, 'index.html'), read })
    const base = origin + pathToFileURL(folder).pathname
    const same = await Promise.all(['/a.png', '//a.png', '///a.png', '/a.png?1'].map(name => page.serve(base + name)))
    expect(same.every(Boolean)).toBe(true)
    expect(read).toHaveBeenCalledTimes(1)
    await Promise.all(Array.from({ length: 11 }, (_, index) => page.serve(url(index + '.png'))))
    expect(read).toHaveBeenCalledTimes(12)
    expect(await Promise.all(read.mock.results.map(async result => (await result.value) !== null)))
      .toEqual([...Array(9).fill(true), false, false, false])
    expect(most).toBeGreaterThan(4)
    expect(most).toBeLessThanOrEqual(8)
  })

  it('stops handing the same file out again and again', async () => {
    const { page } = assets({ 'a.png': ['image/png', 'A'.repeat(8 * 1024 * 1024)] })
    const served = []
    for (let index = 0; index < 10; index += 1) served.push(Boolean(await page.serve(url('a.png') + '?' + index)))
    expect(served).toEqual([...Array(8).fill(true), false, false])
  })

  it('reads no more than 2,000 files for one page', async () => {
    const { page, read } = assets({ 'last.png': ['image/png', 'A'] })
    await Promise.all(Array.from({ length: 2_000 }, (_, index) => page.serve(url(index + '.png'))))
    await expect(page.serve(url('last.png'))).resolves.toBeNull()
    expect(read).toHaveBeenCalledTimes(2_000)
  })

  it('refuses a file that comes back larger than it was asked to be', async () => {
    const { page } = assets({ 'large.png': ['image/png', 'A'.repeat(8 * 1024 * 1024 + 1)] })
    await expect(page.serve(url('large.png'))).resolves.toBeNull()
  })

  it('stops reading once the page is closed', async () => {
    const { page, read } = assets({ 'a.png': ['image/png', 'A'] })
    page.close()
    await expect(page.serve(url('a.png'))).resolves.toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it.runIf(process.platform === 'win32')('finds files beside a page on a shared drive', async () => {
    const shared = '\\\\server\\share\\site'
    const read = vi.fn(async () => null)
    const page = createReportPageAssets({ path: shared + '\\index.html', read })
    const address = reportPageAddress(origin, shared + '\\pages\\index.html')
    await page.serve(new URL('../a.png', address).href)
    expect(read).toHaveBeenCalledWith(shared + '\\a.png', expect.any(Number))
  })
})
