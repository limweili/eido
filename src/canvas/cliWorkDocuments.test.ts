// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { cliPreviewState, cliWorkFileName, cliWorkAnswerName, cliWorkArtifacts, cliWorkDownloadName, isCliPreviewImage, pageNeedsInternet } from './cliWorkDocuments'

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

  it.each([
    ['<img src="https://example.test/a.png">', true], ['<script async\n src=//example.test/a.js></script>', true],
    ["<link rel='stylesheet' href='https://example.test/a.css'>", true], ['<style>@import url("https://example.test/a.css")</style>', true],
    ["<script>fetch('https://example.test/a.json')</script>", true], ['<script type="module">import a from "https://example.test/a.js"</script>', true],
    ['<style>a{background:url(https://example.test/a.png)}</style>', true], ["<script>import('https://example.test/a.js')</script>", true],
    ["<script>new WebSocket('wss://example.test')</script>", true], ['<style>a{background:url(a.png)}</style>', false],
    ['<img src="logo.png"><script src="app.js"></script>', false], ['<a href="https://example.test">Source</a>', false],
    ['<svg xmlns="http://www.w3.org/2000/svg"></svg>', false], ['<img src="data:image/png;base64,YQ==">', false],
  ])('tells which pages need the internet: %s', (content, needs) => {
    expect(pageNeedsInternet({ kind: 'html', name: 'a.html', content })).toBe(needs)
    expect(pageNeedsInternet({ kind: 'text', name: 'a.txt', content })).toBe(false)
  })

  it('checks a hostile page for web addresses without stalling', () => {
    const start = performance.now()
    for (const part of ['<script ', '<img src', '<link href=', 'fetch(', '@import ', 'from ', ' ', '<']) {
      pageNeedsInternet({ kind: 'html', name: 'a.html', content: part.repeat(Math.floor(1_000_000 / part.length)) })
    }
    expect(performance.now() - start).toBeLessThan(4_000)
  })

  it('uses the answer title and preserves file extensions when saving', () => {
    expect(cliWorkAnswerName('# **Spring launch**\n\nA story.')).toBe('Spring launch')
    expect(cliWorkDownloadName({ kind: 'markdown', name: 'Spring launch', content: '' })).toBe('Spring launch.md')
    expect(cliWorkDownloadName({ kind: 'text', name: 'drafts/story.txt', content: '' })).toBe('story.txt')
    expect(cliWorkDownloadName({ kind: 'html', name: 'CON', content: '' })).toBe('Eido CON.html')
  })
})
