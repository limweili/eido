import { DEFAULT_COMPRESSION_PROMPT } from '../../brain/groupDigestFreshness'
import { newId } from '../../shared/ids'
import type { Card } from '../types'
import { assignStructuralCardChanges, findDraftItem } from '../commitFunnel'
import { cardUpdateAction, groupMembersReorderedAction } from '../history'
import { canJoinGroup, reconcileGroupMembership } from '../cardPlacement'
import type { SetGraph, GetGraph } from './types'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import { enclosingGroupFrame, groupMembershipChanges, cloneForLog } from './cardHelpers'

export type GroupActions = {
  createGroupFromSelection: (cardIds: string[]) => string | undefined
  addCardToGroup: (cardId: string, groupId: string) => void
  removeCardFromGroup: (cardId: string) => void
  reorderGroupMembers: (groupId: string, memberIds: string[]) => void
  setGroupCompressionPrompt: (id: string, prompt: string) => void
}

export function createGroupActions(
  set: SetGraph,
  get: GetGraph,
  {
    profileMutationAdmitted,
    writeBoardState,
    adoptAgentCards,
    adoptAgentCard,
    adoptStructurallyChangedAgentCards,
    writeUserCardEdit,
    commit,
    commitInteractionSummary,
  }: BoardSaving & BoardCommits,
): GroupActions {
  return {
    createGroupFromSelection: (cardIds) => {
      if (!profileMutationAdmitted()) return ''
      const beforeCards = get().cards
      const requested = new Set(cardIds)
      const selected = beforeCards.filter((c) => requested.has(c.id) && canJoinGroup(c))
      if (selected.length < 2) return undefined
      const frame = enclosingGroupFrame(selected)
      const groupId = newId('group')
      const group: Card = {
        id: groupId,
        kind: 'group',
        title: 'New group',
        blocks: [{ id: newId('blk'), text: '' }],
        compressionPrompt: DEFAULT_COMPRESSION_PROMPT,
        position: frame.position,
        size: frame.size,
      }
      const targets = new Set([groupId, ...selected.map((member) => member.id)])
      const withGroup = (cards: Card[]) => reconcileGroupMembership([
        ...cards.map((card) => targets.has(card.id) ? { ...card, groupId } : card),
        group,
      ], { before: cards, targets })
      const nextCards = withGroup(beforeCards)
      const memberChanges = groupMembershipChanges(beforeCards, nextCards)
      const existingNextCards = nextCards.filter((card) => card.id !== groupId)
      adoptStructurallyChangedAgentCards(cardUpdateAction('moveCard', beforeCards, existingNextCards))
      commit(
        'Create group',
        (draft, base) => {
          draft.cards = base.cards === beforeCards ? nextCards : withGroup(base.cards)
        },
        [
          {
            type: 'group.created',
            cardId: groupId,
            data: { card: cloneForLog(group), ...(memberChanges ? { memberChanges } : {}) },
          },
        ],
      )
      set({ selection: { kind: 'card', id: groupId }, selectedCardIds: [groupId] })
      return groupId
    },

    addCardToGroup: (cardId, groupId) => {
      const state = get()
      const beforeCards = state.cards
      const group = state.cards.find((c) => c.id === groupId && c.kind === 'group')
      const card = state.cards.find((c) => c.id === cardId && canJoinGroup(c))
      if (!group || !card) return
      const members = state.cards.filter((c) => c.groupId === groupId && canJoinGroup(c) && c.id !== cardId)
      const frame = enclosingGroupFrame([...members, card])
      const nextCards = reconcileGroupMembership(state.cards.map((c) => {
        if (c.id === cardId && canJoinGroup(c)) return { ...c, groupId }
        if (c.id === groupId) return { ...c, position: frame.position, size: frame.size }
        return c
      }), { before: beforeCards, targets: new Set([cardId, groupId]) })
      const memberChanges = groupMembershipChanges(beforeCards, nextCards)
      adoptStructurallyChangedAgentCards(cardUpdateAction('moveCard', beforeCards, nextCards))
      if (memberChanges) adoptAgentCards([cardId, groupId])
      commit(
        'Add card to group',
        (draft) => assignStructuralCardChanges(draft.cards, nextCards),
        memberChanges
          ? [{ type: 'group.members.changed', cardId: groupId, data: { memberChanges } }]
          : [],
      )
    },

    removeCardFromGroup: (cardId) => {
      const beforeCards = get().cards
      const groupId = beforeCards.find((c) => c.id === cardId)?.groupId
      const nextCards = beforeCards.map((c) => {
        if (c.id !== cardId) return c
        const { groupId: _groupId, ...ungrouped } = c
        return ungrouped
      })
      const memberChanges = groupMembershipChanges(beforeCards, nextCards)
      adoptStructurallyChangedAgentCards(cardUpdateAction('moveCard', beforeCards, nextCards))
      if (groupId && memberChanges) adoptAgentCards([cardId, groupId])
      commit(
        'Remove card from group',
        (draft) => assignStructuralCardChanges(draft.cards, nextCards),
        groupId && memberChanges
          ? [{ type: 'group.members.changed', cardId: groupId, data: { memberChanges } }]
          : [],
      )
    },

    reorderGroupMembers: (groupId, memberIds) => {
      const beforeOrder = get().cards
        .filter((c) => c.groupId === groupId && canJoinGroup(c))
        .map((c) => c.id)
      const requestedOrder = new Map(memberIds.map((memberId, index) => [memberId, index]))
      const nextCards = (() => {
        const currentMembers = beforeOrder.length
          ? get().cards.filter((c) => c.groupId === groupId && canJoinGroup(c))
          : []
        const orderedMembers = [
          ...currentMembers
            .filter((member) => requestedOrder.has(member.id))
            .sort((a, b) => requestedOrder.get(a.id)! - requestedOrder.get(b.id)!),
          ...currentMembers.filter((member) => !requestedOrder.has(member.id)),
        ]
        let memberIndex = 0
        return get().cards.map((c) => {
          if (c.groupId !== groupId || !canJoinGroup(c)) return c
          return orderedMembers[memberIndex++] ?? c
        })
      })()
      const afterOrder = nextCards
        .filter((c) => c.groupId === groupId && canJoinGroup(c))
        .map((c) => c.id)
      const action = groupMembersReorderedAction(groupId, beforeOrder, afterOrder)
      if (action) {
        adoptAgentCard(groupId)
        writeBoardState(
          (draft) => {
            const group = findDraftItem(draft.cards, (card) => card.id === groupId)
            draft.cards = nextCards.map((card) => card.id === groupId && group ? group : card)
          },
          { persist: false },
        )
      }
      commitInteractionSummary(action, [])
    },

    setGroupCompressionPrompt: (id, prompt) => {
      writeUserCardEdit(
        id,
        (card) => card.kind === 'group' && card.compressionPrompt !== prompt
          ? { ...card, compressionPrompt: prompt }
          : card,
        { deferPackagedCapture: true },
      )
    },
  }
}
