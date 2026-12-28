import { withCardEnvelope } from '../../persistence/settingsEnvelope'
import { attachmentPanelGrowth, type AttachmentPanelKind } from '../attachmentPanelGrowth'
import { isAgentUnadoptedCard } from '../cardAuthorship'
import type { Card } from '../types'
import { assignStructuralCardChanges, readDraftArray } from '../commitFunnel'
import { cardUpdateAction, structuralEventDrafts } from '../history'
import { reconcileGroupMembership } from '../cardPlacement'
import type { StructuralMutationOptions, GetGraph } from './types'
import type { BoardCommits } from './boardCommits'
import { moveCardsInLayer } from './cardHelpers'
import type { ProfileAuthority } from './profileAuthority'
import { packagedProfilePersistence } from './profileSession'

export type CardLayoutActions = {
  moveCard: (id: string, position: { x: number; y: number }, options?: StructuralMutationOptions) => void
  moveCards: (moves: { id: string; position: { x: number; y: number } }[], options?: StructuralMutationOptions) => void
  setCardSize: (id: string, size: { width: number; height: number }, options?: StructuralMutationOptions) => void
  growCardForAttachmentPanels: (
    id: string,
    present: readonly AttachmentPanelKind[],
    how?: 'arrived' | 'already-there',
  ) => void
  adoptRenderedCardSizes: (sizes: readonly { id: string; size: { width: number; height: number } }[]) => void
  bringCardsToFront: (ids: string[]) => void
  sendCardsToBack: (ids: string[]) => void
}

type PanelReport = Readonly<{
  boardId: string | null
  id: string
  present: readonly AttachmentPanelKind[]
  how: 'arrived' | 'already-there'
}>

export function createCardLayoutActions(
  get: GetGraph,
  {
    hydratedAutoSizeIds,
    writeBoardState,
    adoptAgentCards,
    adoptStructurallyChangedAgentCards,
    commit,
  }: ProfileAuthority & BoardCommits,
): CardLayoutActions {
  const panelReports: PanelReport[] = []

  const writePanelReports = () => {
    const boardId = get().currentIdeaId
    const reports = panelReports.splice(0).filter((report) => report.boardId === boardId)
    if (!reports.length) return
    writeBoardState((draft) => {
      const cards = readDraftArray(draft.cards)
      for (const { id, present, how } of reports) {
        const index = cards.findIndex((candidate) => candidate.id === id)
        const card = draft.cards[index]
        if (!card || card.kind !== 'note') continue
        const growth = attachmentPanelGrowth(card, present, how)
        if (!growth) continue
        const next = withCardEnvelope(card, growth.meta)
        if (growth.size) next.size = growth.size
        draft.cards[index] = next
      }
    })
  }

  return {
    moveCard: (id, position, options) => {
      const beforeCards = get().cards
      const card = get().cards.find((c) => c.id === id)
      let nextCards: Card[]
      if (card?.kind === 'group') {
        const dx = position.x - card.position.x
        const dy = position.y - card.position.y
        nextCards = reconcileGroupMembership(
          beforeCards.map((c) => {
            if (c.id === id) return { ...c, position }
            if (c.groupId !== id) return c
            return { ...c, position: { x: c.position.x + dx, y: c.position.y + dy } }
          }),
          { before: beforeCards, targets: new Set([id]) },
        )
      } else {
        nextCards = reconcileGroupMembership(
          beforeCards.map((c) => (c.id === id ? { ...c, position } : c)),
          { before: beforeCards, targets: new Set([id]) },
        )
      }
      if (options?.recordHistory === false) {
        writeBoardState((draft) => {
          assignStructuralCardChanges(draft.cards, nextCards)
        }, { persist: false })
        return
      }
      const action = cardUpdateAction('moveCard', beforeCards, nextCards)
      adoptStructurallyChangedAgentCards(action)
      commit(
        'Move card',
        (draft) => assignStructuralCardChanges(draft.cards, nextCards),
        action?.type === 'cardsUpdated' ? structuralEventDrafts(action.patches) : [],
      )
    },

    moveCards: (moves, options) => {
      if (!moves.length) return
      if (moves.length === 1) {
        get().moveCard(moves[0].id, moves[0].position, options)
        return
      }
      const beforeCards = get().cards
      const movesById = new Map(moves.map((move) => [move.id, move.position]))
      const groupDeltas = new Map<string, { dx: number; dy: number }>()
      for (const card of beforeCards) {
        if (card.kind !== 'group') continue
        const position = movesById.get(card.id)
        if (position) groupDeltas.set(card.id, { dx: position.x - card.position.x, dy: position.y - card.position.y })
      }
      const targets = new Set(beforeCards.flatMap((card) => {
        const position = movesById.get(card.id)
        return position && (position.x !== card.position.x || position.y !== card.position.y) ? [card.id] : []
      }))
      const nextCards = reconcileGroupMembership(
        beforeCards.map((c) => {
          const explicit = movesById.get(c.id)
          if (explicit) return { ...c, position: explicit }
          const delta = c.groupId ? groupDeltas.get(c.groupId) : undefined
          if (!delta) return c
          return { ...c, position: { x: c.position.x + delta.dx, y: c.position.y + delta.dy } }
        }),
        { before: beforeCards, targets },
      )
      if (options?.recordHistory === false) {
        writeBoardState((draft) => {
          assignStructuralCardChanges(draft.cards, nextCards)
        }, { persist: false })
        return
      }
      const action = cardUpdateAction('moveCard', beforeCards, nextCards)
      adoptStructurallyChangedAgentCards(action)
      commit(
        'Move cards',
        (draft) => assignStructuralCardChanges(draft.cards, nextCards),
        action?.type === 'cardsUpdated' ? structuralEventDrafts(action.patches) : [],
      )
    },

    setCardSize: (id, size, options) => {
      const beforeCards = get().cards
      const nextCards = reconcileGroupMembership(
        beforeCards.map((c) => (c.id === id ? { ...c, size } : c)),
        { before: beforeCards, targets: new Set([id]) },
      )
      if (options?.recordHistory === false) {
        writeBoardState((draft) => {
          assignStructuralCardChanges(draft.cards, nextCards)
        }, { persist: false })
        return
      }
      const action = cardUpdateAction('resizeCard', beforeCards, nextCards)
      adoptStructurallyChangedAgentCards(action)
      commit(
        'Resize card',
        (draft) => assignStructuralCardChanges(draft.cards, nextCards),
        action?.type === 'cardsUpdated' ? structuralEventDrafts(action.patches) : [],
      )
    },

    growCardForAttachmentPanels: (id, present, how = 'arrived') => {
      if (!present.length) return
      panelReports.push({ boardId: get().currentIdeaId, id, present, how })
      if (how === 'arrived') writePanelReports()
      else if (panelReports.length === 1) queueMicrotask(writePanelReports)
    },

    adoptRenderedCardSizes: (sizes) => {
      if (!sizes.length) return
      const graph = get().graph()
      const pending = new Map<number, { width: number; height: number }>()
      for (const { id, size } of sizes) {
        if (!Number.isFinite(size.width) || size.width <= 0
          || !Number.isFinite(size.height) || size.height <= 0) continue
        const card = graph.cardById(id)
        if (!card || card.size || card.lastModifiedBy?.kind === 'agent'
          || isAgentUnadoptedCard(card)
          || (packagedProfilePersistence() && hydratedAutoSizeIds.has(id))) continue
        const index = graph.cardOrder(id)
        if (index !== undefined) pending.set(index, size)
      }
      if (!pending.size) return
      writeBoardState((draft) => {
        for (const [index, size] of pending) {
          draft.cards[index].size = { ...size }
        }
      })
    },

    bringCardsToFront: (ids) => {
      if (!ids.length) return
      const beforeCards = get().cards
      const nextCards = moveCardsInLayer(beforeCards, ids, 'front')
      const beforeById = new Map(beforeCards.map((card) => [card.id, card]))
      const changedIds = nextCards
        .filter((card) => beforeById.get(card.id)?.zIndex !== card.zIndex)
        .map((card) => card.id)
      if (!changedIds.length) return
      adoptAgentCards(changedIds)
      writeBoardState((draft) => {
        draft.cards = moveCardsInLayer(draft.cards, ids, 'front')
      })
    },

    sendCardsToBack: (ids) => {
      if (!ids.length) return
      const beforeCards = get().cards
      const nextCards = moveCardsInLayer(beforeCards, ids, 'back')
      const beforeById = new Map(beforeCards.map((card) => [card.id, card]))
      const changedIds = nextCards
        .filter((card) => beforeById.get(card.id)?.zIndex !== card.zIndex)
        .map((card) => card.id)
      if (!changedIds.length) return
      adoptAgentCards(changedIds)
      writeBoardState((draft) => {
        draft.cards = moveCardsInLayer(draft.cards, ids, 'back')
      })
    },
  }
}
