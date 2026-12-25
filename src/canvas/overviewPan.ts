import type { Card } from '../graph/types'
import type { PaintedConnection } from './boardScene'
import { resolvedCardSize, type BoardRenderIndex, type BoardViewport } from './renderPlanning'

const PAN_MARGIN_PX = 96
const MAX_PAN_PIXELS = 8 * 1024 * 1024

type Size = { width: number; height: number }
type PanView = Size & {
  renderIndex: BoardRenderIndex
  viewport: BoardViewport
  ratio: number
  cards: readonly Card[]
  connections: readonly PaintedConnection[]
  measuredCardSizesById: ReadonlyMap<string, Size>
  selectedCardIds: ReadonlySet<string>
  hoveredCardId?: string | null
  hoveredConnectionId?: string | null
  paintIdentity: string
  fontRevision: number
}

type ConnectionCounts = { connections: number; badges: number; omittedBadges: number }

type PanSnapshot = {
  view: PanView
  visible: ReadonlySet<string>
  counts: ConnectionCounts
  captured: boolean
}

export function outsideOverview(
  x: number, y: number, width: number, height: number, viewportWidth: number, viewportHeight: number,
) {
  return x > viewportWidth || y > viewportHeight || x + width < 0 || y + height < 0
}

function translation(previous: PanSnapshot, next: PanView) {
  const old = previous.view
  if (
    next.renderIndex !== old.renderIndex ||
    next.viewport.zoom !== old.viewport.zoom ||
    next.ratio !== old.ratio || next.width !== old.width || next.height !== old.height ||
    next.paintIdentity !== old.paintIdentity || next.fontRevision !== old.fontRevision ||
    next.measuredCardSizesById !== old.measuredCardSizesById ||
    next.hoveredCardId !== old.hoveredCardId || next.hoveredConnectionId !== old.hoveredConnectionId ||
    next.selectedCardIds.size !== old.selectedCardIds.size ||
    next.connections.length !== old.connections.length || next.cards.length !== old.cards.length
  ) return

  const dx = (next.viewport.x - old.viewport.x) * next.ratio
  const dy = (next.viewport.y - old.viewport.y) * next.ratio
  if (Math.abs(dx - Math.round(dx)) > 1e-8 || Math.abs(dy - Math.round(dy)) > 1e-8) return
  for (const id of next.selectedCardIds) if (!old.selectedCardIds.has(id)) return
  for (let i = 0; i < next.connections.length; i += 1) {
    if (next.connections[i].connection !== old.connections[i].connection) return
  }
  const { x, y, zoom } = next.viewport
  for (let i = 0; i < next.cards.length; i += 1) {
    const card = next.cards[i]
    if (card !== old.cards[i]) return
    const size = resolvedCardSize(card, next.measuredCardSizesById.get(card.id))
    const outside = outsideOverview(
      card.position.x * zoom + x, card.position.y * zoom + y,
      size.width * zoom, size.height * zoom, next.width, next.height,
    )
    if (outside === previous.visible.has(card.id)) return
  }
  return { x: Math.round(dx), y: Math.round(dy) }
}

function blit(target: CanvasRenderingContext2D, source: HTMLCanvasElement, x: number, y: number) {
  target.save()
  target.setTransform(1, 0, 0, 1, 0, 0)
  target.drawImage(source, x, y)
  target.restore()
}

type PanPaint = {
  context: CanvasRenderingContext2D
  replay?: ConnectionCounts
  finish?: (visible: ReadonlySet<string>, counts: ConnectionCounts) => void
}

export function createOverviewPanCache() {
  let canvas: HTMLCanvasElement | undefined
  let last: PanSnapshot | undefined

  function reset() {
    last = undefined
    if (canvas) {
      canvas.width = 0
      canvas.height = 0
    }
    canvas = undefined
  }

  function begin(target: CanvasRenderingContext2D, view: PanView): PanPaint | undefined {
    const pad = Math.ceil(PAN_MARGIN_PX * view.ratio)
    const width = target.canvas.width + 2 * pad
    const height = target.canvas.height + 2 * pad
    if (width * height > MAX_PAN_PIXELS) {
      reset()
      return
    }

    const delta = last && translation(last, view)
    if (delta && last?.captured && canvas && Math.abs(delta.x) <= pad && Math.abs(delta.y) <= pad) {
      blit(target, canvas, delta.x - pad, delta.y - pad)
      return { context: target, replay: last.counts }
    }

    last = undefined
    let surface: CanvasRenderingContext2D | null = null
    if (delta) {
      canvas ??= document.createElement('canvas')
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      surface = canvas.getContext('2d')
      if (surface) {
        surface.setTransform(1, 0, 0, 1, 0, 0)
        surface.clearRect(0, 0, width, height)
        surface.setTransform(view.ratio, 0, 0, view.ratio, pad, pad)
      }
    }
    return {
      context: surface ?? target,
      finish(visible, counts) {
        if (surface) blit(target, surface.canvas, -pad, -pad)
        last = {
          view: { ...view, selectedCardIds: new Set(view.selectedCardIds) },
          visible,
          counts,
          captured: Boolean(surface),
        }
      },
    }
  }

  return { begin, reset }
}
