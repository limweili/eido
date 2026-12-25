// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { ReactFlowProvider, type NodeProps } from '@xyflow/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Card } from '../../graph/types'
import { createSeedMod, readModContext } from '../../mods'
import { words } from '../../shared/words'
import { PlaybackCard } from './PlaybackCard'

afterEach(cleanup)

function renderCard(overrides: Partial<Card>, ghost = false) {
  const card: Card = {
    id: 'playback',
    kind: 'note',
    position: { x: 0, y: 0 },
    blocks: [],
    ...overrides,
  }
  const props = { data: { card, ghost } } as unknown as NodeProps
  return render(<ReactFlowProvider><PlaybackCard {...props} /></ReactFlowProvider>).container
}

describe('PlaybackCard', () => {
  it('renders a title as a frameless canvas landmark', () => {
    const container = renderCard({
      kind: 'title',
      blocks: [{ id: 'heading', text: '  Chapter one  ' }],
      size: { width: 300, height: 100 },
    }, true)
    expect(container.firstElementChild).toHaveClass(
      'title-card', 'playback-card', 'playback-title-card', 'fixed-h', 'timeline-ghost-card',
    )
    expect(container.querySelector('.card, .card-head, .playback-kind-dot, .react-flow__handle')).toBeNull()
    expect(screen.getByText('Chapter one')).toHaveClass('title-card-input', 't-title-canvas')
    expect(container.textContent).toBe('Chapter one')
  })

  it('uses the canvas placeholder for an empty title', () => {
    renderCard({ kind: 'title' })
    expect(screen.getByText(words.titlePlaceholder)).toHaveClass('playback-title-text', 'is-empty')
  })

  it('shows the Mod title and prompt sentences without block text', () => {
    const modV2 = { ...createSeedMod('slider'), title: '  Voice  ' }
    const container = renderCard({ kind: 'mod', title: 'Old title', modV2 })
    expect(screen.getByText('Voice').closest('.card-title-display')).toHaveClass('t-title')
    const summary = container.querySelector('.playback-mod-summary')
    const { sentences } = readModContext(modV2)
    expect(sentences.length).toBeGreaterThan(0)
    expect(summary?.textContent).toBe(sentences.map(sentence => sentence.text).join('\n'))
    expect(container).not.toHaveTextContent('No text yet.')
  })

  it.each(['note', 'askAi', 'result', 'conversation'] as const)('renders markdown in a %s', (kind) => {
    const text = '# Plan\n\n- **Review** [label](https://eido.test/path)'
    const container = renderCard({ kind, blocks: [{ id: 'body', text }] })
    expect(container.querySelector('.playback-card-markdown')).toHaveClass('playback-card-text')
    expect(screen.getByRole('heading')).toHaveTextContent('Plan')
    expect(screen.getByRole('listitem').querySelector('strong')).toHaveTextContent('Review')
    expect(screen.getByRole('link', { name: 'label' })).toHaveAttribute('href', 'https://eido.test/path')
    expect(container).not.toHaveTextContent('**')
    expect(container).not.toHaveTextContent('[label](')
  })

  it('keeps the asset badge on an otherwise empty card', () => {
    renderCard({
      assets: [{
        id: 'file', kind: 'file', name: 'note.txt', mimeType: 'text/plain',
        dataUrl: 'data:text/plain,a', size: 1, createdAt: '2026-01-01T00:00:00Z',
      }],
    })
    expect(screen.getByText('No text yet.')).toHaveClass('result-empty')
    expect(screen.getByText('1 asset')).toHaveClass('playback-asset-count')
  })
})
