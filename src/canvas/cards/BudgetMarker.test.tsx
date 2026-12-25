// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { RunContextBudget } from '../../graph/types'
import { BudgetMarker } from './BudgetMarker'

afterEach(cleanup)

const budgetWith = (compacted: string[], omitted: string[]): RunContextBudget => ({
  budgetTokens: 100,
  estimatedTokens: 130,
  finalTokens: 90,
  mode: 'when-needed',
  compactedCardIds: compacted,
  droppedCardIds: omitted,
})

describe('BudgetMarker', () => {
  it.each([
    { compacted: ['A'], omitted: [], title: '1 input compacted to fit' },
    { compacted: ['A', 'B'], omitted: [], title: '2 inputs compacted to fit' },
    { compacted: [], omitted: ['C'], title: '1 input omitted to fit' },
    { compacted: [], omitted: ['C', 'D'], title: '2 inputs omitted to fit' },
    { compacted: ['A', 'B'], omitted: ['C'], title: '2 compacted, 1 omitted to fit' },
  ])('shows $title and identifies each affected card', ({ compacted, omitted, title }) => {
    render(
      <BudgetMarker
        selected
        budget={budgetWith(compacted, omitted)}
        label={(id) => `Card ${id}`}
      />,
    )
    const summary = screen.getByText(title).closest('summary')!
    expect(summary.querySelector('.lucide-chevron-down')).toHaveAttribute('aria-hidden', 'true')
    fireEvent.click(summary)
    const items = within(screen.getByRole('list')).getAllByRole('listitem')
    expect(items).toHaveLength(compacted.length + omitted.length)
    for (const [index, id] of [...compacted, ...omitted].entries()) {
      const item = within(items[index])
      expect(item.getByText(`Card ${id}`)).toBeInTheDocument()
      if (index < compacted.length) {
        expect(item.getByText('Compacted')).toHaveClass('e-chip--attention')
      } else {
        expect(item.getByText('Omitted')).toHaveClass('e-chip--avoid')
      }
    }
  })

  it('renders nothing without a recorded budget', () => {
    const { container } = render(
      <BudgetMarker selected budget={undefined} label={(id) => id} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing when no card was compacted or omitted', () => {
    const { container } = render(
      <BudgetMarker selected budget={budgetWith([], [])} label={(id) => id} />,
    )
    expect(container).toBeEmptyDOMElement()
  })

  it.each([
    { compacted: ['A'], omitted: [], description: 'Some context was compacted to fit.' },
    { compacted: [], omitted: ['C'], description: 'Some context was omitted to fit.' },
    { compacted: ['A'], omitted: ['C'], description: 'Some context was compacted or omitted to fit.' },
  ])('describes the summary as $description without repeating it visibly', ({ compacted, omitted, description }) => {
    const { container } = render(
      <BudgetMarker selected budget={budgetWith(compacted, omitted)} label={(id) => id} />,
    )
    const summary = container.querySelector('summary')!
    expect(summary).toHaveAccessibleDescription(description)
    expect(screen.queryByText(description)).not.toBeVisible()
  })

  it('keeps the recorded order and resolves every name through the card label', () => {
    const seen: string[] = []
    render(
      <BudgetMarker
        selected={false}
        budget={budgetWith(['B', 'A'], ['D', 'C'])}
        label={(id) => {
          seen.push(id)
          return `Card ${id}`
        }}
      />,
    )
    fireEvent.click(screen.getByText('2 compacted, 2 omitted to fit').closest('summary')!)
    const names = within(screen.getByRole('list'))
      .getAllByRole('listitem')
      .map((item) => item.querySelector('.budget-marker__card')?.textContent)
    expect(names).toEqual(['Card B', 'Card A', 'Card D', 'Card C'])
    expect(seen).toEqual(['B', 'A', 'D', 'C'])
  })
})
