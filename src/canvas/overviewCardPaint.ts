import type { CardKind } from '../graph/types'
import { GROUP_CARD_SURFACE_OPACITY, type PainterPalette } from '../ui/tokens'

export type OverviewCardPaint = {
  fill: string
  stroke: string
  label: string
  dashed: boolean
  silhouetteFill?: string
  selectedSilhouetteFill?: string
}

export type OverviewCardPaintInput = Readonly<{
  kind: CardKind
  headerColor?: string
  agentUnadopted?: boolean
  unreadable?: boolean
}>

export function isHexColor(color: string): boolean {
  return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(color)
}

export function withAlpha(hex: string, alpha: number): string {
  const normalized = hex.trim()
  if (!isHexColor(normalized)) return normalized
  const expanded =
    normalized.length === 4
      ? `#${normalized[1]}${normalized[1]}${normalized[2]}${normalized[2]}${normalized[3]}${normalized[3]}`
      : normalized
  const value = Number.parseInt(expanded.slice(1), 16)
  const red = (value >> 16) & 255
  const green = (value >> 8) & 255
  const blue = value & 255
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`
}

export type OverviewCardPalette = Readonly<{
  board: Readonly<{ gridDot: string }>
  cards: PainterPalette['cards']
  connections: PainterPalette['connections']
  agentUnadoptedAccent: string
  label: Readonly<{ ink: string }>
}>

export const CSS_OVERVIEW_PALETTE: OverviewCardPalette = {
  board: {
    gridDot: 'var(--e-grid-dot)',
  },
  cards: {
    note: { fill: 'var(--e-surface-card)', stroke: 'var(--e-line-surface)' },
    ask: { fill: 'var(--e-surface-card)', stroke: 'var(--e-line-surface)' },
    result: { fill: 'var(--e-surface-card)', stroke: 'var(--e-line-surface)' },
    title: { fill: 'var(--e-surface-card)', stroke: 'var(--e-line-surface)' },
    group: { fill: 'var(--e-surface-card)', stroke: 'var(--e-line-surface)' },
    mod: {
      fill: 'color-mix(in srgb, var(--e-mod) 12%, var(--e-surface-card))',
      stroke: 'var(--e-mod)',
    },
    conversation: {
      fill: 'color-mix(in srgb, var(--e-convo) 12%, var(--e-surface-card))',
      stroke: 'var(--e-convo)',
    },
  },
  connections: {
    helps: 'var(--e-go)',
    avoid: 'var(--e-avoid)',
    modifies: 'var(--e-mod)',
  },
  agentUnadoptedAccent: 'var(--e-agent-unadopted-accent)',
  label: {
    ink: 'var(--e-ink)',
  },
}

export function resolveOverviewCardPaint(
  card: OverviewCardPaintInput,
  palette: Pick<OverviewCardPalette, 'cards' | 'agentUnadoptedAccent' | 'label'>,
): OverviewCardPaint {
  const agentUnadopted = Boolean(card.agentUnadopted)
  const customHeader = card.headerColor?.trim()
  if (customHeader && isHexColor(customHeader)) {
    return {
      fill: withAlpha(customHeader, 0.16),
      stroke: agentUnadopted ? palette.agentUnadoptedAccent : customHeader,
      label: customHeader,
      dashed: agentUnadopted || card.kind === 'group',
    }
  }

  const semantic =
    card.kind === 'askAi'
      ? palette.cards.ask
      : card.kind === 'note'
        ? palette.cards.note
        : palette.cards[card.kind]
  const semanticLabel =
    card.kind === 'mod' || card.kind === 'conversation' ? semantic.stroke : palette.label.ink
  return {
    ...semantic,
    stroke: agentUnadopted ? palette.agentUnadoptedAccent : semantic.stroke,
    label: card.unreadable ? withAlpha(semanticLabel, 0.6) : semanticLabel,
    dashed: agentUnadopted || card.unreadable || card.kind === 'group',
    ...(card.unreadable ? { fill: withAlpha(semantic.fill, 0.5) } : {}),
    ...(card.kind === 'group'
      ? {
          silhouetteFill: withAlpha(semantic.fill, GROUP_CARD_SURFACE_OPACITY.resting),
          selectedSilhouetteFill: withAlpha(semantic.fill, GROUP_CARD_SURFACE_OPACITY.selected),
        }
      : {}),
  }
}
