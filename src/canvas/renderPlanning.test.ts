import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  contentAwareMinZoom,
  createBoardRenderIndex,
  createBoardRenderIndexCache,
  renderedCardSize,
  ZOOM_FLOOR_FIT_FRACTION,
  ZOOM_FLOOR_MAX,
  ZOOM_FLOOR_MIN,
} from './renderPlanning'
import type { Card, Connection } from '../graph/types'

function card(id: string, x: number, y: number, size?: Card['size']): Card {
  return {
    id,
    kind: 'note',
    blocks: [{ id: `${id}-block`, text: id }],
    position: { x, y },
    size,
  }
}

describe('Board render planning', () => {
  it('rechecks exact visibility inside the buffered grid across camera and incremental Card changes', () => {
    const cards = Array.from({ length: 780 }, (_, i) =>
      card(String(i), (i % 39) * 440 - 3_480, Math.floor(i / 39) * 480 - 1_110, {
        width: i % 37 === 0 ? 2_500 : 320,
        height: i % 29 === 0 ? 2_500 : 180,
      }),
    )
    const edges: Connection[] = []
    const cache = createBoardRenderIndexCache()
    const size = { width: 1360, height: 920 }
    const check = (source: Card[], x: number, y: number, zoom: number, margin: number) => {
      const index = cache.get(source, edges)
      const { cards: visible } = index.query({ x, y, zoom }, size, margin, { includeConnections: false })
      const expected = source.filter((item) => {
        const { width, height } = renderedCardSize(item)
        const minX = item.position.x * zoom + x
        const minY = item.position.y * zoom + y
        return minX + width * zoom >= -margin && minY + height * zoom >= -margin &&
          minX <= size.width + margin && minY <= size.height + margin
      })
      expect(visible.length).toBe(expected.length)
      expect(visible.every((item, i) => item === expected[i])).toBe(true)
    }
    check(cards, 0, 0, 0.125, 0)
    check(cards, -125.5, 122.75, 0.15625, 40)
    check(cards, 48, 80, 0.125, 0)
    const edited = cards.slice()
    edited[250] = { ...cards[250], blocks: [{ id: 'changed', text: 'Changed' }] }
    check(edited, 48, 80, 0.125, 0)
    const moved = edited.slice()
    moved[250] = card('250', 80_000, 0)
    moved[779] = card('779', 0, 0)
    check(moved, 48, 80, 0.125, 0)
    check(moved, -500, -100, 1, 0)
    check(moved, -10_000, 0, 0.125, 300)
    expect(cache.stats().boundsUpdated).toBe(2)
  })

  it('keeps prefix and complete wire counts distinct and protects reused results from caller edits', () => {
    const cards = Array.from({ length: 400 }, (_, i) => card(String(i), (i % 20) * 320, Math.floor(i / 20) * 260))
    const edges = cards.map((item, i) => connection('edge-' + i, item.id, String((i + 1) % cards.length)))
    edges.push(connection('edge-0', '0', '3'), connection('loop', '0', '0'))
    const cache = createBoardRenderIndexCache()
    const index = cache.get(cards, edges)
    const v = { x: 20, y: 20, zoom: 0.125 }
    const size = { width: 1360, height: 920 }
    const expected = [edges[0], edges[399], edges[401], edges[1]]
    expect(index.queryConnectionsBounded(v, size, 0, 4)).toEqual(expected)
    const first = index.query(v, size, 0, { maxConnections: 4 })
    expect(first.connectionCandidateCount).toBe(401)
    first.connections.length = 0
    first.cards.reverse()
    const visited = index.connectionPlanStats().adjacencyConnectionCandidatesVisited
    const shifted = { ...v, x: 50, zoom: 0.13 }
    const second = index.query(shifted, size, 0, { maxConnections: 4 })
    expect(second.cards[0]).toBe(cards[0])
    expect(second.connections).toEqual(expected)
    expect(second.connectionCandidateCount).toBe(401)
    expect(index.queryConnectionsBounded(shifted, size, 0, 4)).toEqual(expected)
    expect(index.connectionPlanStats().adjacencyConnectionCandidatesVisited).toBe(visited)
    expect(index.queryConnectionsBounded(v, size, 0, 2)).toEqual(expected.slice(0, 2))
    expect(index.query({ ...v, x: -200 }, size, 0, { maxConnections: 4 }).connections).not.toEqual(expected)
    const changed = cache.get(cards, [edges[42]])
    expect(changed.query(v, size, 0, { maxConnections: 4 }).connections).toEqual([edges[42]])
  })

  it('returns cards intersecting the viewport plus margin', () => {
    const near = card('near', 100, 100)
    const edge = card('edge', 760, 100)
    const far = card('far', 4000, 100)
    const index = createBoardRenderIndex([near, edge, far], [])

    const result = index.query({ x: 0, y: 0, zoom: 1 }, { width: 500, height: 400 }, 300)

    expect(result.cards.map((candidate) => candidate.id)).toEqual(['near', 'edge'])
  })

  it('uses card size when testing visibility', () => {
    const large = card('large', 900, 0, { width: 600, height: 200 })
    const index = createBoardRenderIndex([large], [])

    const result = index.query({ x: 0, y: 0, zoom: 1 }, { width: 500, height: 400 }, 0)

    expect(result.cards.map((candidate) => candidate.id)).toEqual([])
    expect(index.query({ x: -500, y: 0, zoom: 1 }, { width: 500, height: 400 }, 0).cards[0]?.id).toBe('large')
  })

  it('returns overview connections touching visible cards while keeping React edge planning enclosed', () => {
    const a = card('a', 0, 0)
    const b = card('b', 220, 0)
    const c = card('c', 4000, 0)
    const connections: Connection[] = [
      connection('ab', 'a', 'b'),
      connection('ac', 'a', 'c'),
    ]
    const index = createBoardRenderIndex([a, b, c], connections)

    const result = index.query({ x: 0, y: 0, zoom: 1 }, { width: 500, height: 400 }, 0)

    expect(result.cards.map((candidate) => candidate.id)).toEqual(['a', 'b'])
    expect(result.connections.map((candidate) => candidate.id)).toEqual(['ab', 'ac'])
    expect(index.connectionsForCards(result.cards).map((candidate) => candidate.id)).toEqual(['ab'])
  })

  it('caps overview connection planning before returning the render window', () => {
    const a = card('a', 0, 0)
    const b = card('b', 220, 0)
    const c = card('c', 4000, 0)
    const connections: Connection[] = [
      connection('ab', 'a', 'b'),
      connection('ac', 'a', 'c'),
    ]
    const index = createBoardRenderIndex([a, b, c], connections)

    const result = index.query({ x: 0, y: 0, zoom: 1 }, { width: 500, height: 400 }, 0, {
      maxConnections: 1,
    })

    expect(result.connections).toHaveLength(1)
    expect(result.connectionCandidateCount).toBe(2)
  })

  it('prepares a bounded hover prefix outside the pointer frame while preserving cold diagnostics', () => {
    const cards = [
      card('a', 0, 0),
      card('b', 220, 0),
      card('c', 440, 0),
      card('d', 660, 0),
      card('e', 880, 0),
      card('f', 1100, 0),
    ]
    const connections: Connection[] = [
      connection('ab', 'a', 'b'),
      connection('ac', 'a', 'c'),
      connection('cd', 'c', 'd'),
      connection('de', 'd', 'e'),
      connection('ef', 'e', 'f'),
    ]
    const viewport = { x: 0, y: 0, zoom: 1 }
    const viewportSize = { width: 1400, height: 400 }
    const coldIndex = createBoardRenderIndex(cards, connections)
    const hotIndex = createBoardRenderIndex(cards, connections)

    const cold = coldIndex.query(viewport, viewportSize, 0, { maxConnections: 3 })
    const hot = hotIndex.queryConnectionsBounded(viewport, viewportSize, 0, 3)

    expect(hot.map((candidate) => candidate.id)).toEqual(
      cold.connections.map((candidate) => candidate.id),
    )
    const hotStats = hotIndex.connectionPlanStats()
    expect(hotStats.adjacencyConnectionCandidatesVisited).toBe(5)
    expect(hotStats.spatialCardCandidatesVisited).toBeGreaterThan(0)
    expect(cold.connectionCandidateCount).toBe(5)
    expect(coldIndex.connectionPlanStats().adjacencyConnectionCandidatesVisited).toBe(10)

    const boardSource = readFileSync(
      fileURLToPath(new URL('./Board.tsx', import.meta.url)),
      'utf8',
    )
    const hoverFrame = boardSource
      .split('const tracker = createConnectionHoverTracker({')[1]
      ?.split('const excludedParticipantIds = ')[0] ?? ''
    expect(boardSource).toMatch(/const connectionHoverCandidates = useMemo\(/)
    expect(hoverFrame).not.toContain('renderIndex.query')
    expect(hoverFrame).not.toContain('hitTestSceneCardAtClientPoint')
    expect(hoverFrame).toContain('latest.connectionCandidates')
  })

  it('reports the candidate count equal to the returned set when nothing is truncated', () => {
    const a = card('a', 0, 0)
    const b = card('b', 220, 0)
    const connections: Connection[] = [connection('ab', 'a', 'b')]
    const index = createBoardRenderIndex([a, b], connections)

    const result = index.query({ x: 0, y: 0, zoom: 1 }, { width: 500, height: 400 }, 0, {
      maxConnections: 1,
    })

    expect(result.connections.map((candidate) => candidate.id)).toEqual(['ab'])
    expect(result.connectionCandidateCount).toBe(1)
  })

  it('keeps Board order for a wide query after moving a Card across grid cells', () => {
    const a = card('a', 2100, 0)
    const b = card('b', -220, 0, { width: 3000, height: 150 })
    const c = card('c', 5000, 0)
    const edges = [connection('ab', 'a', 'b'), connection('bc', 'b', 'c')]
    const cache = createBoardRenderIndexCache()
    const viewport = { x: 0, y: 0, zoom: 0.1 }
    const size = { width: 320, height: 280 }
    const first = cache.get([a, b, c], edges)
    expect(first.query(viewport, size, 0).cards).toEqual([a, b])
    const moved = card('c', 180, 0)
    const next = cache.get([a, b, moved], edges)
    const visible = next.query(viewport, size, 0)
    expect(visible.cards).toEqual([a, b, moved])
    expect(visible.connections).toEqual(edges)
    expect(next.queryConnectionsBounded(viewport, size, 0, 1)).toEqual([edges[0]])
  })

  it('can skip connection planning for overview-only queries', () => {
    const a = card('a', 0, 0)
    const b = card('b', 220, 0)
    const connections: Connection[] = [connection('ab', 'a', 'b')]
    const index = createBoardRenderIndex([a, b], connections)

    const result = index.query({ x: 0, y: 0, zoom: 1 }, { width: 500, height: 400 }, 0, {
      includeConnections: false,
    })

    expect(result.cards.map((candidate) => candidate.id)).toEqual(['a', 'b'])
    expect(result.connections).toEqual([])
    expect(index.connectionsForCards(result.cards).map((candidate) => candidate.id)).toEqual(['ab'])
  })

  it('plans dense React edges from visible-card adjacency instead of scanning every connection', () => {
    const visibleCards = [card('a', 0, 0), card('b', 280, 0), card('c', 560, 0)]
    const farCards = Array.from({ length: 240 }, (_, index) =>
      card(`far-${index}`, 10_000 + (index % 40) * 280, Math.floor(index / 40) * 220),
    )
    const localConnections = [
      connection('ab', 'a', 'b'),
      connection('bc', 'b', 'c'),
    ]
    const farConnections = Array.from({ length: 4_000 }, (_, index) =>
      connection(`far-${index}`, `far-${index % farCards.length}`, `far-${(index + 17) % farCards.length}`),
    )
    const index = createBoardRenderIndex([...visibleCards, ...farCards], [...localConnections, ...farConnections])

    const result = index.query({ x: 0, y: 0, zoom: 1 }, { width: 900, height: 400 }, 0, {
      includeConnections: false,
    })
    const plannedConnections = index.connectionsForCards(result.cards)
    const stats = index.connectionPlanStats()

    expect(result.cards.map((candidate) => candidate.id)).toEqual(['a', 'b', 'c'])
    expect(plannedConnections.map((candidate) => candidate.id)).toEqual(['ab', 'bc'])
    expect(stats.totalConnections).toBeGreaterThan(4_000)
    expect(stats.adjacencyBucketsRead).toBe(result.cards.length)
    expect(stats.adjacencyConnectionCandidatesVisited).toBe(4)
  })

  it('derives the zoom floor from board size so zoom-out stops near a fitted board', () => {
    const viewportSize = { width: 1200, height: 800 }
    const cards = Array.from({ length: 9 }, (_, index) =>
      card(`card-${index}`, (index % 3) * 1200, Math.floor(index / 3) * 800),
    )

    const floor = contentAwareMinZoom(cards, viewportSize)

    const fitZoom = Math.min(1200 / 2660, 800 / 1780)
    expect(floor).toBeCloseTo(fitZoom * ZOOM_FLOOR_FIT_FRACTION, 5)
    expect(floor).toBeGreaterThan(ZOOM_FLOOR_MIN)
    expect(floor).toBeLessThan(ZOOM_FLOOR_MAX)
  })

  it('clamps the zoom floor for tiny, gigantic, and empty boards', () => {
    const viewportSize = { width: 1200, height: 800 }

    expect(contentAwareMinZoom([], viewportSize)).toBe(ZOOM_FLOOR_MAX)
    expect(contentAwareMinZoom([card('only', 0, 0)], viewportSize)).toBe(ZOOM_FLOOR_MAX)
    const gigantic = [card('a', 0, 0), card('b', 200_000, 150_000)]
    expect(contentAwareMinZoom(gigantic, viewportSize)).toBe(ZOOM_FLOOR_MIN)
  })
})

function connection(id: string, from: string, to: string): Connection {
  return {
    id,
    from: { cardId: from },
    to: { cardId: to },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
  }
}
