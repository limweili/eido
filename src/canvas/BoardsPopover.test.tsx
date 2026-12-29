// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider } from '@xyflow/react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TopBar } from '../App'
import { useGraph } from '../graph/store'
import { filesMissingFromExportMessage, words } from '../shared/words'
import { OverlayProvider } from '../ui/overlays'
import { BoardsPopover } from './BoardsPopover'
import { EarlierCopiesDialog } from './EarlierCopies'
import { formatShortSaveTime } from './SaveStatusPopover'

const IDEA_A = {
  id: 'board-a',
  name: 'Signal garden',
  createdAt: '2026-07-17T00:00:00.000Z',
  updatedAt: '2026-07-17T14:20:00.000Z',
  lastOpenedAt: '2026-07-17T14:20:00.000Z',
}

const IDEA_B = {
  id: 'board-b',
  name: 'Archive room',
  createdAt: '2026-07-16T00:00:00.000Z',
  updatedAt: '2026-07-16T09:10:00.000Z',
  lastOpenedAt: '2026-07-16T09:10:00.000Z',
}

function BoardsPopoverHarness({ initialOpen = true }: { initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  return (
    <OverlayProvider>
      <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>
        Open boards
      </button>
      <BoardsPopover open={open} triggerRef={triggerRef} onClose={() => setOpen(false)} />
    </OverlayProvider>
  )
}

describe('BoardsPopover visual switcher', () => {
  afterEach(() => {
    cleanup()
    useGraph.getState().undoStagedIdeaDelete()
    useGraph.setState({
      pendingIdeaDelete: null,
      persistenceKind: 'browser-development',
      ideaVisualPreviews: {},
      lastSavedAt: null,
      nativeTransferError: null,
      profileRoomNotice: null,
      cards: [],
      connections: [],
    })
    vi.restoreAllMocks()
  })

  it.each(['nearly-full', 'full'] as const)('can delete the only Board when Eido is %s', async (kind) => {
    const deleteIdea = vi.fn(async () => {})
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A],
      currentIdeaId: IDEA_A.id,
      profileRoomNotice: { id: 1, kind },
      deleteIdea,
    })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)
    await user.click(screen.getByRole('button', { name: `${words.boardRowActions} "${IDEA_A.name}"` }))
    await user.click(await screen.findByRole('menuitem', { name: words.deleteIdea }))
    await user.click(await screen.findByRole('button', { name: words.deleteIdea }))
    await waitFor(() => expect(deleteIdea).toHaveBeenCalledWith(IDEA_A.id))
  })

  it('renders airy visual board tiles with miniature previews and tucks infrequent actions into menus', async () => {
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A, IDEA_B],
      currentIdeaId: IDEA_A.id,
      ideaVisualPreviews: {
        [IDEA_A.id]: {
          cardCount: 2,
          cards: [
            { x: 0, y: 0, w: 240, h: 140, kind: 'note' },
            { x: 300, y: 20, w: 260, h: 160, kind: 'askAi' },
          ],
        },
        [IDEA_B.id]: {
          cardCount: 0,
          cards: [],
        },
      },
    })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)

    const dialog = screen.getByRole('dialog', { name: words.ideas })
    expect(dialog).toHaveClass('boards-popover')

    const previews = dialog.querySelectorAll('.board-mini-preview')
    expect(previews).toHaveLength(2)
    expect(previews[0]!.querySelectorAll('rect').length).toBeGreaterThanOrEqual(2)
    expect(previews[1]).toHaveClass('board-mini-preview--empty')
    expect(dialog).toHaveTextContent('2 cards')

    expect(within(dialog).queryByText(words.backupAllBoards)).toBeNull()
    expect(within(dialog).queryByText(words.importBoard)).toBeNull()
    expect(within(dialog).queryByText(words.restoreFromBackup)).toBeNull()

    await user.click(within(dialog).getByRole('button', { name: words.boardCollectionActions }))
    const menu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    expect(within(menu).getByRole('menuitem', { name: words.importBoard })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: words.backupAllBoards })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: words.restoreFromBackup })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: words.boardSortRecent })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: words.boardSortName })).toBeInTheDocument()
  })

  it('offers one primary New action and no duplicate ghost tile when only one board exists, and omits Delete from its menu', async () => {
    const createIdea = vi.fn(async () => 'idea-new')
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A],
      currentIdeaId: IDEA_A.id,
      createIdea,
    })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)

    const dialog = screen.getByRole('dialog', { name: words.ideas })
    const newButtons = within(dialog).getAllByRole('button', { name: words.newBoard })
    expect(newButtons).toHaveLength(1)
    expect(newButtons[0]).toHaveClass('boards-popover__new-btn', 'e-button--primary')
    expect(within(dialog).queryByRole('button', { name: 'New board' })).toBeNull()
    expect(dialog.querySelector('.board-tile--ghost')).toBeNull()
    expect(dialog.querySelectorAll('.board-tile')).toHaveLength(1)

    await user.click(
      within(dialog).getByRole('button', { name: `${words.boardRowActions} "${IDEA_A.name}"` }),
    )
    const tileMenu = await screen.findByRole('menu', {
      name: `${words.boardRowActions} "${IDEA_A.name}"`,
    })
    expect(within(tileMenu).getByRole('menuitem', { name: words.renameIdea })).toBeInTheDocument()
    expect(within(tileMenu).getByRole('menuitem', { name: words.duplicateIdea })).toBeInTheDocument()
    expect(within(tileMenu).getByRole('menuitem', { name: words.exportBoard })).toBeInTheDocument()
    expect(within(tileMenu).queryByRole('menuitem', { name: words.deleteIdea })).toBeNull()
  })

  it('supports search filtering, creating from search, and inline renaming any board without opening it', async () => {
    const renameIdea = vi.fn(async () => {})
    const createIdea = vi.fn(async () => 'idea-new')
    useGraph.setState({
      ideas: [IDEA_A, IDEA_B],
      currentIdeaId: IDEA_A.id,
      renameIdea,
      createIdea,
    })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)

    const dialog = screen.getByRole('dialog', { name: words.ideas })
    const search = within(dialog).getByRole('textbox', { name: words.boardFindLabel })

    await user.type(search, 'Archive')
    expect(within(dialog).getByText(IDEA_B.name)).toBeInTheDocument()
    expect(within(dialog).queryByText(IDEA_A.name)).toBeNull()

    await user.click(
      within(dialog).getByRole('button', { name: `${words.boardRowActions} "${IDEA_B.name}"` }),
    )
    const tileMenu = await screen.findByRole('menu', {
      name: `${words.boardRowActions} "${IDEA_B.name}"`,
    })
    await user.click(within(tileMenu).getByRole('menuitem', { name: words.renameIdea }))
    const renameInput = await within(dialog).findByRole('textbox', { name: words.ideaName })
    await user.clear(renameInput)
    await user.type(renameInput, 'Field archive{Enter}')
    expect(renameIdea).toHaveBeenCalledWith(IDEA_B.id, 'Field archive')

    await user.clear(search)
    await user.type(search, 'Fresh pitch')
    expect(within(dialog).getByText(words.boardFindEmpty)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Create "Fresh pitch"' }))
    expect(createIdea).toHaveBeenCalledWith('Fresh pitch')
  })

  it('says when a backup had to leave files out', async () => {
    const exportFullBackup = vi.fn(async () => {
      useGraph.setState({ filesMissingFromExport: 2 })
      return true
    })
    useGraph.setState({ persistenceKind: 'packaged-profile', ideas: [IDEA_A], currentIdeaId: IDEA_A.id, exportFullBackup })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)
    const dialog = screen.getByRole('dialog', { name: words.ideas })
    await user.click(within(dialog).getByRole('button', { name: words.boardCollectionActions }))
    const menu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    await user.click(within(menu).getByRole('menuitem', { name: words.backupAllBoards }))
    expect(await screen.findByText(filesMissingFromExportMessage(2))).toBeInTheDocument()
    useGraph.setState({ filesMissingFromExport: 0 })
  })

  it.each([
    ['a Board', words.exportBoard],
    ['all Boards', words.backupAllBoards],
  ])('says that Eido was busy when it refuses to save %s to a file', async (_name, action) => {
    const refuse = vi.fn(async () => 'busy' as const)
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A, IDEA_B],
      currentIdeaId: IDEA_A.id,
      filesMissingFromExport: 2,
      exportIdea: refuse,
      exportFullBackup: refuse,
    })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)
    const dialog = screen.getByRole('dialog', { name: words.ideas })
    const menuName = action === words.exportBoard
      ? `${words.boardRowActions} "${IDEA_B.name}"`
      : words.boardCollectionActions
    await user.click(within(dialog).getByRole('button', { name: menuName }))
    const menu = await screen.findByRole('menu', { name: menuName })
    await user.click(within(menu).getByRole('menuitem', { name: action }))

    expect(await screen.findByText(words.otherActionRuns)).toBeInTheDocument()
    expect(refuse).toHaveBeenCalledOnce()
    useGraph.setState({ filesMissingFromExport: 0 })
  })

  it('routes single-board export, full backup, import, and confirmed restore to store actions', async () => {
    const exportIdea = vi.fn(async () => true)
    const exportFullBackup = vi.fn(async () => true)
    const importIdeaFromNative = vi.fn(async () => true)
    const restoreFullBackupFromNative = vi.fn(async () => true)
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A, IDEA_B],
      currentIdeaId: IDEA_A.id,
      exportIdea,
      exportFullBackup,
      importIdeaFromNative,
      restoreFullBackupFromNative,
    })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)

    const dialog = screen.getByRole('dialog', { name: words.ideas })

    await user.click(
      within(dialog).getByRole('button', { name: `${words.boardRowActions} "${IDEA_B.name}"` }),
    )
    const tileMenu = await screen.findByRole('menu', {
      name: `${words.boardRowActions} "${IDEA_B.name}"`,
    })
    await user.click(within(tileMenu).getByRole('menuitem', { name: words.exportBoard }))
    expect(exportIdea).toHaveBeenCalledWith(IDEA_B.id)

    await user.click(within(dialog).getByRole('button', { name: words.boardCollectionActions }))
    let collectionMenu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    await user.click(within(collectionMenu).getByRole('menuitem', { name: words.backupAllBoards }))
    expect(exportFullBackup).toHaveBeenCalledTimes(1)

    await user.click(within(dialog).getByRole('button', { name: words.boardCollectionActions }))
    collectionMenu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    await user.click(within(collectionMenu).getByRole('menuitem', { name: words.importBoard }))
    expect(importIdeaFromNative).toHaveBeenCalledTimes(1)

    await user.click(within(dialog).getByRole('button', { name: words.boardCollectionActions }))
    collectionMenu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    await user.click(within(collectionMenu).getByRole('menuitem', { name: words.restoreFromBackup }))
    const confirmDialog = await screen.findByRole('dialog', { name: words.restoreBackupTitle })
    await user.click(within(confirmDialog).getByRole('button', { name: words.restoreBackupConfirm }))
    await waitFor(() => expect(restoreFullBackupFromNative).toHaveBeenCalledTimes(1))
  })

  it('opens SaveStatusPopover from TopBar and hides duplicate TopBar Retry while open', async () => {
    const retrySave = vi.fn(async () => {})
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A],
      currentIdeaId: IDEA_A.id,
      saveState: 'failed',
      storageStatus: { backend: 'disk', dataFile: '/tmp/profile.sqlite' },
      retrySave,
    })
    const user = userEvent.setup()
    render(
      <ReactFlowProvider>
        <TopBar
          playbackOpen={false}
          searchOpen={false}
          onSetSearchOpen={vi.fn()}
          onOpenPlayback={vi.fn()}
          onExitPlayback={vi.fn()}
          onCaptureViewport={vi.fn()}
        />
      </ReactFlowProvider>,
    )

    const topbar = screen.getByRole('banner')
    expect(within(topbar).getByRole('button', { name: words.retrySave })).toBeInTheDocument()

    await user.click(within(topbar).getByRole('button', { name: words.saveFailed }))
    const savePopover = await screen.findByRole('dialog', { name: words.saveStatusLabel })
    expect(savePopover).toHaveTextContent(words.saveStatusFailedTitle)
    expect(savePopover).toHaveTextContent(words.saveStatusInWindowLabel)
    expect(within(topbar).queryByRole('button', { name: words.retrySave })).toBeNull()

    await user.click(within(savePopover).getByRole('button', { name: words.retrySaveAction }))
    expect(retrySave).toHaveBeenCalledTimes(1)
  })

  it('clears search query on first Escape without closing BoardsPopover, then closes on second Escape', async () => {
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A, IDEA_B],
      currentIdeaId: IDEA_A.id,
    })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)

    const dialog = screen.getByRole('dialog', { name: words.ideas })
    const searchInput = within(dialog).getByRole('textbox', { name: words.boardFindLabel })
    await user.type(searchInput, 'Sprint')
    expect(searchInput).toHaveValue('Sprint')

    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog', { name: words.ideas })).toBeInTheDocument()
    expect(searchInput).toHaveValue('')

    await user.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: words.ideas })).toBeNull()
    })
  })

  it('surfaces native import and restore failures without alarming on user cancel even when saveState is failed', async () => {
    let failNext = false
    const importIdeaFromNative = vi.fn(async () => {
      useGraph.setState({
        saveState: 'failed',
        nativeTransferError: failNext ? 'import' : null,
      })
      return false
    })
    const restoreFullBackupFromNative = vi.fn(async () => {
      useGraph.setState({
        saveState: 'failed',
        nativeTransferError: failNext ? 'restore' : null,
      })
      return false
    })
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A],
      currentIdeaId: IDEA_A.id,
      saveState: 'failed',
      nativeTransferError: null,
      importIdeaFromNative,
      restoreFullBackupFromNative,
    })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)

    const dialog = screen.getByRole('dialog', { name: words.ideas })

    await user.click(within(dialog).getByRole('button', { name: words.boardCollectionActions }))
    let menu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    await user.click(within(menu).getByRole('menuitem', { name: words.importBoard }))
    await waitFor(() => expect(importIdeaFromNative).toHaveBeenCalledTimes(1))
    expect(within(dialog).queryByRole('alert')).toBeNull()
    expect(useGraph.getState().saveState).toBe('failed')

    await user.click(within(dialog).getByRole('button', { name: words.boardCollectionActions }))
    menu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    await user.click(within(menu).getByRole('menuitem', { name: words.restoreFromBackup }))
    let confirmDialog = await screen.findByRole('dialog', { name: words.restoreBackupTitle })
    await user.click(within(confirmDialog).getByRole('button', { name: words.restoreBackupConfirm }))
    await waitFor(() => expect(restoreFullBackupFromNative).toHaveBeenCalledTimes(1))
    expect(within(dialog).queryByRole('alert')).toBeNull()
    expect(useGraph.getState().saveState).toBe('failed')

    failNext = true
    await user.click(within(dialog).getByRole('button', { name: words.boardCollectionActions }))
    menu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    await user.click(within(menu).getByRole('menuitem', { name: words.importBoard }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(words.ideaImportFailed)

    await user.click(within(dialog).getByRole('button', { name: words.boardCollectionActions }))
    menu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    await user.click(within(menu).getByRole('menuitem', { name: words.restoreFromBackup }))
    confirmDialog = await screen.findByRole('dialog', { name: words.restoreBackupTitle })
    await user.click(within(confirmDialog).getByRole('button', { name: words.restoreBackupConfirm }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(words.restoreBackupFailed)
  })

  it.each([
    ['import', words.importBoard],
    ['restore a backup', words.restoreFromBackup],
    ['restore an earlier copy', words.restoreEarlierCopy],
  ])('says that Eido is busy when it refuses to %s during another action', async (_name, menuItem) => {
    const refuse = vi.fn(async () => 'busy' as const)
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A],
      currentIdeaId: IDEA_A.id,
      importIdeaFromNative: refuse,
      restoreFullBackupFromNative: refuse,
      restoreEarlierCopy: refuse,
      listEarlierCopies: async () => [{
        id: 'copy', createdAt: '2026-07-19T02:30:00.000Z', recordVersion: 2, revision: 4, verified: true,
      }],
    })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)

    await user.click(screen.getByRole('button', { name: words.boardCollectionActions }))
    await user.click(await screen.findByRole('menuitem', { name: menuItem }))
    if (menuItem === words.restoreFromBackup) {
      await user.click(await screen.findByRole('button', { name: words.restoreBackupConfirm }))
    }
    if (menuItem === words.restoreEarlierCopy) {
      await user.click(await screen.findByRole('button', { name: new RegExp(`^${words.restoreProfile} `) }))
    }

    expect(await screen.findByRole('alert')).toHaveTextContent(words.otherActionRuns)
    expect(refuse).toHaveBeenCalledOnce()
  })

  it('lists earlier copies and restores the chosen one, keeping the dialog open when it fails', async () => {
    const copy = (id: string, createdAt: string) => ({
      id, createdAt, recordVersion: 2 as const, revision: 4, verified: true,
    })
    const listEarlierCopies = vi.fn(async () => [
      copy('copy-new', '2026-07-19T02:30:00.000Z'),
      copy('copy-old', '2026-07-18T02:30:00.000Z'),
    ])
    const restoreEarlierCopy = vi.fn(async (id: string) => id === 'copy-old')
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A],
      currentIdeaId: IDEA_A.id,
      listEarlierCopies,
      restoreEarlierCopy,
    })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)

    const boards = screen.getByRole('dialog', { name: words.ideas })
    await user.click(within(boards).getByRole('button', { name: words.boardCollectionActions }))
    const menu = await screen.findByRole('menu', { name: words.boardCollectionActions })
    await user.click(within(menu).getByRole('menuitem', { name: words.restoreEarlierCopy }))

    const dialog = await screen.findByRole('dialog', { name: words.earlierCopiesTitle })
    const restore = await within(dialog).findAllByRole('button', { name: /^Restore / })
    expect(restore).toHaveLength(2)

    await user.click(restore[0]!)
    expect(restoreEarlierCopy).toHaveBeenLastCalledWith('copy-new')
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(words.earlierCopyRestoreFailed)

    await user.click(within(dialog).getAllByRole('button', { name: /^Restore / })[1]!)
    expect(restoreEarlierCopy).toHaveBeenLastCalledWith('copy-old')
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: words.earlierCopiesTitle })).toBeNull()
    })
  })

  it.each([
    ['there are no earlier copies', async () => [], words.earlierCopiesEmpty],
    ['earlier copies cannot be checked', async () => { throw new Error('synthetic') }, words.earlierCopiesUnavailable],
  ])('says so when %s', async (_case, listEarlierCopies, message) => {
    useGraph.setState({
      persistenceKind: 'packaged-profile', ideas: [IDEA_A], currentIdeaId: IDEA_A.id, listEarlierCopies,
    })
    render(<OverlayProvider><EarlierCopiesDialog onClose={vi.fn()} /></OverlayProvider>)
    expect(await screen.findByText(message)).toBeInTheDocument()
  })

  it('displays read-only lastSavedAt in SaveStatusPopover without mutating ideas', async () => {
    const hydratedUpdatedAt = '2026-07-17T10:00:00.000Z'
    const latestSavedAt = '2026-07-17T16:45:00.000Z'
    const ideaSnapshot = { ...IDEA_A, updatedAt: hydratedUpdatedAt }
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [ideaSnapshot],
      currentIdeaId: IDEA_A.id,
      saveState: 'saved',
      lastSavedAt: latestSavedAt,
      storageStatus: { backend: 'disk', dataFile: '/tmp/profile.sqlite' },
    })
    const user = userEvent.setup()
    render(
      <ReactFlowProvider>
        <TopBar
          playbackOpen={false}
          searchOpen={false}
          onSetSearchOpen={vi.fn()}
          onOpenPlayback={vi.fn()}
          onExitPlayback={vi.fn()}
          onCaptureViewport={vi.fn()}
        />
      </ReactFlowProvider>,
    )

    const topbar = screen.getByRole('banner')
    await user.click(within(topbar).getByRole('button', { name: words.saved }))
    const savePopover = await screen.findByRole('dialog', { name: words.saveStatusLabel })

    expect(savePopover).toHaveTextContent(formatShortSaveTime(latestSavedAt))
    expect(useGraph.getState().ideas[0]?.updatedAt).toBe(hydratedUpdatedAt)
  })

  it('only enters inline rename after createIdea returns a new board id, never when createIdea fails', async () => {
    let shouldSucceed = false
    const createIdea = vi.fn(async (name?: string) => {
      if (!shouldSucceed) return null
      const created = {
        id: 'board-created',
        name: name ?? 'Untitled board',
        createdAt: '2026-07-17T18:00:00.000Z',
        updatedAt: '2026-07-17T18:00:00.000Z',
        lastOpenedAt: '2026-07-17T18:00:00.000Z',
      }
      useGraph.setState((state) => ({
        ideas: [created, ...state.ideas],
        currentIdeaId: created.id,
      }))
      return created.id
    })
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A, IDEA_B],
      currentIdeaId: IDEA_A.id,
      createIdea,
    })
    const user = userEvent.setup()
    render(<BoardsPopoverHarness />)

    const dialog = screen.getByRole('dialog', { name: words.ideas })

    await user.click(within(dialog).getByRole('button', { name: words.newBoard }))
    await waitFor(() => expect(createIdea).toHaveBeenCalledTimes(1))
    expect(within(dialog).queryByRole('textbox', { name: words.ideaName })).toBeNull()
    expect(within(dialog).getByText(IDEA_A.name)).toBeInTheDocument()

    shouldSucceed = true
    await user.click(within(dialog).getByRole('button', { name: words.newBoard }))
    const renameInput = await within(dialog).findByRole('textbox', { name: words.ideaName })
    expect(renameInput).toHaveValue('Untitled board')
    expect(within(dialog).getByText(IDEA_A.name)).toBeInTheDocument()
  })

  it('renders far-zoom 16:10 card-and-connection snapshots without titles, words, or active checkmarks, and splits date left / count right', () => {
    useGraph.setState({
      persistenceKind: 'packaged-profile',
      ideas: [IDEA_A, IDEA_B],
      currentIdeaId: IDEA_A.id,
      ideaVisualPreviews: {
        [IDEA_A.id]: {
          cardCount: 4,
          cards: [
            { id: 'g-1', x: -20, y: -20, w: 620, h: 320, kind: 'group' },
            { id: 't-1', x: 0, y: -70, w: 260, h: 40, kind: 'title' },
            { id: 'c-1', x: 10, y: 20, w: 240, h: 140, kind: 'note', color: '#4F775A' },
            { id: 'c-2', x: 320, y: 60, w: 240, h: 140, kind: 'askAi' },
          ],
          connections: [
            { fromId: 'c-1', toId: 'c-2', strength: 'strong', polarity: 'helps' },
          ],
        },
        [IDEA_B.id]: {
          cardCount: 0,
          cards: [],
        },
      },
    })
    render(<BoardsPopoverHarness />)

    const dialog = screen.getByRole('dialog', { name: words.ideas })
    const activeTile = dialog.querySelector('.board-tile.is-current')!
    expect(activeTile).toBeTruthy()
    expect(activeTile.querySelector('.board-tile__current-mark')).toBeNull()
    expect(activeTile.querySelector('.board-tile__title-line svg')).toBeNull()
    expect(activeTile.querySelector('.board-tile__preview-btn')).toHaveAttribute('aria-current', 'true')

    const svg = activeTile.querySelector<SVGSVGElement>('.board-mini-preview__svg')!
    expect(svg.getAttribute('viewBox')).toBe('0 0 320 200')
    expect(svg.querySelectorAll('rect')).toHaveLength(3)
    expect(svg.querySelectorAll('path')).toHaveLength(1)
    expect(svg.querySelectorAll('polygon')).toHaveLength(1)
    expect(svg.querySelectorAll('text, line, circle')).toHaveLength(0)

    const meta = activeTile.querySelector('.board-tile__meta')!
    const children = Array.from(meta.children)
    expect(children).toHaveLength(2)
    expect(children[0]).toHaveClass('board-tile__date')
    expect(children[1]).toHaveClass('board-tile__count')
    expect(children[0]!.textContent?.trim().length).toBeGreaterThan(0)
    expect(children[1]).toHaveTextContent('4 cards')
    expect(meta.textContent).not.toContain('·')
  })
})
