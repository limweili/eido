import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { closeSheet, createReportPageAssets, cssReferences, reportPageAddress, type ReportPageRequests } from './reportPageAssets'

const folder = path.resolve('site')
const url = (file: string) => 'report://page-1' + pathToFileURL(path.join(folder, file)).pathname
const data = (mime: string, text: string) => `data:${mime};base64,${Buffer.from(text).toString('base64')}`

function assets(files: Record<string, [mime: string, text: string]>, limit = 100_000) {
  const read = vi.fn(async (file: string) => {
    const found = files[path.relative(folder, file).split(path.sep).join('/')]
    return found ? { mime: found[0], bytes: Buffer.from(found[1]) } : null
  })
  const page = createReportPageAssets(url('index.html'), { path: path.join(folder, 'index.html'), read }, limit)
  const answer = (wanted: Partial<ReportPageRequests>) => page.answer({ size: 0, images: [], css: [], scripts: [], ...wanted })
  return { read, page, answer }
}

describe('files a drawn page refers to', () => {
  it('follows stylesheets to their pictures, fonts, and imports from where each one sits', async () => {
    const { answer } = assets({
      'css/main.css': ['text/css', '\ufeff@import "parts/type.css";@import url(print.css) print;a{background:url(../img/a.png)}'],
      'css/parts/type.css': ['text/css', "@font-face{src:url('../../f.woff2') format('woff2')}"],
      'css/print.css': ['text/css', 'b{color:red}'],
      'img/a.png': ['image/png', 'A'],
      'f.woff2': ['font/woff2', 'F'],
    })
    const { css } = await answer({ css: [{ url: url('css/main.css') }] })
    expect(css).toEqual([
`@font-face{src:url("${data('font/woff2', 'F')}") format('woff2')}@media print{b{color:red}}a{background:url("${data('image/png', 'A')}")}`,
    ])
  })

  it('leaves comments, plain text, web addresses, and missing files as written', async () => {
    const { answer, read } = assets({ 'a.png': ['image/png', 'A'], 'a.js': ['text/javascript', 'x'] })
    const text = '/* url(a.png) */a{content:"url(a.png)";mask:url(#m);background:url(https://example.test/a.png),url(gone.png),url(a.js),url(data:image/png;base64,AA)}'
    expect((await answer({ css: [{ text }] })).css).toEqual([text])
    expect(read.mock.calls.map(([file]) => file)).toEqual([path.join(folder, 'gone.png'), path.join(folder, 'a.js')])
  })

  it('reads past escaped quotes and keeps the part of a picture an address names', async () => {
    const { answer } = assets({ 'a.svg': ['image/svg+xml', 'A'] })
    const text = String.raw`.content-\[\'\'\]{content:''}.a\"b{background:url(a.svg#icon)}`
    expect((await answer({ css: [{ text }], images: [url('a.svg') + '#view'] }))).toMatchObject({
      css: [text.replace('url(a.svg#icon)', `url("${data('image/svg+xml', 'A')}#icon")`)],
      data: [data('image/svg+xml', 'A') + '#view'], images: [0],
    })
  })

  it.each([
    ['a layer', '@layer x,y;@import "b.css" layer(x) screen;a{}', '@layer x,y;@layer x{@media screen{b{}}}a{}'],
    ['a layer without a name', '@charset "utf-8";/* first */@import "b.css" layer;', '@charset "utf-8";/* first */@layer {b{}}'],
    ['a comment that holds a semicolon', '@import "b.css" /* a;b */ print;a{}', '@media print{b{}}a{}'],
    ['a late import, which browsers ignore', 'a{}@import "b.css";', 'a{}@import "b.css";'],
    ['a support test', '@import "b.css" supports(gap:1px);a{}', '@import "b.css" supports(gap:1px);a{}'],
    ['an unfinished rule', '@import "open.css";a{}', '@media x{b{}}a{}'],
    ['a stray end', '@import "stray.css" print;a{}', '@media print{b{}!c{}}a{}'],
    ['a web page marker', '<!--@import "b.css";-->a{}', '<!--b{}-->a{}'],
    ['an import after a later layer list', '@import "b.css";@layer z;@import "b.css";', 'b{}@layer z;@import "b.css";'],
    ['Windows line ends', 'a{content:"x\\\r\ny"}\r\nb{background:url(b.png)}', `a{content:"x\\\ny"}\nb{background:url("${data('image/png', 'B')}")}`],
    ['an ending without a semicolon', '@import "list.css";a{}', '@layer z;a{}'],
    ['a quote left open on one line', 'a{content:"x\n}b{background:url(b.png)}', `a{content:"x\n}b{background:url("${data('image/png', 'B')}")}`],
  ])('places imported styles as a browser would for %s', async (_, text, expected) => {
    const { answer } = assets({
      'b.css': ['text/css', 'b{}'], 'open.css': ['text/css', '@media x{b{}'], 'stray.css': ['text/css', 'b{}}c{}'], 'list.css': ['text/css', '@layer z'], 'b.png': ['image/png', 'B'],
    })
    expect((await answer({ css: [{ text }] })).css).toEqual([expected])
  })

  it.each([
    ['a{b:url("x', 'a{b:url("x")}'], ['a{b:url(x', 'a{b:url(x)}'], ['a{b:url("x" y', 'a{b:url("x" y)}'],
    ['a{b:"x', 'a{b:"x"}'], ['a{/* x', 'a{/* x*/}'], ['a{/* x */', 'a{/* x */}'], ['a{b:c(d[e', 'a{b:c(d[e])}'], ['a{}', 'a{}'],
    ['@layer z', '@layer z;'], ['a{};', 'a{};{}'], ['a{}@import url(x)/* y */', 'a{}@import url(x)/* y */;'], ['@layer z; /* x */', '@layer z; /* x */'],
    ['a{}b > c', 'a{}b > c{}'], ['a{}b\\', 'a{}b\\\ufffd{}'], ['a{}b\\\\', 'a{}b\\\\{}'], ['a{}b[c', 'a{}b[c]{}'], ['a;@layer z;b', 'a;@layer z;b{}'],
  ])('finishes %s so it cannot swallow the styles after it', (text, expected) => {
    expect(closeSheet(text)).toBe(expected)
  })

  it('stops at stylesheets that import each other', async () => {
    const { answer } = assets({ 'a.css': ['text/css', '@import "b.css";a{}'], 'b.css': ['text/css', '@import "a.css";b{}'] })
    expect((await answer({ css: [{ url: url('a.css') }] })).css[0]).toMatch(/^@import.*b\{\}a\{\}$/)
  })

  it('cannot end the style element it is placed in', async () => {
    const { answer } = assets({ 'a.css': ['text/css', 'a{}</style><h1>Out</h1>'] })
    expect((await answer({ css: [{ url: url('a.css') }] })).css[0]).not.toMatch(/<\/style/i)
  })

  it('sends a repeated picture once and stops before the page grows too large', async () => {
    const { answer, read } = assets({ 'a.png': ['image/png', 'A'.repeat(300)], 'b.png': ['image/png', 'B'] }, 1_000)
    const wanted = ['a.png', 'a.png', 'a.png', 'b.png'].map(url)
    const { data: sent, images } = await answer({ images: wanted })
    expect(images).toEqual([0, 0, -1, 1])
    expect(sent).toEqual([data('image/png', 'A'.repeat(300)), data('image/png', 'B')])
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('reads files named by a file address, but never the web or another computer', async () => {
    const { answer, read } = assets({ 'a.png': ['image/png', 'A'] })
    const { images } = await answer({ images: [
      pathToFileURL(path.join(folder, 'a.png')).href, 'https://example.test/a.png', 'file://server/share/a.png', 'eido://app/a.png',
    ] })
    expect(images).toEqual([0, -1, -1, -1])
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('reads nothing for a page that has no folder', async () => {
    const page = createReportPageAssets('report://page-1/', undefined, 1_000)
    await expect(page.serve(url('a.png'))).resolves.toBeNull()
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
    const page = createReportPageAssets(url('index.html'), { path: path.join(folder, 'index.html'), read }, 1_000)
    const base = 'report://page-1' + pathToFileURL(folder).pathname
    const same = await Promise.all(['/a.png', '//a.png', '///a.png', '/a.png?1'].map(name => page.serve(base + name)))
    expect(same.every(Boolean)).toBe(true)
    expect(read).toHaveBeenCalledTimes(1)
    const names = Array.from({ length: 11 }, (_, index) => index + '.png')
    await page.answer({ size: 0, images: names.map(url), css: [], scripts: [] })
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

  it('counts the page itself and stops following imports that go too deep', async () => {
    const { answer } = assets({ 'a.png': ['image/png', 'A'] }, 1_000)
    expect((await answer({ size: 990, images: [url('a.png')] })).images).toEqual([-1])
    const sheets = Object.fromEntries(Array.from({ length: 9 }, (_, index) =>
      [index + '.css', ['text/css', `@import "${index + 1}.css";s${index}{}`] as [string, string]]))
    const { answer: follow, read } = assets(sheets)
    await follow({ css: [{ url: url('0.css') }] })
    expect(read.mock.calls.map(([file]) => path.basename(file))).toEqual(['0.css', '1.css', '2.css', '3.css', '4.css', '5.css'])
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

  it('places only stylesheets as styles, and counts them against the page', async () => {
    const { answer } = assets({ 'a.js': ['text/javascript', 'a{}'], 'a.css': ['text/css', 'a{color:red}'] }, 20)
    const { css } = await answer({ css: ['a.js', 'a.css', 'a.css'].map(name => ({ url: url(name) })) })
    expect(css).toEqual([null, 'a{color:red}', null])
  })

  it('leaves out stylesheets that would take long to read through', async () => {
    const megabyte = 1024 * 1024
    const { answer } = assets({
      'large.css': ['text/css', ' '.repeat(2 * megabyte + 1)], 'fits.css': ['text/css', ' '.repeat(2 * megabyte)],
    }, 50 * megabyte)
    const fits = { url: url('fits.css') }
    const { css } = await answer({ css: [{ url: url('large.css') }, { text: ' '.repeat(2 * megabyte + 1) }, fits, fits, { text: 'a{}' }] })
    expect(css.map(text => text?.length ?? null)).toEqual([null, null, 2 * megabyte, 2 * megabyte, null])
  })

  it('stops work and reading once the page is closed', async () => {
    const { page, answer, read } = assets({ 'a.png': ['image/png', 'A'] })
    page.close()
    await expect(answer({ images: [url('a.png')] })).rejects.toThrow('closed')
    await expect(page.serve(url('a.png'))).resolves.toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it.each([
    ['unclosed strings', '"' + '\\"'.repeat(500_000)], ['unclosed quotes', `"'`.repeat(500_000)],
    ['unclosed comments', '/*'.repeat(500_000)], ['unclosed addresses', 'url('.repeat(250_000)],
    ['unclosed quoted addresses', 'url("'.repeat(200_000)], ['unfinished imports', '@import '.repeat(125_000)],
    ['repeated comments', '/**/'.repeat(250_000) + ';'.repeat(1_000)], ['loose semicolons', 'a' + ';'.repeat(1_000_000)],
    ['stray ends', '}'.repeat(1_000_000)], ['trailing escapes', '\\'.repeat(1_000_001)],
    ['long gaps', 'url(' + ' '.repeat(1_000_000)],
  ])('scans hostile styles with %s in one pass', (_, text) => {
    const start = performance.now()
    expect([...cssReferences(text)].length).toBeLessThan(100_001)
    expect(closeSheet(text).length).toBeGreaterThanOrEqual(text.length)
    expect(performance.now() - start).toBeLessThan(4_000)
  })

  it.runIf(process.platform === 'win32')('finds files beside a page on a shared drive', async () => {
    const shared = '\\\\server\\share\\site'
    const read = vi.fn(async () => null)
    const page = createReportPageAssets('', { path: shared + '\\index.html', read }, 1_000)
    const address = reportPageAddress('report://page-1', shared + '\\pages\\index.html')
    await page.serve(new URL('../a.png', address).href)
    expect(read).toHaveBeenCalledWith(shared + '\\a.png', expect.any(Number))
  })
})
