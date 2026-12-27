import type { BoardCommitState } from '../commitFunnel'
import { canJoinGroup } from '../cardPlacement'
import type { HistoryBoardState } from '../history'
import type { Card, Connection, IntentLogEventDraft, Output } from '../types'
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

export function planCardDeletion(
  board: HistoryBoardState,
  cardIds: readonly string[],
  connectionIds: readonly string[],
) {
  const requestedCardIds = new Set(cardIds)
  const requestedConnectionIds = new Set(connectionIds)
  const requestedCards = new Map(
    board.cards.filter((card) => requestedCardIds.has(card.id)).map((card) => [card.id, card]),
  )
  const deletions = new Map<string, CardDeletion>()
  for (const id of requestedCardIds) {
    const card = requestedCards.get(id)
    if (!card) continue
    deletions.set(id, {
      order: deletions.size,
      card,
      connections: [],
      outputs: [],
      ...(card.kind === 'group' ? { memberIds: [] } : {}),
    })
  }

  for (const card of board.cards) {
    const group = card.groupId ? deletions.get(card.groupId) : undefined
    if (!group?.memberIds) continue
    const own = deletions.get(card.id)
    if (own && own.order < group.order) continue
    if (canJoinGroup(card)) group.memberIds.push(card.id)
    if (own && own !== group) own.card = withoutGroup(card)
  }

  const connections: Connection[] = []
  for (const connection of board.connections) {
    const from = deletions.get(connection.from.cardId)
    const to = deletions.get(connection.to.cardId)
    const owner = from && to ? (from.order <= to.order ? from : to) : from ?? to
    if (owner) owner.connections.push(connection)
    else if (requestedConnectionIds.has(connection.id)) connections.push(connection)
  }
  for (const output of board.outputs) deletions.get(output.resultCardId)?.outputs.push(output)

  const removedConnectionIds = new Set(connections.map((connection) => connection.id))
  let removesOutput = false
  for (const deletion of deletions.values()) {
    for (const connection of deletion.connections) removedConnectionIds.add(connection.id)
    if (deletion.outputs.length) removesOutput = true
  }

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
    ...connections.map((connection) => ({
      type: 'connection.deleted' as const,
      connectionId: connection.id,
      data: { connection: cloneForLog(connection) },
    })),
  ]

  const apply = (draft: BoardCommitState, base: Readonly<BoardCommitState>) => {
    draft.cards = base.cards
      .filter((card) => !deletions.has(card.id))
      .map((card) => card.groupId && deletions.get(card.groupId)?.memberIds ? withoutGroup(card) : card)
    if (removedConnectionIds.size) {
      draft.connections = base.connections.filter((connection) => !removedConnectionIds.has(connection.id))
    }
    if (removesOutput) {
      draft.outputs = base.outputs.filter((output) => !deletions.has(output.resultCardId))
    }
    if (base.highlights.some((highlight) => deletions.has(highlight.cardId))) {
      draft.highlights = base.highlights.filter((highlight) => !deletions.has(highlight.cardId))
    }
  }

  return { events, apply }
}
