import {
  bandCrossfade,
  bandLayerOpacities,
  type BandFade,
  type BandLayerOpacities,
  type BandThresholds,
} from './detailBands'
import { CONNECTOR_NODE_METRICS } from '../ui/tokens'

export { bandCrossfade, bandLayerOpacities }
export type { BandFade, BandLayerOpacities, BandThresholds }

export function chromeScreenPx(
  naturalPx: number,
  zoom: number,
  minScreenPx: number,
  maxScreenPx: number,
): number {
  return Math.min(maxScreenPx, Math.max(minScreenPx, naturalPx * zoom))
}

export function handleScaleForZoom(zoom: number): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  const screenDiameter = Math.min(
    CONNECTOR_NODE_METRICS.maxDiameter,
    Math.max(CONNECTOR_NODE_METRICS.diameter, CONNECTOR_NODE_METRICS.diameter * safeZoom),
  )
  return screenDiameter / (CONNECTOR_NODE_METRICS.diameter * safeZoom)
}

export function connectorHitScaleForZoom(zoom: number): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1
  return 1 / safeZoom
}

const PILL_NATURAL_PX = 20
const PILL_MIN_SCREEN_PX = 12
const PILL_MAX_SCREEN_PX = 40

export function pillScaleForZoom(zoom: number): number {
  return (
    chromeScreenPx(PILL_NATURAL_PX, zoom, PILL_MIN_SCREEN_PX, PILL_MAX_SCREEN_PX) /
    (PILL_NATURAL_PX * zoom)
  )
}

export type ScreenFrame = {
  x: number
  y: number
  width: number
  height: number
}

export type PortPoint = { x: number; y: number }

export type PortGeometry = {
  left: PortPoint
  right: PortPoint
  radius: number
}

export function paintedPortGeometry(frame: ScreenFrame): PortGeometry {
  const midY = frame.y + frame.height / 2
  return {
    left: { x: frame.x, y: midY },
    right: { x: frame.x + frame.width, y: midY },
    radius: CONNECTOR_NODE_METRICS.diameter / 2,
  }
}

const BADGE_NATURAL_PX = 14
const BADGE_MIN_SCREEN_PX = 2
const BADGE_MAX_SCREEN_PX = 6

export function paintedBadgeRadius(zoom: number): number {
  return chromeScreenPx(BADGE_NATURAL_PX, zoom, BADGE_MIN_SCREEN_PX, BADGE_MAX_SCREEN_PX)
}

export type ConnectionEndpoints = {
  sourceX: number
  sourceY: number
  targetX: number
  targetY: number
}

export type BadgeGeometry = {
  center: PortPoint
  radius: number
}

export const PAINTED_CONNECTION_BADGE_HOVER_SCALE = 1.35

export type PaintedConnectionBadgeGeometryOptions = Readonly<{
  expanded?: boolean
}>

export function paintedConnectionBadgeGeometry(
  endpoints: ConnectionEndpoints,
  zoom: number,
  { expanded = false }: PaintedConnectionBadgeGeometryOptions = {},
): BadgeGeometry {
  return {
    center: {
      x: (endpoints.sourceX + endpoints.targetX) / 2,
      y: (endpoints.sourceY + endpoints.targetY) / 2,
    },
    radius: paintedBadgeRadius(zoom) * (expanded ? PAINTED_CONNECTION_BADGE_HOVER_SCALE : 1),
  }
}
