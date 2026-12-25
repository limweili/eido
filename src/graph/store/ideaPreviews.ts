import { isAgentUnadoptedCard } from '../cardAuthorship'
import { cardFootprint } from '../cardOrganization'
import type { Card, Connection, IdeaSummary, SavedBoard } from '../types'
import type { IdeaVisualPreview, IdeaVisualPreviewCard, IdeaVisualPreviewConnection } from './types'

const IDEA_VISUAL_PREVIEW_MAX_CARDS = 200
const IDEA_VISUAL_PREVIEW_MAX_CONNECTIONS = 240

export function deriveIdeaVisualPreview(
  board: Readonly<{ cards: readonly Card[]; connections?: readonly Connection[] }>,
): IdeaVisualPreview {
  const previewCards: IdeaVisualPreviewCard[] = []
  const includedIds = new Set<string>()
  for (const card of board.cards) {
    if (card.kind === 'title') continue
    if (previewCards.length >= IDEA_VISUAL_PREVIEW_MAX_CARDS) break
    const size = cardFootprint(card)
    const agentUnadopted = isAgentUnadoptedCard(card)
    includedIds.add(card.id)
    previewCards.push({
      id: card.id,
      x: card.position.x,
      y: card.position.y,
      w: size.width,
      h: size.height,
      kind: card.kind,
      ...(card.headerColor ? { color: card.headerColor } : {}),
      ...(agentUnadopted ? { agentUnadopted: true } : {}),
    })
  }
  const previewConnections: IdeaVisualPreviewConnection[] = []
  if (board.connections && board.connections.length > 0 && includedIds.size > 1) {
    for (const connection of board.connections) {
      if (previewConnections.length >= IDEA_VISUAL_PREVIEW_MAX_CONNECTIONS) break
      if (!includedIds.has(connection.from.cardId) || !includedIds.has(connection.to.cardId)) {
        continue
      }
      previewConnections.push({
        fromId: connection.from.cardId,
        toId: connection.to.cardId,
        strength: connection.strength,
        polarity: connection.polarity,
        ...(connection.role ? { role: connection.role } : {}),
      })
    }
  }
  return {
    cardCount: board.cards.length,
    cards: previewCards,
    ...(previewConnections.length > 0 ? { connections: previewConnections } : {}),
  }
}

export function buildIdeaVisualPreviewsFromBoards(
  boards: Readonly<Record<string, SavedBoard>>,
  ideas: readonly IdeaSummary[],
  activeIdeaId?: string,
  activeBoard?: Readonly<{ cards: readonly Card[]; connections?: readonly Connection[] }>,
): Record<string, IdeaVisualPreview> {
  const previews: Record<string, IdeaVisualPreview> = {}
  for (const idea of ideas) {
    if (idea.id === activeIdeaId && activeBoard) {
      previews[idea.id] = deriveIdeaVisualPreview(activeBoard)
      continue
    }
    const board = boards[idea.id]
    if (board) previews[idea.id] = deriveIdeaVisualPreview(board)
  }
  return previews
}
