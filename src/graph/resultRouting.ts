import { newId } from '../shared/ids'
import { routesThroughResult } from './contextContracts'
import { resultCardFor } from './graphHelpers'
import { findResultCardPosition, type ResultPlacementContext } from './resultCardPlacement'
import type { Card, Connection, SavedBoard } from './types'

export type EnsuredResult = {
  resultCard: Card
  createdCard?: Card
  createdConnection?: Connection
}

export function feedsConnection(fromCardId: string, toCardId: string): Connection {
  return {
    id: newId('conn'),
    from: { cardId: fromCardId },
    to: { cardId: toCardId },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
  }
}

export function ensureResultCardFor(
  cards: Card[],
  connections: Connection[],
  sourceCardId: string,
  placementContext?: ResultPlacementContext,
): EnsuredResult {
  const existing = resultCardFor({ cards, connections }, sourceCardId)
  if (existing) return { resultCard: existing }
  return createResultCardFor(cards, sourceCardId, placementContext)
}

export function createResultCardFor(
  cards: readonly Card[],
  sourceCardId: string,
  placementContext?: ResultPlacementContext,
): Required<EnsuredResult> {
  const source = cards.find((c) => c.id === sourceCardId)
  const position = source ? findResultCardPosition(cards, source, placementContext) : { x: 0, y: 0 }
  const resultCard: Card = {
    id: newId('result'),
    kind: 'result',
    blocks: [{ id: newId('blk'), text: '' }],
    position,
  }
  return {
    resultCard,
    createdCard: resultCard,
    createdConnection: feedsConnection(sourceCardId, resultCard.id),
  }
}

export function repairAskToAskConnections(board: SavedBoard): SavedBoard {
  const kindById = new Map(board.cards.map((c) => [c.id, c.kind]))
  const routesVia = (cardId: string) => {
    const kind = kindById.get(cardId)
    return kind ? routesThroughResult(kind) : false
  }
  const legacy = board.connections.filter(
    (c) => c.role === 'feeds' && routesVia(c.from.cardId) && routesVia(c.to.cardId),
  )
  if (!legacy.length) return board

  const legacyIds = new Set(legacy.map((c) => c.id))
  let cards = board.cards
  let connections = board.connections.filter((c) => !legacyIds.has(c.id))
  for (const old of legacy) {
    const ensured = ensureResultCardFor(cards, connections, old.from.cardId)
    if (ensured.createdCard) cards = [...cards, ensured.createdCard]
    if (ensured.createdConnection) connections = [...connections, ensured.createdConnection]
    const alreadyRouted = connections.some(
      (c) =>
        c.role === 'feeds' &&
        c.from.cardId === ensured.resultCard.id &&
        c.to.cardId === old.to.cardId,
    )
    if (!alreadyRouted) {
      connections = [...connections, { ...old, from: { cardId: ensured.resultCard.id } }]
    }
  }
  return { ...board, cards, connections }
}
