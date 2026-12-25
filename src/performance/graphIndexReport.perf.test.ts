import { describe, expect, it } from 'vitest'
import { createGraphIndexCache, createGraphIndex, type BoardGraphIndex } from '../graph/graphIndex'
import { createPerfBoard, type PerfBoardName } from '../graph/perfFixtures'

const GRAPH_INDEX_PERFORMANCE_CASES = ['smoke', 'medium', 'large'] as const satisfies readonly PerfBoardName[]
const LOOKUPS_PER_WORKLOAD = 10_000

const INDEX_BUDGETS_MS: Record<(typeof GRAPH_INDEX_PERFORMANCE_CASES)[number], { fullBuild: number; identityHitPerCall: number; cardsOnlyRebuild: number; indexedLookups: number }> = {
  smoke: { fullBuild: 3, identityHitPerCall: 0.01, cardsOnlyRebuild: 3, indexedLookups: 10 },
  medium: { fullBuild: 6, identityHitPerCall: 0.01, cardsOnlyRebuild: 6, indexedLookups: 20 },
  large: { fullBuild: 12, identityHitPerCall: 0.01, cardsOnlyRebuild: 15, indexedLookups: 80 },
}

type GraphIndexPerfRow = {
  fixture: (typeof GRAPH_INDEX_PERFORMANCE_CASES)[number]
  cards: number
  connections: number
  fullBuildMs: string
  identityHitMs: string
  cardsOnlyRebuildMs: string
  indexedLookupsMs: string
  scanLookupsMs: string
  speedup: string
  raw: { fullBuildMs: number; identityHitMs: number; cardsOnlyRebuildMs: number; indexedLookupsMs: number }
}

function materialize(index: BoardGraphIndex, board: ReturnType<typeof createPerfBoard>) {
  const cardId = board.cards[0].id
  const output = board.outputs[0]
  const version = output.versions[0]
  index.cardById(cardId)
  index.cardsByKind('note')
  index.membersOf(cardId)
  index.connectionById(board.connections[0].id)
  index.incomingConnections(cardId)
  index.outgoingConnections(cardId)
  index.connectionsForCard(cardId)
  index.outputForResultCard(output.resultCardId)
  index.versionById(version.id)
  index.outputById(output.id)
  index.runById(board.runs[0].id)
  index.runsForCard(cardId)
  index.runForVersion(version.id)
}

function measureCase(fixture: (typeof GRAPH_INDEX_PERFORMANCE_CASES)[number]): GraphIndexPerfRow {
  const board = createPerfBoard(fixture)
  const cache = createGraphIndexCache()
  const cardId = board.cards[0].id
  const buildStart = performance.now()
  const index = cache.get(board)
  materialize(index, board)
  const fullBuildMs = performance.now() - buildStart

  const hitStart = performance.now()
  for (let i = 0; i < 1000; i += 1) cache.get(board)
  const identityHitMs = (performance.now() - hitStart) / 1000

  const movedCards = board.cards.map((card) => ({ ...card }))
  const rebuildStart = performance.now()
  const moved = cache.get({ ...board, cards: movedCards })
  moved.cardsByKind('note')
  moved.membersOf(cardId)
  const cardsOnlyRebuildMs = performance.now() - rebuildStart

  const cardIds = board.cards.map((card) => card.id)
  const sampleIds = Array.from(
    { length: LOOKUPS_PER_WORKLOAD },
    (_, i) => cardIds[(i * 7919) % cardIds.length],
  )

  const indexedStart = performance.now()
  let indexedTouched = 0
  for (const id of sampleIds) {
    indexedTouched += index.incomingConnections(id).length + (index.cardById(id) ? 1 : 0)
  }
  const indexedLookupsMs = performance.now() - indexedStart

  const scanStart = performance.now()
  let scanTouched = 0
  for (const id of sampleIds) {
    scanTouched += board.connections.filter((connection) => connection.to.cardId === id).length
    scanTouched += board.cards.find((card) => card.id === id) ? 1 : 0
  }
  const scanLookupsMs = performance.now() - scanStart

  expect(indexedTouched).toBe(scanTouched)

  return {
    fixture,
    cards: board.cards.length,
    connections: board.connections.length,
    fullBuildMs: fullBuildMs.toFixed(2),
    identityHitMs: identityHitMs.toFixed(5),
    cardsOnlyRebuildMs: cardsOnlyRebuildMs.toFixed(2),
    indexedLookupsMs: indexedLookupsMs.toFixed(2),
    scanLookupsMs: scanLookupsMs.toFixed(2),
    speedup: `${(scanLookupsMs / Math.max(indexedLookupsMs, 0.001)).toFixed(0)}x`,
    raw: { fullBuildMs, identityHitMs, cardsOnlyRebuildMs, indexedLookupsMs },
  }
}

describe('graph index performance report', () => {
  it(
    'reports construction and lookup timings across performance fixtures',
    () => {
      const rows = [...GRAPH_INDEX_PERFORMANCE_CASES].map(measureCase)

      expect(rows).toHaveLength(GRAPH_INDEX_PERFORMANCE_CASES.length)

      console.log('\nGraph index performance report')
      console.table(rows.map(({ raw: _raw, ...row }) => row))

      for (const row of rows) {
        const budget = INDEX_BUDGETS_MS[row.fixture]
        expect(
          row.raw.fullBuildMs,
          `${row.fixture} full build ${row.raw.fullBuildMs.toFixed(2)}ms \u2014 budget ${budget.fullBuild}ms`,
        ).toBeLessThanOrEqual(budget.fullBuild)
        expect(
          row.raw.identityHitMs,
          `${row.fixture} identity hit ${row.raw.identityHitMs.toFixed(5)}ms/call \u2014 budget ${budget.identityHitPerCall}ms`,
        ).toBeLessThanOrEqual(budget.identityHitPerCall)
        expect(
          row.raw.cardsOnlyRebuildMs,
          `${row.fixture} cards-only rebuild ${row.raw.cardsOnlyRebuildMs.toFixed(2)}ms \u2014 budget ${budget.cardsOnlyRebuild}ms`,
        ).toBeLessThanOrEqual(budget.cardsOnlyRebuild)
        expect(
          row.raw.indexedLookupsMs,
          `${row.fixture} 10k indexed lookups ${row.raw.indexedLookupsMs.toFixed(2)}ms \u2014 budget ${budget.indexedLookups}ms`,
        ).toBeLessThanOrEqual(budget.indexedLookups)
      }
    },
    120_000,
  )

  it('builds a large-board index without the cache for cold-path callers', () => {
    const board = createPerfBoard('large')
    const start = performance.now()
    const index = createGraphIndex(board)
    materialize(index, board)
    const coldBuildMs = performance.now() - start

    expect(index.cardById(board.cards[0].id)).toBe(board.cards[0])
    console.log(`\nCold large-board index build: ${coldBuildMs.toFixed(2)}ms`)
    expect(coldBuildMs, `cold large build ${coldBuildMs.toFixed(2)}ms \u2014 budget 25ms`).toBeLessThanOrEqual(25)
  })
})
