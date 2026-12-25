// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useGraph } from '../graph/store'
import { UNREADABLE_KEY } from '../graph/unreadable'
import { words } from '../shared/words'
import { OverlayProvider } from '../ui/overlays'
import { UnreadableOnBoard } from './UnreadableOnBoard'

const records = (...kinds: string[]) => ({
  [UNREADABLE_KEY]: { reason: 'damaged', records: kinds.map((kind, index) => ({
    recordId: `r${index}`, kind, ownerId: 'b', parentId: null, ordinal: index, recordVersion: 1, payload: { text: 'ORIGINAL' },
  })) },
})
const settings = () => useGraph.getState().boardSettings as Record<string, unknown> | undefined

function show(boardSettings: object | undefined) {
  useGraph.setState({ boardSettings: boardSettings as never })
  render(<OverlayProvider><UnreadableOnBoard /></OverlayProvider>)
}

beforeEach(() => useGraph.setState({ hydrated: false, currentIdeaId: null, saveState: 'saved' }))
afterEach(() => { cleanup(); useGraph.setState({ boardSettings: undefined }) })

describe('what a Board could not show', () => {
  it('stays away when there is nothing', () => {
    show({ other: 1 })
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('names what it is, and removes it only after a clear yes', async () => {
    show({ other: 1, ...records('connection', 'connection', 'highlight', 'output', 'output-version', 'something-new') })
    const trigger = screen.getByRole('button', { name: words.unreadableOnBoard })
    fireEvent.pointerEnter(trigger)
    expect(await screen.findByRole('tooltip')).toHaveTextContent(words.unreadableOnBoard)
    fireEvent.click(trigger)
    await waitFor(() => expect(trigger).not.toHaveAttribute('aria-describedby'))
    const panel = await screen.findByRole('dialog', { name: words.unreadableOnBoard })
    expect(panel).toHaveTextContent('2 connections, 1 AI answer, 1 highlight, 1 other detail')
    expect(panel).not.toHaveTextContent('ORIGINAL')

    fireEvent.click(within(panel).getByRole('button', { name: words.removeUnreadable }))
    const confirm = await screen.findByText(words.removeUnreadableConfirm)
    expect(settings()).toHaveProperty(UNREADABLE_KEY)
    fireEvent.click(within(confirm.closest<HTMLElement>('[role$="dialog"]')!).getByRole('button', { name: words.removeUnreadable }))
    await waitFor(() => expect(settings()).toEqual({ other: 1 }))
    expect(screen.queryByRole('button', { name: words.unreadableOnBoard })).toBeNull()
  })
})
