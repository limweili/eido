import type { Card, Connection } from '../graph/types'
import { cardFootprint } from '../graph/cardOrganization'

export type BoardViewport = {
  x: number
  y: number
  zoom: number
}

export type BoardViewportSize = {
  width: number
  height: number
}

export type BoardRenderIndex = {
  query: (viewport: BoardViewport, viewportSize: BoardViewportSize, marginPx?: number, options?: BoardRenderQueryOptions) => {
    cards: Card[]
    connections: Connection[]
    connectionCandidateCount: number
  }
  queryConnectionsBounded: (
    viewport: BoardViewport,
    viewportSize: BoardViewportSize,
    marginPx: number,
    maxConnections: number,
  ) => Connection[]
  cardById: (cardId: string) => Card | undefined
  cardOrder: (cardId: string) => number | undefined
  connectionsForCards: (cards: readonly Card[]) => Connection[]
  connectionPlanStats: () => BoardConnectionPlanStats
  rankEpoch: () => number
}

export type BoardRenderQueryOptions = {
  includeConnections?: boolean
  maxConnections?: number
}

export type BoardConnectionPlanStats = {
  totalConnections: number
  spatialCardCandidatesVisited: number
  adjacencyBucketsRead: number
  adjacencyConnectionCandidatesVisited: number
}

const DEFAULT_MARGIN_PX = 700
const GRID_SIZE = 900
const BUFFER_MIN_SPAN = 6 * GRID_SIZE
const BUFFERED_WINDOWS = 4
const CONNECTION_REUSE_MIN_CARDS = 300

type CardBounds = {
  card: Card
  minX: number
  maxX: number
  minY: number
  maxY: number
  order: number
}

type IndexedConnection = {
  connection: Connection
  visit: { last?: symbol }
}

type RenderIndexState = {
  windows: SpatialWindow[]
  boundsByOrder: CardBounds[]
  cards: Card[]
  connections: Connection[]
  boundsById: Map<string, CardBounds>
  cells: Map<string, CardBounds[]>
  connectionsByCardId: Map<string, IndexedConnection[]>
  rankEpoch: number
  rankFingerprintSum: number
  rankFingerprintXor: number
}

let nextRankEpoch = 1

function cardRankHashInput(card: Card): string {
  const sizePart = card.size ? `${card.size.width}|${card.size.height}` : 'none'
  return `${card.id}|${card.kind}|${sizePart}`
}

function fnv1a(input: string, seed: number): number {
  let hash = seed >>> 0
  for (let at = 0; at < input.length; at += 1) {
    hash ^= input.charCodeAt(at)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

function mix32(value: number): number {
  let hash = value >>> 0
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x85ebca6b) >>> 0
  hash ^= hash >>> 13
  hash = Math.imul(hash, 0xc2b2ae35) >>> 0
  hash ^= hash >>> 16
  return hash >>> 0
}

function cardRankHash1(card: Card): number {
  return fnv1a(cardRankHashInput(card), 0x811c9dc5)
}

function cardRankHash2(card: Card): number {
  return mix32(fnv1a(cardRankHashInput(card), 0x7f4a7c15))
}

export function cardRankHashesForTests(card: Card): [number, number] {
  return [cardRankHash1(card), cardRankHash2(card)]
}

function buildRenderIndexState(cards: Card[], connections: Connection[]): RenderIndexState {
  const boundsById = new Map<string, CardBounds>()
  const boundsByOrder: CardBounds[] = []
  const cells = new Map<string, CardBounds[]>()
  const connectionsByCardId = new Map<string, IndexedConnection[]>()
  let rankFingerprintSum = 0
  let rankFingerprintXor = 0

  cards.forEach((card, order) => {
    const bounds = cardBounds(card, order)
    boundsByOrder.push(bounds)
    boundsById.set(card.id, bounds)
    insertBoundsIntoCells(cells, bounds)
    rankFingerprintSum = (rankFingerprintSum + cardRankHash1(card)) >>> 0
    rankFingerprintXor = (rankFingerprintXor ^ cardRankHash2(card)) >>> 0
  })

  const visits = new Map<string, IndexedConnection['visit']>()
  for (const connection of connections) {
    const visit = visits.get(connection.id) ?? {}
    visits.set(connection.id, visit)
    const indexed = { connection, visit }
    pushConnection(connectionsByCardId, connection.from.cardId, indexed)
    pushConnection(connectionsByCardId, connection.to.cardId, indexed)
  }

  nextRankEpoch += 1
  return {
    windows: [],
    boundsByOrder,
    cards,
    connections,
    boundsById,
    cells,
    connectionsByCardId,
    rankEpoch: nextRankEpoch,
    rankFingerprintSum,
    rankFingerprintXor,
  }
}

type SpatialWindow = {
  bounds: ReturnType<typeof viewportBounds>
  candidates: CardBounds[]
}

function visibleCardsForViewport(
  state: RenderIndexState,
  viewport: BoardViewport,
  viewportSize: BoardViewportSize,
  marginPx: number,
  countSpatialCardCandidate?: () => void,
): Card[] {
  const windowBounds = viewportBounds(viewport, viewportSize, marginPx)
  const { minX, maxX, minY, maxY } = windowBounds
  const width = maxX - minX
  const height = maxY - minY
  const buffered = width >= BUFFER_MIN_SPAN && height >= BUFFER_MIN_SPAN

  if (buffered) {
    for (const { bounds, candidates } of state.windows) {
      if (
        bounds.minX <= minX && bounds.maxX >= maxX &&
        bounds.minY <= minY && bounds.maxY >= maxY &&
        bounds.maxX - bounds.minX <= width * 2 &&
        bounds.maxY - bounds.minY <= height * 2
      ) {
        const cards: Card[] = []
        for (const candidate of candidates) {
          countSpatialCardCandidate?.()
          if (intersects(candidate, windowBounds)) cards.push(candidate.card)
        }
        return cards
      }
    }
  }

  const bounds = buffered ? {
    minX: minX - width / 4,
    maxX: maxX + width / 4,
    minY: minY - height / 4,
    maxY: maxY + height / 4,
  } : windowBounds
  const orders = orderedWindowCandidates(state, bounds, countSpatialCardCandidate)
  const cards: Card[] = []
  if (buffered) {
    const candidates: CardBounds[] = []
    for (const order of orders) {
      const candidate = state.boundsByOrder[order]
      candidates.push(candidate)
      if (intersects(candidate, windowBounds)) cards.push(candidate.card)
    }
    state.windows.unshift({ bounds, candidates })
    if (state.windows.length > BUFFERED_WINDOWS) state.windows.pop()
  } else {
    for (const order of orders) cards.push(state.cards[order])
  }
  return cards
}

function orderedWindowCandidates(
  state: RenderIndexState,
  windowBounds: ReturnType<typeof viewportBounds>,
  countSpatialCardCandidate?: () => void,
) {
  const minX = cell(windowBounds.minX)
  const minY = cell(windowBounds.minY)
  const orders: number[] = []

  for (let x = minX; x <= cell(windowBounds.maxX); x += 1) {
    for (let y = minY; y <= cell(windowBounds.maxY); y += 1) {
      for (const bounds of state.cells.get(cellKey(x, y)) ?? []) {
        countSpatialCardCandidate?.()
        if (x !== Math.max(minX, cell(bounds.minX)) || y !== Math.max(minY, cell(bounds.minY))) continue
        if (intersects(bounds, windowBounds)) orders.push(bounds.order)
      }
    }
  }

  return Uint32Array.from(orders).sort()
}

function sameOrderedCards(a: readonly Card[], b: readonly Card[]) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function renderIndexFromState(holder: { state: RenderIndexState }): BoardRenderIndex {
  let spatialCardCandidatesVisited = 0
  let adjacencyBucketsRead = 0
  let adjacencyConnectionCandidatesVisited = 0

  let last: {
    source: Connection[]
    cards: Card[]
    limit: number
    complete: boolean
    connections: Connection[]
    candidateCount: number
  } | undefined
  const spatialVisit = () => { spatialCardCandidatesVisited += 1 }
  const touching = (cards: Card[], limit: number, complete: boolean) => {
    const source = holder.state.connections
    if (
      last && last.source === source && (last.complete || !complete) &&
      last.limit === limit && sameOrderedCards(last.cards, cards)
    ) {
      return { connections: last.connections.slice(), candidateCount: last.candidateCount }
    }
    const result = touchingConnectionsForCards(cards, holder.state.connectionsByCardId, {
      maxConnections: limit,
      countAllCandidates: complete,
      countConnectionCandidate: () => { adjacencyConnectionCandidatesVisited += 1 },
      countBucketRead: () => { adjacencyBucketsRead += 1 },
    })
    if (cards.length >= CONNECTION_REUSE_MIN_CARDS) {
      last = {
        source,
        cards: cards.slice(),
        complete,
        limit,
        connections: result.connections.slice(),
        candidateCount: result.candidateCount,
      }
    }
    return result
  }

  return {
    query(viewport, viewportSize, marginPx = DEFAULT_MARGIN_PX, options = {}) {
      const cards = visibleCardsForViewport(holder.state, viewport, viewportSize, marginPx, spatialVisit)
      if (options.includeConnections === false) {
        return { cards, connections: [], connectionCandidateCount: 0 }
      }
      const { connections, candidateCount } = touching(cards, options.maxConnections ?? Infinity, true)
      return { cards, connections, connectionCandidateCount: candidateCount }
    },
    queryConnectionsBounded(viewport, viewportSize, marginPx, maxConnections) {
      const limit = Number.isFinite(maxConnections)
        ? Math.max(0, Math.floor(maxConnections))
        : 0
      if (limit === 0) return []
      const cards = visibleCardsForViewport(holder.state, viewport, viewportSize, marginPx, spatialVisit)
      return touching(cards, limit, false).connections
    },
    cardById(cardId) {
      return holder.state.boundsById.get(cardId)?.card
    },
    cardOrder(cardId) {
      return holder.state.boundsById.get(cardId)?.order
    },
    connectionsForCards(cards) {
      return enclosedConnectionsForCards(cards, holder.state.connectionsByCardId, {
        countConnectionCandidate: () => {
          adjacencyConnectionCandidatesVisited += 1
        },
        countBucketRead: () => {
          adjacencyBucketsRead += 1
        },
      })
    },
    rankEpoch: () => holder.state.rankEpoch,
    connectionPlanStats() {
      return {
        totalConnections: holder.state.connections.length,
        spatialCardCandidatesVisited,
        adjacencyBucketsRead,
        adjacencyConnectionCandidatesVisited,
      }
    },
  }
}

export function createBoardRenderIndex(cards: Card[], connections: Connection[]): BoardRenderIndex {
  return renderIndexFromState({ state: buildRenderIndexState(cards, connections) })
}

export type BoardRenderIndexCacheStats = {
  gets: number
  identityHits: number
  incrementalUpdates: number
  cardsPatched: number
  boundsUpdated: number
  fullRebuilds: {
    initial: number
    cardStructure: number
    connections: number
  }
}

export function createBoardRenderIndexCache(): {
  get: (cards: Card[], connections: Connection[]) => BoardRenderIndex
  stats: () => BoardRenderIndexCacheStats
} {
  let holder: { state: RenderIndexState } | undefined
  let index: BoardRenderIndex | undefined
  const stats: BoardRenderIndexCacheStats = {
    gets: 0,
    identityHits: 0,
    incrementalUpdates: 0,
    cardsPatched: 0,
    boundsUpdated: 0,
    fullRebuilds: { initial: 0, cardStructure: 0, connections: 0 },
  }

  const rebuild = (cards: Card[], connections: Connection[], cause: keyof BoardRenderIndexCacheStats['fullRebuilds']) => {
    stats.fullRebuilds[cause] += 1
    const previousState = holder?.state
    const nextState = buildRenderIndexState(cards, connections)
    if (
      previousState &&
      previousState.rankFingerprintSum === nextState.rankFingerprintSum &&
      previousState.rankFingerprintXor === nextState.rankFingerprintXor
    ) {
      nextState.rankEpoch = previousState.rankEpoch
    }
    if (holder) {
      holder.state = nextState
    } else {
      holder = { state: nextState }
    }
    index = renderIndexFromState(holder)
    return index
  }

  return {
    get(cards, connections) {
      stats.gets += 1
      if (!holder || !index) return rebuild(cards, connections, 'initial')

      const previous = holder.state
      if (previous.cards === cards && previous.connections === connections) {
        stats.identityHits += 1
        return index
      }
      if (previous.connections !== connections) return rebuild(cards, connections, 'connections')
      if (previous.cards.length !== cards.length) return rebuild(cards, connections, 'cardStructure')

      const patches: { previousBounds: CardBounds; next: Card }[] = []
      for (let i = 0; i < cards.length; i += 1) {
        const before = previous.cards[i]
        const after = cards[i]
        if (before === after) continue
        if (before.id !== after.id) return rebuild(cards, connections, 'cardStructure')
        const previousBounds = previous.boundsById.get(after.id)
        if (!previousBounds) return rebuild(cards, connections, 'cardStructure')
        patches.push({ previousBounds, next: after })
      }

      let rankInputsChanged = false
      for (const { previousBounds, next } of patches) {
        const before = previousBounds.card
        if (
          before.kind !== next.kind ||
          before.size?.width !== next.size?.width ||
          before.size?.height !== next.size?.height
        ) {
          rankInputsChanged = true
          previous.rankFingerprintSum =
            (previous.rankFingerprintSum - cardRankHash1(before) + cardRankHash1(next)) >>> 0
          previous.rankFingerprintXor =
            (previous.rankFingerprintXor ^ cardRankHash2(before) ^ cardRankHash2(next)) >>> 0
        }
        if (boundsUnchanged(before, next)) {
          previousBounds.card = next
          continue
        }
        previous.windows.length = 0
        removeBoundsFromCells(previous.cells, previousBounds)
        const nextBounds = cardBounds(next, previousBounds.order)
        previous.boundsByOrder[previousBounds.order] = nextBounds
        previous.boundsById.set(next.id, nextBounds)
        insertBoundsIntoCells(previous.cells, nextBounds)
        stats.boundsUpdated += 1
      }
      if (rankInputsChanged) {
        nextRankEpoch += 1
        previous.rankEpoch = nextRankEpoch
      }

      previous.cards = cards
      stats.incrementalUpdates += 1
      stats.cardsPatched += patches.length
      index = renderIndexFromState(holder)
      return index
    },
    stats() {
      return {
        ...stats,
        fullRebuilds: { ...stats.fullRebuilds },
      }
    },
  }
}

function boundsUnchanged(before: Card, after: Card): boolean {
  return (
    before.position.x === after.position.x &&
    before.position.y === after.position.y &&
    before.size?.width === after.size?.width &&
    before.size?.height === after.size?.height &&
    before.kind === after.kind
  )
}

function insertBoundsIntoCells(cells: Map<string, CardBounds[]>, bounds: CardBounds): void {
  for (let x = cell(bounds.minX); x <= cell(bounds.maxX); x += 1) {
    for (let y = cell(bounds.minY); y <= cell(bounds.maxY); y += 1) {
      const key = cellKey(x, y)
      const bucket = cells.get(key)
      if (bucket) bucket.push(bounds)
      else cells.set(key, [bounds])
    }
  }
}

function removeBoundsFromCells(cells: Map<string, CardBounds[]>, bounds: CardBounds): void {
  for (let x = cell(bounds.minX); x <= cell(bounds.maxX); x += 1) {
    for (let y = cell(bounds.minY); y <= cell(bounds.maxY); y += 1) {
      const key = cellKey(x, y)
      const bucket = cells.get(key)
      if (!bucket) continue
      const at = bucket.indexOf(bounds)
      if (at !== -1) bucket.splice(at, 1)
      if (bucket.length === 0) cells.delete(key)
    }
  }
}

export const ZOOM_FLOOR_FIT_FRACTION = 0.5
export const ZOOM_FLOOR_MIN = 0.05
export const ZOOM_FLOOR_MAX = 0.5

export function contentAwareMinZoom(cards: readonly Card[], viewportSize: BoardViewportSize): number {
  if (!cards.length) return ZOOM_FLOOR_MAX
  const viewportWidth = Number.isFinite(viewportSize.width) ? Math.max(1, viewportSize.width) : 1
  const viewportHeight = Number.isFinite(viewportSize.height) ? Math.max(1, viewportSize.height) : 1

  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const card of cards) {
    const size = renderedCardSize(card)
    minX = Math.min(minX, card.position.x)
    minY = Math.min(minY, card.position.y)
    maxX = Math.max(maxX, card.position.x + size.width)
    maxY = Math.max(maxY, card.position.y + size.height)
  }

  const boardWidth = Math.max(1, maxX - minX)
  const boardHeight = Math.max(1, maxY - minY)
  const fitZoom = Math.min(viewportWidth / boardWidth, viewportHeight / boardHeight)
  const floor = fitZoom * ZOOM_FLOOR_FIT_FRACTION
  return Math.min(ZOOM_FLOOR_MAX, Math.max(ZOOM_FLOOR_MIN, floor))
}

export function renderedCardSize(card: Card): { width: number; height: number } {
  return cardFootprint(card)
}

export function resolvedCardSize(
  card: Card,
  measuredSize?: { width: number; height: number },
): { width: number; height: number } {
  if (
    measuredSize &&
    Number.isFinite(measuredSize.width) &&
    Number.isFinite(measuredSize.height) &&
    measuredSize.width > 0 &&
    measuredSize.height > 0
  ) {
    return measuredSize
  }
  return renderedCardSize(card)
}

function cardBounds(card: Card, order: number): CardBounds {
  const size = renderedCardSize(card)
  return {
    card,
    minX: card.position.x,
    maxX: card.position.x + size.width,
    minY: card.position.y,
    maxY: card.position.y + size.height,
    order,
  }
}

function viewportBounds(viewport: BoardViewport, viewportSize: BoardViewportSize, marginPx: number) {
  const safeZoom = Number.isFinite(viewport.zoom) ? Math.max(0.01, viewport.zoom) : 1
  const margin = marginPx / safeZoom
  return {
    minX: (0 - viewport.x) / safeZoom - margin,
    maxX: (viewportSize.width - viewport.x) / safeZoom + margin,
    minY: (0 - viewport.y) / safeZoom - margin,
    maxY: (viewportSize.height - viewport.y) / safeZoom + margin,
  }
}

function intersects(a: Pick<CardBounds, 'minX' | 'maxX' | 'minY' | 'maxY'>, b: ReturnType<typeof viewportBounds>) {
  return a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY
}

function cell(value: number): number {
  return Math.floor(value / GRID_SIZE)
}

function cellKey(x: number, y: number): string {
  return `${x}:${y}`
}

function pushConnection(map: Map<string, IndexedConnection[]>, cardId: string, connection: IndexedConnection) {
  const bucket = map.get(cardId)
  if (bucket) bucket.push(connection)
  else map.set(cardId, [connection])
}

function enclosedConnectionsForCards(
  cards: readonly Card[],
  connectionsByCardId: Map<string, IndexedConnection[]>,
  instrumentation: ConnectionPlanInstrumentation = {},
): Connection[] {
  const visibleCardIds = new Set(cards.map((card) => card.id))
  const visibleConnections = new Map<string, Connection>()

  for (const cardId of visibleCardIds) {
    instrumentation.countBucketRead?.()
    for (const { connection } of connectionsByCardId.get(cardId) ?? []) {
      instrumentation.countConnectionCandidate?.()
      if (visibleCardIds.has(connection.from.cardId) && visibleCardIds.has(connection.to.cardId)) {
        visibleConnections.set(connection.id, connection)
      }
    }
  }

  return [...visibleConnections.values()]
}

function touchingConnectionsForCards(
  cards: readonly Card[],
  connectionsByCardId: Map<string, IndexedConnection[]>,
  {
    maxConnections = Number.POSITIVE_INFINITY,
    countAllCandidates = true,
    countBucketRead,
    countConnectionCandidate,
  }: ConnectionPlanInstrumentation & {
    maxConnections?: number
    countAllCandidates?: boolean
  } = {},
): { connections: Connection[]; candidateCount: number } {
  const mark = Symbol()
  let candidateCount = 0
  const connections: Connection[] = []

  for (const card of cards) {
    countBucketRead?.()
    for (const { connection, visit } of connectionsByCardId.get(card.id) ?? []) {
      countConnectionCandidate?.()
      if (visit.last === mark) continue
      visit.last = mark
      candidateCount += 1
      if (connections.length < maxConnections) {
        connections.push(connection)
        if (!countAllCandidates && connections.length >= maxConnections) {
          return { connections, candidateCount: connections.length }
        }
      }
    }
  }

  return { connections, candidateCount }
}

type ConnectionPlanInstrumentation = {
  countBucketRead?: () => void
  countConnectionCandidate?: () => void
}
