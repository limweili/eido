// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { ReactFlowProvider } from '@xyflow/react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import { words } from '../shared/words'
import { OverlayProvider } from '../ui/overlays'
import { DESIGN_TIMING_MS } from '../ui/tokens'
import { Board } from './Board'

const { admitNewContent, warnWhenNearlyFull } = useGraph.getState()

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
  useGraph.setState({ hydrated: true, cards: [], connections: [], outputs: [], runs: [], profileRoomNotice: null })
  openBoard()
})

function openBoard() {
  render(
    <OverlayProvider>
      <ReactFlowProvider>
        <Board theme="light" reducedMotion />
      </ReactFlowProvider>
    </OverlayProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useGraph.setState({ admitNewContent, warnWhenNearlyFull, cards: [], profileRoomNotice: null, undoNoticeId: null, undoNoticeWords: 'undoKeptLaterEdit' })
})

function refuseFiles() {
  const refuse = vi.fn((bytes: number) => {
    if (bytes === 0) return true
    useGraph.setState((state) => ({ profileRoomNotice: { id: (state.profileRoomNotice?.id ?? 0) + 1, kind: 'full' } }))
    return false
  })
  useGraph.setState({ admitNewContent: refuse })
  return refuse
}

function pastePdf() {
  const pdf = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], 'paper.pdf', { type: 'application/pdf' })
  fireEvent.paste(document.body, {
    clipboardData: {
      items: [{ kind: 'file', type: pdf.type, getAsFile: () => pdf }],
      files: [pdf],
      getData: () => '',
    },
  })
}

it('says that the Boards are almost full as soon as they open', () => {
  cleanup()
  useGraph.setState({
    warnWhenNearlyFull: () => useGraph.setState({ profileRoomNotice: { id: 1, kind: 'nearly-full' } }),
  })
  openBoard()
  expect(screen.getByText(words.profileNearlyFull)).toBeInTheDocument()
})

it('says why Undo changed nothing, once', () => {
  act(() => useGraph.setState({ undoNoticeId: 'notice-1' }))
  expect(screen.getByRole('status')).toHaveTextContent(words.undoKeptLaterEdit)
  cleanup()
  openBoard()
  expect(screen.queryByText(words.undoKeptLaterEdit)).toBeNull()
  act(() => useGraph.setState({ undoNoticeId: 'notice-2' }))
  expect(screen.getByText(words.undoKeptLaterEdit)).toBeInTheDocument()
})

it('says that an answer to two questions stays when Undo takes one of them back', () => {
  act(() => useGraph.setState({ undoNoticeId: 'notice-1', undoNoticeWords: 'undoKeptAnswer' }))
  expect(screen.getByRole('status')).toHaveTextContent(words.undoKeptAnswer)
})

it('says it again for the next Undo that changes nothing, after the first notice closed', () => {
  vi.useFakeTimers()
  try {
    act(() => useGraph.setState({ undoNoticeId: 'notice-1' }))
    act(() => { vi.advanceTimersByTime(DESIGN_TIMING_MS.toastDismiss) })
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(screen.queryByText(words.undoKeptLaterEdit)).toBeNull()

    act(() => {
      useGraph.setState({ undoNoticeId: null })
      useGraph.setState({ undoNoticeId: 'notice-2' })
    })
    expect(screen.getByText(words.undoKeptLaterEdit)).toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

it('adds a Card for a pasted PDF', async () => {
  pastePdf()
  await waitFor(() => expect(useGraph.getState().cards[0]?.assets).toHaveLength(1))
})

it('says that the Boards are full and leaves no empty Card', async () => {
  const refuse = refuseFiles()
  pastePdf()
  expect(await screen.findByText(words.profileFull)).toBeInTheDocument()
  expect(refuse).toHaveBeenCalledOnce()
  expect(useGraph.getState().cards).toEqual([])
})

it('does not repeat an old notice when the Board opens again', async () => {
  refuseFiles()
  pastePdf()
  expect(await screen.findByText(words.profileFull)).toBeInTheDocument()
  cleanup()
  openBoard()
  expect(screen.queryByText(words.profileFull)).toBeNull()
  pastePdf()
  expect(await screen.findByText(words.profileFull)).toBeInTheDocument()
})
