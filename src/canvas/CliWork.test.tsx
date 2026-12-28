// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startCliWork } from '../brain/cliWork'
import { OverlayProvider } from '../ui/overlays'
import { BOARD_FILES_ID } from '../../electron/workspaceBridgeContract'
import { beginRoomTurn } from '../brain/roomInput'
import type { CleanedCliPage } from './cleanCliPage'
import type { CliWorkDocument } from './cliWorkDocuments'
import { CliWork, openReplyFile, StopTurn } from './CliWork'

vi.mock('./cleanCliPage', async () => {
  const { cliPreviewHtml, cliPreviewNeedsBrowser } = await import('./cliWorkDocuments')
  return {
    cleanCliPage: vi.fn((page: CliWorkDocument, done: (result: CleanedCliPage | null) => void) => {
      done({ html: cliPreviewHtml(page.rendered ?? page.content), needsBrowser: cliPreviewNeedsBrowser(page) })
      return () => {}
    }),
  }
})

const folderId = '11111111-1111-4111-8111-111111111111'
const fileRef = (path: string) => ({ folderId, path })
const boardFolders = async () => ({ workspaceId: 'current-set', folders: [{ id: folderId, name: 'Project' }] })

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

describe('native work and result preview', () => {
  it('says what is happening in one line, and shows every step on request, newest last', () => {
    const run = startCliWork('visible-work', 'codex')
    render(<CliWork workKey="visible-work" name="Codex" text="" />)
    const disclosure = screen.getByRole('button', { name: 'Codex is working' })
    expect(disclosure).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('region')).toBeNull()
    fireEvent.click(disclosure)
    const details = screen.getByRole('region', { name: 'Work details' })
    expect(details).toHaveTextContent('Getting started')
    act(() => {
      run.activity({ kind: 'progress', label: 'Writing', detail: 'I will check **two** sources.', step: 1 })
      run.activity({ kind: 'search', label: 'Searching the web', detail: 'claude 5.6 reviews', step: 2 })
      run.activity({ kind: 'file', label: 'Reading a file', path: 'private/second.ts', step: 3 })
    })
    expect(within(details).getByText('two').tagName).toBe('STRONG')
    expect(details).toHaveTextContent('claude 5.6 reviews')
    expect(details).toHaveTextContent('Reading second.ts')
    fireEvent.click(disclosure)
    expect(screen.queryByRole('region')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Reading second.ts')
    fireEvent.click(disclosure)
    act(() => run.finish('done'))
    expect(screen.getByRole('button', { name: /Worked for/ })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('keeps the newest steps in view and the earlier ones one press away', () => {
    const run = startCliWork('many-steps', 'codex')
    for (let step = 1; step <= 9; step++) run.activity({ kind: 'command', label: 'Run', detail: 'step ' + step, step })
    render(<CliWork workKey="many-steps" text="" />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    expect(screen.queryByText('step 3')).toBeNull()
    expect(screen.getByText('step 9')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Show 3 earlier steps' }))
    expect(screen.getByText('step 1')).toBeVisible()
    act(() => run.finish('done'))
  })

  it('names a repeated action once and marks live work with one calm dot', () => {
    const run = startCliWork('same-steps', 'codex')
    const { container } = render(<CliWork workKey="same-steps" text="" color="#abcdef" />)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    act(() => {
      run.activity({ kind: 'search', label: 'Searching the web', detail: 'first', step: 1 })
      run.activity({ kind: 'search', label: 'Searching the web', detail: 'second', step: 2 })
      run.activity({ kind: 'progress', label: 'Writing', detail: 'Now a third.', step: 3 })
      run.activity({ kind: 'search', label: 'Searching the web', detail: 'third', step: 4 })
      run.activity({ kind: 'command', label: 'Run', detail: 'done', step: 5 })
    })
    const same = [...container.querySelectorAll('.cli-work__entry')].map(row => row.hasAttribute('data-same'))
    expect(same).toEqual([false, true, false, false])
    expect(container.querySelectorAll('.streaming-dot')).toHaveLength(1)
    act(() => run.finish('done'))
    expect(container.querySelector('.streaming-dot')).toBeNull()
  })

  it('stops only the AI it names', () => {
    const turns = ['mine', 'theirs'].map(key => beginRoomTurn(key, new AbortController().signal))
    render(<StopTurn workKey="mine" name="Claude" />)
    fireEvent.click(screen.getByRole('button', { name: 'Stop Claude' }))
    expect(screen.getByRole('button', { name: 'Stop Claude' })).toBeDisabled()
    expect(turns.map(turn => turn.signal.aborted)).toEqual([true, false])
    turns.forEach(turn => turn.close())
  })

  it('leaves out the file button when the reply links the same file', () => {
    vi.stubGlobal('eidoWorkspaces', { preview: vi.fn(), boardFolders })
    render(<OverlayProvider><CliWork workKey="linked-file" ideaId="board" files={[fileRef('docs/report.md'), fileRef('notes.md')]}
      text="Saved [the report](report.md)." /></OverlayProvider>)
    expect(screen.queryByRole('button', { name: 'report.md' })).toBeNull()
    expect(screen.getByRole('button', { name: 'notes.md' })).toBeInTheDocument()
  })

  it('keeps live activity on one row and separates read files from deliverables', () => {
    vi.stubGlobal('eidoWorkspaces', { preview: vi.fn(), boardFolders })
    const run = startCliWork('quiet-work', 'codex', 'workspace-id')
    render(<OverlayProvider><CliWork workKey="quiet-work" text="" ideaId="board" files={[fileRef("private/report.md")]} /></OverlayProvider>)
    expect(screen.getByRole('status')).toHaveTextContent('Working')
    act(() => run.activity({ kind: 'file', label: 'Reading a file', path: 'private/source.md' }))
    expect(screen.getByRole('status')).toHaveTextContent('Reading source.md')
    act(() => run.activity({ kind: 'file', label: 'Writing a file', path: 'private/report.md' }))
    expect(screen.getByRole('status')).toHaveTextContent('Writing report.md')
    act(() => run.finish('done'))
    expect(screen.queryByRole('button', { name: 'source.md' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'report.md' })).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('private/')
    fireEvent.click(screen.getByRole('button', { name: /Worked for/ }))
    expect(screen.getByRole('region', { name: 'Work details' })).toHaveTextContent('Read source.md')
    expect(screen.getByRole('region', { name: 'Work details' })).toHaveTextContent('Wrote report.md')
  })

  it.each([['stopped', 'Stopped'], ['failed', 'Couldn’t finish']] as const)('shows the %s outcome', (status, label) => {
    const run = startCliWork(`outcome-${status}`, 'codex')
    render(<CliWork workKey={`outcome-${status}`} text="" />)
    act(() => run.finish(status))
    expect(screen.getByRole('button', { name: new RegExp(label) })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('keeps short ordinary replies free of preview controls', () => {
    render(<OverlayProvider><CliWork workKey="short-reply" text="Ready." /></OverlayProvider>)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('opens a file link from the answer beside the Board and returns focus after Escape', async () => {
    const locate = vi.fn(async (_id: string, target: string) => target === 'report.md' ? { folderId: BOARD_FILES_ID, path: 'report.md' } : null)
    const previewBoardFile = vi.fn().mockResolvedValue({ kind: 'markdown', name: 'report.md', content: '# A report' })
    vi.stubGlobal('eidoWorkspaces', { locate, previewBoardFile, boardFolders })
    render(<OverlayProvider>
      <a href="#ai-file=report.md" onClick={event => { event.preventDefault(); openReplyFile('linked', 'report.md', event.currentTarget) }}>the report</a>
      <a href="#ai-file=gone.md" onClick={event => { event.preventDefault(); openReplyFile('linked', 'gone.md', event.currentTarget) }}>a lost file</a>
      <CliWork workKey="linked" text="Saved." ideaId="board" />
    </OverlayProvider>)
    const trigger = screen.getByRole('link', { name: 'the report' })
    trigger.focus()
    fireEvent.click(trigger)
    expect(await screen.findByRole('heading', { name: 'A report', level: 1 })).toBeInTheDocument()
    expect(locate).toHaveBeenCalledWith('board', 'report.md')
    expect(previewBoardFile).toHaveBeenCalledWith('board', 'report.md')
    fireEvent.click(screen.getByRole('button', { name: 'View text' }))
    expect(screen.getByLabelText('File contents')).toHaveTextContent('# A report')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
    fireEvent.click(screen.getByRole('link', { name: 'a lost file' }))
    expect(await within(await screen.findByRole('dialog', { name: 'gone.md' })).findByText(/may have moved/)).toBeInTheDocument()
  })

  it('leaves a long reply in the chat without a second way to read it', () => {
    render(<OverlayProvider><CliWork workKey="long-reply" text={'# A report\n' + 'The answer. '.repeat(80)} /></OverlayProvider>)
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('loads a reported file from its workspace and provides a retry for unavailable files', async () => {
    const preview = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ kind: 'markdown', name: 'report.md', content: '# Ready' })
    vi.stubGlobal('eidoWorkspaces', { preview, boardFolders })
    const run = startCliWork('file-preview', 'codex', 'workspace-id')
    run.activity({ kind: 'edit', label: 'Wrote report', path: 'docs/report.md' })
    run.finish('done')
    render(<OverlayProvider><CliWork workKey="file-preview" text="Done" ideaId="board" files={[fileRef("docs/report.md")]} /></OverlayProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'report.md' }))
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(preview).toHaveBeenCalledWith('current-set', 'docs/report.md', folderId)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Ready' })).toBeInTheDocument()
  })

  it('keeps a long set of results compact and opens the other files beside the Board', async () => {
    const files = ['a.txt', 'b.txt', 'c.txt', 'd.txt'].map(fileRef)
    const preview = vi.fn().mockResolvedValue({ kind: 'text', name: 'c.txt', content: 'Third file' })
    vi.stubGlobal('eidoWorkspaces', { preview, boardFolders })
    render(<OverlayProvider><CliWork workKey="many-files" text="Done" ideaId="board" files={files} /></OverlayProvider>)
    expect(screen.getByRole('button', { name: 'a.txt' })).toBeVisible()
    expect(screen.queryByText('c.txt')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '+2 more' }))
    expect(await screen.findByText('Third file')).toBeVisible()
    expect(screen.getByText('d.txt')).toBeVisible()
    expect(preview).toHaveBeenCalledWith('current-set', 'c.txt', folderId)
  })

  it('renders HTML artifacts in a sandbox with a source view', async () => {
    render(<OverlayProvider><CliWork workKey="html-preview" text={'```html\n<h1>Report</h1>\n```'} /></OverlayProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'Page 1' }))
    const frame = await within(screen.getByRole('dialog')).findByTitle('Page 1')
    expect(frame).toHaveAttribute('sandbox', '')
    expect(frame.getAttribute('srcdoc')).toContain("default-src 'none'")
    fireEvent.click(screen.getByRole('button', { name: 'View code' }))
    expect(screen.getByLabelText('File contents')).toHaveTextContent('<h1>Report</h1>')
  })

  it('opens each generated file directly and returns focus to that file', async () => {
    const preview = vi.fn().mockResolvedValue({ kind: 'text', name: 'outline.txt', content: 'A launch story' })
    vi.stubGlobal('eidoWorkspaces', { preview, boardFolders })
    const run = startCliWork('several-files', 'codex', 'workspace-id')
    run.activity({ kind: 'file', label: 'Writing a file', path: 'drafts/outline.txt' })
    run.activity({ kind: 'file', label: 'Writing a file', path: 'drafts/captions.txt' })
    run.finish('done')
    render(<OverlayProvider><CliWork workKey="several-files" text="Your drafts are ready." ideaId="board" files={[fileRef("drafts/outline.txt"), fileRef("drafts/captions.txt")]} /></OverlayProvider>)
    const trigger = screen.getByRole('button', { name: 'outline.txt' })
    expect(screen.getByRole('button', { name: 'captions.txt' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open preview' })).not.toBeInTheDocument()
    fireEvent.click(trigger)
    expect(await screen.findByRole('dialog', { name: 'outline.txt' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('restores a direct file link without a live work cache and resolves the current Board set', async () => {
    const preview = vi.fn().mockResolvedValue({ kind: 'markdown', name: 'report.md', content: '# Restored' })
    vi.stubGlobal('eidoWorkspaces', { preview, boardFolders })
    render(<OverlayProvider><CliWork workKey="after-reload" ideaId="board" files={[fileRef('docs/report.md')]} text="Ready." /></OverlayProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'report.md' }))
    expect(await screen.findByRole('heading', { name: 'Restored' })).toBeInTheDocument()
    expect(preview).toHaveBeenCalledWith('current-set', 'docs/report.md', folderId)
  })

  it('replaces the open preview when another answer is opened', async () => {
    render(<OverlayProvider>
      <CliWork workKey="first-answer" text={'```html\n<h1>First draft</h1>\n```'} />
      <CliWork workKey="second-answer" text={'```html\n<h1>Second draft</h1>\n```'} />
    </OverlayProvider>)
    const triggers = screen.getAllByRole('button', { name: 'Page 1' })
    expect(triggers).toHaveLength(2)
    for (const [index, text] of ['First draft', 'Second draft'].entries()) {
      fireEvent.click(triggers[index])
      await waitFor(() => expect(screen.getByRole('dialog').querySelector('iframe')?.getAttribute('srcdoc')).toContain(text))
    }
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
  })
})
