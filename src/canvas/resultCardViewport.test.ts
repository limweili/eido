import { describe, expect, it } from 'vitest'
import {
  cardGrowthMaxHeight,
} from './resultCardViewport'

describe('cardGrowthMaxHeight', () => {
  it('stops an auto-sized Note before the nearest card below it', () => {
    const note = {
      id: 'note',
      kind: 'note' as const,
      blocks: [],
      position: { x: 100, y: 100 },
    }
    const blocker = {
      id: 'blocker',
      kind: 'note' as const,
      blocks: [],
      position: { x: 100, y: 360 },
    }

    expect(
      cardGrowthMaxHeight({
        card: note,
        cards: [note, blocker],
        viewport: { x: 0, y: 0, zoom: 1 },
        viewportSize: { width: 1_200, height: 800 },
      }),
    ).toBe(240)
  })

  it('allows only the minimum height when a blocker is already too close', () => {
    const note = {
      id: 'note',
      kind: 'note' as const,
      blocks: [],
      position: { x: 100, y: 100 },
    }
    const blocker = {
      id: 'blocker',
      kind: 'note' as const,
      blocks: [],
      position: { x: 100, y: 200 },
    }

    expect(
      cardGrowthMaxHeight({
        card: note,
        cards: [note, blocker],
        viewport: { x: 0, y: 0, zoom: 1 },
        viewportSize: { width: 1_200, height: 800 },
      }),
    ).toBe(120)
  })

  it('does not treat a Card outside the horizontal growth path as a blocker', () => {
    const note = {
      id: 'note',
      kind: 'note' as const,
      blocks: [],
      position: { x: 100, y: 100 },
    }
    const beside = {
      id: 'beside',
      kind: 'note' as const,
      blocks: [],
      position: { x: 400, y: 200 },
    }

    expect(
      cardGrowthMaxHeight({
        card: note,
        cards: [note, beside],
        viewport: { x: 0, y: 0, zoom: 1 },
        viewportSize: { width: 1_200, height: 800 },
      }),
    ).toBe(670)
  })
})
