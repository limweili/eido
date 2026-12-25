import type { BoardViewport } from './renderPlanning'
import {
  paintedConnectionBadgeGeometry,
  type ConnectionEndpoints,
  type PaintedConnectionBadgeGeometryOptions,
} from './zoomChrome'

function safeZoom(zoom: number): number {
  return Number.isFinite(zoom) ? Math.max(0.01, zoom) : 1
}

export const CONNECTION_BADGE_MIN_ZOOM = 0.04

export function connectionBadgeLimitForZoom(zoom: number): number {
  if (zoom < 0.12) return 1200
  if (zoom < 0.3) return 320
  return 32
}

export function connectionBadgePaintedAtIndex(paintedIndex: number, zoom: number): boolean {
  return zoom >= CONNECTION_BADGE_MIN_ZOOM && paintedIndex < connectionBadgeLimitForZoom(zoom)
}

export function pointHitsConnectionBadge(
  endpoints: ConnectionEndpoints,
  zoom: number,
  pointX: number,
  pointY: number,
  options: PaintedConnectionBadgeGeometryOptions = {},
): boolean {
  const badge = paintedConnectionBadgeGeometry(endpoints, safeZoom(zoom), options)
  const dx = pointX - badge.center.x
  const dy = pointY - badge.center.y
  return dx * dx + dy * dy <= badge.radius * badge.radius
}

export function connectionBadgeFlowAnchor(
  endpoints: ConnectionEndpoints,
  viewport: BoardViewport,
): { x: number; y: number } {
  const zoom = safeZoom(viewport.zoom)
  const badge = paintedConnectionBadgeGeometry(endpoints, zoom)
  return {
    x: (badge.center.x - viewport.x) / zoom,
    y: (badge.center.y - viewport.y) / zoom,
  }
}
