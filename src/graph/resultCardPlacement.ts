import type { Card } from './types'
import { defaultCardFootprint } from './cardOrganization'

const RESULT_FOOTPRINT = defaultCardFootprint('result')
const RESULT_WIDTH = RESULT_FOOTPRINT.width
const RESULT_HEIGHT = RESULT_FOOTPRINT.height
const CLEARANCE = 30
const DEFAULT_RESULT_FLOW_GAP = CLEARANCE * 3
const MAX_LOCAL_RINGS = 8

type Rect = { x: number; y: number; width: number; height: number }
type GridPoint = { column: number; row: number }

export type ResultPlacementContext = {
  viewport?: Rect
  measuredCardSizesById?: ReadonlyMap<string, { width: number; height: number }>
}

function cardRect(
  card: Card,
  measuredCardSizesById?: ReadonlyMap<string, { width: number; height: number }>,
): Rect {
  const measured = measuredCardSizesById?.get(card.id)
  const fallback = defaultCardFootprint(card.kind)
  return {
    x: card.position.x,
    y: card.position.y,
    width: card.size?.width ?? measured?.width ?? fallback.width,
    height: card.size?.height ?? measured?.height ?? fallback.height,
  }
}

function conflictsWithClearance(candidate: Rect, occupied: Rect) {
  return (
    candidate.x < occupied.x + occupied.width + CLEARANCE &&
    candidate.x + candidate.width + CLEARANCE > occupied.x &&
    candidate.y < occupied.y + occupied.height + CLEARANCE &&
    candidate.y + candidate.height + CLEARANCE > occupied.y
  )
}

function candidatePosition(source: Rect, { column, row }: GridPoint) {
  const x =
    column > 0
      ? source.x + source.width + DEFAULT_RESULT_FLOW_GAP + (column - 1) * (RESULT_WIDTH + CLEARANCE)
      : column < 0
        ? source.x - RESULT_WIDTH - CLEARANCE + (column + 1) * (RESULT_WIDTH + CLEARANCE)
        : source.x
  const y =
    row > 0
      ? source.y + source.height + CLEARANCE + (row - 1) * (RESULT_HEIGHT + CLEARANCE)
      : row < 0
        ? source.y - RESULT_HEIGHT - CLEARANCE + (row + 1) * (RESULT_HEIGHT + CLEARANCE)
        : source.y
  return { x, y }
}

function candidateDistance(source: Rect, position: { x: number; y: number }) {
  const x = position.x + RESULT_WIDTH / 2 - (source.x + source.width / 2)
  const y = position.y + RESULT_HEIGHT / 2 - (source.y + source.height / 2)
  return x * x + y * y
}

function directionPriority({ column, row }: GridPoint) {
  if (column > 0 && row === 0) return 0
  if (column === 0 && row > 0) return 1
  if (column < 0 && row === 0) return 2
  if (column === 0 && row < 0) return 3
  return 4
}

function insideViewport(position: { x: number; y: number }, viewport: Rect) {
  return (
    position.x >= viewport.x &&
    position.y >= viewport.y &&
    position.x + RESULT_WIDTH <= viewport.x + viewport.width &&
    position.y + RESULT_HEIGHT <= viewport.y + viewport.height
  )
}

function viewportRingLimit(source: Rect, viewport: Rect) {
  const horizontalReach = Math.max(
    Math.abs(source.x - viewport.x),
    Math.abs(source.x - (viewport.x + viewport.width)),
  )
  const verticalReach = Math.max(
    Math.abs(source.y - viewport.y),
    Math.abs(source.y - (viewport.y + viewport.height)),
  )
  return Math.min(
    64,
    Math.max(
      1,
      Math.ceil(horizontalReach / (RESULT_WIDTH + CLEARANCE)),
      Math.ceil(verticalReach / (RESULT_HEIGHT + CLEARANCE)),
    ) + 2,
  )
}

function ringCandidates(source: Rect, ring: number) {
  const candidates: Array<GridPoint & { position: { x: number; y: number }; distance: number }> = []
  for (let column = -ring; column <= ring; column += 1) {
    const step = Math.abs(column) === ring ? 1 : 2 * ring
    for (let row = -ring; row <= ring; row += step) {
      const point = { column, row }
      const position = candidatePosition(source, point)
      candidates.push({ ...point, position, distance: candidateDistance(source, position) })
    }
  }
  return candidates.sort(
    (a, b) =>
      directionPriority(a) - directionPriority(b) ||
      a.distance - b.distance ||
      a.row - b.row ||
      a.column - b.column,
  )
}

export function findResultCardPosition(
  cards: readonly Card[],
  source: Card,
  context: ResultPlacementContext = {},
) {
  const sourceRect = cardRect(source, context.measuredCardSizesById)
  const occupied = cards.map((card) => cardRect(card, context.measuredCardSizesById))
  const preferredRight = candidatePosition(sourceRect, { column: 1, row: 0 })
  const preferredRightRect = {
    ...preferredRight,
    width: RESULT_WIDTH,
    height: RESULT_HEIGHT,
  }
  if (!occupied.some((existing) => conflictsWithClearance(preferredRightRect, existing))) {
    return preferredRight
  }
  function firstFit(limit: number, viewport?: Rect) {
    for (let ring = 1; ring <= limit; ring++) {
      for (const { position } of ringCandidates(sourceRect, ring)) {
        if (viewport && !insideViewport(position, viewport)) continue
        const rect = { ...position, width: RESULT_WIDTH, height: RESULT_HEIGHT }
        if (!occupied.some((existing) => conflictsWithClearance(rect, existing))) return position
      }
    }
  }
  if (context.viewport) {
    const visible = firstFit(viewportRingLimit(sourceRect, context.viewport), context.viewport)
    if (visible) return visible
  }
  const local = firstFit(MAX_LOCAL_RINGS)
  if (local) return local

  const rightmost = occupied.reduce(
    (maximum, rect) => Math.max(maximum, rect.x + rect.width),
    sourceRect.x + sourceRect.width,
  )
  return { x: rightmost + CLEARANCE, y: sourceRect.y }
}
