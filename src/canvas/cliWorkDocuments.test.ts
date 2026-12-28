// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { MAX_RENDERED_PAGE } from '../../electron/workspaceBridgeContract'
import { cleanedCliPage, cliPreviewHtml, cliPreviewNeedsBrowser, cliPreviewState, cliWorkFileName, cliWorkAnswerName, cliWorkArtifacts, cliWorkDownloadName, isCliPreviewImage } from './cliWorkDocuments'

describe('local work previews', () => {
  it('extracts completed fenced artifacts while leaving unfinished streaming code alone', () => {
    const artifacts = cliWorkArtifacts('An answer\n```html\n<h1>Report</h1>\n```\n\n```ts\nconst answer = 42\n```\n```md\nUnfinished')
    expect(artifacts.map(artifact => artifact.kind)).toEqual(['html', 'text'])
    expect(artifacts[0].content).toContain('<h1>Report</h1>')
    expect(cliWorkArtifacts('```html\nStill writing')).toEqual([])
  })

  it('pairs unlabelled fences, skips blank blocks and stops at eight', () => {
    const contents = (text: string) => cliWorkArtifacts(text).map(artifact => artifact.content)
    expect(contents('```\nfirst\n```\nThen\n```\n\n```\n```\nsecond\n```\n')).toEqual(['first\n', 'second\n'])
    expect(contents('```\nx\n```\n'.repeat(9))).toEqual(Array(8).fill('x\n'))
  })

  it('reads an answer full of unclosed fences without stalling', () => {
    const unclosed = '```a\n'.repeat(40_000)
    const start = performance.now()
    expect(cliWorkArtifacts(unclosed)).toEqual([])
    expect(cliWorkArtifacts(`\`\`\`ts\nconst answer = 42\n\`\`\`\n${unclosed}`).map(artifact => artifact.content)).toEqual(['const answer = 42\n'])
    expect(performance.now() - start).toBeLessThan(2_000)
  })

  it('retains document text and inline styles with a static resource policy', () => {
    const html = cliPreviewHtml('<!doctype html><html lang="en"><head><style>h1 { font-size: 2em }</style><meta name="description" content="Report"></head><body class="report" style="color: darkgreen"><h1>Report</h1><p>Summary</p><img src="https://example.test/chart.png"><a href="https://example.test">Reference</a><iframe src="https://example.test"></iframe></body></html>')
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect(doc.querySelector('h1')?.textContent).toBe('Report')
    expect(doc.body.className).toBe('report')
    expect(doc.body.style.color).toBe('darkgreen')
    expect(doc.documentElement.lang).toBe('en')
    expect(doc.querySelector('style')?.textContent).toContain('color-scheme')
    expect(doc.querySelector('img')?.hasAttribute('src')).toBe(false)
    expect(doc.querySelector('a')?.hasAttribute('href')).toBe(false)
    expect(doc.querySelector('iframe')).toBeNull()
    expect(doc.querySelector('meta[http-equiv]')?.getAttribute('content')).toContain("default-src 'none'")
  })

  it('allows only inline raster data for image previews', () => {
    expect(isCliPreviewImage('data:image/png;base64,YQ==')).toBe(true)
    expect(isCliPreviewImage('https://example.test/image.png')).toBe(false)
    expect(isCliPreviewImage('data:image/svg+xml;base64,YQ==')).toBe(false)
  })

  it('reads only fences at the start of a line, up to the size limit', () => {
    const contents = (text: string) => cliWorkArtifacts(text).map(artifact => artifact.content)
    expect(contents('  ```\nx\n```\n')).toEqual([])
    expect(contents('```\na\n  ```\n```x\nb\n``` \t\n')).toEqual(['a\n  ```\n```x\nb\n'])
    expect(contents('```a`b\nx\n```\ny\n```\n')).toEqual(['y\n'])
    expect(contents(`${'x'.repeat(512_000)}\n\`\`\`\ny\n\`\`\`\n`)).toEqual([])
  })

  it('uses a safe leaf name on both platforms and hides path controls', () => {
    expect(cliWorkFileName('C:\\Private\\drafts\\Board.md')).toBe('Board.md')
    expect(cliWorkFileName('/home/name/notes/paper\u202egnp.md')).toBe('papergnp.md')
    expect(cliWorkFileName('/private/folder/')).toBe('File')
  })

  it('prevents stale or nonlocal file data from enabling actions', () => {
    const document = { name: 'output.md', kind: 'markdown', content: 'Previous output' } as const
    expect(cliPreviewState(true, document)).toEqual({ kind: 'loading' })
    expect(cliPreviewState(false, { ...document, kind: 'pdf', content: 'https://host/file.pdf' })).toEqual({ kind: 'unavailable' })
    expect(cliPreviewState(false, { ...document, kind: 'image', content: 'data:image/svg+xml;base64,YQ==' })).toEqual({ kind: 'unavailable' })
    expect(cliPreviewState(false, document)).toEqual({ kind: 'ready', document })
  })

  it('keeps generated HTML inert while retaining the visual report', () => {
    const html = cliPreviewHtml('<div contenteditable tabindex="4"><form action="/submit"><input autofocus><button onclick="alert()">Go</button></form><details><summary>Read</summary>Notes</details><script>run()</script></div>')
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect(doc.querySelector('[contenteditable],[tabindex],[autofocus],[onclick],[action],script')).toBeNull()
    expect(doc.querySelectorAll(':disabled')).toHaveLength(2)
    expect(doc.querySelector('details')?.open).toBe(true)
  })

  it('shows pictures held in the page and shapes that point at each other', () => {
    const doc = new DOMParser().parseFromString(cliPreviewHtml('<img src="data:image/svg+xml;base64,YQ=="><img src="data:text/html,x"><img src="logo.png"><svg><symbol id="i"></symbol><use href="#i"></use><use xlink:href="#i"></use><use href="https://example.test/a.svg#i"></use><a href="#i"></a></svg><a href="#i">Jump</a>'), 'text/html')
    expect([...doc.querySelectorAll('img')].map(image => image.hasAttribute('src'))).toEqual([true, false, false])
    expect([...doc.querySelectorAll('use')].map(use => use.attributes.length)).toEqual([1, 1, 0])
    expect(doc.querySelector('a[href]')).toBeNull()
    const drawn = new DOMParser().parseFromString(cliPreviewHtml('<svg><image href="data:image/png;base64,YQ=="/><image href="https://example.test/a.png"/></svg>'), 'text/html')
    expect([...drawn.querySelectorAll('image')].map(image => image.hasAttribute('href'))).toEqual([true, false])
  })

  it('drops shapes that copy each other or copy too much', () => {
    const uses = (content: string) => [...new DOMParser().parseFromString(cliPreviewHtml(content), 'text/html').querySelectorAll('use')]
      .map(use => use.attributes.length)
    expect(uses('<svg><g id="a"><path/></g><g id="b"><use href="#a"/><use href="#a"/></g><use href="#b"/><use id="c" href="#a"/><use xlink:href="#c"/><path id="%61"/><use href="#%61"/><path id="a&#9;5"/><use href="#a&#9;5"/><path id="a&#1;5"/><use href="#a&#1;5"/><use href="#gone"/></svg>'))
      .toEqual([1, 1, 0, 2, 0, 0, 0, 0, 0])
    const kept = uses(`<svg><g id="a">${'<path/>'.repeat(999)}</g>${'<use href="#a"/>'.repeat(30)}</svg>`)
    expect(kept.filter(Boolean)).toHaveLength(20)
    expect(cliPreviewHtml('<svg><filter><feImage href="#a"/></filter></svg>')).not.toContain('href')
  })

  it('says when a picture or script could not come along', () => {
    const page = { kind: 'html', name: 'a.html', content: '<img src="logo.png"><script src="app.js"></script>' } as const
    expect(cliPreviewNeedsBrowser(page)).toBe(true)
    expect(cliPreviewNeedsBrowser({ ...page, content: '<img src="https://example.test/a.png">' })).toBe(true)
    expect(cliPreviewNeedsBrowser({ ...page, rendered: '<img alt="" src="logo.png">' })).toBe(true)
    expect(cliPreviewNeedsBrowser({ ...page, rendered: '<svg><image href="logo.png"/></svg>' })).toBe(true)
    expect(cliPreviewNeedsBrowser({ ...page, rendered: '<script async src="https://example.test/a.js"></script>' })).toBe(true)
    expect(cliPreviewNeedsBrowser({ ...page, rendered: '<img alt="" src="data:image/png;base64,YQ=="><script>done()</script>' })).toBe(false)
  })

  it('cleans the drawn page when there is one', () => {
    const page = { kind: 'html', name: 'a.html', content: '<p>Loading</p><script src="app.js"></script>' } as const
    expect(cleanedCliPage(page)).toMatchObject({ html: expect.stringContaining('<p>Loading</p>'), needsBrowser: true })
    const drawn = cleanedCliPage({ ...page, rendered: '<h1 onclick="run()">Sales</h1>' })
    expect(drawn).toMatchObject({ html: expect.stringContaining('<h1>Sales</h1>'), needsBrowser: false })
    expect(drawn?.html).not.toContain('Loading')
  })

  it('keeps a drawn page whose pictures reach the size limit', () => {
    const start = '<h1>Sales</h1><img src="data:image/png;base64,'
    const rendered = start + 'A'.repeat(MAX_RENDERED_PAGE - start.length - 2) + '">'
    expect(rendered).toHaveLength(MAX_RENDERED_PAGE)
    const html = cleanedCliPage({ kind: 'html', name: 'a.html', content: '', rendered })?.html
    expect(html?.length).toBeGreaterThan(MAX_RENDERED_PAGE)
  }, 30_000)

  it('refuses a page that breaks the cleaning', () => {
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString').mockImplementation(() => { throw new Error('broken') })
    expect(cleanedCliPage({ kind: 'html', name: 'a.html', content: '<p>Report</p>' })).toBeNull()
    parse.mockRestore()
  })

  it('refuses a small page that grows too large when cleaned', () => {
    const content = '<p>' + Array.from({ length: 20 }, (_, i) => `<b title="${i}${'a'.repeat(4_000)}">`).join('') + '<p>x'.repeat(400)
    expect(content.length).toBeLessThan(100_000)
    expect(cleanedCliPage({ kind: 'html', name: 'a.html', content })).toBeNull()
  })

  it('uses the answer title and preserves file extensions when saving', () => {
    expect(cliWorkAnswerName('# **Spring launch**\n\nA story.')).toBe('Spring launch')
    expect(cliWorkDownloadName({ kind: 'markdown', name: 'Spring launch', content: '' })).toBe('Spring launch.md')
    expect(cliWorkDownloadName({ kind: 'text', name: 'drafts/story.txt', content: '' })).toBe('story.txt')
    expect(cliWorkDownloadName({ kind: 'html', name: 'CON', content: '' })).toBe('Eido CON.html')
  })
})
