// @vitest-environment jsdom

import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runInlineChain } from '../brain/askV3Runner'
import { AskAiCard } from '../canvas/cards/AskAiCard'
import { useGraph } from '../graph/store'
import type { Card, Connection } from '../graph/types'
import { words } from '../shared/words'
import { OverlayProvider } from '../ui/overlays'

vi.mock('../brain/askV3Runner', async (importOriginal) => ({
  ...await importOriginal<typeof import('../brain/askV3Runner')>(),
  runInlineChain: vi.fn(async () => 'done'),
}))

vi.mock('../brain/openRouterCatalog', async (importOriginal) => ({
  ...await importOriginal<typeof import('../brain/openRouterCatalog')>(),
  ensureOpenRouterCatalogFresh: vi.fn(async () => {}),
}))

function sendLastOf(questions: number) {
  const cards = Array.from({ length: questions }, (_, index): Card => ({
    id: `ask-${index}`,
    kind: 'askAi',
    blocks: [{ id: `text-${index}`, text: `Question ${index}` }],
    position: { x: index * 400, y: 0 },
  }))
  const connections = cards.slice(1).map((card, index): Connection => ({
    id: `wire-${index}`,
    from: { cardId: cards[index].id },
    to: { cardId: card.id },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
  }))
  useGraph.setState({ cards, connections })
  const last = cards[questions - 1].id
  render(createElement(OverlayProvider, null, createElement(ReactFlowProvider, null,
    createElement(AskAiCard, { id: last, selected: false, data: { selectedCardCount: 0 } } as unknown as NodeProps),
  )))
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
}

describe('one press that would start many AI runs', () => {
  beforeEach(() => {
    vi.mocked(runInlineChain).mockClear()
    useGraph.setState({
      outputs: [],
      runs: [],
      currentIdeaId: null,
      hydrated: false,
      linkupKeyPresent: false,
      settings: {
        apiKey: 'test-key',
        provider: 'openrouter',
        model: 'test/model',
        models: ['test/model'],
        reasoningEffort: 'medium',
      },
    })
  })
  afterEach(cleanup)

  it('shows what will run and waits, when more than two earlier questions must run first', async () => {
    sendLastOf(4)

    expect(await screen.findByRole('dialog', { name: words.whatWillRun })).toBeTruthy()
    expect(runInlineChain).not.toHaveBeenCalled()
  })

  it('starts at once when only two earlier questions must run first', async () => {
    sendLastOf(3)

    await waitFor(() => expect(runInlineChain).toHaveBeenCalledOnce())
    expect(screen.queryByRole('dialog', { name: words.whatWillRun })).toBeNull()
  })
})
