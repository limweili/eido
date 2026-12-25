// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider } from '@xyflow/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TopBar } from './App'
import { BoardsPopover } from './canvas/BoardsPopover'
import { useGraph } from './graph/store'
import type { StorageStatus } from './graph/save'
import { words } from './shared/words'
import { OverlayProvider } from './ui/overlays'

const IDEA = {
  id: 'topbar-idea',
  name: 'Signal garden',
  createdAt: '2026-07-17T00:00:00.000Z',
  updatedAt: '2026-07-17T00:00:00.000Z',
  lastOpenedAt: '2026-07-17T00:00:00.000Z',
}

const ARCHIVE_IDEA = {
  id: 'archive-idea',
  name: 'Archive room',
  createdAt: '2026-07-16T00:00:00.000Z',
  updatedAt: '2026-07-16T00:00:00.000Z',
  lastOpenedAt: '2026-07-16T00:00:00.000Z',
}
const originalDeleteIdea = useGraph.getState().deleteIdea
const originalRenameIdea = useGraph.getState().renameIdea

function BoardsPopoverHarness() {
  const [open, setOpen] = useState(true)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  return (
    <>
      <button ref={triggerRef} type="button" onClick={() => setOpen(true)}>
        Reopen Boards
      </button>
      <BoardsPopover open={open} triggerRef={triggerRef} onClose={() => setOpen(false)} />
    </>
  )
}

function renderTopBar(playbackOpen = false, onExitPlayback = vi.fn()) {
  return render(
    <ReactFlowProvider>
      <TopBar
        playbackOpen={playbackOpen}
        searchOpen={false}
        onSetSearchOpen={vi.fn()}
        onOpenPlayback={vi.fn()}
        onExitPlayback={onExitPlayback}
        onCaptureViewport={vi.fn()}
      />
    </ReactFlowProvider>,
  )
}

function resetTopBar(saveState: 'saving' | 'saved' | 'failed', storageStatus: StorageStatus | null) {
  useGraph.setState({
    ideas: [IDEA],
    currentIdeaId: IDEA.id,
    saveState,
    storageStatus,
    highlights: [],
    highlightsPanelOpen: false,
    keyPromptOpen: false,
    ideaManagerOpen: false,
  })
}

describe('TopBar save-state contract', () => {
  beforeEach(() => {
    resetTopBar('saved', null)
  })

  afterEach(cleanup)

  it('places the Saving word immediately beside its Idea', () => {
    resetTopBar('saving', { backend: 'disk', dataFile: '/tmp/eido-topbar.json' })
    renderTopBar()

    const topbar = screen.getByRole('banner')
    const idea = within(topbar).getByRole('button', { name: /Signal garden/ })
    const saveButton = within(topbar).getByRole('button', { name: words.saving })
    const state = within(saveButton).getByRole('status')

    expect(idea.nextElementSibling).toBe(saveButton)
    expect(state).toHaveTextContent(/^Saving$/)
    expect(state).not.toHaveTextContent('…')
    expect(saveButton.childElementCount).toBe(1)
    expect(saveButton).toHaveAttribute('title', '/tmp/eido-topbar.json')
  })

  it.each([
    {
      name: 'disk',
      saveState: 'saved' as const,
      storageStatus: { backend: 'disk' as const, dataFile: '/tmp/eido-topbar.json' },
      label: words.saved,
      title: '/tmp/eido-topbar.json',
      className: '',
    },
    {
      name: 'browser',
      saveState: 'saved' as const,
      storageStatus: { backend: 'browser' as const, warning: 'Browser-only fixture warning.' },
      label: words.saved,
      title: 'Browser-only fixture warning.',
      className: 'browser',
    },
    {
      name: 'failure',
      saveState: 'failed' as const,
      storageStatus: { backend: 'browser' as const, warning: 'Browser-only fixture warning.' },
      label: words.saveFailed,
      title: 'Browser-only fixture warning.',
      className: 'failed',
    },
  ])('preserves the $name save label, tone, and storage title', ({ saveState, storageStatus, label, title, className }) => {
    resetTopBar(saveState, storageStatus)
    renderTopBar()

    const saveButton = screen.getByRole('button', { name: label })
    const state = within(saveButton).getByRole('status')
    expect(state).toHaveTextContent(label)
    expect(saveButton).toHaveAttribute('title', title)
    if (className) expect(saveButton).toHaveClass(className)
  })

  it('shows only active Playback and Settings during playback', () => {
    const onExit = vi.fn()
    renderTopBar(true, onExit)

    const actions = within(screen.getByRole('group', { name: words.topbarActions }))
    expect(actions.queryByRole('button', { name: words.boardSearch })).toBeNull()
    expect(actions.queryByRole('button', { name: words.highlights })).toBeNull()
    const exit = actions.getByRole('button', { name: 'Exit playback', pressed: true })
    expect(exit).toHaveAttribute('title', 'Exit playback · Esc')
    fireEvent.click(exit)
    expect(onExit).toHaveBeenCalledOnce()
    expect(actions.getByRole('button', { name: words.settings })).toBeVisible()
  })

  it('keeps the existing right-side action cluster intact', () => {
    renderTopBar()

    const topbar = screen.getByRole('banner')
    const idea = within(topbar).getByRole('button', { name: /Signal garden/ })
    const actionCluster = within(topbar).getByRole('group', { name: words.topbarActions })
    const typographyRoles = (element: Element) =>
      [...element.classList].filter((className) => className.startsWith('t-'))
    expect(typographyRoles(idea)).toEqual(['t-ui'])
    const actionButtons = within(actionCluster).getAllByRole('button')
    expect(actionButtons.map((button) => button.textContent)).toEqual([
      words.boardSearch,
      words.highlights,
      words.playback,
      words.settings,
    ])
    expect(actionButtons.map(typographyRoles)).toEqual([
      ['t-label'],
      ['t-label'],
      ['t-label'],
      ['t-label'],
    ])
  })

  it('keeps Search, Highlights, and Playback reachable via a narrow overflow menu at 560px', async () => {
    const originalResizeObserver = globalThis.ResizeObserver
    const observeMock = vi.fn()
    const disconnectMock = vi.fn()
    class StubResizeObserver {
      observe = observeMock
      disconnect = disconnectMock
      unobserve = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', StubResizeObserver)
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('topbar')) {
          return {
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            right: 560,
            bottom: 44,
            width: 560,
            height: 44,
            toJSON: () => ({}),
          } as DOMRect
        }
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          width: 0,
          height: 0,
          toJSON: () => ({}),
        } as DOMRect
      })

    try {
      const onSetSearchOpen = vi.fn()
      const onOpenPlayback = vi.fn()
      const user = userEvent.setup()
      render(
        <ReactFlowProvider>
          <TopBar
            playbackOpen={false}
            searchOpen={false}
            onSetSearchOpen={onSetSearchOpen}
            onOpenPlayback={onOpenPlayback}
            onExitPlayback={vi.fn()}
            onCaptureViewport={vi.fn()}
          />
        </ReactFlowProvider>,
      )

      const actions = within(screen.getByRole('group', { name: words.topbarActions }))
      expect(actions.queryByRole('button', { name: words.boardSearch })).toBeNull()
      expect(actions.queryByRole('button', { name: words.highlights })).toBeNull()
      expect(actions.queryByRole('button', { name: words.playback })).toBeNull()

      const moreBtn = actions.getByRole('button', { name: words.topbarMoreActions })
      await user.click(moreBtn)
      const menu = await screen.findByRole('menu', { name: words.topbarMoreActions })
      expect(within(menu).getByRole('menuitem', { name: words.boardSearch })).toBeInTheDocument()
      expect(within(menu).getByRole('menuitem', { name: words.highlights })).toBeInTheDocument()
      expect(within(menu).getByRole('menuitem', { name: words.playback })).toBeInTheDocument()

      await user.click(within(menu).getByRole('menuitem', { name: words.boardSearch }))
      expect(onSetSearchOpen).toHaveBeenCalledWith(true)
    } finally {
      rectSpy.mockRestore()
      vi.stubGlobal('ResizeObserver', originalResizeObserver)
    }
  })
})

describe('Boards anchored popover', () => {
  afterEach(() => {
    cleanup()
    useGraph.getState().undoStagedIdeaDelete()
    useGraph.setState({
      deleteIdea: originalDeleteIdea,
      renameIdea: originalRenameIdea,
      pendingIdeaDelete: null,
    })
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('shows visual board tiles with condensed metadata and opens another board on click', async () => {
    const loadIdea = vi.fn(async () => {})
    useGraph.setState({ ideas: [IDEA, ARCHIVE_IDEA], currentIdeaId: IDEA.id, loadIdea })
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <BoardsPopoverHarness />
      </OverlayProvider>,
    )

    const popover = screen.getByRole('dialog', { name: words.ideas })
    expect(popover).toHaveClass('e-popover', 'boards-popover')

    const openCurrent = within(popover).getByRole('button', {
      name: `${words.loadIdea} "${IDEA.name}"`,
    })
    expect(openCurrent).toHaveAttribute('aria-current', 'true')

    const openArchive = within(popover).getByRole('button', {
      name: `${words.loadIdea} "${ARCHIVE_IDEA.name}"`,
    })
    await user.click(openArchive)
    expect(loadIdea).toHaveBeenCalledWith(ARCHIVE_IDEA.id)
  })

  it('commits an inline rename on Enter and quietly reverts an empty name', async () => {
    const renames: Array<[string, string]> = []
    useGraph.setState({
      ideas: [IDEA],
      currentIdeaId: IDEA.id,
      renameIdea: async (id: string, name: string) => {
        renames.push([id, name])
      },
    })
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <BoardsPopoverHarness />
      </OverlayProvider>,
    )

    const popover = screen.getByRole('dialog', { name: words.ideas })
    await user.dblClick(within(popover).getByText(IDEA.name))
    const input = await within(popover).findByRole('textbox', { name: words.ideaName })
    await user.clear(input)
    await user.type(input, 'Night market plan{Enter}')
    expect(renames).toEqual([[IDEA.id, 'Night market plan']])

    await user.dblClick(within(popover).getByText(IDEA.name))
    const emptyInput = await within(popover).findByRole('textbox', { name: words.ideaName })
    await user.clear(emptyInput)
    await user.tab()
    expect(renames).toEqual([[IDEA.id, 'Night market plan']])
  })

  it('gives a non-current board delete a confirmation and local undo window, committing on close', async () => {
    const deletedIds: string[] = []
    useGraph.setState({
      ideas: [IDEA, ARCHIVE_IDEA],
      currentIdeaId: IDEA.id,
      deleteIdea: async (ideaId) => {
        deletedIds.push(ideaId)
        useGraph.setState((state) => ({
          ideas: state.ideas.filter((idea) => idea.id !== ideaId),
        }))
      },
    })
    const user = userEvent.setup()
    render(
      <OverlayProvider>
        <BoardsPopoverHarness />
      </OverlayProvider>,
    )

    const popover = screen.getByRole('dialog', { name: words.ideas })

    const confirmShelfDelete = async () => {
      await user.click(
        within(popover).getByRole('button', {
          name: `${words.boardRowActions} "${ARCHIVE_IDEA.name}"`,
        }),
      )
      const menu = await screen.findByRole('menu', {
        name: `${words.boardRowActions} "${ARCHIVE_IDEA.name}"`,
      })
      await user.click(within(menu).getByRole('menuitem', { name: words.deleteIdea }))
      const confirmation = await screen.findByRole('dialog', {
        name: `Delete "${ARCHIVE_IDEA.name}"?`,
      })
      expect(confirmation).toHaveTextContent(words.ideaDeleteConsequence)
      await user.click(within(confirmation).getByRole('button', { name: words.deleteIdea }))
      fireEvent.transitionEnd(confirmation.parentElement!, { propertyName: 'opacity' })
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: `Delete "${ARCHIVE_IDEA.name}"?` })).toBeNull(),
      )
    }

    await confirmShelfDelete()
    expect(deletedIds).toEqual([])
    expect(within(popover).queryByText(ARCHIVE_IDEA.name)).toBeNull()
    const undoStrip = within(popover).getByRole('status')
    expect(undoStrip).toHaveTextContent(`Deleted "${ARCHIVE_IDEA.name}".`)

    await user.click(within(undoStrip).getByRole('button', { name: words.undo }))
    expect(within(popover).getByText(ARCHIVE_IDEA.name)).toBeInTheDocument()
    expect(deletedIds).toEqual([])

    await confirmShelfDelete()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(deletedIds).toEqual([ARCHIVE_IDEA.id]))
    expect(useGraph.getState().pendingIdeaDelete).toBeNull()
  })

  it('commits a staged shelf delete once the undo window elapses', async () => {
    vi.useFakeTimers()
    const deletedIds: string[] = []
    useGraph.setState({
      ideas: [IDEA, ARCHIVE_IDEA],
      currentIdeaId: IDEA.id,
      pendingIdeaDelete: null,
      deleteIdea: async (ideaId) => {
        deletedIds.push(ideaId)
      },
    })

    await useGraph.getState().stageIdeaDelete(ARCHIVE_IDEA.id)
    expect(useGraph.getState().pendingIdeaDelete).toEqual({
      id: ARCHIVE_IDEA.id,
      name: ARCHIVE_IDEA.name,
    })
    expect(deletedIds).toEqual([])

    await vi.advanceTimersByTimeAsync(4_200)
    expect(deletedIds).toEqual([ARCHIVE_IDEA.id])
    expect(useGraph.getState().pendingIdeaDelete).toBeNull()
  })
})
