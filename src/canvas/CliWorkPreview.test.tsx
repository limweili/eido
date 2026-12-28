// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OverlayProvider } from '../ui/overlays'
import { cleanCliPage } from './cleanCliPage'
import type { CleanedCliPage, CliWorkDocument } from './cliWorkDocuments'
import { CliWork } from './CliWork'

vi.mock('./cleanCliPage', async () => {
  const { cleanedCliPage } = await import('./cliWorkDocuments')
  return {
    cleanCliPage: vi.fn((page: CliWorkDocument, done: (result: CleanedCliPage | null) => void) => {
      done(cleanedCliPage(page))
      return () => {}
    }),
  }
})

const folderId = '11111111-1111-4111-8111-111111111111'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

async function openPreview(path: string, document: object | null, openFile = vi.fn(async () => true)) {
  vi.stubGlobal('eidoWorkspaces', {
    openFile, preview: vi.fn(async () => document),
    boardFolders: async () => ({ workspaceId: 'current-set', folders: [{ id: folderId, name: 'Project' }] }),
  })
  render(<OverlayProvider><CliWork workKey={path} text="Done" ideaId="board" files={[{ folderId, path }]} /></OverlayProvider>)
  fireEvent.click(screen.getByRole('button', { name: path }))
  await screen.findByRole('button', { name: 'Show in folder' })
  return openFile
}

it('stays open when a text drag ends outside it, and closes on a click outside', async () => {
  await openPreview('notes.txt', { kind: 'text', name: 'notes.txt', content: 'words to select' })
  fireEvent.click(document.body)
  fireEvent.click(document.documentElement)
  expect(screen.getByRole('button', { name: 'Close preview' })).toBeInTheDocument()
  fireEvent.click(document.body.appendChild(document.createElement('main')))
  expect(screen.queryByRole('button', { name: 'Close preview' })).toBeNull()
})

describe('opening a previewed file outside Eido', () => {
  it('offers a page to the browser and its folder, and says when neither worked', async () => {
    const openFile = await openPreview('report.html', { kind: 'html', name: 'report.html', content: '<h1>Report</h1>' })
    fireEvent.click(screen.getByRole('button', { name: 'Open in browser' }))
    expect(openFile).toHaveBeenLastCalledWith('board', { folderId, path: 'report.html' }, 'browser')
    fireEvent.click(screen.getByRole('button', { name: 'Show in folder' }))
    expect(openFile).toHaveBeenLastCalledWith('board', { folderId, path: 'report.html' }, 'folder')
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    openFile.mockResolvedValueOnce(false)
    fireEvent.click(screen.getByRole('button', { name: 'Open in browser' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('It may have moved')
  })

  const frame = () => waitFor(() => document.querySelector('iframe')!.getAttribute('srcdoc')!)
  const content = '<h1>Sales</h1><script>draw()</script>'

  it('shows the drawn page without its script', async () => {
    await openPreview('drawn.html', { kind: 'html', name: 'drawn.html', content, rendered: '<h1>Sales</h1><svg></svg><script>draw()</script>' })
    expect(await frame()).toContain('<svg')
    expect(await frame()).not.toContain('<script')
    expect(screen.queryByText(/only show in a browser/)).toBeNull()
  })

  it('says when parts of a page need a browser', async () => {
    await openPreview('failed.html', { kind: 'html', name: 'failed.html', content })
    expect(await frame()).toContain('Sales')
    expect(screen.getByText(/only show in a browser/)).toBeInTheDocument()
  })

  it('says so when a page takes too long to clean, and still offers its code and the browser', async () => {
    let answer: ((result: CleanedCliPage | null) => void) | undefined
    vi.mocked(cleanCliPage).mockImplementationOnce((_page, done) => { answer = done; return () => {} })
    await openPreview('heavy.html', { kind: 'html', name: 'heavy.html', content })
    expect(screen.getByText('Opening…')).toBeInTheDocument()
    await waitFor(() => expect(answer).toBeDefined())
    act(() => answer?.(null))
    expect(screen.getByText('Eido can’t preview this page. Open it in a browser instead.')).toBeInTheDocument()
    expect(document.querySelector('iframe')).toBeNull()
    expect(screen.getByRole('button', { name: 'Open in browser' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'View code' }))
    expect(screen.getByText(content)).toBeInTheDocument()
  })

  it('stops cleaning a page when its preview closes', async () => {
    const stop = vi.fn()
    const start = vi.fn(() => stop)
    vi.mocked(cleanCliPage).mockImplementationOnce(start)
    await openPreview('heavy.html', { kind: 'html', name: 'heavy.html', content })
    await waitFor(() => expect(start).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }))
    expect(stop).toHaveBeenCalledOnce()
  })

  it('never offers other files to the browser', async () => {
    await openPreview('plan.md', { kind: 'markdown', name: 'plan.md', content: '# Plan' })
    expect(screen.queryByRole('button', { name: 'Open in browser' })).toBeNull()
  })

  it('still finds the folder of a file it cannot preview', async () => {
    await openPreview('slides.pptx', null, vi.fn(async () => false))
    fireEvent.click(screen.getByRole('button', { name: 'Show in folder' }))
    expect(await screen.findByText('This file is no longer in its folder.')).toBeInTheDocument()
  })

  it('hides both for a page written inside the answer', async () => {
    render(<OverlayProvider><CliWork workKey="inline" text={'```html\n<h1>Report</h1>\n```'} /></OverlayProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Page 1' }))
    expect(await screen.findByRole('button', { name: 'View code' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /browser|folder/ })).toBeNull()
  })
})

describe('resizing the side panel', () => {
  const chosen = () => document.documentElement.style.getPropertyValue('--e-side-preview-chosen')

  const leave = () => { cleanup(); document.body.replaceChildren() }

  it('keeps the chosen width for the next file until it is reset', async () => {
    localStorage.clear()
    vi.stubGlobal('innerWidth', 1400)
    await openPreview('plan.md', { kind: 'markdown', name: 'plan.md', content: '# Plan' })
    const handle = () => screen.getByRole('separator', { name: 'Resize side panel' })
    expect(chosen()).toBe('')
    expect(handle()).toHaveAttribute('aria-valuenow', '588')
    fireEvent.keyDown(handle(), { key: 'ArrowLeft' })
    expect(chosen()).toBe('604px')
    fireEvent.keyDown(handle(), { key: 'End' })
    expect(handle()).toHaveAttribute('aria-valuenow', '1016')
    leave()

    document.documentElement.removeAttribute('style')
    await openPreview('next.md', { kind: 'markdown', name: 'next.md', content: '# Next' })
    expect(chosen()).toBe('1016px')
    fireEvent.doubleClick(handle())
    expect(chosen()).toBe('')
    expect(handle()).toHaveAttribute('aria-valuenow', '588')
    leave()

    await openPreview('last.md', { kind: 'markdown', name: 'last.md', content: '# Last' })
    expect(handle()).toHaveAttribute('aria-valuenow', '588')
  })

  it('saves the width when a drag ends, and ignores a saved width it cannot use', async () => {
    localStorage.clear()
    vi.stubGlobal('innerWidth', 1400)
    HTMLElement.prototype.setPointerCapture ??= () => {}
    await openPreview('plan.md', { kind: 'markdown', name: 'plan.md', content: '# Plan' })
    const handle = () => screen.getByRole('separator', { name: 'Resize side panel' })
    fireEvent.pointerDown(handle(), { button: 0, pointerId: 1, clientX: 800 })
    fireEvent.pointerMove(handle(), { pointerId: 1, clientX: 700 })
    expect(localStorage.getItem('eido-side-preview-width')).toBeNull()
    fireEvent.pointerUp(handle(), { pointerId: 1 })
    expect(localStorage.getItem('eido-side-preview-width')).toBe('688')
    for (const saved of ['12', 'wide', 'Infinity']) {
      leave()
      document.documentElement.removeAttribute('style')
      localStorage.setItem('eido-side-preview-width', saved)
      await openPreview('next.md', { kind: 'markdown', name: 'next.md', content: '# Next' })
      expect(chosen(), saved).toBe('')
    }
    localStorage.clear()
  })

  it('has no resize edge as a full sheet', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
    await openPreview('plan.md', { kind: 'markdown', name: 'plan.md', content: '# Plan' })
    expect(screen.queryByRole('separator')).toBeNull()
  })
})

describe('switching between previewed files', () => {
  it('returns to the line that was read in long code, whatever the text above it measures', async () => {
    let height = 100
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(9_000)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const pieces = [...document.querySelectorAll('.cli-preview__text > span')]
      const top = pieces.includes(this) ? pieces.indexOf(this) * height - screen.getByLabelText('File contents').scrollTop : 0
      return new DOMRect(0, top, 0, 0)
    })
    await openPreview('long.html', { kind: 'html', name: 'long.html', content: '<p>बबबब</p>\n'.repeat(6_000) + 'ब'.repeat(20_001) })
    fireEvent.click(screen.getByRole('button', { name: 'View code' }))
    const body = screen.getByLabelText('File contents')
    body.scrollTop = 1_250
    fireEvent.scroll(body)
    fireEvent.click(screen.getByRole('button', { name: 'Back to preview' }))
    fireEvent.scroll(body)
    height = 70
    fireEvent.click(screen.getByRole('button', { name: 'View code' }))
    expect(body.scrollTop).toBe(12 * 70 + 50)
    vi.restoreAllMocks()
  })

  it('goes straight to the end of long text on End, and leaves other keys and short text to the browser', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockReturnValue(9_000)
    const text = ['ब'.repeat(21_000), 'ब'].map(code => '```ts\n' + code + '\n```').join('\n\n')
    render(<OverlayProvider><CliWork workKey="end" text={text} /></OverlayProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Code 1' }))
    const body = await screen.findByLabelText('File contents')
    fireEvent.keyDown(body, { key: 'End', shiftKey: true })
    fireEvent.keyDown(body, { key: 'End', altKey: true })
    fireEvent.keyDown(body, { key: 'ArrowDown' })
    expect(body.scrollTop).toBe(0)
    expect(fireEvent.keyDown(body, { key: 'End' })).toBe(false)
    expect(body.scrollTop).toBe(9_000)
    body.scrollTop = 0
    fireEvent.keyDown(body, { key: 'ArrowDown', metaKey: true })
    expect(body.scrollTop).toBe(9_000)

    fireEvent.click(screen.getByRole('tab', { name: 'Code 2' }))
    const short = screen.getByLabelText('File contents')
    short.scrollTop = 0
    expect(fireEvent.keyDown(short, { key: 'End' })).toBe(true)
    expect(short.scrollTop).toBe(0)
    vi.restoreAllMocks()
  })

  it('stops following the selection when the file closes', async () => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    const follow = vi.spyOn(document, 'addEventListener')
    const stop = vi.spyOn(document, 'removeEventListener')
    const listeners = (spy: typeof follow) => spy.mock.calls.filter(([type]) => type === 'selectionchange').map(([, listener]) => listener)
    await openPreview('long.txt', { kind: 'text', name: 'long.txt', content: 'ब'.repeat(21_000) })
    const [listener] = listeners(follow).slice(-1)
    expect(listener).toBeTypeOf('function')
    fireEvent.click(screen.getByRole('button', { name: 'Close preview' }))
    expect(listeners(stop)).toContain(listener)
    vi.restoreAllMocks()
  })

  it('keeps the code view with the page it was opened on', async () => {
    const text = '```html\n<h1>First</h1>\n```\n\n```html\n<h1>Second</h1>\n```'
    render(<OverlayProvider><CliWork workKey="pages" text={text} /></OverlayProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Page 1' }))
    fireEvent.click(await screen.findByRole('button', { name: 'View code' }))
    expect(screen.getByText('<h1>First</h1>')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Page 2' }))
    expect(screen.getByRole('button', { name: 'View code' })).toBeInTheDocument()
    expect(screen.queryByText('<h1>Second</h1>')).toBeNull()
    expect(document.querySelector('iframe')).toBeVisible()

    fireEvent.click(screen.getByRole('tab', { name: 'Page 1' }))
    expect(screen.getByRole('button', { name: 'Back to preview' })).toBeInTheDocument()
    expect(screen.getByText('<h1>First</h1>')).toBeInTheDocument()
  })
})
