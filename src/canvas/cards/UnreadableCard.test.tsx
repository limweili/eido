// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../../graph/store'
import type { Card, CardAsset } from '../../graph/types'
import { UNREADABLE_KEY, unavailableAssetUrl } from '../../graph/unreadable'
import { words } from '../../shared/words'
import { OverlayProvider } from '../../ui/overlays'
import { cardAccessibilityName } from '../cardAccessibility'
import { CSS_OVERVIEW_PALETTE, resolveOverviewCardPaint } from '../overviewCardPaint'
import { CardFileAttachments, CardImagePanel } from './CardAssets'
import { cardImageRenditionPlan } from './cardImageRenditionPolicy'
import { PlaybackCard } from './PlaybackCard'
import { orUnreadableCard } from './UnreadableCard'

const SECRET = 'ORIGINAL-RECORD-TEXT'

function lost(extra: Partial<Card> = {}, reason = 'damaged'): Card {
  return {
    id: 'lost', kind: 'note', title: 'Old plan', blocks: [], position: { x: 0, y: 0 }, size: { width: 300, height: 200 },
    meta: { [UNREADABLE_KEY]: { reason, records: [{
      recordId: 'b', kind: 'block', ownerId: 'lost', parentId: 'lost', ordinal: 0, recordVersion: 1, payload: { text: SECRET },
    }] } },
    ...extra,
  }
}

function asset(name: string, extra: Partial<CardAsset> = {}): CardAsset {
  return {
    id: name, kind: 'image', name, mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAAA',
    size: 2048, createdAt: '2026-01-01T00:00:00.000Z', ...extra,
  }
}
const gone = { dataUrl: unavailableAssetUrl('c'.repeat(64)) }

const Node = orUnreadableCard(() => <div>The usual card</div>)

function show(card: Card, others: Card[] = []) {
  useGraph.setState({ cards: [card, ...others] })
  return render(
    <OverlayProvider>
      <ReactFlowProvider>
        <Node {...({ id: card.id, selected: true, data: {} } as unknown as NodeProps)} />
      </ReactFlowProvider>
    </OverlayProvider>,
  ).container
}

const ids = () => useGraph.getState().cards.map((card) => card.id)

beforeEach(() => {
  useGraph.setState({
    cards: [], connections: [], outputs: [], runs: [], intentLog: [], selection: null, selectedCardIds: [],
    undoStack: [], redoStack: [], hydrated: false, currentIdeaId: null, saveState: 'saved', activeTool: 'select',
  })
})
afterEach(cleanup)

describe('a card Eido could not read', () => {
  it('leaves readable cards alone', () => {
    show({ id: 'fine', kind: 'note', blocks: [], position: { x: 0, y: 0 } })
    expect(screen.getByText('The usual card')).toBeInTheDocument()
  })

  it.each([['damaged', words.cardDamaged], ['unsupported', words.cardUnsupported]])('says why when %s', (reason, message) => {
    const container = show(lost({}, reason))
    expect(screen.getByText(message)).toBeInTheDocument()
    expect(screen.getByText('Old plan')).toBeInTheDocument()
    expect(container.querySelector('.card.unreadable .unreadable-card-mark')).toBeInTheDocument()
    expect(container).not.toHaveTextContent(SECRET)
    expect(container.querySelector('textarea, input, [contenteditable="true"]')).toBeNull()
    expect(screen.getAllByRole('button').map((button) => button.textContent).filter(Boolean)).toEqual([words.convertToNote, words.removeCard])
  })

  it('converts to a new note and keeps the old card', () => {
    show(lost())
    fireEvent.click(screen.getByRole('button', { name: words.convertToNote }))
    expect(ids()).toHaveLength(2)
    expect(ids()[0]).toBe('lost')
    expect(useGraph.getState().cards[1].blocks[0].text).toBe(SECRET)
  })

  it('goes only when the person removes it, and can be brought back', () => {
    const source = lost()
    show(source)
    expect(ids()).toEqual(['lost'])
    fireEvent.click(screen.getByRole('button', { name: words.removeCard }))
    expect(ids()).toEqual([])
    useGraph.getState().undo()
    expect(useGraph.getState().cards).toEqual([source])
  })

  it('asks before removing a group, like every other group', async () => {
    show(lost({ kind: 'group' }))
    fireEvent.click(screen.getByRole('button', { name: words.removeCard }))
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.findByRole('dialog'))
    expect(ids()).toEqual(['lost'])
    fireEvent.click([...dialog.querySelectorAll('button')].find((button) => button.textContent === words.deleteGroup)!)
    await waitFor(() => expect(ids()).toEqual([]))
  })

  it('has an honest name for a screen reader', () => {
    expect(cardAccessibilityName(lost())).toBe(`${words.unreadableCard}: Old plan`)
    expect(cardAccessibilityName(lost({ title: undefined }))).toBe(words.unreadableCard)
  })

  it('fades in the zoomed-out view', () => {
    const palette = CSS_OVERVIEW_PALETTE
    const normal = resolveOverviewCardPaint({ kind: 'note' }, palette)
    expect(normal.dashed).toBe(false)
    expect(resolveOverviewCardPaint({ kind: 'note', unreadable: true }, palette)).toMatchObject({ dashed: true, stroke: normal.stroke })
  })

  it('says the same thing in playback', () => {
    render(<ReactFlowProvider><PlaybackCard {...({ data: { card: lost() } } as unknown as NodeProps)} /></ReactFlowProvider>)
    expect(screen.getByText(words.cardDamaged)).toBeInTheDocument()
  })
})

describe('a picture or file that is no longer available', () => {
  it('shows its name in place of the picture, never loads it, and can be removed', () => {
    const onRemove = vi.fn()
    const { container } = render(
      <OverlayProvider><CardImagePanel assets={[asset('ok.png'), asset('gone.png', gone)]} selected onRemove={onRemove} /></OverlayProvider>)
    expect(screen.getByText('gone.png')).toBeInTheDocument()
    expect(screen.getByText(words.assetUnavailable)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'gone.png' })).toBeNull()
    expect(container.innerHTML).not.toContain('eido-unavailable')
    fireEvent.click(screen.getAllByRole('button', { name: words.removeAsset })[1])
    expect(onRemove).toHaveBeenCalledWith('gone.png')
    fireEvent.click(screen.getByRole('button', { name: 'ok.png' }))
    expect(document.body.innerHTML).not.toContain('eido-unavailable')
  })

  it('is never prepared ahead of time', () => {
    const plan = cardImageRenditionPlan([asset('gone.png', gone), asset('ok.png')])
    expect(plan.images).toHaveLength(2)
    expect(plan.previewImages.map((image) => image.name)).toEqual(['ok.png'])
  })

  it('says so on a file row, which can still be removed', () => {
    const onRemove = vi.fn()
    render(<CardFileAttachments assets={[asset('gone.pdf', { kind: 'file', ...gone })]} selected onRemove={onRemove} />)
    expect(screen.getByText(words.assetUnavailable)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: words.removeAsset }))
    expect(onRemove).toHaveBeenCalledWith('gone.pdf')
  })
})
