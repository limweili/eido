import { memo, useMemo } from 'react'
import type {
  IdeaVisualPreview,
  IdeaVisualPreviewCard,
} from '../graph/store'
import {
  CONNECTION_LIGHT_STROKE_WIDTH,
  connectionAppearance,
} from './connections/connectionAppearance'
import {
  CSS_OVERVIEW_PALETTE,
  resolveOverviewCardPaint,
} from './overviewCardPaint'

export type BoardMiniPreviewCard = IdeaVisualPreviewCard
export type BoardMiniPreviewData = IdeaVisualPreview

const VIEW_W = 320
const VIEW_H = 200
const PAD_X = 20
const PAD_Y = 16
const MAX_PREVIEW_CARDS = 200
const MAX_PREVIEW_CONNECTIONS = 240
const MAX_SCALE = 0.22
const MIN_RECT_W = 4
const MIN_RECT_H = 3

type ProjectedRect = Readonly<{
  card: BoardMiniPreviewCard
  x: number
  y: number
  w: number
  h: number
}>

export const BoardMiniPreview = memo(function BoardMiniPreview({
  preview,
}: {
  preview?: BoardMiniPreviewData
}) {
  const palette = CSS_OVERVIEW_PALETTE

  const drawableCards = useMemo(() => {
    const raw = preview?.cards ?? []
    const next: BoardMiniPreviewCard[] = []
    for (const card of raw) {
      if (card.kind === 'title') continue
      next.push(card)
      if (next.length >= MAX_PREVIEW_CARDS) break
    }
    return next
  }, [preview?.cards])

  if (drawableCards.length === 0) {
    return (
      <div className="board-mini-preview board-mini-preview--empty" aria-hidden="true">
        <svg className="board-mini-preview__svg" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}>
          <rect
            x={(VIEW_W - 76) / 2}
            y={(VIEW_H - 48) / 2}
            width={76}
            height={48}
            rx={4}
            fill="none"
            stroke={palette.board.gridDot}
            strokeWidth={1.25}
            strokeDasharray="4 4"
          />
        </svg>
      </div>
    )
  }

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const card of drawableCards) {
    const w = Math.max(40, card.w)
    const h = Math.max(30, card.h)
    if (card.x < minX) minX = card.x
    if (card.y < minY) minY = card.y
    if (card.x + w > maxX) maxX = card.x + w
    if (card.y + h > maxY) maxY = card.y + h
  }

  const spanW = Math.max(1, maxX - minX)
  const spanH = Math.max(1, maxY - minY)
  const innerW = VIEW_W - PAD_X * 2
  const innerH = VIEW_H - PAD_Y * 2
  const scale = Math.min(innerW / spanW, innerH / spanH, MAX_SCALE)
  const offsetX = PAD_X + (innerW - spanW * scale) / 2
  const offsetY = PAD_Y + (innerH - spanH * scale) / 2

  const groups: ProjectedRect[] = []
  const cards: ProjectedRect[] = []
  const rectById = new Map<string, ProjectedRect>()

  for (const card of drawableCards) {
    const projected: ProjectedRect = {
      card,
      x: offsetX + (card.x - minX) * scale,
      y: offsetY + (card.y - minY) * scale,
      w: Math.max(MIN_RECT_W, Math.max(40, card.w) * scale),
      h: Math.max(MIN_RECT_H, Math.max(30, card.h) * scale),
    }
    if (card.id) rectById.set(card.id, projected)
    if (card.kind === 'group') {
      groups.push(projected)
    } else {
      cards.push(projected)
    }
  }

  const connections = (preview?.connections ?? []).slice(0, MAX_PREVIEW_CONNECTIONS)

  const renderCardRect = (item: ProjectedRect, key: string) => {
    const paint = resolveOverviewCardPaint(
      {
        kind: item.card.kind,
        headerColor: item.card.color,
        agentUnadopted: item.card.agentUnadopted,
      },
      palette,
    )
    const rx = Math.min(item.card.kind === 'group' ? 4 : 3.5, Math.max(1.2, item.h / 3))
    return (
      <rect
        key={key}
        x={item.x}
        y={item.y}
        width={item.w}
        height={item.h}
        rx={rx}
        fill={paint.fill}
        stroke={paint.stroke}
        strokeWidth={1}
        strokeDasharray={paint.dashed ? '3.5 3.5' : undefined}
      />
    )
  }

  return (
    <div className="board-mini-preview" aria-hidden="true">
      <svg className="board-mini-preview__svg" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}>
        {groups.map((item, index) => renderCardRect(item, `g-${item.card.id ?? index}`))}

        {connections.map((connection, index) => {
          const source = rectById.get(connection.fromId)
          const target = rectById.get(connection.toId)
          if (!source || !target) return null
          const sourceX = source.x + source.w
          const sourceY = source.y + source.h / 2
          const targetX = target.x
          const targetY = target.y + target.h / 2
          const curve = Math.max(6, Math.min(36, Math.abs(targetX - sourceX) * 0.36))
          const appearance = connectionAppearance({
            strength: connection.strength,
            polarity: connection.polarity,
            role: connection.role ?? 'feeds',
          })
          const color = palette.connections[appearance.colorRole]
          const isDotted = appearance.dash.length > 0
          const strokeWidth =
            appearance.strokeWidth <= CONNECTION_LIGHT_STROKE_WIDTH ? 0.95 : 1.15
          const arrowLength = 4
          const arrowHalfHeight = 2.1

          return (
            <g key={`c-${index}`} opacity={appearance.opacity}>
              <path
                d={`M ${sourceX} ${sourceY} C ${sourceX + curve} ${sourceY}, ${targetX - curve} ${targetY}, ${targetX} ${targetY}`}
                fill="none"
                stroke={color}
                strokeWidth={strokeWidth}
                strokeLinecap="round"
                strokeDasharray={isDotted ? '2.2 2.4' : undefined}
              />
              <polygon
                points={`${targetX},${targetY} ${targetX - arrowLength},${targetY - arrowHalfHeight} ${targetX - arrowLength},${targetY + arrowHalfHeight}`}
                fill={color}
              />
            </g>
          )
        })}

        {cards.map((item, index) => renderCardRect(item, `n-${item.card.id ?? index}`))}
      </svg>
    </div>
  )
})
