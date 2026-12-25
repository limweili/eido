// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { cliPreviewHtml, cliPreviewState, cliWorkFileName, cliWorkAnswerName, cliWorkArtifacts, cliWorkDownloadName, isCliPreviewImage } from './cliWorkDocuments'

describe('local work previews', () => {
  it('extracts completed fenced artifacts while leaving unfinished streaming code alone', () => {
    const artifacts = cliWorkArtifacts('An answer\n```html\n<h1>Report</h1>\n```\n\n```ts\nconst answer = 42\n```\n```md\nUnfinished')
    expect(artifacts.map(artifact => artifact.kind)).toEqual(['html', 'text'])
    expect(artifacts[0].content).toContain('<h1>Report</h1>')
    expect(cliWorkArtifacts('```html\nStill writing')).toEqual([])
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

  it('uses the answer title and preserves file extensions when saving', () => {
    expect(cliWorkAnswerName('# **Spring launch**\n\nA story.')).toBe('Spring launch')
    expect(cliWorkDownloadName({ kind: 'markdown', name: 'Spring launch', content: '' })).toBe('Spring launch.md')
    expect(cliWorkDownloadName({ kind: 'text', name: 'drafts/story.txt', content: '' })).toBe('story.txt')
    expect(cliWorkDownloadName({ kind: 'html', name: 'CON', content: '' })).toBe('Eido CON.html')
  })
})
