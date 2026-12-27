import { isAgentUnadoptedCard } from '../cardAuthorship'
import type { BoardCommitState } from '../commitFunnel'
import { canJoinGroup } from '../cardPlacement'
import type { HistoryBoardState } from '../history'
import type { Card, CardAuthorship, Connection, IntentLogEventDraft, Output } from '../types'
import { cloneForLog } from './cardHelpers'

type CardDeletion = {
  order: number
  card: Card
  connections: Connection[]
  outputs: Output[]
  memberIds?: string[]
}

function withoutGroup(card: Card): Card {
  const { groupId: _groupId, ...ungrouped } = card
  return ungrouped
}

export function cardIdsAdoptedByDeletion(cards: readonly Card[], deletedIds: ReadonlySet<string>): Set<string> {
  const deletedGroupIds = new Set(
    cards.filter((card) => card.kind === 'group' && deletedIds.has(card.id)).map((card) => card.id),
  )
  const adoptedIds = new Set<string>()
  for (const card of cards) {
    if (deletedIds.has(card.id)) {
      adoptedIds.add(card.id)
      if (card.kind !== 'group' && card.groupId) adoptedIds.add(card.groupId)
    } else if (card.groupId && deletedGroupIds.has(card.groupId) && canJoinGroup(card)) {
      adoptedIds.add(card.id)
    }
  }
  return adoptedIds
}

export function planCardDeletion(
  board: HistoryBoardState,
  cardIds: ReadonlySet<string>,
  connectionIds: ReadonlySet<string>,
  userAuthorship: () => CardAuthorship,
) {
  const adoptedIds = cardIdsAdoptedByDeletion(board.cards, cardIds)
  const adopted = (card: Card): Card => (
    adoptedIds.has(card.id) && isAgentUnadoptedCard(card)
      ? { ...card, lastModifiedBy: userAuthorship() }
      : card
  )
  const cardsById = new Map<string, Card>()
  for (const card of board.cards) {
    if (cardIds.has(card.id) && !cardsById.has(card.id)) cardsById.set(card.id, card)
  }
  const deletions = new Map<string, CardDeletion>()
  for (const id of cardIds) {
    const card = cardsById.get(id)
    if (!card) continue
    const group = card.groupId ? deletions.get(card.groupId) : undefined
    deletions.set(id, {
      order: deletions.size,
      card: group?.memberIds ? withoutGroup(adopted(card)) : adopted(card),
      connections: [],
      outputs: [],
      ...(card.kind === 'group' ? { memberIds: [] } : {}),
    })
  }

  for (const card of board.cards) {
    const group = card.groupId ? deletions.get(card.groupId) : undefined
    if (!group?.memberIds || !canJoinGroup(card)) continue
    const own = deletions.get(card.id)
    if (!own || own.order > group.order) group.memberIds.push(card.id)
  }

  const selectedConnections: Connection[] = []
  for (const connection of board.connections) {
    const from = deletions.get(connection.from.cardId)
    const to = deletions.get(connection.to.cardId)
    const owner = from && to ? (from.order <= to.order ? from : to) : from ?? to
    if (owner) owner.connections.push(connection)
    else if (connectionIds.has(connection.id)) selectedConnections.push(connection)
  }
  for (const output of board.outputs) deletions.get(output.resultCardId)?.outputs.push(output)

  const events: IntentLogEventDraft[] = [
    ...[...deletions].map(([cardId, { card, connections, outputs, memberIds }]) => ({
      type: 'card.deleted' as const,
      cardId,
      data: {
        card: cloneForLog(card),
        connections: cloneForLog(connections),
        ...(memberIds ? { memberIds } : {}),
        outputs: cloneForLog(outputs),
      },
    })),
    ...selectedConnections.map((connection) => ({
      type: 'connection.deleted' as const,
      connectionId: connection.id,
      data: { connection: cloneForLog(connection) },
    })),
  ]

  const removesConnection = (connection: Connection) => (
    deletions.has(connection.from.cardId)
    || deletions.has(connection.to.cardId)
    || connectionIds.has(connection.id)
  )
  const apply = (draft: BoardCommitState, base: Readonly<BoardCommitState>) => {
    draft.cards = base.cards
      .filter((card) => !deletions.has(card.id))
      .map((card) => (
        card.groupId && deletions.get(card.groupId)?.memberIds ? withoutGroup(adopted(card)) : adopted(card)
      ))
    if (base.connections.some(removesConnection)) {
      draft.connections = base.connections.filter((connection) => !removesConnection(connection))
    }
    if (base.outputs.some((output) => deletions.has(output.resultCardId))) {
      draft.outputs = base.outputs.filter((output) => !deletions.has(output.resultCardId))
    }
    if (base.highlights.some((highlight) => deletions.has(highlight.cardId))) {
      draft.highlights = base.highlights.filter((highlight) => !deletions.has(highlight.cardId))
    }
  }

  const label = deletions.size > 1
    ? 'Delete cards'
    : [...deletions.values()][0]?.memberIds ? 'Delete group' : 'Delete card'
  return { label, events, apply }
}
