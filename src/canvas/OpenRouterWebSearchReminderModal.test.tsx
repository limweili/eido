// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider } from '@xyflow/react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import App from '../App'
import { useGraph } from '../graph/store'
import { words } from '../shared/words'
import { OverlayProvider, useHasOpenModal } from '../ui/overlays'
import { Board } from './Board'
import { OpenRouterWebSearchReminderModal } from './OpenRouterWebSearchReminderModal'

afterEach(cleanup)

function ensureJsdomCanvasShims() {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  }
  if (typeof globalThis.DOMMatrixReadOnly === 'undefined') {
    globalThis.DOMMatrixReadOnly = class DOMMatrixReadOnly {
      m22 = 1
      constructor() {}
    } as unknown as typeof DOMMatrixReadOnly
  }
}

function renderReminder() {
  const callbacks = { onConfirm: vi.fn(), onOpenSettings: vi.fn(), onClose: vi.fn() }
  const modal = (open: boolean) => (
    <OverlayProvider>
      <OpenRouterWebSearchReminderModal open={open} {...callbacks} />
    </OverlayProvider>
  )
  const { rerender } = render(modal(true))
  return { ...callbacks, close: () => rerender(modal(false)) }
}

function OpenModalProbe({ onCommit }: { onCommit: (hasOpenModal: boolean) => void }) {
  const hasOpenModal = useHasOpenModal()
  useEffect(() => onCommit(hasOpenModal), [hasOpenModal, onCommit])
  return null
}

describe('OpenRouterWebSearchReminderModal', () => {
  it('uses small prose for the checkbox and confirms its value', () => {
    const { onConfirm, onClose, onOpenSettings } = renderReminder()
    const checkbox = screen.getByRole('checkbox', { name: words.openRouterWebSearchNeverRemind })
    expect(checkbox.closest('.web-search-reminder__checkbox')).toHaveClass('t-prose-s')
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: words.openRouterWebSearchContinue }))
    expect(onConfirm).toHaveBeenCalledWith(true)
    expect(onClose).toHaveBeenCalledOnce()
    expect(onOpenSettings).not.toHaveBeenCalled()
  })

  it('opens settings only after the reminder exits', async () => {
    const { onConfirm, onClose, onOpenSettings, close } = renderReminder()
    fireEvent.click(screen.getByRole('button', { name: words.openRouterWebSearchOpenSettings }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(onOpenSettings).not.toHaveBeenCalled()
    close()
    await waitFor(() => expect(onOpenSettings).toHaveBeenCalledOnce())
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('cancels without confirming or opening settings', () => {
    const { onConfirm, onClose, onOpenSettings } = renderReminder()
    fireEvent.click(screen.getByRole('button', { name: words.cancel }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onOpenSettings).not.toHaveBeenCalled()
  })

  it('blocks Board Delete and Backspace shortcuts from focused dialog buttons while open', async () => {
    ensureJsdomCanvasShims()
    const cardId = 'ask-modal-guard'
    useGraph.setState({
      hydrated: true,
      cards: [
        {
          id: cardId,
          kind: 'askAi',
          blocks: [{ id: 'ask-modal-guard-b', text: 'Keep this card.' }],
          position: { x: 0, y: 0 },
        },
      ],
      connections: [],
      outputs: [],
      runs: [],
      selectedCardIds: [],
      cardFocusRequest: null,
      linkupKeyPresent: false,
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        linkupKey: '',
      },
    })

    const callbacks = { onConfirm: vi.fn(), onOpenSettings: vi.fn(), onClose: vi.fn() }
    const onOpenModalCommit = vi.fn()
    const tree = (open: boolean) => (
      <OverlayProvider>
        <ReactFlowProvider>
          <Board theme="light" reducedMotion />
          <OpenModalProbe onCommit={onOpenModalCommit} />
          <OpenRouterWebSearchReminderModal open={open} {...callbacks} />
        </ReactFlowProvider>
      </OverlayProvider>
    )

    const { rerender } = render(tree(false))

    act(() => {
      useGraph.setState({ cardFocusRequest: { requestId: 1, cardId } })
    })
    await waitFor(() => {
      expect(useGraph.getState().selectedCardIds).toEqual([cardId])
    })

    rerender(tree(true))
    const dialog = await screen.findByRole('dialog', { name: words.openRouterWebSearchTitle })
    const cancelBtn = dialog.querySelector<HTMLButtonElement>('button:not(.e-icon-button)')!
    expect(cancelBtn).toBeTruthy()
    cancelBtn.focus()
    expect(document.activeElement).toBe(cancelBtn)

    fireEvent.keyDown(cancelBtn, { key: 'Delete', bubbles: true })
    fireEvent.keyDown(cancelBtn, { key: 'Backspace', bubbles: true })

    expect(useGraph.getState().cards.some((card) => card.id === cardId)).toBe(true)

    rerender(tree(false))
    await waitFor(() => expect(document.querySelector('.e-overlay-backdrop')).toBeNull())
    await waitFor(() => expect(onOpenModalCommit).toHaveBeenLastCalledWith(false))
    fireEvent.keyDown(window, { key: 'Delete' })
    await waitFor(() => {
      expect(useGraph.getState().cards.some((card) => card.id === cardId)).toBe(false)
    })
  })

  it('blocks N, Cmd/Ctrl+Z, and Cmd/Ctrl+F shortcuts behind the reminder modal and restores them once closed', async () => {
    ensureJsdomCanvasShims()
    const existingId = 'ask-shortcut-guard'
    const originalUndo = useGraph.getState().undo
    const undo = vi.fn()
    useGraph.setState({
      hydrated: true,
      profileStartupState: 'ready',
      hydrate: vi.fn(async () => undefined),
      keyPromptOpen: false,
      ideaManagerOpen: false,
      undo,
      cards: [
        {
          id: existingId,
          kind: 'askAi',
          blocks: [{ id: 'ask-shortcut-guard-b', text: 'Existing card.' }],
          position: { x: 0, y: 0 },
        },
      ],
      connections: [],
      outputs: [],
      runs: [],
      selectedCardIds: [],
      cardFocusRequest: null,
      linkupKeyPresent: false,
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        linkupKey: '',
      },
    })

    const callbacks = { onConfirm: vi.fn(), onOpenSettings: vi.fn(), onClose: vi.fn() }
    const tree = (open: boolean) => (
      <OverlayProvider>
        <App />
        <OpenRouterWebSearchReminderModal open={open} {...callbacks} />
      </OverlayProvider>
    )

    try {
      const { rerender } = render(tree(true))
      await waitFor(() => {
        expect(document.querySelector('.bottom-dock')).not.toBeNull()
      })
      const dialog = await screen.findByRole('dialog', { name: words.openRouterWebSearchTitle })
      const cancelBtn = dialog.querySelector<HTMLButtonElement>('button:not(.e-icon-button)')!
      cancelBtn.focus()
      expect(document.activeElement).toBe(cancelBtn)

      const initialCount = useGraph.getState().cards.length
      fireEvent.keyDown(cancelBtn, { key: 'n', bubbles: true })
      fireEvent.keyDown(cancelBtn, { key: 'z', metaKey: true, bubbles: true })
      fireEvent.keyDown(cancelBtn, { key: 'z', ctrlKey: true, bubbles: true })
      fireEvent.keyDown(cancelBtn, { key: 'f', metaKey: true, bubbles: true })
      fireEvent.keyDown(cancelBtn, { key: 'f', ctrlKey: true, bubbles: true })

      expect(useGraph.getState().cards).toHaveLength(initialCount)
      expect(undo).not.toHaveBeenCalled()
      expect(screen.queryByPlaceholderText(words.boardSearchPlaceholder)).toBeNull()

      rerender(tree(false))
      await waitFor(() => expect(document.querySelector('.e-overlay-backdrop')).toBeNull())

      fireEvent.keyDown(window, { key: 'n' })
      expect(useGraph.getState().cards.length).toBeGreaterThan(initialCount)

      fireEvent.keyDown(window, { key: 'z', metaKey: true })
      expect(undo).toHaveBeenCalledTimes(1)

      fireEvent.keyDown(window, { key: 'f', metaKey: true })
      await waitFor(() => {
        expect(screen.getByPlaceholderText(words.boardSearchPlaceholder)).toBeInTheDocument()
      })
    } finally {
      useGraph.setState({ undo: originalUndo })
    }
  })
})
