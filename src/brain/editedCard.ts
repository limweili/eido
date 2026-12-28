import { cardById, membersOf } from '../graph/graphHelpers'
import type { Card, SavedBoard } from '../graph/types'
import { contextText } from './compiler'
import { groupContentMembers, groupDigestInput, groupPromptForEditing, groupRelationshipText } from './groupDigestFreshness'

const fileIdsOf = (cards: readonly Card[]) => cards.map(({ assets }) => assets?.map(({ id }) => id) ?? [])

function contentOf(board: SavedBoard, card: Card): string {
  if (card.kind !== 'group') return JSON.stringify([contextText(board, card), fileIdsOf([card])])
  const members = groupContentMembers(membersOf(board, card.id))
  return JSON.stringify([
    card.title,
    groupPromptForEditing(card),
    groupDigestInput(board, card, members),
    groupRelationshipText(board, card, members),
    fileIdsOf(members),
  ])
}

export function editedCard(before: SavedBoard, after: SavedBoard, cardIds: readonly string[]): Card | undefined {
  for (const cardId of cardIds) {
    const earlier = cardById(before, cardId)
    const current = cardById(after, cardId)
    if (earlier && current && contentOf(before, earlier) !== contentOf(after, current)) return current
  }
  return undefined
}
