import { planConnectionAddition, type ConnectionAdditionGraph } from '../graph/connectionAddition'
import type { Card } from '../graph/types'
import { resolvedCardSize, type BoardViewport } from './renderPlanning'
import {
  hitTestSceneCardAtClientPoint,
  nearestSceneCardAtClientPoint,
  samePointerTarget,
  type CanvasPointerTarget,
  type DetailBand,
} from './boardScene'
import { paintedPortGeometry } from './zoomChrome'

export const POINTER_LEAD_RADIUS_PX = 48

export const POINTER_LINGER_MS = 250

const PORT_SEARCH_RADIUS_PX = 8

export function paintedPortsHittable(band: DetailBand): boolean {
  return band !== 'reading'
}

export function canvasPointerPointAtClientPoint({
  candidates,
  viewport,
  viewportRect,
  clientX,
  clientY,
  band,
  leadRadiusPx,
  measuredCardSizeById,
  cardById,
}: {
  candidates: readonly Card[]
  viewport: BoardViewport
  viewportRect: Pick<DOMRect, 'left' | 'top'>
  clientX: number
  clientY: number
  band: DetailBand
  leadRadiusPx: number
  measuredCardSizeById?: (cardId: string) => { width: number; height: number } | undefined
  cardById?: (cardId: string) => Card | undefined
}): CanvasPointerPoint {
  const containedCard = hitTestSceneCardAtClientPoint({
    candidates,
    viewport,
    viewportRect,
    clientX,
    clientY,
    measuredCardSizeById,
    cardById,
  })
  const nearestHit = containedCard
    ? null
    : nearestSceneCardAtClientPoint({
        candidates,
        viewport,
        viewportRect,
        clientX,
        clientY,
        leadRadiusPx: Math.max(leadRadiusPx, PORT_SEARCH_RADIUS_PX),
        measuredCardSizeById,
        cardById,
      })
  const portsPainted = paintedPortsHittable(band)
  const portCard =
    portsPainted && (containedCard ?? (nearestHit && nearestHit.distance <= PORT_SEARCH_RADIUS_PX ? nearestHit.card : null))
  let target: CanvasPointerTarget = { kind: 'none' }
  if (portCard) {
    const port = portAtClientPoint(portCard, viewport, viewportRect, clientX, clientY, measuredCardSizeById)
    if (port) target = { kind: 'card-port', cardId: portCard.id, port }
  }
  if (target.kind === 'none' && containedCard) target = { kind: 'card-body', cardId: containedCard.id }
  const leadCard = containedCard ?? (nearestHit && nearestHit.distance <= leadRadiusPx ? nearestHit.card : null)
  return { target, leadCardId: leadCard?.id ?? null }
}

function portAtClientPoint(
  card: Card,
  viewport: BoardViewport,
  viewportRect: Pick<DOMRect, 'left' | 'top'>,
  clientX: number,
  clientY: number,
  measuredCardSizeById?: (cardId: string) => { width: number; height: number } | undefined,
): 'source' | 'target' | null {
  const safeZoom = Number.isFinite(viewport.zoom) ? Math.max(0.01, viewport.zoom) : 1
  const size = resolvedCardSize(card, measuredCardSizeById?.(card.id))
  const ports = paintedPortGeometry({
    x: card.position.x * safeZoom + viewport.x,
    y: card.position.y * safeZoom + viewport.y,
    width: size.width * safeZoom,
    height: size.height * safeZoom,
  })
  if (ports.radius <= 0) return null
  const pointX = clientX - viewportRect.left
  const pointY = clientY - viewportRect.top
  if (Math.hypot(pointX - ports.right.x, pointY - ports.right.y) <= ports.radius) return 'source'
  if (Math.hypot(pointX - ports.left.x, pointY - ports.left.y) <= ports.radius) return 'target'
  return null
}

export function connectionRulesAllow(
  graph: ConnectionAdditionGraph,
  sourceCardId: string,
  targetCardId: string,
): boolean {
  return planConnectionAddition(graph, sourceCardId, targetCardId) !== null
}

const EMPTY_PARTICIPANT_IDS: ReadonlySet<string> = new Set()

export function stableParticipantIdSet(
  previous: ReadonlySet<string>,
  ids: readonly string[],
): ReadonlySet<string> {
  if (ids.length === previous.size && ids.every((id) => previous.has(id))) return previous
  return ids.length ? new Set(ids) : EMPTY_PARTICIPANT_IDS
}

export type CanvasPointerPoint = {
  target: CanvasPointerTarget
  leadCardId: string | null
}

export type CanvasHoverTracker = {
  pointerMove(clientX: number, clientY: number): void
  pointerDown(): void
  pointerUp(): void
  pointerLeave(): void
  connectStart(sourceCardId: string): void
  connectEnd(clientX: number, clientY: number): void
  dispose(): void
}

export function createCanvasHoverTracker({
  resolvePoint,
  onHoveredCardChange,
  onParticipantIdsChange,
  onPointerTargetChange,
  lingerMs = POINTER_LINGER_MS,
  setTimeoutFn = (fn, ms) => window.setTimeout(fn, ms),
  clearTimeoutFn = (handle) => window.clearTimeout(handle),
}: {
  resolvePoint: (clientX: number, clientY: number) => CanvasPointerPoint | null
  onHoveredCardChange: (cardId: string | null) => void
  onParticipantIdsChange: (ids: ReadonlySet<string>) => void
  onPointerTargetChange?: (target: CanvasPointerTarget) => void
  lingerMs?: number
  setTimeoutFn?: (fn: () => void, ms: number) => number
  clearTimeoutFn?: (handle: number) => void
}): CanvasHoverTracker {
  let target: CanvasPointerTarget = { kind: 'none' }
  let hoveredCardId: string | null = null
  let participantIds = EMPTY_PARTICIPANT_IDS
  let lingerHandle: number | null = null
  let gestureLocked = false
  let connectSourceId: string | null = null

  const clearLinger = () => {
    if (lingerHandle !== null) {
      clearTimeoutFn(lingerHandle)
      lingerHandle = null
    }
  }

  const setHovered = (cardId: string | null) => {
    if (cardId === hoveredCardId) return
    hoveredCardId = cardId
    onHoveredCardChange(cardId)
  }

  const setTarget = (next: CanvasPointerTarget) => {
    if (samePointerTarget(next, target)) return
    target = next
    setHovered(next.kind === 'card-body' || next.kind === 'card-port' ? next.cardId : null)
    onPointerTargetChange?.(next)
  }

  const setParticipants = (ids: readonly string[]) => {
    const next = stableParticipantIdSet(participantIds, ids)
    if (next === participantIds) return
    participantIds = next
    onParticipantIdsChange(next)
  }

  const applyLead = (leadCardId: string | null) => {
    if (leadCardId) {
      clearLinger()
      setParticipants([leadCardId])
      return
    }
    if (!participantIds.size || lingerHandle !== null) return
    lingerHandle = setTimeoutFn(() => {
      lingerHandle = null
      if (!gestureLocked) setParticipants([])
    }, lingerMs)
  }

  return {
    pointerMove(clientX, clientY) {
      if (connectSourceId) {
        const point = resolvePoint(clientX, clientY)
        if (!point) return
        const candidateId =
          point.leadCardId && point.leadCardId !== connectSourceId ? point.leadCardId : null
        setParticipants(candidateId ? [connectSourceId, candidateId] : [connectSourceId])
        return
      }
      if (gestureLocked) return
      const point = resolvePoint(clientX, clientY)
      if (!point) return
      setTarget(point.target)
      applyLead(point.leadCardId)
    },
    pointerDown() {
      gestureLocked = true
      connectSourceId = null
      clearLinger()
    },
    pointerUp() {
      gestureLocked = false
    },
    pointerLeave() {
      if (gestureLocked) return
      setTarget({ kind: 'none' })
      applyLead(null)
    },
    connectStart(sourceCardId) {
      connectSourceId = sourceCardId
      gestureLocked = true
      clearLinger()
      setParticipants([sourceCardId])
    },
    connectEnd(clientX, clientY) {
      if (!connectSourceId) return
      connectSourceId = null
      gestureLocked = false
      const point = resolvePoint(clientX, clientY)
      if (!point) {
        applyLead(null)
        return
      }
      setTarget(point.target)
      applyLead(point.leadCardId)
    },
    dispose() {
      clearLinger()
    },
  }
}
