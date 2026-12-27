import { withoutCardDeviceState } from '../../persistence/cardDeviceState'
import {
  DEFAULT_CONVERSATION_STYLE,
  DEFAULT_CONVERSATION_TURNS,
} from '../../brain/conversationCompiler'
import { DEFAULT_COMPRESSION_PROMPT } from '../../brain/groupDigestFreshness'
import { setCardEnvelope, withCardEnvelope, writeSetting } from '../../persistence/settingsEnvelope'
import {
  hasLegacyNoteFontSize,
  isNoteFontSize,
  noteFontSizeOf,
  NOTE_FONT_SIZE_SETTING,
  type NoteFontSize,
} from '../noteFontSize'
import { newId } from '../../shared/ids'
import {
  firstWebUrlInText,
  linkPreviewAttempted,
  linkPreviewDismissed,
  LINK_PREVIEW_MAX_PER_NOTE,
  noteLinkPreviews,
  setNoteLinkPreviews,
  webUrlsInText,
  withLinkPreviewAttempt,
  withLinkPreviewDismissal,
} from '../../shared/linkPreview'
import type { LocalHtmlPreviewCapture, LocalHtmlPreviewSource } from '../../shared/localHtmlPreview'
import { createSeedMod } from '../../mods'
import { cardTextFromBlocks } from '../graphHelpers'
import {
  isUnavailableAsset,
  recoveredCardText,
  UNREADABLE_KEY,
  unreadableCard,
} from '../unreadable'
import { words } from '../../shared/words'
import { cardFootprint } from '../cardOrganization'
import type {
  Card,
  CardKind,
  CardAsset,
  LinkPreview,
  IntentLogEventDraft,
} from '../types'
import { findDraftItem } from '../commitFunnel'
import { canJoinGroup, placeCreatedCard, reconcileGroupMembership } from '../cardPlacement'
import { captureDirectProfileModOrigin } from '../profileModOrigins'
import type { DuplicateCardsOptions, SetGraph, GetGraph, GraphCore } from './types'
import { shared } from './sharedState'
import { pinInheritedAiSelection } from './aiSettings'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import { planCardDeletion } from './cardDeletion'
import { cloneCardsFrom, cloneForLog, noteBodyForPastedLink, sameLinkPreview } from './cardHelpers'
import {
  planConnectionContextOrders,
  contextOrderNormalizationEvents,
  applyContextOrderNormalization,
} from './contextOrders'
import { packagedProfilePersistence, stageProfileModOrigin } from './profileSession'

export type CardActions = {
  addCard: (kind: CardKind, position: { x: number; y: number }) => string
  addNoteWithLinkPreview: (
    input: Readonly<{ url: string; text: string }>,
    position: { x: number; y: number },
  ) => string
  addNoteWithLocalHtmlPreview: (
    source: LocalHtmlPreviewSource,
    position: { x: number; y: number },
  ) => string
  duplicateCard: (id: string, options?: DuplicateCardsOptions) => string[]
  duplicateCards: (ids: string[], options?: DuplicateCardsOptions) => string[]
  copyCards: (ids: string[]) => void
  pasteCards: (position?: { x: number; y: number }) => string[]
  deleteCard: (id: string) => void
  deleteCardsAndConnections: (cardIds: readonly string[], connectionIds: readonly string[]) => void
  setCardTitle: (id: string, title: string) => void
  setCardHeaderColor: (id: string, color?: string, fill?: Card['headerFill']) => void
  recordCardContentEdited: (
    id: string,
    field?: 'body' | 'title' | 'groupPrompt' | 'modControl' | 'conversationSettings',
  ) => void
  setCardText: (id: string, text: string) => void
  setLinkPreview: (id: string, preview: LinkPreview) => void
  ensureNoteLinkPreview: (id: string, url: string) => void
  settleLocalHtmlPreview: (id: string, capture: LocalHtmlPreviewCapture) => void
  failLocalHtmlPreview: (id: string, sourceId: string) => void
  removeNotePreview: (id: string, url?: string) => void
  setCardFontSize: (id: string, fontSize: NoteFontSize) => void
  addCardAssets: (id: string, assets: CardAsset[]) => void
  removeCardAsset: (cardId: string, assetId: string) => void
  convertUnreadableCard: (cardId: string) => string | undefined
  removeUnreadableRecords: () => void
}

export function createCardActions(
  set: SetGraph,
  get: GetGraph,
  {
    profileMutationAdmitted,
    persist,
    writeBoardState,
    adoptAgentCards,
    adoptAgentCard,
    planCardInsertion,
    writeUserCardEdit,
    commit,
    currentHistoryBoard,
    commitInteractionSummary,
  }: BoardSaving & BoardCommits & Pick<GraphCore, 'persist'>,
): CardActions {
  const insertClonedCards = (cloned: ReturnType<typeof cloneCardsFrom>, label: string) => {
    if (!profileMutationAdmitted() || cloned.cards.length === 0) return []
    const beforeCards = get().cards
    const insertCards = planCardInsertion(beforeCards, cloned.cards)
    if (packagedProfilePersistence()) {
      for (const card of cloned.cards) {
        if (card.modV2) {
          stageProfileModOrigin(
            card.id,
            captureDirectProfileModOrigin(card.modV2, newId('mod-instance')),
          )
        }
      }
    }
    const beforeConnections = get().connections
    const plannedConnections = planConnectionContextOrders(beforeConnections, cloned.connections)
    const normalizationEvents = contextOrderNormalizationEvents(beforeConnections, plannedConnections.normalizedSlots)
    const addedConnections = plannedConnections.additions
    const events: IntentLogEventDraft[] = [
      ...cloned.cards.map((card) =>
        ({ type: 'card.created' as const, cardId: card.id, data: { card: cloneForLog(card) } }),
      ),
      ...normalizationEvents,
      ...addedConnections.map((connection) => ({
        type: 'connection.created' as const,
        connectionId: connection.id,
        data: { connection: cloneForLog(connection) },
      })),
    ]
    commit(
      label,
      (draft, base) => {
        insertCards(draft, base)
        applyContextOrderNormalization(draft, plannedConnections.normalizedSlots, addedConnections)
      },
      events,
    )
    return cloned.ids
  }

  return {
    addCard: (kind, position) => {
      if (!profileMutationAdmitted()) return ''
      const id = newId(kind)
      const beforeCards = get().cards
      const card = placeCreatedCard(beforeCards, {
        id,
        kind,
        blocks: [{ id: newId('blk'), text: kind === 'title' ? 'Untitled label' : '' }],
        position,
        ...(kind === 'title' ? { size: { width: 320, height: 82 } } : {}),
        ...(kind === 'askAi' ? { size: { width: 540, height: 340 } } : {}),
        ...(kind === 'group' ? { title: 'New group', compressionPrompt: DEFAULT_COMPRESSION_PROMPT } : {}),
        ...(kind === 'mod'
          ? { modV2: createSeedMod('slider', { createId: (role) => newId(`mod-${role}`) }) }
          : {}),
        ...(kind === 'conversation'
          ? { conversationStyle: DEFAULT_CONVERSATION_STYLE, conversationTurns: DEFAULT_CONVERSATION_TURNS }
          : {}),
      })
      const insertCards = planCardInsertion(beforeCards, [card])
      if (card.modV2 && packagedProfilePersistence()) {
        stageProfileModOrigin(
          card.id,
          captureDirectProfileModOrigin(card.modV2, newId('mod-instance')),
        )
      }
      commit(
        'Create card',
        insertCards,
        [{ type: 'card.created', cardId: id, data: { card: cloneForLog(card) } }],
      )
      return id
    },

    addNoteWithLinkPreview: ({ url, text }, position) => {
      if (!profileMutationAdmitted()) return ''
      const beforeCards = get().cards
      const id = newId('note')
      const card = placeCreatedCard(beforeCards, {
        id,
        kind: 'note',
        blocks: [{ id: newId('blk'), text: noteBodyForPastedLink(url, text) }],
        linkPreview: { url, status: 'loading' },
        position,
      })
      const insertCards = planCardInsertion(beforeCards, [card])
      commit(
        'Create note with link preview',
        insertCards,
        [{ type: 'card.created', cardId: id, data: { card: cloneForLog(card) } }],
      )
      return id
    },

    addNoteWithLocalHtmlPreview: (source, position) => {
      if (!profileMutationAdmitted()) return ''
      const beforeCards = get().cards
      const id = newId('note')
      const card = placeCreatedCard(beforeCards, {
        id,
        kind: 'note',
        blocks: [{ id: newId('blk'), text: source.name }],
        localHtmlPreview: {
          sourceId: source.id,
          name: source.name,
          status: 'loading',
        },
        position,
      })
      const insertCards = planCardInsertion(beforeCards, [card])
      commit(
        'Create note with local HTML preview',
        insertCards,
        [{ type: 'card.created', cardId: id, data: { card: cloneForLog(card) } }],
      )
      return id
    },

    duplicateCard: (id, options) => get().duplicateCards([id], options),

    duplicateCards: (ids, options = {}) => {
      if (!profileMutationAdmitted()) return []
      const selectedIds = new Set(ids)
      const state = get()
      const sourceCards = state.cards.filter((card) => selectedIds.has(card.id))
      const sourceConnections = state.connections.filter(
        (connection) => selectedIds.has(connection.from.cardId) || selectedIds.has(connection.to.cardId),
      )
      const cloned = cloneCardsFrom(sourceCards, sourceConnections, state, options)
      return insertClonedCards(cloned, 'Duplicate cards')
    },

    copyCards: (ids) => {
      const selectedIds = new Set(ids)
      const cards = get().cards.filter((card) => selectedIds.has(card.id))
      if (!cards.length) return
      const connections = get().connections.filter(
        (connection) => selectedIds.has(connection.from.cardId) || selectedIds.has(connection.to.cardId),
      )
      set({
        cardClipboard: {
          cards: cards.map((card) => ({
            ...withoutCardDeviceState(pinInheritedAiSelection(card, get().settings)),
            blocks: card.blocks.map((block) => ({ ...block })),
          })),
          connections: connections.map((connection) => ({
            ...connection,
            from: { ...connection.from },
            to: { ...connection.to },
            ...(connection.meta ? { meta: { ...connection.meta } } : {}),
          })),
        },
      })
    },

    pasteCards: (position) => {
      if (!profileMutationAdmitted()) return []
      const clipboard = get().cardClipboard
      if (!clipboard?.cards.length) return []
      const cloned = cloneCardsFrom(clipboard.cards, clipboard.connections, get(), { position })
      return insertClonedCards(cloned, 'Paste cards')
    },

    deleteCard: (id) => {
      if (!profileMutationAdmitted()) return
      const graph = get().graph()
      const candidate = graph.cardById(id)
      if (!candidate) return
      const output = graph.outputForResultCard(id)
      if (output) {
        shared.stopLiveFollowUpStreams(output.versions.map((version) => version.id))
      }
      const affectedIds = [
        id,
        ...(candidate.kind === 'group'
          ? get().cards.filter((card) => card.groupId === id && canJoinGroup(card)).map((card) => card.id)
          : candidate.groupId ? [candidate.groupId] : []),
      ]
      adoptAgentCards(affectedIds)
      const beforeBoard = currentHistoryBoard()
      const deleted = beforeBoard.cards.find((c) => c.id === id)
      if (!deleted) return
      const deletedConnections = beforeBoard.connections.filter((c) => c.from.cardId === id || c.to.cardId === id)
      const deletedOutputs = beforeBoard.outputs.filter((o) => o.resultCardId === id)
      const memberIds =
        deleted.kind === 'group'
          ? beforeBoard.cards.filter((c) => c.groupId === id && canJoinGroup(c)).map((c) => c.id)
          : undefined
      commit(
        deleted.kind === 'group' ? 'Delete group' : 'Delete card',
        (draft, base) => {
          draft.cards = base.cards
            .filter((c) => c.id !== id)
            .map((c) => {
              if (deleted.kind !== 'group' || c.groupId !== id) return c
              const { groupId: _groupId, ...ungrouped } = c
              return ungrouped
            })
          draft.connections = base.connections.filter((c) => c.from.cardId !== id && c.to.cardId !== id)
          draft.outputs = base.outputs.filter((o) => o.resultCardId !== id)
          draft.highlights = base.highlights.filter((h) => h.cardId !== id)
        },
        [
          {
            type: 'card.deleted',
            cardId: id,
            data: {
              card: cloneForLog(deleted),
              connections: cloneForLog(deletedConnections),
              ...(memberIds === undefined ? {} : { memberIds }),
              outputs: cloneForLog(deletedOutputs),
            },
          },
        ],
      )
      set((s) => ({
        selection: null,
        selectedCardIds: s.selectedCardIds.filter((cardId) => cardId !== id),
        connectionEditorId: null,
      }))
    },

    deleteCardsAndConnections: (cardIds, connectionIds) => {
      if (!profileMutationAdmitted()) return
      const graph = get().graph()
      const doomed = new Set(cardIds.filter((id) => graph.cardById(id)))
      if (!doomed.size) {
        get().deleteConnections([...connectionIds])
        return
      }
      const versionIds = [...doomed].flatMap((id) => (
        graph.outputForResultCard(id)?.versions.map((version) => version.id) ?? []
      ))
      if (versionIds.length) shared.stopLiveFollowUpStreams(versionIds)
      adoptAgentCards(get().cards.flatMap((card) => {
        const deleted = doomed.has(card.id)
        const leavesGroup = card.groupId !== undefined && doomed.has(card.groupId) && canJoinGroup(card)
        return [
          ...(deleted || leavesGroup ? [card.id] : []),
          ...(deleted && card.groupId ? [card.groupId] : []),
        ]
      }))
      const plan = planCardDeletion(currentHistoryBoard(), [...doomed], connectionIds)
      commit('Delete cards', plan.apply, plan.events)
      set((s) => ({
        selection: null,
        selectedCardIds: s.selectedCardIds.filter((id) => !doomed.has(id)),
        connectionEditorId: null,
      }))
    },

    setCardTitle: (id, title) => {
      writeUserCardEdit(
        id,
        (card) => card.title === title ? card : { ...card, title },
        { deferPackagedCapture: true },
      )
    },

    setCardHeaderColor: (id, headerColor, headerFill) => {
      writeUserCardEdit(id, (card) => {
        if (headerColor) {
          const nextFill = headerFill ?? card.headerFill ?? 'half'
          return card.headerColor === headerColor && card.headerFill === nextFill
            ? card
            : { ...card, headerColor, headerFill: nextFill }
        }
        if (card.headerColor === undefined && card.headerFill === undefined) return card
        const { headerColor: _headerColor, headerFill: _headerFill, ...withoutHeader } = card
        return withoutHeader
      })
    },

    recordCardContentEdited: (id, field = 'body') => {
      const card = get().cards.find((candidate) => candidate.id === id)
      if (!card) return
      const textLength = card.blocks.reduce((sum, block) => sum + block.text.length, 0)
      commitInteractionSummary(undefined, [
        {
          type: 'card.content.edited',
          cardId: id,
          data: { field, textLength },
        },
      ], 'routine-quiet')
    },

    setCardText: (id, text) => {
      writeUserCardEdit(
        id,
        (card) => {
          if (card.blocks.length === 1 && card.blocks[0]?.text === text) return card
          return {
            ...card,
            blocks: [{ id: card.blocks[0]?.id ?? newId('blk'), text }],
          }
        },
        { deferPackagedCapture: true },
      )
    },

    setLinkPreview: (id, preview) => {
      writeBoardState((draft) => {
        const card = findDraftItem(draft.cards, (candidate) => candidate.id === id)
        const previews = noteLinkPreviews(card)
        const index = previews.findIndex((existing) => existing.url === preview.url)
        if (index < 0) return
        const existing = previews[index]!
        if (existing.status === 'ready' && preview.status === 'fallback') return
        if (sameLinkPreview(existing, preview)) return
        setNoteLinkPreviews(card!, previews.map((candidate, candidateIndex) => (
          candidateIndex === index ? preview : candidate
        )))
      })
    },

    ensureNoteLinkPreview: (id, url) => {
      writeBoardState((draft) => {
        const card = findDraftItem(draft.cards, (candidate) => candidate.id === id)
        if (!card || card.kind !== 'note') return
        if (card.localHtmlPreview) return
        if (linkPreviewDismissed(card, url)) return
        if (linkPreviewAttempted(card, url)) return
        const previews = noteLinkPreviews(card)
        if (previews.length >= LINK_PREVIEW_MAX_PER_NOTE) return
        if (previews.some((existing) => existing.url === url)) return
        if (!webUrlsInText(cardTextFromBlocks(card.blocks)).includes(url)) return
        setCardEnvelope(card, withLinkPreviewAttempt(card, url))
        setNoteLinkPreviews(card, [...previews, { url, status: 'loading' }])
      })
    },

    settleLocalHtmlPreview: (id, capture) => {
      writeBoardState((draft) => {
        const card = findDraftItem(draft.cards, (candidate) => candidate.id === id)
        if (!card?.localHtmlPreview || card.localHtmlPreview.sourceId !== capture.sourceId) return
        const assetId = newId('asset')
        const previousAssetId = card.localHtmlPreview.assetId
        card.assets = [
          ...(card.assets ?? []).filter((asset) => asset.id !== previousAssetId),
          {
            id: assetId,
            kind: 'image',
            name: `${card.localHtmlPreview.name} preview.jpg`,
            mimeType: capture.mimeType,
            dataUrl: capture.imageDataUrl,
            size: capture.size,
            createdAt: capture.capturedAt,
            width: capture.width,
            height: capture.height,
          },
        ]
        card.localHtmlPreview = {
          sourceId: capture.sourceId,
          name: card.localHtmlPreview.name,
          status: 'ready',
          ...(capture.title ? { title: capture.title } : {}),
          assetId,
        }
      })
    },

    failLocalHtmlPreview: (id, sourceId) => {
      writeBoardState((draft) => {
        const card = findDraftItem(draft.cards, (candidate) => candidate.id === id)
        if (!card?.localHtmlPreview
          || card.localHtmlPreview.sourceId !== sourceId) return
        card.localHtmlPreview = {
          sourceId,
          name: card.localHtmlPreview.name,
          status: 'unavailable',
          ...(card.localHtmlPreview.title ? { title: card.localHtmlPreview.title } : {}),
          ...(card.localHtmlPreview.assetId ? { assetId: card.localHtmlPreview.assetId } : {}),
        }
      })
    },

    removeNotePreview: (id, url) => {
      const card = get().cards.find((candidate) => candidate.id === id)
      const previews = noteLinkPreviews(card)
      const removedPreviews = url === undefined
        ? previews
        : previews.filter((preview) => preview.url === url)
      const removesLocalHtml = url === undefined || removedPreviews.length === 0
      if (!card || (!removedPreviews.length && !(removesLocalHtml && card.localHtmlPreview))) return
      adoptAgentCard(id)
      commit(
        'Remove note preview',
        (draft) => {
          const candidate = findDraftItem(draft.cards, (draftCard) => draftCard.id === id)
          if (!candidate) return
          const previewAssetId = removesLocalHtml ? candidate.localHtmlPreview?.assetId : undefined
          if (previewAssetId) {
            candidate.assets = candidate.assets?.filter((asset) => asset.id !== previewAssetId)
            if (!candidate.assets?.length) delete candidate.assets
          }
          const dismissedUrls = removedPreviews.length
            ? removedPreviews.map((preview) => preview.url)
            : [firstWebUrlInText(cardTextFromBlocks(candidate.blocks))]
              .filter((candidateUrl): candidateUrl is string => Boolean(candidateUrl))
          for (const dismissedUrl of dismissedUrls) {
            setCardEnvelope(candidate, withLinkPreviewDismissal(candidate, dismissedUrl))
          }
          if (removesLocalHtml) delete candidate.localHtmlPreview
          setNoteLinkPreviews(
            candidate,
            noteLinkPreviews(candidate).filter((preview) => (
              !removedPreviews.some((removed) => removed.url === preview.url)
            )),
          )
        },
        [{
          type: 'card.content.edited',
          cardId: id,
          data: { field: 'body', textLength: card.blocks[0]?.text.length ?? 0 },
        }],
      )
    },

    setCardFontSize: (id, fontSize) => {
      if (!isNoteFontSize(fontSize)) return
      writeUserCardEdit(id, (card) => {
        if (card.kind !== 'note') return card
        const legacy = hasLegacyNoteFontSize(card)
        if (!legacy && noteFontSizeOf(card) === fontSize) return card
        const next = withCardEnvelope(card, writeSetting(card, NOTE_FONT_SIZE_SETTING, fontSize))
        delete (next as { fontSize?: unknown }).fontSize
        return next
      })
    },

    addCardAssets: (id, assets) => {
      if (!assets.length) return
      writeUserCardEdit(id, (card) => ({
          ...card,
          assets: [...(card.assets ?? []), ...assets],
      }))
    },

    removeCardAsset: (cardId, assetId) => {
      writeUserCardEdit(cardId, (card) => {
        const assets = (card.assets ?? []).filter((asset) => asset.id !== assetId)
        if (assets.length === (card.assets?.length ?? 0)) return card
        if (card.localHtmlPreview?.assetId !== assetId) return { ...card, assets }
        const { localHtmlPreview: _localHtmlPreview, ...withoutPreview } = card
        return { ...withoutPreview, assets }
      })
    },

    convertUnreadableCard: (cardId) => {
      if (!profileMutationAdmitted()) return undefined
      const state = get()
      const source = state.graph().cardById(cardId)
      if (!source || !unreadableCard(source)) return undefined
      const recovered = recoveredCardText(source)
      const assets = (source.assets ?? []).filter((asset) => !isUnavailableAsset(asset))
      const missing = (source.assets ?? []).filter(isUnavailableAsset).map((asset) => asset.name)
      const text = [
        recovered || (assets.length ? '' : words.nothingRecovered),
        missing.length ? `${words.assetUnavailable}: ${missing.join(', ')}` : '',
      ].filter(Boolean).join('\n\n')
      const noteId = newId('note')
      const note = placeCreatedCard(state.cards, {
        id: noteId,
        kind: 'note',
        ...(source.title ? { title: source.title } : {}),
        blocks: [{ id: newId('blk'), text }],
        ...(assets.length ? { assets: assets.map((asset) => ({ ...asset, id: newId('asset') })) } : {}),
        position: {
          x: source.position.x + cardFootprint(source).width + 56,
          y: source.position.y,
        },
      })
      commit(
        words.convertToNote,
        (draft) => {
          draft.cards = reconcileGroupMembership([...draft.cards, note])
        },
        [{ type: 'card.created', cardId: noteId, data: { card: cloneForLog(note) } }],
      )
      set({ selection: { kind: 'card', id: noteId }, selectedCardIds: [noteId] })
      return noteId
    },

    removeUnreadableRecords: () => {
      if (!profileMutationAdmitted()) return
      const { [UNREADABLE_KEY]: unreadable, ...settings } = get().boardSettings ?? {}
      if (unreadable === undefined) return
      set({ boardSettings: Object.keys(settings).length ? settings : undefined })
      persist()
    },
  }
}
