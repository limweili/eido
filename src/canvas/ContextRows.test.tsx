// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import '@testing-library/jest-dom/vitest'
import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as clipboard from '../shared/clipboardText'
import { compactionFingerprint, gatherConnectedThoughtWithCachedSummaries } from '../brain/contextCompaction'
import { budgetFor } from '../brain/modelWindows'
import { runChain } from '../brain/fixtures/runChain'
import { type CompletionStream } from '../brain/runEngine'
import { useGraph } from '../graph/store'
import { DEFAULT_COMPACTION_MODE, type Card, type Connection } from '../graph/types'
import { createSeedMod } from '../mods/seeds'
import {
  chainConfirmAllLabel,
  chainConfirmRunLabel,
  chainResearchSummaryLabel,
  chainRunAllLabel,
  chainRunPrimaryLabel,
  chainSourceChangedLabel,
  chainStepWillRunStatus,
  contextGoToCardLabel,
  contextStrengthLabel,
  words,
} from '../shared/words'
import { Chip, ContextRow } from '../ui/primitives'
import { OverlayProvider } from '../ui/overlays'
import { AskContextPeek } from './AskContextPeek'
import { ChainPreview, paidResearchPlanSignature } from './ChainPreview'
import {
  clearChainPreviewHighlight,
  setChainPreviewHoveredCard,
  useChainPreviewCardHighlight,
  useChainPreviewConnectionMuted,
} from './chainPreviewHighlight'
import { ContextPeek } from './ContextPeek'

const originalReorderContextItems = useGraph.getState().reorderContextItems
const originalSetConnectionStrength = useGraph.getState().setConnectionStrength

function card(id: string, kind: Card['kind'], text: string, extra: Partial<Card> = {}): Card {
  return {
    id,
    kind,
    blocks: [{ id: `${id}-block`, text }],
    position: { x: 0, y: 0 },
    ...extra,
  }
}

function feed(
  id: string,
  from: string,
  to: string,
  extra: Partial<Connection> = {},
): Connection {
  return {
    id,
    from: { cardId: from },
    to: { cardId: to },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
    ...extra,
  }
}

function renderInApp(children: ReactNode) {
  const appRoot = document.createElement('div')
  appRoot.id = 'root'
  document.body.append(appRoot)
  return render(<OverlayProvider>{children}</OverlayProvider>, { container: appRoot })
}

function contextPeekFor(askAiCardId: string, onClose: () => void) {
  const state = useGraph.getState()
  const board = state.snapshot()
  const card = board.cards.find((candidate) => candidate.id === askAiCardId)
  const model = card?.model || state.settings.model
  const compiled = gatherConnectedThoughtWithCachedSummaries(board, askAiCardId, {
    budgetTokens: budgetFor(model),
    mode: state.settings.compactionMode ?? DEFAULT_COMPACTION_MODE,
  })
  return (
    <ContextPeek
      compiled={compiled}
      askAiCardId={askAiCardId}
      onReorder={state.reorderContextItems}
      onClose={onClose}
    />
  )
}

function resetStore() {
  useGraph.setState((state) => ({
    currentIdeaId: null,
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    selection: null,
    selectedCardIds: [],
    undoStack: [],
    redoStack: [],
    settings: {
      ...state.settings,
      systemPrompt: '',
      provider: 'openrouter',
      apiKey: 'test-key',
      model: 'default/model',
      models: ['default/model'],
      reasoningEffort: 'medium',
      compactionMode: 'eager',
      linkupKey: '',
    },
    linkupKeyPresent: false,
    reorderContextItems: originalReorderContextItems,
    setConnectionStrength: originalSetConnectionStrength,
  }))
}

beforeEach(resetStore)

afterEach(() => {
  clearChainPreviewHighlight()
  vi.restoreAllMocks()
  vi.useRealTimers()
  cleanup()
  document.body.replaceChildren()
})

describe('shared context row grammar', () => {
  it('keeps full rows silent, marks exceptions, draws Light solid, and removes rank and grip from Avoid', () => {
    render(
      <>
        <ContextRow
          rank={1}
          reorderable
          relation="direct"
          title="Morning commuters"
          meta="STRONG · HOP 1"
          snippet="Open before the station crowd arrives."
        />
        <ContextRow
          rank={2}
          reorderable
          relation="light"
          title="Pricing instinct"
          status={<Chip tone="attention">COMPACTED</Chip>}
        />
        <ContextRow relation="avoid" title="Mall kiosk" snippet="Reason this path died: tried already" />
      </>,
    )

    const full = screen.getByText('Morning commuters').closest<HTMLElement>('.e-context-row')!
    const light = screen.getByText('Pricing instinct').closest<HTMLElement>('.e-context-row')!
    const avoid = screen.getByText('Mall kiosk').closest<HTMLElement>('.e-context-row')!

    expect(within(full).queryByText(/FULL/i)).not.toBeInTheDocument()
    expect(within(light).getByText('COMPACTED')).toBeInTheDocument()
    expect(light.querySelector('.e-context-row__glyph[data-relation="light"] path'))
      .not.toHaveAttribute('stroke-dasharray')
    expect(within(avoid).queryByText(/^\d+$/)).not.toBeInTheDocument()
    expect(within(avoid).queryByRole('button', { name: 'Drag to rearrange' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('Morning commuters').closest('summary')!)
    expect(screen.getByText('STRONG · HOP 1')).toBeVisible()
    expect(screen.getByText('Open before the station crowd arrives.')).toBeVisible()
  })
})

function rowByConnection(connectionId: string) {
  return document.querySelector<HTMLElement>(
    `.context-surface__row-slot[data-connection-id="${connectionId}"] > .context-item`,
  )!
}

function rowByCard(cardId: string) {
  return document.querySelector<HTMLElement>(`.context-list .context-item[data-card-id="${cardId}"]`)!
}

function disclosure(row: HTMLElement) {
  return row.querySelector<HTMLButtonElement>(':scope > .context-item__head > .context-item__disclosure')!
}

function headerCount() {
  return document.querySelector('.context-peek__count')
}

describe('owned context surfaces', () => {
  it('validates the cached compaction preview against the Board model, whatever the guidance', () => {
    const fullText = 'Ambient fact that can be compacted.'
    useGraph.setState((state) => ({
      cards: [
        card('ask', 'askAi', 'Review'),
        card('primary', 'note', 'Primary fact.', { title: 'Primary note' }),
        card('ambient', 'note', fullText, { title: 'Ambient note' }),
      ],
      connections: [
        feed('p', 'primary', 'ask', { meta: { contextOrder: 0 } }),
        feed('a', 'ambient', 'ask', { strength: 'weak', meta: { contextOrder: 1 } }),
      ],
      settings: { ...state.settings, compactionMode: 'eager' },
    }))
    renderInApp(<AskContextPeek askAiCardId="ask" onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.peekTitle })
    const budget = () => dialog.querySelector('.context-peek__budget')

    expect(within(rowByConnection('a')).getByText(words.peekStatusPending)).toHaveClass('e-chip--attention')
    expect(within(rowByConnection('p')).queryByText(words.peekStatusPending)).toBeNull()
    expect(budget()).toHaveTextContent(/^1 to compact to fit$/)

    act(() => useGraph.setState({
      compactionSummaries: [{
        cardId: 'ambient',
        fingerprint: compactionFingerprint(fullText, 'default/model'),
        summary: 'Short ambient.',
        model: 'default/model',
        createdAt: '2026-01-01T00:00:00.000Z',
      }],
    }))
    expect(within(rowByConnection('a')).getByText(words.peekStatusCompacted)).toHaveClass('e-chip--attention')
    expect(budget()).toHaveTextContent(/^1 compacted to fit$/)
    fireEvent.click(disclosure(rowByConnection('a')))
    expect(within(rowByConnection('a')).getByText('Short ambient.')).toBeVisible()
    expect(within(rowByConnection('a')).queryByText(fullText)).toBeNull()

    act(() => useGraph.setState(({ settings }) => ({ settings: { ...settings, systemPrompt: 'Be precise' } })))
    expect(within(rowByConnection('a')).getByText(words.peekStatusCompacted)).toBeVisible()
    expect(budget()).toHaveTextContent(/^1 compacted to fit$/)
    act(() => useGraph.setState(({ settings }) => ({ settings: { ...settings, systemPrompt: '' } })))
    expect(within(rowByConnection('a')).getByText(words.peekStatusCompacted)).toBeVisible()

    act(() => useGraph.setState(({ settings }) => ({
      settings: { ...settings, model: 'other/model', models: ['other/model'] },
    })))
    expect(within(rowByConnection('a')).getByText(words.peekStatusPending)).toBeVisible()
    expect(disclosure(rowByConnection('a'))).toHaveAttribute('aria-expanded', 'true')
  })

  it('nests indirect rows under their actual parent, keeps slots reserved, and offers no grips to singletons', () => {
    useGraph.setState({
      cards: [
        card('ask', 'askAi', 'Try this'),
        card('one', 'note', 'Strong'),
        card('two', 'note', 'Ambient', { title: 'Ambient note' }),
        card('parent', 'note', 'Earlier discussion'),
      ],
      connections: [
        feed('first', 'one', 'ask'),
        feed('second', 'two', 'ask', { strength: 'weak' }),
        feed('indirect', 'parent', 'two'),
      ],
    })
    renderInApp(contextPeekFor('ask', vi.fn()))
    const parentSlot = rowByConnection('second').closest<HTMLElement>('.context-surface__row-slot')!
    const child = parentSlot.querySelector<HTMLElement>('.context-list__children [data-card-id="parent"]')!
    expect(child).toBeInTheDocument()
    expect(child.dataset.kind).toBe('indirect')
    expect(child.querySelector('.context-item__signal .context-item__branch')).toBeInTheDocument()
    expect(child.querySelector('.context-item__strength, .context-item__grip')).toBeNull()
    expect(within(child).getByRole('button', { name: contextGoToCardLabel('Earlier discussion') }))
      .toHaveClass('context-item__go-to')
    expect(disclosure(rowByConnection('second'))).toHaveAttribute('aria-expanded', 'false')
    expect(child).toBeVisible()
    for (const item of document.querySelectorAll<HTMLElement>('.context-item')) {
      const head = item.querySelector(':scope > .context-item__head')!
      if (item.dataset.depth === '0') {
        expect(head.querySelector(':scope > .context-item__grip-slot')).toBeInTheDocument()
      } else {
        expect(head.querySelector(':scope > .context-item__grip-slot')).toBeNull()
      }
      expect(head.querySelector(':scope > .context-item__signal')).toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: words.dragToRearrange })).toBeNull()
    expect(document.querySelector('.e-context-row__rank, .e-context-row-boundary')).toBeNull()
    expect(screen.queryByText(/^Via /)).toBeNull()
    expect(screen.queryByText(/priority|trims first|Follows connected card/i)).toBeNull()
    expect(headerCount()).toHaveTextContent(/^3$/)
    const strong = screen.getByRole('region', { name: words.strong })
    const light = screen.getByRole('region', { name: words.weak })
    expect(strong.querySelector('.context-surface__section-count')).toHaveTextContent(/^1$/)
    expect(light.querySelector('.context-surface__section-count')).toHaveTextContent(/^2$/)
  })

  function renderRankedAsk() {
    const ids = ['a', 'b', 'c', 'd']
    const reorder = vi.fn(originalReorderContextItems)
    useGraph.setState({
      cards: [card('ask', 'askAi', 'Review'), ...ids.map((id) => card(id, 'note', id))],
      connections: ids.map((id, index) => feed(id, id, 'ask', {
        strength: index < 2 ? 'strong' : 'weak', meta: { contextOrder: index },
      })),
      reorderContextItems: reorder,
    })
    renderInApp(<AskContextPeek askAiCardId="ask" onClose={vi.fn()} />)
    return reorder
  }

  function row(id: string) {
    return rowByCard(id)
  }

  function grip(id: string) {
    return within(row(id)).getByRole('button', { name: words.dragToRearrange })
  }

  function rootRows() {
    const regions = [words.strong, words.weak]
      .map((name) => screen.queryByRole('region', { name }))
      .filter((region): region is HTMLElement => Boolean(region))
    return regions.flatMap((region) =>
      Array.from(
        region.querySelectorAll<HTMLElement>('.context-list > .context-surface__row-slot'),
        (slot) => [slot.querySelector<HTMLElement>(':scope > .context-item')?.dataset.cardId, slot.dataset.band],
      ),
    )
  }

  function expectOrder(ids: string[], stored = ids) {
    expect(rootRows()).toEqual(ids.map((id, index) => [id, index < 2 ? 'strong' : 'weak']))
    const connections = useGraph.getState().connections
    expect(stored.map((id) => connections.find((item) => item.id === id)?.meta?.contextOrder)).toEqual([0, 1, 2, 3])
  }

  it('updates live order and stored order only within each strength with the arrow keys', () => {
    const reorder = renderRankedAsk()
    const initial = ['a', 'b', 'c', 'd']
    expectOrder(initial)
    const before = useGraph.getState()
    for (const [id, key] of [['a', 'ArrowUp'], ['b', 'ArrowDown'], ['c', 'ArrowUp'], ['d', 'ArrowDown']]) {
      fireEvent.keyDown(grip(id), { key })
      expect(reorder).not.toHaveBeenCalled()
      expect(useGraph.getState()).toBe(before)
      expectOrder(initial)
    }
    for (const [id, swapped] of [['a', ['b', 'a', 'c', 'd']], ['c', ['a', 'b', 'd', 'c']]] as const) {
      grip(id).focus()
      fireEvent.keyDown(grip(id), { key: 'ArrowDown' })
      expect(reorder).toHaveBeenLastCalledWith(id === 'a' ? ['b', 'a'] : ['d', 'c'])
      expectOrder([...swapped])
      expect(document.activeElement).toBe(grip(id))
      expect(
        row(id).closest('.context-surface__section')!.querySelector('.context-list__announcer'),
      ).toHaveTextContent(`${id}, position 2 of 2`)
      fireEvent.keyDown(grip(id), { key: 'ArrowUp' })
      expect(reorder).toHaveBeenLastCalledWith(id === 'a' ? ['a', 'b'] : ['c', 'd'])
      expectOrder(initial)
    }
  })

  it('keeps the same weak Avoid omitted under budget pressure after swapping strong inputs', () => {
    useGraph.setState({
      cards: [
        card('ask', 'askAi', 'Review'),
        card('w', 'note', 'w'.repeat(4000)),
        card('x', 'note', 'x'.repeat(4000)),
        card('a', 'note', 'Alpha'),
        card('b', 'note', 'Bravo'),
      ],
      connections: [
        feed('w', 'w', 'ask', { strength: 'weak', meta: { contextOrder: 0 } }),
        feed('x', 'x', 'ask', { strength: 'weak', polarity: 'pushesAgainst', meta: { contextOrder: 1 } }),
        feed('a', 'a', 'ask', { meta: { contextOrder: 2 } }),
        feed('b', 'b', 'ask', { meta: { contextOrder: 3 } }),
      ],
    })
    const checkBudget = () => {
      const compiled = gatherConnectedThoughtWithCachedSummaries(useGraph.getState().snapshot(), 'ask', {
        budgetTokens: 1500, mode: 'never',
      })
      expect(compiled.budget?.droppedCardIds).toEqual(['x'])
      expect(compiled.text).toContain('w'.repeat(4000))
    }
    renderInApp(<AskContextPeek askAiCardId="ask" onClose={vi.fn()} />)
    checkBudget()
    fireEvent.keyDown(grip('a'), { key: 'ArrowDown' })
    expect(useGraph.getState().connections.map((conn) => conn.meta?.contextOrder)).toEqual([0, 1, 3, 2])
    checkBudget()
  })

  it('keeps three inputs when a weak source also feeds a reordered strong source', () => {
    useGraph.setState({
      cards: [
        card('ask', 'askAi', 'Review'),
        card('w', 'note', 'Unique weak evidence', { title: 'Weak note' }),
        card('a', 'note', 'Alpha'),
        card('b', 'note', 'Bravo'),
      ],
      connections: [
        feed('w', 'w', 'ask', { strength: 'weak' }),
        feed('a', 'a', 'ask'),
        feed('b', 'b', 'ask'),
        feed('upstream', 'w', 'a'),
      ],
    })
    renderInApp(<AskContextPeek askAiCardId="ask" onClose={vi.fn()} />)
    const checkInputs = () => {
      expect(headerCount()).toHaveTextContent(/^3$/)
      const compiled = gatherConnectedThoughtWithCachedSummaries(useGraph.getState().snapshot(), 'ask', {
        budgetTokens: 1500, mode: 'never',
      })
      expect(compiled.preview.context).toHaveLength(3)
      expect(compiled.text.match(/Unique weak evidence/g)).toHaveLength(1)
    }
    checkInputs()
    fireEvent.keyDown(grip('a'), { key: 'ArrowDown' })
    expect(useGraph.getState().connections.map((conn) => conn.meta?.contextOrder))
      .toEqual([0, 2, 1, undefined])
    checkInputs()
  })

  it('rejects cross-strength previews and drops and commits a same-strength drag', () => {
    const reorder = renderRankedAsk()
    const initial = ['a', 'b', 'c', 'd']
    const dataTransfer = { effectAllowed: '', setData: vi.fn() }
    for (const [source, target] of [['c', 'a'], ['b', 'd']]) {
      fireEvent.dragStart(grip(source), { dataTransfer })
      fireEvent.dragEnter(row(target))
      fireEvent.dragOver(row(target))
      expectOrder(initial)
      fireEvent.drop(row(target))
      fireEvent.dragEnd(grip(source))
      expect(reorder).not.toHaveBeenCalled()
      expectOrder(initial)
    }
    const swapped = ['a', 'b', 'd', 'c']
    fireEvent.dragStart(grip('d'), { dataTransfer })
    fireEvent.dragOver(row('c'))
    expectOrder(swapped, initial)
    fireEvent.drop(row('a'))
    expect(reorder).not.toHaveBeenCalled()
    fireEvent.dragEnd(grip('d'))
    expectOrder(initial)
    fireEvent.dragStart(grip('d'), { dataTransfer })
    fireEvent.dragOver(row('c'))
    fireEvent.drop(row('c'))
    expect(reorder).toHaveBeenCalledExactlyOnceWith(['d', 'c'])
    expectOrder(swapped)
  })

  it('cancels an active drag without duplicating rows or committing stale order when a group changes concurrently', () => {
    useGraph.setState({
      cards: [
        card('ask', 'askAi', 'Ask'),
        card('a', 'note', 'Alpha', { title: 'a' }),
        card('b', 'note', 'Bravo', { title: 'b' }),
        card('c', 'note', 'Charlie', { title: 'c' }),
        card('d', 'note', 'Delta', { title: 'd' }),
      ],
      connections: [
        feed('a', 'a', 'ask', { strength: 'strong', meta: { contextOrder: 0 } }),
        feed('b', 'b', 'ask', { strength: 'strong', meta: { contextOrder: 2 } }),
        feed('c', 'c', 'ask', { strength: 'strong', meta: { contextOrder: 3 } }),
        feed('d', 'd', 'ask', { strength: 'weak', meta: { contextOrder: 1 } }),
      ],
    })
    renderInApp(<AskContextPeek askAiCardId="ask" onClose={vi.fn()} />)
    expect(rootRows()).toEqual([['a', 'strong'], ['b', 'strong'], ['c', 'strong'], ['d', 'weak']])

    const dataTransfer = { effectAllowed: '', setData: vi.fn() }
    fireEvent.dragStart(grip('b'), { dataTransfer })
    fireEvent.dragOver(row('a'))
    expect(rootRows()).toEqual([['b', 'strong'], ['a', 'strong'], ['c', 'strong'], ['d', 'weak']])
    const overlay = document.querySelector('.context-drag-overlay')
    expect(overlay).not.toBeNull()
    expect(overlay).toHaveAttribute('aria-hidden', 'true')
    expect(overlay!.querySelector('button')).toBeNull()

    act(() => {
      useGraph.setState(({ connections }) => ({
        connections: connections.map((conn) => (
          conn.id === 'a' ? { ...conn, strength: 'weak' } : conn
        )),
      }))
    })

    expect(document.querySelector('.context-drag-overlay')).toBeNull()
    expect(rootRows()).toEqual([['b', 'strong'], ['c', 'strong'], ['a', 'weak'], ['d', 'weak']])

    fireEvent.drop(row('c'))
    fireEvent.dragEnd(grip('b'))
    expect(rootRows()).toEqual([['b', 'strong'], ['c', 'strong'], ['a', 'weak'], ['d', 'weak']])
    expect(useGraph.getState().connections.map((conn) => [conn.id, conn.strength, conn.meta?.contextOrder])).toEqual([
      ['a', 'weak', 0],
      ['b', 'strong', 2],
      ['c', 'strong', 3],
      ['d', 'weak', 1],
    ])
  })

  it('toggles a first-hop wire between Strong and Light once, keeping its branch and disclosure', async () => {
    const user = userEvent.setup()
    const setStrength = vi.fn(originalSetConnectionStrength)
    useGraph.setState({
      setConnectionStrength: setStrength,
      cards: [
        card('ask', 'askAi', 'Ask'),
        card('one', 'note', 'Alpha', { title: 'Launch facts' }),
        card('two', 'note', 'Bravo', { title: 'Growth lead' }),
        card('up', 'note', 'Q3 target'),
      ],
      connections: [
        feed('one', 'one', 'ask', { meta: { contextOrder: 0 }, reason: 'kept' }),
        feed('two', 'two', 'ask', { strength: 'weak', meta: { contextOrder: 1 } }),
        feed('up', 'up', 'one'),
      ],
    })
    renderInApp(<AskContextPeek askAiCardId="ask" onClose={vi.fn()} />)
    const stem = () => within(rowByConnection('one')).getByRole('button', {
      name: contextStrengthLabel('Launch facts'),
    })
    expect(stem()).toHaveAttribute('aria-pressed', 'true')
    expect(stem()).toHaveAttribute('data-strength', 'strong')
    fireEvent.click(disclosure(rowByCard('up')))
    expect(rowByCard('up').querySelector('.context-item__body')).toHaveTextContent('Q3 target')

    await user.click(stem())
    const wire = () => useGraph.getState().connections.find((conn) => conn.id === 'one')!
    expect(setStrength).toHaveBeenCalledExactlyOnceWith('one', 'weak')
    expect(wire().strength).toBe('weak')
    expect(wire().meta?.contextOrder).toBe(0)
    expect(wire().reason).toBe('kept')
    expect(rootRows()).toEqual([['one', 'weak'], ['two', 'weak']])
    const slot = rowByConnection('one').closest('.context-surface__row-slot')!
    expect(slot.querySelector('.context-list__children [data-card-id="up"]')).toBeInTheDocument()
    expect(disclosure(rowByCard('up'))).toHaveAttribute('aria-expanded', 'true')
    expect(stem()).toHaveAttribute('aria-pressed', 'false')

    stem().focus()
    await user.keyboard('{Enter}')
    expect(setStrength).toHaveBeenCalledTimes(2)
    expect(wire().strength).toBe('strong')
    expect(rootRows()).toEqual([['one', 'strong'], ['two', 'weak']])
    expect(document.activeElement).toBe(stem())
    await user.keyboard(' ')
    expect(setStrength).toHaveBeenCalledTimes(3)
    expect(wire().strength).toBe('weak')
    expect(disclosure(rowByConnection('one'))).toHaveAttribute('aria-expanded', 'false')
  })

  it('drops the strength focus intent when the store refuses the write, so a later change cannot steal focus', async () => {
    const user = userEvent.setup()
    const setStrength = vi.fn()
    useGraph.setState({
      setConnectionStrength: setStrength,
      cards: [
        card('ask', 'askAi', 'Ask'),
        card('one', 'note', 'Alpha', { title: 'Launch facts' }),
        card('two', 'note', 'Bravo', { title: 'Growth lead' }),
      ],
      connections: [
        feed('one', 'one', 'ask', { meta: { contextOrder: 0 } }),
        feed('two', 'two', 'ask', { strength: 'weak', meta: { contextOrder: 1 } }),
      ],
    })
    renderInApp(<AskContextPeek askAiCardId="ask" onClose={vi.fn()} />)
    const stem = () => within(rowByConnection('one')).getByRole('button', {
      name: contextStrengthLabel('Launch facts'),
    })
    await user.click(stem())
    expect(setStrength).toHaveBeenCalledExactlyOnceWith('one', 'weak')
    expect(useGraph.getState().connections.find((conn) => conn.id === 'one')!.strength).toBe('strong')

    const other = disclosure(rowByConnection('two'))
    other.focus()
    act(() => {
      useGraph.setState((state) => ({
        connections: state.connections.map((conn) => conn.id === 'two' ? { ...conn, reason: 'changed' } : conn),
      }))
    })
    expect(document.activeElement).toBe(other)
  })

  it('reads an expanded Full Group member by member, each attachment once, with live relationships', () => {
    const chart = {
      id: 'chart',
      kind: 'image' as const,
      name: 'chart.png',
      mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AAAA',
      size: 3,
      createdAt: '2026-01-01T00:00:00.000Z',
    }
    useGraph.setState({
      cards: [
        card('ask', 'askAi', 'Review'),
        card('crew', 'group', '', { title: 'Launch crew' }),
        card('alpha', 'note', 'Alpha fact.', { title: 'Alpha', groupId: 'crew', assets: [chart] }),
        card('bravo', 'note', 'Bravo fact.', { title: 'Bravo', groupId: 'crew' }),
        card('empty', 'group', '', { title: 'Empty crew' }),
      ],
      connections: [
        feed('w-crew', 'crew', 'ask', { meta: { contextOrder: 0 } }),
        feed('w-empty', 'empty', 'ask', { meta: { contextOrder: 1 } }),
      ],
    })
    renderInApp(<AskContextPeek askAiCardId="ask" onClose={vi.fn()} />)
    fireEvent.click(disclosure(rowByConnection('w-crew')))
    const body = () => rowByConnection('w-crew').querySelector<HTMLElement>(':scope > .context-item__body')!
    expect(within(body()).getAllByText('image: chart.png')).toHaveLength(1)
    expect(body().querySelectorAll('.context-surface__asset')).toHaveLength(1)
    expect(body().querySelector('.group-contents-reading__relationships')).toBeNull()

    act(() => useGraph.setState(({ connections }) => ({
      connections: [...connections, feed('alpha-bravo', 'alpha', 'bravo')],
    })))
    expect(disclosure(rowByConnection('w-crew'))).toHaveAttribute('aria-expanded', 'true')
    expect(body().querySelector('.group-contents-reading__relationships'))
      .toHaveTextContent(/^Alpha supports Bravo as primary context\.$/)
    act(() => useGraph.getState().setConnectionStrength('alpha-bravo', 'weak'))
    expect(body().querySelector('.group-contents-reading__relationships'))
      .toHaveTextContent(/^Alpha supports Bravo as secondary context\.$/)
    expect(within(body()).getAllByText('image: chart.png')).toHaveLength(1)

    fireEvent.click(disclosure(rowByConnection('w-empty')))
    const empty = rowByConnection('w-empty').querySelector<HTMLElement>(':scope > .context-item__body')!
    expect(within(empty).getByText('No cards in this group.')).toBeVisible()
    expect(within(empty).queryByText(/drag/i)).toBeNull()
  })

  it('reads live board guidance as a synthetic row without navigation', () => {
    useGraph.setState({ cards: [card('ask', 'askAi', 'Ask')] })
    renderInApp(contextPeekFor('ask', vi.fn()))
    expect(screen.queryByText(words.peekBoardGuidance)).toBeNull()
    expect(screen.queryByRole('separator')).toBeNull()
    expect(document.querySelector('.context-list')).toBeNull()
    expect(screen.getByText(words.peekNothing)).toBeVisible()
    expect(headerCount()).toHaveTextContent(/^0$/)
    act(() => useGraph.setState(({ settings }) => ({ settings: { ...settings, systemPrompt: '  **Be precise**  ' } })))
    const guidance = screen.getByText(words.peekBoardGuidance).closest<HTMLElement>('.context-item')!
    expect(guidance.dataset.kind).toBe('guidance')
    expect(within(guidance).queryByRole('button', { name: /Go to card/ })).toBeNull()
    expect(disclosure(guidance)).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(disclosure(guidance))
    expect(screen.getByText('Be precise')).toBeVisible()
    expect(headerCount()).toHaveTextContent(/^1$/)
  })

  it('labels group sharing and budget states, expands long tasks and copies the exact projection', async () => {
    const user = userEvent.setup()
    const copy = vi.spyOn(clipboard, 'writeTextToClipboard').mockResolvedValue(true)
    useGraph.setState({ cards: [card('ask', 'askAi', 'a\nb\nc\nd\ne\nf')] })
    const compiled = gatherConnectedThoughtWithCachedSummaries(useGraph.getState().snapshot(), 'ask', {
      budgetTokens: 1000, mode: 'when-needed',
    })
    const group = {
      cardId: 'group', label: 'Notes', connectionId: 'first', connectionLabel: 'From Notes',
      text: 'Evidence', assets: [], relation: 'direct' as const, hop: 1,
    }
    compiled.isEmpty = false
    compiled.preview.context = [
      { ...group, groupMode: 'compress', budgetStatus: 'will-compact' },
      { ...group, cardId: 'other', connectionId: 'second', label: 'Sources', groupMode: 'full',
        memberLabels: ['A', 'B'], budgetStatus: 'dropped' },
    ]
    renderInApp(<ContextPeek compiled={compiled} onReorder={vi.fn()} onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.peekTitle })
    expect(headerCount()).toHaveTextContent(/^2$/)
    expect(dialog.querySelector('.context-peek__budget')).toHaveTextContent(/^1 to compact, 1 omitted to fit$/)
    const notes = rowByConnection('first')
    expect(notes.querySelector('.context-item__group-mode-static')).toHaveTextContent(words.peekStatusCompacted)
    expect(notes.querySelector('.context-item__group-mode-static')).toHaveClass('e-chip--scope')
    expect(within(notes).getByText(words.peekStatusPending)).toHaveClass('e-chip--attention')
    const sources = rowByConnection('second')
    expect(sources.querySelector('.context-item__count')).toHaveTextContent(/^2$/)
    expect(sources.querySelector('.context-item__group-mode-static')).toHaveTextContent(words.groupFull)
    expect(within(sources).getByText(words.peekStatusOmitted)).toBeVisible()
    expect(sources).toHaveAttribute('data-budget', 'dropped')
    expect(screen.queryByRole('separator')).toBeNull()
    expect(document.querySelector('.context-surface__summary')).toBeNull()
    expect(document.querySelector('.context-surface__task--clamped')).toBeTruthy()
    fireEvent.click(screen.getByText(words.peekShowMore))
    expect(document.querySelector('.context-surface__task--clamped')).toBeNull()
    expect(within(dialog).getAllByRole('button', { name: words.close })).toHaveLength(1)
    expect(dialog.querySelector('.e-modal-shell__footer')).toBeNull()

    await user.click(within(dialog).getByRole('radio', { name: words.askAiHeading }))
    const raw = within(dialog).getByRole('region', { name: words.peekRawLabel })
    expect(raw.querySelector('.context-surface__raw-text')?.textContent).toBe(compiled.text)
    expect(within(raw).queryByRole('radiogroup')).toBeNull()
    await user.click(within(raw).getByRole('button', { name: words.copy }))
    expect(await within(raw).findByText(words.copied)).toBeVisible()
    expect(copy).toHaveBeenCalledExactlyOnceWith(compiled.text)
    expect(headerCount()).toHaveTextContent(/^2$/)
  })

  it('renders minimal numbered steps, quiet non-obvious reasons, and omits Run all when nothing is reused', () => {
    useGraph.setState({
      cards: [
        card('a', 'askAi', 'First', { title: 'Draft outline' }),
        card('result', 'result', ''),
        card('b', 'askAi', 'Last', { title: 'Write launch page' }),
      ],
      connections: [feed('first', 'a', 'result'), feed('second', 'result', 'b')],
    })
    const onRun = vi.fn()
    renderInApp(<ChainPreview targetAskAiCardId="b" mode="peek" onRun={onRun} onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.whatWillRun })
    expect(dialog.querySelector('.e-badge')).toBeNull()
    expect(within(dialog).queryByRole('button', { name: words.cancel })).toBeNull()
    expect(within(dialog).queryByRole('button', { name: chainRunAllLabel(2) })).toBeNull()
    expect(within(dialog).getByRole('button', { name: chainRunPrimaryLabel(2, 0) })).toHaveClass(
      'e-button--primary',
    )
    const firstRow = dialog.querySelector<HTMLElement>('[data-card-id="a"]')!
    const targetRow = dialog.querySelector<HTMLElement>('[data-card-id="b"]')!
    expect(firstRow.querySelector('.chain-step-dot')).toHaveTextContent('1')
    expect(within(firstRow).getByText(words.chainReasonNeverRan)).toBeVisible()
    expect(targetRow.querySelector('.chain-step-dot')).toHaveTextContent('2')
    expect(targetRow.querySelector('.chain-step-why')).toBeNull()
    expect(dialog.querySelector('.e-chip')).toBeNull()
  })

  it('renders the canvas-native stack with silent fit, shared Mod rows, navigation and the Prompt view', async () => {
    const user = userEvent.setup()
    const reorderContextItems = vi.fn()
    useGraph.setState((state) => ({
      cards: [
        card('direct-one', 'note', 'Primary fact.', { title: 'Primary note' }),
        card('direct-two', 'note', 'Secondary fact.', { title: 'Secondary note' }),
        card('light-note', 'note', 'Ambient fact.', { title: 'Ambient note' }),
        card('avoid-note', 'note', 'Rejected direction.', { title: 'Rejected path' }),
        card('tone-mod', 'mod', '', {
          title: 'Tone',
          modV2: createSeedMod('switch'),
        }),
        card('ask', 'askAi', 'Find the launch angle.'),
      ],
      connections: [
        feed('direct-one-connection', 'direct-one', 'ask', { meta: { contextOrder: 0 } }),
        feed('direct-two-connection', 'direct-two', 'ask', { meta: { contextOrder: 1 } }),
        feed('light-connection', 'light-note', 'ask', {
          strength: 'weak',
          meta: { contextOrder: 2 },
        }),
        feed('avoid-connection', 'avoid-note', 'ask', {
          polarity: 'pushesAgainst',
          reason: 'tried already',
          meta: { contextOrder: 3 },
        }),
        feed('tone-connection', 'tone-mod', 'ask', {
          role: 'modifies',
          meta: { contextOrder: 4 },
        }),
      ],
      settings: { ...state.settings, compactionMode: 'when-needed' },
      activeTool: 'pan',
      reorderContextItems,
    }))

    const onClose = vi.fn()
    const view = renderInApp(contextPeekFor('ask', onClose))

    const dialog = await screen.findByRole('dialog', { name: words.peekTitle })
    expect(dialog.querySelector('.context-peek__budget')).toBeNull()
    expect(within(dialog).queryByRole('separator')).toBeNull()
    expect(within(dialog).queryByText(/Steer away|priority|trims first|Shortened|All full/i)).toBeNull()
    expect(headerCount()).toHaveTextContent(/^5$/)

    const strongSection = within(dialog).getByRole('region', { name: words.strong })
    const lightSection = within(dialog).getByRole('region', { name: words.weak })
    const mods = within(dialog).getByRole('region', { name: words.peekModifiers })
    const avoidRegion = within(dialog).getByRole('region', { name: words.peekAvoid })
    expect(strongSection.compareDocumentPosition(lightSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(mods.compareDocumentPosition(strongSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(lightSection.compareDocumentPosition(avoidRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(avoidRegion).getByRole('heading', { name: 'Avoid' })).toBeVisible()
    const avoid = avoidRegion.querySelector<HTMLElement>('[data-card-id="avoid-note"]')!
    expect(avoid.querySelector('.context-item__avoid-stem')).toBeInTheDocument()
    expect(avoid.querySelector('.context-item__grip')).toBeNull()
    const avoidStrengthBtn = within(avoid).getByRole('button', { name: contextStrengthLabel('Rejected path') })
    expect(avoidStrengthBtn).toHaveClass('context-item__strength--avoid')
    expect(avoidStrengthBtn).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(avoidStrengthBtn)
    expect(useGraph.getState().graph().connectionById('avoid-connection')?.strength).toBe('weak')
    fireEvent.click(within(avoid).getByRole('button', { name: contextStrengthLabel('Rejected path') }))
    expect(useGraph.getState().graph().connectionById('avoid-connection')?.strength).toBe('strong')

    expect(within(mods).getByRole('heading', { name: words.peekModifiers })).toHaveTextContent(/^Mods$/)
    const modRow = mods.querySelector<HTMLElement>('.context-item[data-kind="mod"]')!
    expect(modRow.querySelector('.context-item__signal [data-mod-kind-icon="switch"]')).toBeVisible()
    expect(modRow.querySelector('.context-item__signal .context-item__mod-dot')).toBeInTheDocument()
    const modTrigger = disclosure(modRow)
    expect(modTrigger).toHaveAttribute('aria-expanded', 'false')
    expect(within(modTrigger).getByText('CITE SOURCES · END WITH A SUMMARY')).toBeVisible()
    expect(mods.querySelector('.context-surface__mod-projection')).toBeNull()
    fireEvent.click(modTrigger)
    const modProjection = mods.querySelector<HTMLElement>('.context-surface__mod-projection')!
    expect(within(modProjection).getByRole('heading', { level: 3 })).toHaveTextContent('SWITCHES')
    expect(within(modProjection).getAllByRole('listitem')).toHaveLength(2)
    expect(within(modProjection).getByText('CITE SOURCES.')).toBeVisible()

    for (const cardId of ['direct-one', 'direct-two', 'light-note', 'avoid-note', 'tone-mod']) {
      expect(rowByCard(cardId).querySelectorAll(':scope > .context-item__head .context-item__go-to')).toHaveLength(1)
    }

    const light = rowByCard('light-note')
    expect(within(light).queryByRole('button', { name: words.dragToRearrange })).toBeNull()

    act(() => {
      useGraph.setState((state) => ({
        settings: { ...state.settings, compactionMode: 'eager' },
      }))
    })
    view.rerender(<OverlayProvider>{contextPeekFor('ask', onClose)}</OverlayProvider>)
    expect(within(rowByCard('light-note')).getByText(words.peekStatusPending)).toBeVisible()
    expect(dialog.querySelector('.context-peek__budget')).toHaveTextContent(/to compact to fit$/)
    expect(disclosure(mods.querySelector<HTMLElement>('.context-item[data-kind="mod"]')!))
      .toHaveAttribute('aria-expanded', 'true')

    const first = rowByCard('direct-one')
    fireEvent.click(disclosure(first))
    expect(within(first).queryByText(/HOP \d/i)).toBeNull()
    expect(within(first).queryByText(/^Connection /)).toBeNull()
    expect(within(first).getByText('Primary fact.')).toBeVisible()
    fireEvent.click(disclosure(avoid))
    expect(within(avoid).queryByText(/Reason this path died:/)).toBeNull()
    expect(within(avoid).getAllByText('tried already').length).toBeGreaterThanOrEqual(1)

    fireEvent.dragStart(grip('direct-two'), { dataTransfer: { setData: vi.fn() } })
    fireEvent.dragOver(first)
    fireEvent.drop(first)
    expect(reorderContextItems).toHaveBeenCalledExactlyOnceWith([
      'direct-two-connection',
      'direct-one-connection',
    ])

    await user.click(within(dialog).getByRole('radio', { name: words.askAiHeading }))
    expect(within(dialog).getByText(/## TASK/)).toBeVisible()
    await user.click(within(dialog).getByRole('radio', { name: words.peekOverview }))
    expect(disclosure(rowByCard('direct-one'))).toHaveAttribute('aria-expanded', 'true')

    await user.click(within(rowByCard('avoid-note')).getByRole('button', {
      name: contextGoToCardLabel('Rejected path'),
    }))
    expect(useGraph.getState().activeTool).toBe('select')
    expect(useGraph.getState().cardFocusRequest?.cardId).toBe('avoid-note')
    expect(document.querySelector('.e-overlay-backdrop')).toHaveAttribute('data-state', 'exiting')
    expect(disclosure(rowByCard('avoid-note'))).toHaveAttribute('aria-expanded', 'true')
  })

  it('renders untouched steps with a quiet check, specific source-changed sublines, and Run all N only when steps are reused', async () => {
    const okStream: CompletionStream = async (_instruction, options) => {
      options.onChunk('answer')
      return 'answer'
    }
    useGraph.setState({
      cards: [
        card('note-a', 'note', 'Fact for A.', { title: 'Source A' }),
        card('ask-a', 'askAi', 'Summarise A.', { title: 'Step A' }),
        card('result-a', 'result', ''),
        card('note-b', 'note', 'Fact for B.', { title: 'Pricing notes' }),
        card('ask-b', 'askAi', 'Expand B.', { title: 'Step B' }),
        card('result-b', 'result', ''),
        card('ask-c', 'askAi', 'Polish final.', { title: 'Step C' }),
      ],
      connections: [
        feed('c0', 'note-a', 'ask-a'),
        feed('c1', 'ask-a', 'result-a'),
        feed('c2', 'result-a', 'ask-b'),
        feed('c3', 'note-b', 'ask-b'),
        feed('c4', 'ask-b', 'result-b'),
        feed('c5', 'result-b', 'ask-c'),
      ],
    })
    await runChain('ask-c', { stream: okStream })
    useGraph.setState((state) => ({
      cards: state.cards.map((item) =>
        item.id === 'note-b'
          ? { ...item, blocks: [{ ...item.blocks[0]!, text: 'Fact for B, revised.' }] }
          : item,
      ),
    }))

    renderInApp(
      <ChainPreview
        targetAskAiCardId="ask-c"
        mode="peek"
        onRun={vi.fn()}
        onClose={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: words.whatWillRun })
    expect(within(dialog).getByRole('button', { name: chainRunAllLabel(3) })).toHaveClass(
      'e-button--ghost',
    )
    expect(within(dialog).getByRole('button', { name: chainRunPrimaryLabel(2, 1) })).toHaveClass(
      'e-button--primary',
    )
    const keptRow = dialog.querySelector<HTMLElement>('[data-card-id="ask-a"]')!
    const changedRow = dialog.querySelector<HTMLElement>('[data-card-id="ask-b"]')!
    const targetRow = dialog.querySelector<HTMLElement>('[data-card-id="ask-c"]')!

    expect(keptRow).toHaveClass('chain-step-row--kept')
    expect(keptRow.querySelector('.chain-step-dot--kept svg')).toBeInTheDocument()
    expect(keptRow.querySelector('.chain-step-why')).toBeNull()

    expect(changedRow.querySelector('.chain-step-dot')).toHaveTextContent('1')
    expect(within(changedRow).getByText(chainSourceChangedLabel('Pricing notes'))).toBeVisible()

    expect(targetRow.querySelector('.chain-step-dot')).toHaveTextContent('2')
    expect(targetRow.querySelector('.chain-step-why')).toBeNull()
  })

  it('anchors as a non-veiled board-linked popover with live card highlights, bidirectional hover, and click-to-focus', () => {
    const focusSpy = vi.spyOn(useGraph.getState(), 'requestCardFocus').mockImplementation(() => {})
    useGraph.setState({
      cards: [
        card('ask-a', 'askAi', 'First', { title: 'Step A' }),
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Second', { title: 'Step B' }),
      ],
      connections: [feed('c1', 'ask-a', 'result-a'), feed('c2', 'result-a', 'ask-b')],
      outputs: [{
        id: 'out-a',
        resultCardId: 'result-a',
        chosenVersionId: 'ver-a',
        versions: [{ id: 'ver-a', number: 1, text: 'done', createdAt: '2026-07-14T00:00:00.000Z', fromRunId: 'run-a' }],
      }],
      runs: [{
        id: 'run-a',
        startedAt: '2026-07-14T00:00:00.000Z',
        askAiCardId: 'ask-a',
        model: 'default/model',
        usedCardIds: [],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
        compiledInstruction: '',
        producedVersionId: 'ver-a',
        status: 'done',
      }],
    })

    const anchor = document.createElement('div')
    document.body.append(anchor)
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      x: 120, y: 120, left: 120, top: 120, right: 380, bottom: 320, width: 260, height: 200,
      toJSON: () => ({}),
    } as DOMRect)
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1200 })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 800 })

    function HighlightProbe() {
      const a = useChainPreviewCardHighlight('ask-a')
      const b = useChainPreviewCardHighlight('ask-b')
      const mutedResult = useChainPreviewConnectionMuted('result-a')
      return (
        <div
          data-testid="highlight-probe"
          data-a={a ? `${a.kind}:${a.hovered}` : 'none'}
          data-b={b && b.kind === 'run' ? `${b.kind}:${b.stepNumber}:${b.hovered}` : 'none'}
          data-muted-result={String(mutedResult)}
        />
      )
    }

    const onClose = vi.fn()
    renderInApp(
      <>
        <HighlightProbe />
        <ChainPreview
          targetAskAiCardId="ask-b"
          mode="peek"
          anchorRef={{ current: anchor }}
          onRun={vi.fn()}
          onClose={onClose}
        />
      </>,
    )

    const popover = screen.getByRole('dialog', { name: words.whatWillRun })
    expect(popover).toHaveClass('chain-popover')
    expect(popover).toHaveAttribute('aria-modal', 'false')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-a', 'kept:false')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-b', 'run:1:false')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-muted-result', 'true')

    expect(popover).toHaveFocus()

    const rowA = popover.querySelector<HTMLElement>('[data-card-id="ask-a"]')!
    fireEvent.pointerEnter(rowA)
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-a', 'kept:true')
    fireEvent.pointerLeave(rowA)
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-a', 'kept:false')

    act(() => setChainPreviewHoveredCard('ask-b'))
    expect(popover.querySelector('[data-card-id="ask-b"]')).toHaveClass('chain-step-row--hovered')

    fireEvent.click(rowA)
    expect(focusSpy).toHaveBeenCalledWith('ask-a')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-a', 'none')
  })

  it('shows inline unboxed Web research depth and cost controls and blocks Run all bypass for untouched research steps', () => {
    useGraph.setState({
      linkupKeyPresent: true,
      cards: [
        card('ask-a', 'askAi', 'Research market', {
          title: 'Market research',
          agentic: true,
          meta: { reachMode: 'research' },
        }),
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Summarise', { title: 'Summary' }),
      ],
      connections: [feed('c1', 'ask-a', 'result-a'), feed('c2', 'result-a', 'ask-b')],
      outputs: [{
        id: 'out-a',
        resultCardId: 'result-a',
        chosenVersionId: 'ver-a',
        versions: [{ id: 'ver-a', number: 1, text: 'findings', createdAt: '2026-07-14T00:00:00.000Z', fromRunId: 'run-a' }],
      }],
      runs: [{
        id: 'run-a',
        startedAt: '2026-07-14T00:00:00.000Z',
        askAiCardId: 'ask-a',
        model: 'default/model',
        usedCardIds: [],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
        compiledInstruction: '',
        producedVersionId: 'ver-a',
        status: 'done',
      }],
    })

    const onRun = vi.fn()
    renderInApp(<ChainPreview targetAskAiCardId="ask-b" mode="peek" onRun={onRun} onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.whatWillRun })

    expect(within(dialog).queryByText(words.chainWebResearchTitle)).toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: chainRunAllLabel(2) }))
    expect(onRun).not.toHaveBeenCalled()
    expect(within(dialog).getByText(words.chainWebResearchTitle)).toBeVisible()
    expect(within(dialog).getByText(words.chainWebResearchNote)).toBeVisible()
    expect(within(dialog).getByText(words.researchDepthSHint)).toBeVisible()

    const radios = within(dialog).getAllByRole('radio')
    fireEvent.pointerDown(radios[2], { button: 0 })
    expect(useGraph.getState().cards.find((c) => c.id === 'ask-a')?.meta?.researchDepth).toBe('L')
    expect(within(dialog).getByText(words.researchDepthLHint)).toBeVisible()
  })

  it('hands Escape and logical exit to ModalShell before notifying the Context Peek owner', async () => {
    vi.useFakeTimers()
    const onClose = vi.fn()
    useGraph.setState({
      cards: [card('ask', 'askAi', 'Ask something.')],
      connections: [],
    })

    renderInApp(contextPeekFor('ask', onClose))
    screen.getByRole('dialog', { name: words.peekTitle })

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(document.querySelector('.e-overlay-backdrop')).toHaveAttribute('data-state', 'exiting')
    expect(onClose).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(500))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('shows Research cost for never-ran upstream steps, reusing-last-result for stale ones, and confirms Re-run everything', async () => {
    vi.useFakeTimers()
    const onRun = vi.fn()
    useGraph.setState({
      cards: [
        card('note-a', 'note', 'Fact for A.'),
        {
          ...card('ask-a', 'askAi', 'Research A.'),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'M' },
        },
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Expand on A.'),
      ],
      connections: [
        feed('c0', 'note-a', 'ask-a'),
        feed('c1', 'ask-a', 'result-a'),
        feed('c2', 'result-a', 'ask-b'),
      ],
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        linkupKey: 'lk-test',
      },
      linkupKeyPresent: true,
    })

    const first = renderInApp(
      <ChainPreview
        targetAskAiCardId="ask-b"
        mode="gate"
        onRun={onRun}
        onClose={vi.fn()}
      />,
    )
    const firstDialog = screen.getByRole('dialog', { name: words.whatWillRun })
    expect(within(firstDialog).getByText(words.chainWebResearchTitle)).toBeVisible()
    expect(within(firstDialog).getByText(words.researchDepthMHint)).toBeVisible()
    first.unmount()

    vi.useRealTimers()
    const okStream: CompletionStream = async (_instruction, opts) => {
      opts.onChunk('answer')
      return 'answer'
    }
    await runChain('ask-b', { stream: okStream })
    useGraph.setState((state) => ({
      cards: state.cards.map((item) =>
        item.id === 'note-a'
          ? { ...item, blocks: [{ ...item.blocks[0]!, text: 'Fact for A, revised.' }] }
          : item,
      ),
    }))

    vi.useFakeTimers()
    renderInApp(
      <ChainPreview
        targetAskAiCardId="ask-b"
        mode="gate"
        onRun={onRun}
        onClose={vi.fn()}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: words.whatWillRun })
    expect(within(dialog).getAllByText('Research · reusing last result').length).toBeGreaterThan(0)
    expect(within(dialog).getByRole('button', { name: chainRunPrimaryLabel(1, 1) })).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: chainRunAllLabel(2) }))
    expect(onRun).not.toHaveBeenCalled()
    expect(within(dialog).getByText(words.chainWebResearchTitle)).toBeVisible()
    expect(within(dialog).getByText(words.researchDepthMHint)).toBeVisible()
    expect(within(dialog).getByText(words.chainWebResearchNote)).toBeVisible()
    expect(within(dialog).getByRole('button', { name: words.backToPreviousView })).toHaveClass(
      'e-button--ghost',
    )

    const confirmBtn = within(dialog).getByRole('button', { name: chainConfirmAllLabel(2) })
    expect(confirmBtn).toHaveClass('e-button--primary')
    fireEvent.click(confirmBtn)
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(onRun).toHaveBeenCalledWith(true, {
      mode: 'everything',
      orderedPaidSteps: [{ cardId: 'ask-a', depth: 'M', provider: 'openrouter' }],
      ideaId: null,
      linkupKey: 'lk-test',
      steps: {
        'ask-a': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'M' },
        'ask-b': { provider: 'openrouter', reach: 'off' },
      },
    })
  })

  it('approves OpenRouter Research under a CLI default and guards every scheduled provider', async () => {
    vi.useFakeTimers()
    const onRun = vi.fn()
    useGraph.setState({
      cards: [
        card('ask-a', 'askAi', 'Research A.', {
          model: 'remote/model', agentic: true,
          meta: { aiProvider: 'openrouter', reachMode: 'research', researchDepth: 'S' },
        }),
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Summarize B.', { meta: { aiProvider: 'codex' } }),
      ],
      connections: [feed('c1', 'ask-a', 'result-a'), feed('c2', 'result-a', 'ask-b')],
      settings: { ...useGraph.getState().settings, provider: 'codex', model: 'default', models: ['default'], linkupKey: 'lk-test' },
      linkupKeyPresent: true,
    })
    const view = renderInApp(<ChainPreview targetAskAiCardId="ask-b" mode="gate" onRun={onRun} onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.whatWillRun })
    fireEvent.click(within(dialog).getByRole('button', { name: chainRunPrimaryLabel(2, 0) }))
    act(() => vi.advanceTimersByTime(500))
    view.unmount()
    vi.useRealTimers()
    const approvedPaidPlan = onRun.mock.calls[0]![1]
    expect(approvedPaidPlan.orderedPaidSteps).toEqual([{ cardId: 'ask-a', depth: 'S', provider: 'openrouter' }])
    const calls: string[] = []
    const stream: CompletionStream = async (_instruction, options) => {
      calls.push(options.provider!)
      options.onChunk('answer')
      return 'answer'
    }
    useGraph.getState().setCardProvider('ask-b', 'claude-code')
    await expect(runChain('ask-b', { stream, approvedPaidPlan })).resolves.toMatchObject({ ok: false, reason: 'plan-changed' })
    expect(calls).toEqual([])
    useGraph.getState().setCardProvider('ask-b', 'codex')
    await expect(runChain('ask-b', { stream, approvedPaidPlan })).resolves.toMatchObject({ ok: true, status: 'done' })
    expect(calls).toEqual(['openrouter', 'codex'])
  })

  it('binds the approved paid plan at click time even if depth mutates during modal exit', () => {
    vi.useFakeTimers()
    useGraph.setState({
      cards: [
        card('note-a', 'note', 'Fact A.'),
        {
          ...card('ask-a', 'askAi', 'Research A.'),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        },
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Summarize.'),
      ],
      connections: [
        feed('c0', 'note-a', 'ask-a'),
        feed('c1', 'ask-a', 'result-a'),
        feed('c2', 'result-a', 'ask-b'),
      ],
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        linkupKey: 'lk-test',
      },
      linkupKeyPresent: true,
    })

    const onRun = vi.fn()
    renderInApp(
      <ChainPreview
        targetAskAiCardId="ask-b"
        mode="gate"
        onRun={onRun}
        onClose={vi.fn()}
      />,
    )
    const dialog = screen.getByRole('dialog', { name: words.whatWillRun })
    fireEvent.click(within(dialog).getByRole('button', { name: chainRunPrimaryLabel(2, 0) }))

    act(() => {
      useGraph.setState((state) => ({
        cards: state.cards.map((item) =>
          item.id === 'ask-a'
            ? { ...item, meta: { reachMode: 'research', researchDepth: 'XL' } }
            : item,
        ),
      }))
      vi.advanceTimersByTime(500)
    })

    expect(onRun).toHaveBeenCalledWith(false, {
      mode: 'normal',
      orderedPaidSteps: [{ cardId: 'ask-a', depth: 'S', provider: 'openrouter' }],
      ideaId: null,
      linkupKey: 'lk-test',
      steps: {
        'ask-a': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'S' },
        'ask-b': { provider: 'openrouter', reach: 'off' },
      },
    })
  })

  it('aborts with plan-changed and zero POSTs if the Board switches during ChainPreview modal exit', async () => {
    vi.useFakeTimers()
    useGraph.setState({
      currentIdeaId: 'idea-a',
      cards: [
        card('note-a', 'note', 'Fact A.'),
        {
          ...card('ask-a', 'askAi', 'Research A.'),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        },
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Summarize B.'),
      ],
      connections: [
        feed('c0', 'note-a', 'ask-a'),
        feed('c1', 'ask-a', 'result-a'),
        feed('c2', 'result-a', 'ask-b'),
      ],
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        linkupKey: 'lk-test',
      },
      linkupKeyPresent: true,
    })

    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    let capturedPlan: Parameters<typeof runChain>[1] | undefined
    const onRun = vi.fn((everything: boolean, approvedPaidPlan) => {
      capturedPlan = { everything, rerunTarget: !everything, approvedPaidPlan }
    })
    try {
      renderInApp(
        <ChainPreview
          targetAskAiCardId="ask-b"
          mode="gate"
          onRun={onRun}
          onClose={vi.fn()}
        />,
      )
      const dialog = screen.getByRole('dialog', { name: words.whatWillRun })
      fireEvent.click(within(dialog).getByRole('button', { name: chainRunPrimaryLabel(2, 0) }))

      act(() => {
        useGraph.setState({ currentIdeaId: 'idea-b' })
        vi.advanceTimersByTime(500)
      })

      expect(onRun).toHaveBeenCalledTimes(1)
      expect(capturedPlan?.approvedPaidPlan).toEqual({
        mode: 'normal',
        orderedPaidSteps: [{ cardId: 'ask-a', depth: 'S', provider: 'openrouter' }],
        ideaId: 'idea-a',
        linkupKey: 'lk-test',
        steps: {
          'ask-a': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'S' },
          'ask-b': { provider: 'openrouter', reach: 'off' },
        },
      })

      let streamCalls = 0
      const outcome = await runChain('ask-b', {
        ...capturedPlan,
        stream: async (_instruction, opts) => {
          streamCalls += 1
          opts.onChunk('should not run')
          return 'should not run'
        },
      })
      expect(outcome).toMatchObject({
        ok: false,
        reason: 'plan-changed',
        message: 'chainPlanChanged',
      })
      expect(streamCalls).toBe(0)
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('displays cost for a fresh paid-Research target in peek mode when Run will re-run it', async () => {
    useGraph.setState({
      cards: [
        card('note-a', 'note', 'Fact A.'),
        card('ask-a', 'askAi', 'Normal A.'),
        card('result-a', 'result', ''),
        {
          ...card('ask-b', 'askAi', 'Paid Research B.'),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        },
        card('result-b', 'result', ''),
        {
          ...card('ask-c', 'askAi', 'Paid Research Target C.'),
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'L' },
        },
      ],
      connections: [
        feed('c0', 'note-a', 'ask-a'),
        feed('c1', 'ask-a', 'result-a'),
        feed('c2', 'result-a', 'ask-b'),
        feed('c3', 'ask-b', 'result-b'),
        feed('c4', 'result-b', 'ask-c'),
      ],
      settings: {
        ...useGraph.getState().settings,
        provider: 'openrouter',
        linkupKey: 'lk-test',
      },
      linkupKeyPresent: true,
    })

    const okStream: CompletionStream = async (_instruction, opts) => {
      opts.onChunk('answer')
      return 'answer'
    }
    await runChain('ask-c', { stream: okStream })
    useGraph.setState((state) => ({
      cards: state.cards.map((item) =>
        item.id === 'note-a'
          ? { ...item, blocks: [{ ...item.blocks[0]!, text: 'Fact A revised.' }] }
          : item,
      ),
    }))

    renderInApp(
      <ChainPreview
        targetAskAiCardId="ask-c"
        mode="peek"
        onRun={vi.fn()}
        onClose={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: words.whatWillRun })
    expect(within(dialog).getAllByText('Research · reusing last result').length).toBeGreaterThan(0)
    expect(within(dialog).getByText(words.chainWebResearchTitle)).toBeVisible()
    expect(within(dialog).getByText(words.researchDepthLHint)).toBeVisible()
  })

  it('resets paid Research confirmation when a step depth changes or the Research step set changes', () => {
    useGraph.setState({
      linkupKeyPresent: true,
      cards: [
        card('ask-a', 'askAi', 'Research S', {
          title: 'Market research',
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        }),
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Summarise', { title: 'Summary' }),
      ],
      connections: [feed('c1', 'ask-a', 'result-a'), feed('c2', 'result-a', 'ask-b')],
      outputs: [{
        id: 'out-a',
        resultCardId: 'result-a',
        chosenVersionId: 'ver-a',
        versions: [{ id: 'ver-a', number: 1, text: 'findings', createdAt: '2026-07-14T00:00:00.000Z', fromRunId: 'run-a' }],
      }],
      runs: [{
        id: 'run-a',
        startedAt: '2026-07-14T00:00:00.000Z',
        askAiCardId: 'ask-a',
        model: 'default/model',
        usedCardIds: [],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
        compiledInstruction: '',
        producedVersionId: 'ver-a',
        status: 'done',
      }],
    })

    const onRun = vi.fn()
    renderInApp(<ChainPreview targetAskAiCardId="ask-b" mode="peek" onRun={onRun} onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.whatWillRun })

    fireEvent.click(within(dialog).getByRole('button', { name: chainRunAllLabel(2) }))
    expect(onRun).not.toHaveBeenCalled()
    expect(within(dialog).getByRole('button', { name: chainConfirmAllLabel(2) })).toBeVisible()
    expect(within(dialog).getByText(words.researchDepthSHint)).toBeVisible()

    act(() => {
      useGraph.getState().setCardResearchDepth('ask-a', 'XL')
    })
    expect(within(dialog).queryByRole('button', { name: chainConfirmAllLabel(2) })).toBeNull()
    expect(within(dialog).getByRole('button', { name: chainRunAllLabel(2) })).toBeVisible()

    fireEvent.click(within(dialog).getByRole('button', { name: chainRunAllLabel(2) }))
    expect(onRun).not.toHaveBeenCalled()
    expect(within(dialog).getByText(words.researchDepthXLHint)).toBeVisible()
    expect(within(dialog).getByRole('button', { name: chainConfirmAllLabel(2) })).toBeVisible()

    act(() => {
      useGraph.setState((state) => ({
        cards: [
          card('ask-x', 'askAi', 'Replacement XL', {
            title: 'Competitor research',
            agentic: true,
            meta: { reachMode: 'research', researchDepth: 'L' },
          }),
          card('result-x', 'result', ''),
          state.cards.find((c) => c.id === 'ask-b')!,
        ],
        connections: [feed('cx1', 'ask-x', 'result-x'), feed('cx2', 'result-x', 'ask-b')],
        outputs: [{
          id: 'out-x',
          resultCardId: 'result-x',
          chosenVersionId: 'ver-x',
          versions: [{ id: 'ver-x', number: 1, text: 'findings', createdAt: '2026-07-14T00:00:00.000Z', fromRunId: 'run-x' }],
        }],
        runs: [{
          id: 'run-x',
          startedAt: '2026-07-14T00:00:00.000Z',
          askAiCardId: 'ask-x',
          model: 'default/model',
          usedCardIds: [],
          usedConnectionIds: [],
          modIds: [],
          appliedMods: [],
          compiledInstruction: '',
          producedVersionId: 'ver-x',
          status: 'done',
        }],
      }))
    })
    expect(within(dialog).queryByRole('button', { name: chainConfirmAllLabel(2) })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: chainRunAllLabel(2) }))
    expect(onRun).not.toHaveBeenCalled()
    expect(within(dialog).getByText(words.researchDepthLHint)).toBeVisible()
  })

  it('requires explicit re-confirmation in normal Run mode if a running paid Research card mutates depth while open', () => {
    vi.useFakeTimers()
    useGraph.setState({
      linkupKeyPresent: true,
      cards: [
        card('ask-a', 'askAi', 'Research S', {
          title: 'Market research',
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        }),
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Summarise', { title: 'Summary' }),
      ],
      connections: [feed('c1', 'ask-a', 'result-a'), feed('c2', 'result-a', 'ask-b')],
    })

    const onRun = vi.fn()
    renderInApp(<ChainPreview targetAskAiCardId="ask-b" mode="gate" onRun={onRun} onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.whatWillRun })
    expect(within(dialog).getByText(words.researchDepthSHint)).toBeVisible()

    act(() => {
      useGraph.getState().setCardResearchDepth('ask-a', 'XL')
    })
    expect(within(dialog).getByText(words.researchDepthXLHint)).toBeVisible()

    fireEvent.click(within(dialog).getByRole('button', { name: chainRunPrimaryLabel(2, 0) }))
    expect(onRun).not.toHaveBeenCalled()
    const confirmBtn = within(dialog).getByRole('button', { name: chainConfirmRunLabel(2, 0) })
    expect(confirmBtn).toBeVisible()

    fireEvent.click(confirmBtn)
    act(() => vi.advanceTimersByTime(500))
    expect(onRun).toHaveBeenCalledWith(false, {
      mode: 'normal',
      orderedPaidSteps: [{ cardId: 'ask-a', depth: 'XL', provider: 'openrouter' }],
      ideaId: null,
      linkupKey: '',
      steps: {
        'ask-a': { provider: 'openrouter', reach: 'linkup-research', researchDepth: 'XL' },
        'ask-b': { provider: 'openrouter', reach: 'off' },
      },
    })
  })

  it('pins the unboxed Web research disclosure outside the scrolling step list in both popover and modal', () => {
    const cards: Card[] = []
    const connections: Connection[] = []
    for (let i = 1; i <= 10; i += 1) {
      cards.push(
        card(`ask-${i}`, 'askAi', `Step ${i}`, {
          title: `Step ${i}`,
          ...(i === 1 ? { agentic: true, meta: { reachMode: 'research', researchDepth: 'M' } } : {}),
        }),
      )
      if (i < 10) {
        cards.push(card(`res-${i}`, 'result', ''))
        connections.push(feed(`c-${i}-a`, `ask-${i}`, `res-${i}`))
        connections.push(feed(`c-${i}-b`, `res-${i}`, `ask-${i + 1}`))
      }
    }
    useGraph.setState({ linkupKeyPresent: true, cards, connections })

    const anchor = document.createElement('div')
    document.body.append(anchor)
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      x: 120, y: 120, left: 120, top: 120, right: 380, bottom: 320, width: 260, height: 200,
      toJSON: () => ({}),
    } as DOMRect)
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1200 })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 800 })

    const popView = renderInApp(
      <ChainPreview
        targetAskAiCardId="ask-10"
        mode="peek"
        anchorRef={{ current: anchor }}
        onRun={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    const popover = screen.getByRole('dialog', { name: words.whatWillRun })
    const scrollBody = popover.querySelector('.chain-popover__body')!
    const research = popover.querySelector<HTMLElement>('.chain-research')!
    const foot = popover.querySelector('.chain-popover__foot')!
    expect(scrollBody.contains(research)).toBe(false)
    expect(research.nextElementSibling).toBe(foot)
    expect(popover.querySelector('.e-callout')).toBeNull()
    expect(within(research).getByText(words.chainWebResearchNote)).toBeVisible()
    popView.unmount()

    renderInApp(
      <ChainPreview
        targetAskAiCardId="ask-10"
        mode="gate"
        onRun={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    const modal = screen.getByRole('dialog', { name: words.whatWillRun })
    const modalScrollBody = modal.querySelector('.chain-preview-modal__body')!
    const modalResearch = modal.querySelector<HTMLElement>('.chain-research')!
    expect(modalScrollBody.contains(modalResearch)).toBe(false)
    expect(modal.querySelector('.e-callout')).toBeNull()
    expect(within(modalResearch).getByText(words.chainWebResearchNote)).toBeVisible()
  })

  it('updates step list numbering and live board highlights to the full schedule when Run all is armed, and reverts on Back', async () => {
    useGraph.setState((state) => ({
      settings: {
        ...state.settings,
        provider: 'openrouter',
        linkupKey: 'lk-test',
      },
      linkupKeyPresent: true,
      cards: [
        card('note-a', 'note', 'Original note.'),
        card('ask-a', 'askAi', 'Research market', {
          title: 'Market research',
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        }),
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Summarise', { title: 'Summary' }),
      ],
      connections: [
        feed('c0', 'note-a', 'ask-a'),
        feed('c1', 'ask-a', 'result-a'),
        feed('c2', 'result-a', 'ask-b'),
      ],
    }))
    const okStream: CompletionStream = async (_instruction, opts) => {
      opts.onChunk('answer')
      return 'answer'
    }
    await runChain('ask-b', { stream: okStream })
    useGraph.setState((state) => ({
      cards: state.cards.map((item) =>
        item.id === 'note-a'
          ? { ...item, blocks: [{ ...item.blocks[0]!, text: 'Revised note.' }] }
          : item,
      ),
    }))

    const anchor = document.createElement('div')
    document.body.append(anchor)
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      x: 120, y: 120, left: 120, top: 120, right: 380, bottom: 320, width: 260, height: 200,
      toJSON: () => ({}),
    } as DOMRect)
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1200 })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 800 })

    function HighlightProbe() {
      const a = useChainPreviewCardHighlight('ask-a')
      const b = useChainPreviewCardHighlight('ask-b')
      const mutedResult = useChainPreviewConnectionMuted('result-a')
      return (
        <div
          data-testid="highlight-probe"
          data-a={a ? (a.kind === 'run' ? `run:${a.stepNumber}` : 'kept') : 'none'}
          data-b={b ? (b.kind === 'run' ? `run:${b.stepNumber}` : 'kept') : 'none'}
          data-muted-result={String(mutedResult)}
        />
      )
    }

    const onRun = vi.fn()
    renderInApp(
      <>
        <HighlightProbe />
        <ChainPreview
          targetAskAiCardId="ask-b"
          mode="peek"
          anchorRef={{ current: anchor }}
          onRun={onRun}
          onClose={vi.fn()}
        />
      </>,
    )

    const popover = screen.getByRole('dialog', { name: words.whatWillRun })
    const rowA = popover.querySelector<HTMLElement>('[data-card-id="ask-a"]')!
    const rowB = popover.querySelector<HTMLElement>('[data-card-id="ask-b"]')!

    expect(rowA).toHaveClass('chain-step-row--kept')
    expect(within(rowA).getByText(`${words.chainResearchLabel} · ${words.chainResearchReused}`)).toBeVisible()
    expect(rowB.querySelector('.chain-step-dot')).toHaveTextContent('1')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-a', 'kept')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-b', 'run:1')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-muted-result', 'true')

    fireEvent.click(within(popover).getByRole('button', { name: chainRunAllLabel(2) }))
    expect(onRun).not.toHaveBeenCalled()
    expect(rowA).toHaveClass('chain-step-row--run')
    expect(rowA).not.toHaveClass('chain-step-row--kept')
    expect(rowA.querySelector('.chain-step-dot')).toHaveTextContent('1')
    expect(rowA.querySelector('.chain-step-why')).toBeNull()
    expect(rowB.querySelector('.chain-step-dot')).toHaveTextContent('2')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-a', 'run:1')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-b', 'run:2')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-muted-result', 'false')

    fireEvent.click(within(popover).getByRole('button', { name: words.backToPreviousView }))
    expect(onRun).not.toHaveBeenCalled()
    expect(rowA).toHaveClass('chain-step-row--kept')
    expect(rowB.querySelector('.chain-step-dot')).toHaveTextContent('1')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-a', 'kept')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-b', 'run:1')
    expect(screen.getByTestId('highlight-probe')).toHaveAttribute('data-muted-result', 'true')
  })

  it('yields Escape to a topmost OverlayProvider modal like Context Peek without dismissing ChainPreview', () => {
    vi.useFakeTimers()
    useGraph.setState({
      cards: [
        card('ask-a', 'askAi', 'First', { title: 'Step A' }),
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Second', { title: 'Step B' }),
      ],
      connections: [feed('c1', 'ask-a', 'result-a'), feed('c2', 'result-a', 'ask-b')],
    })

    const anchor = document.createElement('div')
    document.body.append(anchor)
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      x: 120, y: 120, left: 120, top: 120, right: 380, bottom: 320, width: 260, height: 200,
      toJSON: () => ({}),
    } as DOMRect)
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1200 })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 800 })

    const onChainClose = vi.fn()
    const onPeekClose = vi.fn()
    const view = renderInApp(
      <>
        <ChainPreview
          targetAskAiCardId="ask-b"
          mode="peek"
          anchorRef={{ current: anchor }}
          onRun={vi.fn()}
          onClose={onChainClose}
        />
        {contextPeekFor('ask-b', onPeekClose)}
      </>,
    )

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onChainClose).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(500))
    expect(onPeekClose).toHaveBeenCalledOnce()

    view.rerender(
      <OverlayProvider>
        <ChainPreview
          targetAskAiCardId="ask-b"
          mode="peek"
          anchorRef={{ current: anchor }}
          onRun={vi.fn()}
          onClose={onChainClose}
        />
      </OverlayProvider>,
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onChainClose).toHaveBeenCalledOnce()
  })

  it('exposes screen-reader step order and kept status on rows even when no visible subline is present', () => {
    useGraph.setState({
      cards: [
        card('ask-a', 'askAi', 'First', { title: 'Step A' }),
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Second', { title: 'Step B' }),
      ],
      connections: [feed('c1', 'ask-a', 'result-a'), feed('c2', 'result-a', 'ask-b')],
      outputs: [{
        id: 'out-a',
        resultCardId: 'result-a',
        chosenVersionId: 'ver-a',
        versions: [{ id: 'ver-a', number: 1, text: 'done', createdAt: '2026-07-14T00:00:00.000Z', fromRunId: 'run-a' }],
      }],
      runs: [{
        id: 'run-a',
        startedAt: '2026-07-14T00:00:00.000Z',
        askAiCardId: 'ask-a',
        model: 'default/model',
        usedCardIds: [],
        usedConnectionIds: [],
        modIds: [],
        appliedMods: [],
        compiledInstruction: '',
        producedVersionId: 'ver-a',
        status: 'done',
      }],
    })

    renderInApp(<ChainPreview targetAskAiCardId="ask-b" mode="peek" onRun={vi.fn()} onClose={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: words.whatWillRun })
    const keptRow = within(dialog).getByRole('button', {
      name: new RegExp(`Step A.*${words.chainStepKeptStatus}`),
    })
    const runRow = within(dialog).getByRole('button', {
      name: new RegExp(`Step B.*${chainStepWillRunStatus(1, 1)}`),
    })
    expect(keptRow.querySelector('.chain-step-why')).toBeNull()
    expect(runRow.querySelector('.chain-step-why')).toBeNull()
  })

  it('bounds 6+ paid Web research pickers in a scrollable sub-list while keeping aggregate cost summary and warning unclipped', () => {
    const cards: Card[] = []
    const connections: Connection[] = []
    for (let i = 1; i <= 6; i += 1) {
      cards.push(
        card(`ask-${i}`, 'askAi', `Research step ${i}`, {
          title: `Research ${i}`,
          agentic: true,
          meta: { reachMode: 'research', researchDepth: 'S' },
        }),
      )
      if (i < 6) {
        cards.push(card(`res-${i}`, 'result', ''))
        connections.push(feed(`c-${i}-a`, `ask-${i}`, `res-${i}`))
        connections.push(feed(`c-${i}-b`, `res-${i}`, `ask-${i + 1}`))
      }
    }
    useGraph.setState({ linkupKeyPresent: true, cards, connections })

    renderInApp(
      <ChainPreview targetAskAiCardId="ask-6" mode="gate" onRun={vi.fn()} onClose={vi.fn()} />,
    )

    const modal = screen.getByRole('dialog', { name: words.whatWillRun })
    const modalScrollBody = modal.querySelector('.chain-preview-modal__body')!
    const research = modal.querySelector<HTMLElement>('.chain-research')!
    const researchList = research.querySelector<HTMLElement>('.chain-research__list')!
    const summary = research.querySelector<HTMLElement>('.chain-research__summary')!
    const note = within(research).getByText(words.chainWebResearchNote)

    expect(modalScrollBody.contains(research)).toBe(false)
    expect(modal.querySelector('.e-callout')).toBeNull()
    expect(researchList.querySelectorAll('.chain-research__card')).toHaveLength(6)
    expect(summary).toHaveTextContent(chainResearchSummaryLabel(6, '$1.50'))
    expect(researchList.contains(summary)).toBe(false)
    expect(researchList.contains(note)).toBe(false)
    expect(summary).toBeVisible()
    expect(note).toBeVisible()

    const firstStepRadios = within(
      researchList.querySelectorAll<HTMLElement>('.chain-research__card')[0]!,
    ).getAllByRole('radio')
    fireEvent.pointerDown(firstStepRadios[2]!, { button: 0 })
    expect(summary).toHaveTextContent(chainResearchSummaryLabel(6, '$2.75'))
  })

  it('defers ChainPreview popover-to-modal fallback while Context Peek sits above it on resize <720px', () => {
    vi.useFakeTimers()
    useGraph.setState({
      cards: [
        card('ask-a', 'askAi', 'First', { title: 'Step A' }),
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Second', { title: 'Step B' }),
      ],
      connections: [feed('c1', 'ask-a', 'result-a'), feed('c2', 'result-a', 'ask-b')],
    })

    const anchor = document.createElement('div')
    document.body.append(anchor)
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      x: 120, y: 120, left: 120, top: 120, right: 380, bottom: 320, width: 260, height: 200,
      toJSON: () => ({}),
    } as DOMRect)
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1200 })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 800 })

    const onChainClose = vi.fn()
    const onPeekClose = vi.fn()
    const view = renderInApp(
      <>
        <ChainPreview
          targetAskAiCardId="ask-b"
          mode="peek"
          anchorRef={{ current: anchor }}
          onRun={vi.fn()}
          onClose={onChainClose}
        />
        {contextPeekFor('ask-b', onPeekClose)}
      </>,
    )

    expect(document.querySelector('.chain-popover')).not.toBeNull()
    expect(document.querySelector('.chain-preview-modal')).toBeNull()

    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 600 })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 700 })
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })

    expect(document.querySelector('.chain-popover')).not.toBeNull()
    expect(document.querySelector('.chain-preview-modal')).toBeNull()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onChainClose).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(500))
    expect(onPeekClose).toHaveBeenCalledOnce()

    view.rerender(
      <OverlayProvider>
        <ChainPreview
          targetAskAiCardId="ask-b"
          mode="peek"
          anchorRef={{ current: anchor }}
          onRun={vi.fn()}
          onClose={onChainClose}
        />
      </OverlayProvider>,
    )
    expect(document.querySelector('.chain-popover')).toBeNull()
    expect(document.querySelector('.chain-preview-modal')).not.toBeNull()

    fireEvent.keyDown(document, { key: 'Escape' })
    act(() => vi.advanceTimersByTime(500))
    expect(onChainClose).toHaveBeenCalledOnce()
  })

  it('produces distinct structured JSON signatures for mode, provider, depth, addition, and removal', () => {
    const cardA = card('ask-a', 'askAi', 'A', {
      agentic: true,
      meta: { reachMode: 'research', researchDepth: 'S' },
    })
    const cardB = card('ask-b', 'askAi', 'B', {
      agentic: true,
      meta: { reachMode: 'research', researchDepth: 'M' },
    })

    const base = paidResearchPlanSignature('normal', [cardA], 'openrouter')
    expect(JSON.parse(base)).toEqual({
      mode: 'normal',
      steps: [{ cardId: 'ask-a', depth: 'S', provider: 'openrouter' }],
    })
    expect(paidResearchPlanSignature('everything', [cardA], 'openrouter')).not.toBe(base)
    expect(paidResearchPlanSignature('normal', [cardA], 'codex')).not.toBe(base)
    expect(paidResearchPlanSignature('normal', [cardA], 'openrouter', { cardId: 'ask-a', depth: 'XL' })).not.toBe(base)
    expect(paidResearchPlanSignature('normal', [cardA, cardB], 'openrouter')).not.toBe(base)
    expect(paidResearchPlanSignature('normal', [], 'openrouter')).not.toBe(base)
  })

  it('falls back to ModalShell instead of a clipped 200px popover at 800x700 for a 25-step multi-paid chain and keeps the research list keyboard-scrollable', () => {
    const cards: Card[] = []
    const connections: Connection[] = []
    for (let i = 1; i <= 25; i += 1) {
      const isPaid = i <= 6
      cards.push(
        card(`ask-${i}`, 'askAi', `Step ${i}`, {
          title: `Step ${i}`,
          ...(isPaid
            ? { agentic: true, meta: { reachMode: 'research', researchDepth: 'S' } }
            : {}),
        }),
      )
      if (i < 25) {
        cards.push(card(`res-${i}`, 'result', ''))
        connections.push(feed(`c-${i}-a`, `ask-${i}`, `res-${i}`))
        connections.push(feed(`c-${i}-b`, `res-${i}`, `ask-${i + 1}`))
      }
    }
    useGraph.setState({ linkupKeyPresent: true, cards, connections })

    const anchor = document.createElement('div')
    document.body.append(anchor)
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      x: 250, y: 260, left: 250, top: 260, right: 550, bottom: 476, width: 300, height: 216,
      toJSON: () => ({}),
    } as DOMRect)
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 800 })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 700 })

    const view = renderInApp(
      <ChainPreview
        targetAskAiCardId="ask-25"
        mode="peek"
        anchorRef={{ current: anchor }}
        onRun={vi.fn()}
        onClose={vi.fn()}
      />,
    )

    expect(document.querySelector('.chain-popover')).toBeNull()
    const modal = document.querySelector<HTMLElement>('.chain-preview-modal')
    expect(modal).not.toBeNull()
    const researchList = modal!.querySelector<HTMLElement>('.chain-research__list')
    expect(researchList).not.toBeNull()
    expect(researchList).toHaveAttribute('tabindex', '0')
    expect(researchList).toHaveAttribute('aria-label', words.chainWebResearchStepsLabel)
    expect(within(modal!).getByText(words.chainWebResearchNote)).toBeVisible()

    act(() => {
      useGraph.setState((state) => ({
        linkupKeyPresent: false,
        settings: { ...state.settings, linkupKey: '' },
      }))
    })
    expect(document.querySelector('.chain-popover')).not.toBeNull()
    expect(document.querySelector('.chain-preview-modal')).toBeNull()
    view.unmount()
  })

  it('falls back to ModalShell for a single paid Research step when vertical or horizontal height is below minimum, including revealable Run all', () => {
    document.documentElement.style.setProperty('--e-topbar-height', '44px')
    try {
      useGraph.setState({
        linkupKeyPresent: true,
        cards: [
          card('ask-a', 'askAi', 'Research market', {
            title: 'Market research',
            agentic: true,
            meta: { reachMode: 'research', researchDepth: 'M' },
          }),
          card('result-a', 'result', ''),
          card('ask-b', 'askAi', 'Summarise', { title: 'Summary' }),
        ],
        connections: [feed('c1', 'ask-a', 'result-a'), feed('c2', 'result-a', 'ask-b')],
      })

      const anchor = document.createElement('div')
      document.body.append(anchor)
      const rectSpy = vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
        x: 250, y: 260, left: 250, top: 260, right: 550, bottom: 476, width: 300, height: 216,
        toJSON: () => ({}),
      } as DOMRect)
      Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 800 })
      Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 700 })

      const view = renderInApp(
        <ChainPreview
          targetAskAiCardId="ask-b"
          mode="peek"
          anchorRef={{ current: anchor }}
          onRun={vi.fn()}
          onClose={vi.fn()}
        />,
      )
      expect(document.querySelector('.chain-popover')).toBeNull()
      expect(document.querySelector('.chain-preview-modal')).not.toBeNull()
      expect(document.querySelector('.chain-research__list')).toHaveAttribute('tabindex', '0')

      rectSpy.mockReturnValue({
        x: 120, y: 60, left: 120, top: 60, right: 380, bottom: 260, width: 260, height: 200,
        toJSON: () => ({}),
      } as DOMRect)
      Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1200 })
      Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 407 })
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
      expect(document.querySelector('.chain-popover')).toBeNull()
      expect(document.querySelector('.chain-preview-modal')).not.toBeNull()

      act(() => {
        useGraph.setState({
          outputs: [{
            id: 'out-a',
            resultCardId: 'result-a',
            chosenVersionId: 'ver-a',
            versions: [{ id: 'ver-a', number: 1, text: 'findings', createdAt: '2026-07-14T00:00:00.000Z', fromRunId: 'run-a' }],
          }],
          runs: [{
            id: 'run-a',
            startedAt: '2026-07-14T00:00:00.000Z',
            askAiCardId: 'ask-a',
            model: 'default/model',
            usedCardIds: [],
            usedConnectionIds: [],
            modIds: [],
            appliedMods: [],
            compiledInstruction: '',
            producedVersionId: 'ver-a',
            status: 'done',
          }],
        })
      })
      expect(document.querySelector('.chain-popover')).toBeNull()
      expect(document.querySelector('.chain-preview-modal')).not.toBeNull()

      Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 408 })
      act(() => {
        window.dispatchEvent(new Event('resize'))
      })
      expect(document.querySelector('.chain-popover')).not.toBeNull()
      expect(document.querySelector('.chain-preview-modal')).toBeNull()
      view.unmount()
    } finally {
      document.documentElement.style.removeProperty('--e-topbar-height')
    }
  })

  it('keeps paid Research warning and confirmation footer unclipped in ultra-short 1200x280 modal fallback', () => {
    const overlaysCss = readFileSync('src/styles/100-overlays.css', 'utf8')
    expect(overlaysCss).toMatch(/\.chain-preview-modal\s*>\s*\.e-modal-shell__body\s*\{[\s\S]*overflow-y:\s*auto/)
    expect(overlaysCss).toMatch(/@media\s*\(max-height:\s*360px\)\s*\{[\s\S]*\.chain-preview-modal\s+\.chain-research__list\s*\{[\s\S]*max-height:\s*min\(64px,\s*16dvh\)/)
    expect(overlaysCss).toMatch(/\.chain-research__list:focus-visible\s*\{[\s\S]*box-shadow:\s*inset 0 0 0 2px var\(--e-go\)/)

    document.documentElement.style.setProperty('--e-topbar-height', '44px')
    try {
      const cards: Card[] = []
      const connections: Connection[] = []
      for (let i = 0; i < 6; i++) {
        cards.push(
          card(`ask-${i}`, 'askAi', `Research step ${i + 1}`, {
            title: `Research ${i + 1}`,
            agentic: true,
            meta: { reachMode: 'research', researchDepth: 'M' },
          }),
          card(`res-${i}`, 'result', ''),
        )
        connections.push(feed(`c-out-${i}`, `ask-${i}`, `res-${i}`))
        if (i > 0) connections.push(feed(`c-in-${i}`, `res-${i - 1}`, `ask-${i}`))
      }
      useGraph.setState({ linkupKeyPresent: true, cards, connections })

      const anchor = document.createElement('div')
      document.body.append(anchor)
      vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
        x: 120, y: 60, left: 120, top: 60, right: 380, bottom: 220, width: 260, height: 160,
        toJSON: () => ({}),
      } as DOMRect)
      Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1200 })
      Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 280 })

      const view = renderInApp(
        <ChainPreview
          targetAskAiCardId="ask-5"
          mode="peek"
          anchorRef={{ current: anchor }}
          onRun={vi.fn()}
          onClose={vi.fn()}
        />,
      )

      const modal = document.querySelector('.chain-preview-modal')
      expect(modal).not.toBeNull()
      expect(document.querySelector('.chain-popover')).toBeNull()
      expect(within(modal as HTMLElement).getByText(words.chainWebResearchNote)).toBeInTheDocument()
      expect(within(modal as HTMLElement).getByRole('button', { name: chainRunPrimaryLabel(6, 0) })).toBeInTheDocument()
      view.unmount()
    } finally {
      document.documentElement.style.removeProperty('--e-topbar-height')
    }
  })

  it('freezes surface transitions while ModalShell is exiting so resizing wider does not cancel onExitComplete', () => {
    vi.useFakeTimers()
    useGraph.setState({
      cards: [
        card('ask-a', 'askAi', 'First', { title: 'Step A' }),
        card('result-a', 'result', ''),
        card('ask-b', 'askAi', 'Second', { title: 'Step B' }),
      ],
      connections: [feed('c1', 'ask-a', 'result-a'), feed('c2', 'result-a', 'ask-b')],
    })

    const anchor = document.createElement('div')
    document.body.append(anchor)
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      x: 120, y: 120, left: 120, top: 120, right: 380, bottom: 320, width: 260, height: 200,
      toJSON: () => ({}),
    } as DOMRect)
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 600 })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 700 })

    const onClose = vi.fn()
    renderInApp(
      <ChainPreview
        targetAskAiCardId="ask-b"
        mode="peek"
        anchorRef={{ current: anchor }}
        onRun={vi.fn()}
        onClose={onClose}
      />,
    )

    expect(document.querySelector('.chain-preview-modal')).not.toBeNull()
    expect(document.querySelector('.chain-popover')).toBeNull()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(document.querySelector('.e-overlay-backdrop')).toHaveAttribute('data-state', 'exiting')
    expect(onClose).not.toHaveBeenCalled()

    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1200 })
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 800 })
    act(() => {
      window.dispatchEvent(new Event('resize'))
    })

    expect(document.querySelector('.chain-preview-modal')).not.toBeNull()
    expect(document.querySelector('.chain-popover')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    act(() => vi.advanceTimersByTime(500))
    expect(onClose).toHaveBeenCalledOnce()
  })
})
