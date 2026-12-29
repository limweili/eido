import { newId } from '../../shared/ids'
import { stableStringify } from '../../shared/stableHash'
import { isAgentUnadoptedCard } from '../cardAuthorship'
import { unreadableCard } from '../unreadable'
import type { Card, IntentLogEvent, IntentLogEventDraft } from '../types'
import {
  UNDO_RING_LIMIT,
  captureCommitPatches,
  withItemIds,
  getActorId,
  stampIntentEvents,
  type BoardCommitState,
  type CommitHistory,
  type CommitResult,
} from '../commitFunnel'
import { deriveBoardChange, type BoardChangeEmission, type BoardChangeSource } from '../boardChange'
import type { HistoryAction, HistoryBoardState, HistoryEntry } from '../history'
import type { GraphState } from '../store'
import type { Settings, PackagedProfileCaptureTiming, SetGraph, GetGraph, GraphCore } from './types'
import { shared } from './sharedState'
import type { BoardSaving } from './boardSaving'
import { appendPlacedCards, groupMembershipChanges } from './cardHelpers'
import {
  captureCurrentProfileRendererCommitState,
  cancelDeferredPackagedProfileCapture,
  acknowledgeScheduledOrigins,
} from './profileCapture'
import {
  packagedProfilePersistence,
  requirePackagedIntentActorId,
  rendererUserCardAuthorship,
} from './profileSession'
import { undoStacksAfterEnding } from './runEndings'
import { rebaseUndoStackForAuthoritativeUpdate } from './undoRebase'

export function createBoardCommits(
  set: SetGraph,
  get: GetGraph,
  {
    profileMutationAdmittedBase,
    profileMutationAdmitted,
    persist,
    appendStampedEvents,
  }: BoardSaving & Pick<GraphCore, 'persist' | 'appendStampedEvents'>,
) {
  const boardCommitState = (): BoardCommitState => {
    const s = get()
    return {
      cards: s.cards,
      connections: s.connections,
      outputs: s.outputs,
      runs: s.runs,
      highlights: s.highlights,
      highlightTags: s.highlightTags,
      compactionSummaries: s.compactionSummaries,
    }
  }

  const boardChangePatch = (
    s: GraphState,
    input: Omit<BoardChangeEmission, 'seq'> | null,
  ): Pick<GraphState, 'lastBoardChange' | 'boardChangeSeq'> | null => {
    if (!input) return null
    const seq = s.boardChangeSeq + 1
    return {
      boardChangeSeq: seq,
      lastBoardChange: { ...input, seq },
    }
  }

  const boardChangeFor = (
    source: BoardChangeSource,
    before: BoardCommitState,
    after: BoardCommitState,
    forwardPatches: Parameters<typeof deriveBoardChange>[2],
    metadata: Omit<BoardChangeEmission, 'seq' | 'source' | 'change'> = {},
  ): Omit<BoardChangeEmission, 'seq'> | null => {
    const change = deriveBoardChange(before, after, forwardPatches)
    return change ? { source, change, ...metadata } : null
  }

  const stampForCommit = (events: IntentLogEventDraft[], commitId: string, at: string) =>
    stampIntentEvents(events, {
      commitId,
      actorId: packagedProfilePersistence() ? requirePackagedIntentActorId() : getActorId(),
      clientTxnId: newId('txn'),
      at,
      ideaId: get().currentIdeaId ?? undefined,
      retainedEvents: get().intentLog,
    })

  const writeBoardState = (
    updater: (draft: BoardCommitState) => void,
    options: {
      persist?: boolean
      settings?: Settings
      deferPackagedCapture?: boolean
      refreshBrowserPendingSave?: boolean
      pendingSaveTiming?: PackagedProfileCaptureTiming
      boardChange?: { source: BoardChangeSource; targetCommitId?: string; label?: string }
    } = {},
  ) => {
    if (!profileMutationAdmitted()) return false
    const base = boardCommitState()
    const { next, forwardPatches } = captureCommitPatches(base, updater)
    if (!forwardPatches.length) return false
    const { source = 'progress', ...metadata } = options.boardChange ?? {}
    const emission = boardChangeFor(source, base, next, forwardPatches, metadata)
    set((s) => ({
      ...next,
      ...(options.settings ? { settings: options.settings } : {}),
      ...boardChangePatch(s, emission),
    }))
    if (options.persist !== false) {
      persist(options.deferPackagedCapture ? 'routine-quiet' : 'immediate')
    } else {
      const profilePersistence = packagedProfilePersistence()
      if (profilePersistence && shared.activeCandidateCommitCount === 0) {
        try {
          const state = captureCurrentProfileRendererCommitState()
          if (profilePersistence.captureAuthoritativeMutationProgress(state)) {
            cancelDeferredPackagedProfileCapture()
            acknowledgeScheduledOrigins(state.newModOrigins)
          } else if (options.refreshBrowserPendingSave) {
            persist(options.pendingSaveTiming ?? 'routine-quiet')
          }
        } catch {
          set({ saveState: 'failed' })
        }
      } else if (options.refreshBrowserPendingSave) {
        persist(options.pendingSaveTiming ?? 'routine-quiet')
      }
    }
    return true
  }

  const adoptAgentCards = (cardIds: readonly string[]) => {
    const requestedIds = new Set(cardIds)
    if (!requestedIds.size) return false
    const graph = get().graph()
    const targets = [...requestedIds].flatMap((id) => {
      const order = graph.cardOrder(id)
      const candidate = graph.cardById(id)
      return order !== undefined && candidate && isAgentUnadoptedCard(candidate)
        ? [{ id, order }]
        : []
    })
    if (!targets.length) return false
    const lastModifiedBy = rendererUserCardAuthorship()
    return writeBoardState((draft) => {
      for (const { id, order } of targets) {
        const candidate = draft.cards[order]
        if (candidate?.id === id && isAgentUnadoptedCard(candidate)) {
          draft.cards[order] = { ...candidate, lastModifiedBy }
        }
      }
    }, { persist: false })
  }

  const adoptAgentCard = (cardId: string) => adoptAgentCards([cardId])

  const adoptStructurallyChangedAgentCards = (action: HistoryAction | undefined) => {
    if (action?.type !== 'cardsUpdated') return false
    return adoptAgentCards(action.patches.flatMap((patch) => [
      patch.id,
      ...(patch.before.groupId !== patch.after.groupId && patch.before.groupId
        ? [patch.before.groupId]
        : []),
      ...(patch.before.groupId !== patch.after.groupId && patch.after.groupId
        ? [patch.after.groupId]
        : []),
    ]))
  }

  const planCardInsertion = (beforeCards: Card[], additions: Card[]) => {
    const planned = appendPlacedCards(beforeCards, additions)
    const changes = groupMembershipChanges(beforeCards, planned)
    if (changes) {
      adoptAgentCards(Object.values(changes).flatMap((change) => [
        ...(change.from ? [change.from] : []),
        ...(change.to ? [change.to] : []),
      ]))
    }
    return (draft: BoardCommitState, base: BoardCommitState) => {
      const cards = base.cards
      draft.cards = cards === beforeCards ? planned : appendPlacedCards(cards, additions)
    }
  }

  const writeUserCardEdit = (
    cardId: string,
    updater: (card: Card) => Card,
    options: { deferPackagedCapture?: boolean } = {},
  ) => {
    const graph = get().graph()
    const order = graph.cardOrder(cardId)
    const card = graph.cardById(cardId)
    if (order === undefined || !card || unreadableCard(card)) return false
    const updated = updater(card)
    if (updated === card) return false
    const nextCard = isAgentUnadoptedCard(card)
      ? { ...updated, lastModifiedBy: rendererUserCardAuthorship() }
      : updated
    return writeBoardState((draft) => {
      if (draft.cards[order]?.id === cardId) draft.cards[order] = nextCard
    }, options)
  }
  const commit = (
    label: string,
    updater: (draft: BoardCommitState, base: Readonly<BoardCommitState>) => void,
    events: IntentLogEventDraft[],
    history: CommitHistory = 'user',
    options: {
      skipPersist?: boolean
      commitId?: string
      at?: string
      stamped?: IntentLogEvent[]
      insertIntentAt?: number
      bypassDeletingGuard?: boolean
    } = {},
  ): CommitResult => {
    if (!(options.bypassDeletingGuard ? profileMutationAdmittedBase() : profileMutationAdmitted())) {
      return { commitId: null, changed: false }
    }
    const base = boardCommitState()
    const { next, forwardPatches, inversePatches } = captureCommitPatches(base, (draft) => updater(draft, base))
    const changed = forwardPatches.length > 0
    if (!changed && events.length === 0) return { commitId: null, changed: false }
    const commitId = options.commitId ?? newId('commit')
    const at = options.at ?? new Date().toISOString()
    const stamped = options.stamped ?? stampForCommit(events, commitId, at)
    const emission = changed
      ? boardChangeFor(
        history === 'external' ? 'external-authority' : 'commit',
        base,
        next,
        forwardPatches,
        { commitId, label },
      )
      : null
    const ended = changed && history === 'ending' ? undoStacksAfterEnding(get(), base, next) : null
    set((s) => ({
      ...(changed ? next : null),
      ...appendStampedEvents(s, stamped, options.insertIntentAt),
      ...boardChangePatch(s, emission),
      ...(changed
        ? ended ?? (history === 'partOfSend' ? null : history !== 'external'
          ? {
            undoStack: [
              ...s.undoStack,
              {
                kind: 'patches' as const,
                id: newId('hist'),
                commitId,
                label,
                createdAt: at,
                inversePatches: withItemIds(base, inversePatches, next),
                forwardPatches: withItemIds(base, forwardPatches, next),
              },
            ].slice(-UNDO_RING_LIMIT),
            redoStack: [],
          }
          : {
              undoStack: rebaseUndoStackForAuthoritativeUpdate(s.undoStack, 'undo', base, next),
              redoStack: rebaseUndoStackForAuthoritativeUpdate(s.redoStack, 'redo', base, next),
            })
        : null),
    }))
    if (!options.skipPersist) persist()
    return { commitId, changed }
  }

  const commitPublic = (
    label: string,
    updater: (draft: BoardCommitState) => void,
    events: IntentLogEventDraft[],
  ): CommitResult => {
    const base = boardCommitState()
    const preview = captureCommitPatches(base, updater).next
    const previewCards = new Map(preview.cards.map((card) => [card.id, card]))
    adoptAgentCards(base.cards.flatMap((card) => {
      const next = previewCards.get(card.id)
      return next
        && isAgentUnadoptedCard(card)
        && stableStringify(card) !== stableStringify(next)
        ? [card.id]
        : []
    }))
    return commit(label, (draft) => updater(draft), events)
  }

  const currentHistoryBoard = (): HistoryBoardState => {
    const { cards, connections, outputs } = get()
    return { cards, connections, outputs }
  }

  const makeHistoryEntry = (action: HistoryAction, commitId?: string): HistoryEntry => ({
    id: newId('hist'),
    ...(commitId ? { commitId } : {}),
    createdAt: new Date().toISOString(),
    scope: 'structural',
    action,
  })

  const commitInteractionSummary = (
    action: HistoryAction | undefined,
    events: IntentLogEventDraft[],
    captureTiming: PackagedProfileCaptureTiming = 'immediate',
  ) => {
    if (!profileMutationAdmitted()) return
    if (!action && events.length === 0) return
    const commitId = newId('commit')
    const at = new Date().toISOString()
    const stamped = stampForCommit(events, commitId, at)
    set((s) => ({
      ...appendStampedEvents(s, stamped),
      ...(action
        ? {
            undoStack: [...s.undoStack, makeHistoryEntry(action, commitId)].slice(-UNDO_RING_LIMIT),
            redoStack: [],
          }
        : null),
    }))
    persist(captureTiming)
  }

  return {
    boardCommitState,
    boardChangePatch,
    boardChangeFor,
    stampForCommit,
    writeBoardState,
    adoptAgentCards,
    adoptAgentCard,
    adoptStructurallyChangedAgentCards,
    planCardInsertion,
    writeUserCardEdit,
    commit,
    commitPublic,
    currentHistoryBoard,
    commitInteractionSummary,
  }
}

export type BoardCommits = ReturnType<typeof createBoardCommits>
