// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { useRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OverlayProvider, useOverlayContract } from '../ui/overlays'
import { CliWork } from './CliWork'
import { CliWorkPreview } from './CliWorkPreview'
import { closeSidePreview, keepSidePreview } from './sidePreview'
import { SidePreviewHost } from './SidePreviewHost'

const pageAddress = 'report://page-' + '0'.repeat(32) + '/'
const folderId = '11111111-1111-4111-8111-111111111111'

afterEach(() => {
  cleanup()
  closeSidePreview()
  keepSidePreview(false)
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

async function openPreview(path: string, document: object | null, openFile = vi.fn(async () => true), showPage = vi.fn(async (): Promise<string | null> => pageAddress)) {
  vi.stubGlobal('eidoWorkspaces', {
    openFile, preview: vi.fn(async () => document), showPage,
    boardFolders: async () => ({ workspaceId: 'current-set', folders: [{ id: folderId, name: 'Project' }] }),
  })
  render(<OverlayProvider><CliWork workKey={path} text="Done" ideaId="board" files={[{ folderId, path }]} /><SidePreviewHost /></OverlayProvider>)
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

describe('keeping the side panel open', () => {
  const plan = { kind: 'markdown', name: 'plan.md', content: '# Plan' }
  const close = () => screen.queryByRole('button', { name: 'Close preview' })
  const keep = () => screen.getByRole('button', { name: 'Keep open' })
  const clickBoard = () => fireEvent.click(document.body.appendChild(document.createElement('main')))
  const answer = (shown: boolean, paths = ['plan.md']) => <OverlayProvider>{shown && <CliWork workKey="kept" ideaId="board" text="Done" files={paths.map(path => ({ folderId, path }))} />}<SidePreviewHost /></OverlayProvider>

  it('stays through clicks and Escape on the Board until the person closes it', async () => {
    await openPreview('plan.md', plan)
    expect(keep()).toHaveAttribute('aria-pressed', 'false')
    await act(async () => { fireEvent.click(keep()) })
    expect(keep()).toHaveAttribute('aria-pressed', 'true')
    keep().focus()
    fireEvent.pointerDown(document.body.appendChild(document.createElement('main')))
    expect(document.body).toHaveFocus()
    clickBoard()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(close()).toBeInTheDocument()
    fireEvent.click(close()!)
    expect(close()).toBeNull()
    await waitFor(() => expect(screen.getByRole('button', { name: 'plan.md' })).toHaveFocus())
  })

  it('closes on Escape inside the panel', async () => {
    await openPreview('plan.md', plan)
    await act(async () => { fireEvent.click(keep()) })
    fireEvent.keyDown(keep(), { key: 'Escape' })
    expect(close()).toBeNull()
  })

  it('leaves Escape to a page that the person uses in a kept panel, and closes an ordinary one', async () => {
    await openPreview('sales.html', { kind: 'html', name: 'sales.html', content: '<p>Sales</p>', address: pageAddress })
    const pressInPage = () => {
      const view = document.querySelector<HTMLElement>('webview')!
      view.tabIndex = -1
      view.focus()
      fireEvent.keyDown(document.body, { key: 'Escape' })
    }
    await act(async () => { fireEvent.click(keep()) })
    const board = vi.fn()
    window.addEventListener('keydown', board)
    pressInPage()
    expect(board).not.toHaveBeenCalled()
    expect(close()).toBeInTheDocument()
    keep().focus()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(board).toHaveBeenCalledOnce()
    window.removeEventListener('keydown', board)
    await act(async () => { fireEvent.click(keep()) })
    pressInPage()
    expect(close()).toBeNull()
  })

  it('takes the focus when it opens already kept, and keeps it on the pin when that is let go', async () => {
    keepSidePreview(true)
    await openPreview('plan.md', plan)
    await waitFor(() => expect(close()).toHaveFocus())
    await act(async () => { fireEvent.click(keep()) })
    await waitFor(() => expect(keep()).toHaveFocus())
  })

  it('stays when Escape only ends the composition of a word', async () => {
    await openPreview('plan.md', plan)
    await act(async () => { fireEvent.click(keep()) })
    fireEvent.keyDown(keep(), { key: 'Escape', isComposing: true })
    expect(close()).toBeInTheDocument()
  })

  it('cannot be used while a question covers it', async () => {
    await openPreview('plan.md', plan)
    await act(async () => { fireEvent.click(keep()) })
    const Question = () => {
      const ref = useRef<HTMLDivElement>(null)
      const { overlayRoot, surfaceRef } = useOverlayContract({ dismissOnBackdrop: false, onDismiss() {}, initialFocusRef: ref })
      return overlayRoot && <div ref={node => { ref.current = surfaceRef.current = node }} tabIndex={-1}>Question</div>
    }
    const panel = screen.getByRole('dialog', { name: 'plan.md' })
    expect(panel).not.toHaveAttribute('inert')
    cleanup()
    render(<OverlayProvider><SidePreviewHost /><Question /></OverlayProvider>)
    await waitFor(() => expect(document.querySelector('.cli-preview')).toHaveAttribute('inert'))
  })

  it('remembers the choice for the next file, and closes as before once it is let go', async () => {
    await openPreview('plan.md', plan)
    fireEvent.click(keep())
    expect(localStorage.getItem('eido-side-preview-kept')).toBe('true')
    fireEvent.click(close()!)
    fireEvent.click(screen.getByRole('button', { name: 'plan.md' }))
    await waitFor(() => expect(keep()).toHaveAttribute('aria-pressed', 'true'))
    clickBoard()
    expect(close()).toBeInTheDocument()
    fireEvent.click(keep())
    expect(localStorage.getItem('eido-side-preview-kept')).toBeNull()
    clickBoard()
    expect(close()).toBeNull()
  })

  it.each([[true, 1], [false, 0]])('when kept is %s, a Card that leaves the screen leaves %i panels', async (kept, panels) => {
    vi.stubGlobal('eidoWorkspaces', {
      openFile: vi.fn(), preview: async () => plan,
      boardFolders: async () => ({ workspaceId: 'current-set', folders: [{ id: folderId, name: 'Project' }] }),
    })
    const { rerender } = render(answer(true))
    fireEvent.click(screen.getByRole('button', { name: 'plan.md' }))
    await screen.findByRole('heading', { name: 'Plan' })
    if (kept) fireEvent.click(keep())
    rerender(answer(false))
    expect(screen.queryAllByRole('dialog')).toHaveLength(panels)
    expect(screen.queryAllByRole('heading', { name: 'Plan' })).toHaveLength(panels)
  })

  it('offers a file that the answer adds while the panel is open', async () => {
    vi.stubGlobal('eidoWorkspaces', {
      openFile: vi.fn(), preview: async () => plan,
      boardFolders: async () => ({ workspaceId: 'current-set', folders: [{ id: folderId, name: 'Project' }] }),
    })
    const { rerender } = render(answer(true))
    fireEvent.click(screen.getByRole('button', { name: 'plan.md' }))
    await screen.findByRole('heading', { name: 'Plan' })
    const panel = screen.getByRole('dialog')
    expect(panel).not.toHaveTextContent('next.md')
    rerender(answer(true, ['plan.md', 'next.md']))
    await waitFor(() => expect(panel).toHaveTextContent('next.md'))
  })

  it('still closes like a sheet in a narrow window', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
    keepSidePreview(true)
    await openPreview('plan.md', plan)
    expect(screen.queryByRole('button', { name: 'Keep open' })).toBeNull()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(close()).toBeNull()
  })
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

  const content = '<h1>Sales</h1><script>draw()</script>'
  const page = { kind: 'html', name: 'sales.html', content }
  const view = () => document.querySelector('webview')

  it('runs a page in its own sealed view, with nothing taken out', async () => {
    await openPreview('sales.html', { ...page, address: pageAddress + 'C:/sales.html' })
    expect(view()).toHaveAttribute('src', pageAddress + 'C:/sales.html')
    expect(view()).toHaveAttribute('partition', 'report-page')
    expect(document.querySelector('iframe')).toBeNull()
    expect(screen.queryByText(/need the internet/)).toBeNull()
  })

  it('keeps the running page while its code is shown', async () => {
    await openPreview('sales.html', { ...page, address: pageAddress })
    const running = view()
    fireEvent.click(screen.getByRole('button', { name: 'View code' }))
    expect(screen.getByText(content)).toBeInTheDocument()
    expect(view()).toBe(running)
    expect(running).toHaveAttribute('hidden')
    fireEvent.click(screen.getByRole('button', { name: 'Back to preview' }))
    expect(view()).toBe(running)
    expect(running).not.toHaveAttribute('hidden')
  })

  it('says when parts of a page need the internet', async () => {
    await openPreview('web.html', { ...page, content: '<script src="https://example.test/a.js"></script>', address: pageAddress })
    expect(screen.getByText('Parts of this page need the internet. Open it in a browser to see them.')).toBeInTheDocument()
  })

  it('says so when Eido cannot run a page, and still offers its code and the browser', async () => {
    let answer: ((address: string | null) => void) | undefined
    const showPage = vi.fn(() => new Promise<string | null>(resolve => { answer = resolve }))
    await openPreview('heavy.html', page, undefined, showPage)
    expect(screen.getByText('Opening…')).toBeInTheDocument()
    await act(async () => answer?.(null))
    expect(screen.getByText('Eido can’t preview this page. Open it in a browser instead.')).toBeInTheDocument()
    expect(document.querySelector('iframe, webview')).toBeNull()
    expect(screen.getByRole('button', { name: 'Open in browser' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'View code' }))
    expect(screen.getByText(content)).toBeInTheDocument()
  })

  it('says so when a page cannot be started at all', async () => {
    await openPreview('heavy.html', page, undefined, vi.fn(async () => { throw new Error('closed') }))
    expect(await screen.findByText('Eido can’t preview this page. Open it in a browser instead.')).toBeInTheDocument()
  })

  it('never shows an older page that is ready late, and starts a new view for each page', async () => {
    const answers: Record<string, (address: string) => void> = {}
    vi.stubGlobal('eidoWorkspaces', { showPage: (html: string) => new Promise<string>(resolve => { answers[html] = resolve }) })
    const shown = (html: string, address?: string) => <OverlayProvider><CliWorkPreview name="page.html" loading={false} onClose={() => undefined}
      document={{ kind: 'html', name: 'page.html', content: html, address }} /></OverlayProvider>
    const { rerender } = render(shown('<p>One</p>'))
    rerender(shown('<p>Two</p>'))
    await act(async () => answers['<p>Two</p>'](pageAddress + 'two'))
    const second = view()
    expect(second).toHaveAttribute('src', pageAddress + 'two')
    await act(async () => answers['<p>One</p>'](pageAddress + 'one'))
    expect(view()).toBe(second)
    rerender(shown('<p>Three</p>'))
    expect(view()).toBeNull()
    await act(async () => answers['<p>Three</p>'](pageAddress + 'three'))
    expect(view()).toHaveAttribute('src', pageAddress + 'three')
    rerender(shown('<p>Four</p>', pageAddress + 'four'))
    const fourth = view()
    rerender(shown('<p>Four</p>', pageAddress + 'five'))
    expect(view()).toHaveAttribute('src', pageAddress + 'five')
    expect(view()).not.toBe(fourth)
  })

  it('leaves the pointer to Eido when the page appears during a press', async () => {
    let answer: ((address: string) => void) | undefined
    await openPreview('sales.html', page, undefined, vi.fn(() => new Promise<string>(resolve => { answer = resolve })))
    fireEvent.pointerDown(document.body, { buttons: 1 })
    await act(async () => answer?.(pageAddress))
    expect(view()).toHaveAttribute('data-press-elsewhere')
    fireEvent.pointerUp(document.body, { buttons: 0 })
    expect(view()).not.toHaveAttribute('data-press-elsewhere')
  })

  it('stays live when a press that began inside the page comes back to it', async () => {
    await openPreview('sales.html', { ...page, address: pageAddress })
    fireEvent.pointerMove(document.body, { buttons: 1 })
    expect(view()).not.toHaveAttribute('data-press-elsewhere')
  })

  it('leaves the pointer to Eido while a press that began outside the page is held', async () => {
    await openPreview('sales.html', { ...page, address: pageAddress })
    const held = () => view()!.hasAttribute('data-press-elsewhere')
    for (const end of ['pointerup', 'pointercancel', 'blur']) {
      fireEvent.pointerDown(document.body, { buttons: 1 })
      expect(held()).toBe(true)
      fireEvent.pointerMove(document.body, { buttons: 1 })
      fireEvent.blur(screen.getByRole('button', { name: 'Keep open' }))
      expect(held()).toBe(true)
      fireEvent(window, new Event(end))
      expect(held(), end).toBe(false)
    }
    fireEvent.pointerDown(document.body, { buttons: 1 })
    fireEvent.pointerMove(document.body, { buttons: 0 })
    expect(held()).toBe(false)
  })

  it.each(['render-process-gone', 'close'])('says when a page ended (%s), and starts it again', async end => {
    await openPreview('sales.html', { ...page, address: pageAddress })
    fireEvent(view()!, new Event(end))
    expect(screen.getByText('This page stopped. It closed itself, its file is gone, or it did too much at once.')).toBeInTheDocument()
    expect(view()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }))
    expect(view()).toHaveAttribute('src', pageAddress)
  })

  it('runs a page written inside the answer', async () => {
    const showPage = vi.fn(async () => pageAddress)
    vi.stubGlobal('eidoWorkspaces', { showPage })
    render(<OverlayProvider><CliWork workKey="live-inline" text={'```html\n<h1>Report</h1>\n```'} /><SidePreviewHost /></OverlayProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Page 1' }))
    await waitFor(() => expect(view()).toHaveAttribute('src', pageAddress))
    expect(showPage.mock.calls).toEqual([['<h1>Report</h1>\n']])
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
    render(<OverlayProvider><CliWork workKey="inline" text={'```html\n<h1>Report</h1>\n```'} /><SidePreviewHost /></OverlayProvider>)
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
    render(<OverlayProvider><CliWork workKey="end" text={text} /><SidePreviewHost /></OverlayProvider>)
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
    render(<OverlayProvider><CliWork workKey="pages" text={text} /><SidePreviewHost /></OverlayProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Page 1' }))
    fireEvent.click(await screen.findByRole('button', { name: 'View code' }))
    expect(screen.getByText('<h1>First</h1>')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: 'Page 2' }))
    expect(screen.getByRole('button', { name: 'View code' })).toBeInTheDocument()
    expect(screen.queryByText('<h1>Second</h1>')).toBeNull()
    expect(document.querySelector('iframe')).not.toHaveAttribute('hidden')

    fireEvent.click(screen.getByRole('tab', { name: 'Page 1' }))
    expect(screen.getByRole('button', { name: 'Back to preview' })).toBeInTheDocument()
    expect(screen.getByText('<h1>First</h1>')).toBeInTheDocument()
  })
})
