import { ASK_V3_META_KEY, readAskV3State, writeAskV3Meta } from '../../brain/askMode'
import {
  CARD_AI_PROVIDER_SETTING,
  CARD_CLI_REASONING_SETTING,
  CARD_CLI_WORKSPACE_SETTING,
} from '../../brain/cardAiSettings'
import { RESEARCH_JOB_SETTING, researchJobOf } from '../../brain/researchJobMeta'
import {
  clearSetting,
  readSetting,
  withCardEnvelope,
  writeSetting,
} from '../../persistence/settingsEnvelope'
import { newId } from '../../shared/ids'
import type { Card, Highlight, IntentLogEventDraft } from '../types'
import {
  UNDO_RING_LIMIT,
  applyRingPatches,
  isAgentUndoEntry,
  isPatchUndoEntry,
  type AgentUndoEntry,
  type BoardCommitState,
  type PatchUndoEntry,
} from '../commitFunnel'
import {
  applyHistoryAction,
  cardUpdateAction,
  structuralEventDrafts,
  prepareActionForApply,
  type CardHistoryKind,
} from '../history'
import { boardFilesRoomUsed } from '../../persistence/profileRoom'
import type { GraphState } from '../store'
import type { Selection, SetGraph, GetGraph, GraphCore } from './types'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import type { ProfileRoomChecks } from './profileRoom'
import { stageKnownOriginsIntroducedBetween } from './profileSession'
import { replayAgentEntry } from './agentSteps'
import { withRoundOnLiveBoard, withoutRevivedAnswers } from './runEndings'
import { replayStepOnLiveBoard, withoutMissingGroups } from './stepReplay'
import { olderStepsAfterReplay } from './undoRebase'

export type UndoActions = {
  undo: () => void
  redo: () => void
  recordCardStructuralChange: (
    label: CardHistoryKind,
    beforeCards: Card[],
    afterCards: Card[],
  ) => void
}

function highlightsAfterReplay(
  base: BoardCommitState,
  replayed: BoardCommitState,
  recorded: Highlight[],
): Highlight[] {
  const baseCardIds = new Set(base.cards.map((card) => card.id))
  const cardIds = new Set(replayed.cards.map((card) => card.id))
  const tagIds = new Set(replayed.highlightTags.map((tag) => tag.id))
  const liveById = new Map(base.highlights.map((highlight) => [highlight.id, highlight]))
  const recordedIds = new Set(recorded.map((highlight) => highlight.id))
  const next = [
    ...recorded.flatMap((highlight) => (
      liveById.get(highlight.id) ?? (baseCardIds.has(highlight.cardId) ? [] : highlight)
    )),
    ...base.highlights.filter((highlight) => !recordedIds.has(highlight.id)),
  ].filter((highlight) => cardIds.has(highlight.cardId) && tagIds.has(highlight.tagId))
  return next.length === base.highlights.length
    && next.every((highlight, index) => highlight === base.highlights[index])
    ? base.highlights
    : next
}

export function createUndoActions(
  set: SetGraph,
  get: GetGraph,
  {
    profileMutationAdmitted,
    persist,
    boardCommitState,
    boardChangePatch,
    boardChangeFor,
    stampForCommit,
    appendStampedEvents,
    writeBoardState,
    adoptStructurallyChangedAgentCards,
    currentHistoryBoard,
    commitInteractionSummary,
    admitUndo,
  }: BoardSaving & BoardCommits & ProfileRoomChecks & Pick<GraphCore, 'persist' | 'appendStampedEvents'>,
): UndoActions {
  const preserveLiveCardSettings = (
    baseCards: readonly Card[],
    nextCards: readonly Card[],
  ): Card[] => {
    let baseById: Map<string, Card> | undefined
    return withoutMissingGroups(nextCards).map((card, index) => {
      let live: Card | undefined = baseCards[index]
      if (!live && !baseById) return card
      if (live?.id !== card.id) {
        baseById ??= new Map(baseCards.map((item) => [item.id, item]))
        live = baseById.get(card.id)
      }
      if (!live || live === card) return card
      const provider = readSetting(live, CARD_AI_PROVIDER_SETTING)
      if (provider && (provider !== readSetting(card, CARD_AI_PROVIDER_SETTING) || live.model !== card.model)) {
        card = withCardEnvelope(
          { ...card, model: live.model },
          writeSetting(card, CARD_AI_PROVIDER_SETTING, provider),
        )
      }
      if (card.kind === 'askAi' && card.meta?.[ASK_V3_META_KEY]) {
        const room = readAskV3State(card.meta)
        const seats = readAskV3State(live.meta).standaloneParticipants
        const standaloneParticipants = room.standaloneParticipants.map(seat => {
          if (seat.provider || seat.id === 'default') return seat
          const pinned = seats.find(p => p.id === seat.id && p.model === seat.model)?.provider
          return pinned ? { ...seat, provider: pinned } : seat
        })
        if (standaloneParticipants.some((p, i) => p !== room.standaloneParticipants[i])) {
          card = { ...card, meta: writeAskV3Meta(card.meta, { ...room, standaloneParticipants }) }
        }
      }
      for (const setting of [CARD_CLI_WORKSPACE_SETTING, CARD_CLI_REASONING_SETTING]) {
        const value = readSetting(live, setting)
        if (value !== readSetting(card, setting)) card = withCardEnvelope(card, writeSetting(card, setting, value))
      }
      const liveJob = researchJobOf(live)
      const nextJob = researchJobOf(card)
      if (liveJob?.id === nextJob?.id && liveJob?.submittedAt === nextJob?.submittedAt) return card
      return withCardEnvelope(
        card,
        liveJob === null
          ? clearSetting(card, RESEARCH_JOB_SETTING)
          : writeSetting(card, RESEARCH_JOB_SETTING, liveJob),
      )
    })
  }

  const selectionAfterReplay = (
    s: Pick<GraphState, 'selection' | 'selectedCardIds'>,
    next: Pick<BoardCommitState, 'cards' | 'connections'>,
  ): Pick<GraphState, 'selection' | 'selectedCardIds'> => {
    const selected = s.selection
    const live = s.selectedCardIds.length || selected?.kind === 'card'
      ? new Set(next.cards.map(card => card.id))
      : null
    const ids = live ? s.selectedCardIds.filter(id => live.has(id)) : s.selectedCardIds
    const selection: Selection = selected?.kind === 'card'
      ? (live?.has(selected.id) ? selected : null)
      : selected?.kind === 'connection'
        ? (next.connections.some(c => c.id === selected.id) ? selected : null)
        : null
    return {
      selection,
      selectedCardIds: ids.length === s.selectedCardIds.length ? s.selectedCardIds : ids,
    }
  }

  const replayRingEntry = (
    recorded: PatchUndoEntry,
    direction: 'undo' | 'redo',
    events: IntentLogEventDraft[],
  ) => {
    if (!profileMutationAdmitted()) return
    const base = boardCommitState()
    const { patches, entry: refreshed } = replayStepOnLiveBoard(
      base,
      direction === 'undo' ? withRoundOnLiveBoard(base, recorded) : recorded,
      direction,
    )
    const entry = { ...refreshed, highlightsBeforeReplay: base.highlights }
    const patched = applyRingPatches(base, patches)
    const recordedHighlights = recorded.highlightsBeforeReplay ?? patched.highlights
    const replayed = withoutRevivedAnswers(base, {
      ...patched,
      highlights: highlightsAfterReplay(base, patched, recordedHighlights),
    })
    const next: BoardCommitState = {
      ...replayed,
      cards: replayed.cards === base.cards
        ? base.cards
        : preserveLiveCardSettings(base.cards, replayed.cards),
    }
    if (!admitUndo(boardFilesRoomUsed(next) - boardFilesRoomUsed(base))) return
    stageKnownOriginsIntroducedBetween(base.cards, next.cards)
    const stamped = events.length
      ? stampForCommit(events, newId('commit'), new Date().toISOString())
      : []
    const emission = boardChangeFor(direction, base, next, patches, {
      targetCommitId: entry.commitId,
      label: entry.label,
    })
    set((s) => ({
      ...next,
      ...appendStampedEvents(s, stamped),
      ...boardChangePatch(s, emission),
      ...(direction === 'undo'
        ? {
            undoStack: s.undoStack.slice(0, -1),
            redoStack: [...s.redoStack, entry].slice(-UNDO_RING_LIMIT),
          }
        : {
            undoStack: [...s.undoStack, entry].slice(-UNDO_RING_LIMIT),
            redoStack: s.redoStack.slice(0, -1),
          }),
      ...selectionAfterReplay(s, next),
      connectionEditorId: null,
    }))
    persist()
  }

  const takeNoticeAway = () => {
    if (get().undoNoticeId) set({ undoNoticeId: null })
  }

  const replayAgentStep = (recorded: AgentUndoEntry, direction: 'undo' | 'redo') => {
    const base = boardCommitState()
    const { next, expected, entry } = replayAgentEntry(base, recorded, direction)
    if (!admitUndo(boardFilesRoomUsed(next) - boardFilesRoomUsed(base))) return
    const [from, to] = direction === 'undo'
      ? ['undoStack', 'redoStack'] as const
      : ['redoStack', 'undoStack'] as const
    const older = olderStepsAfterReplay(get()[from].slice(0, -1), direction, expected, next)
    if (!entry) {
      set({ [from]: older, undoNoticeId: newId('notice') })
      return
    }
    stageKnownOriginsIntroducedBetween(base.cards, next.cards)
    const emission = boardChangeFor(direction, base, next, [], { label: entry.label })
    set((s) => ({
      ...next,
      ...boardChangePatch(s, emission),
      [from]: older,
      [to]: [...s[to], entry].slice(-UNDO_RING_LIMIT),
      ...selectionAfterReplay(s, next),
      connectionEditorId: null,
    }))
    persist()
  }

  return {
    undo: () => {
      if (!profileMutationAdmitted()) return
      const entry = get().undoStack[get().undoStack.length - 1]
      takeNoticeAway()
      if (!entry) return
      if (isAgentUndoEntry(entry)) {
        replayAgentStep(entry, 'undo')
        return
      }
      if (isPatchUndoEntry(entry)) {
        replayRingEntry(entry, 'undo', [])
        return
      }
      const prepared = prepareActionForApply(currentHistoryBoard(), entry.action, 'backward')
      const preparedEntry = { ...entry, action: prepared }
      const nextBoard = applyHistoryAction(currentHistoryBoard(), prepared, 'backward')
      const preservedCards = preserveLiveCardSettings(get().cards, nextBoard.cards)
      stageKnownOriginsIntroducedBetween(get().cards, preservedCards)
      writeBoardState(
        (draft) => {
          draft.cards = preservedCards
          draft.connections = nextBoard.connections
          draft.outputs = nextBoard.outputs
        },
        {
          boardChange: {
            source: 'undo',
            targetCommitId: entry.commitId,
            label: 'label' in entry.action ? entry.action.label : undefined,
          },
        },
      )
      set((s) => ({
        undoStack: s.undoStack.slice(0, -1),
        redoStack: [...s.redoStack, preparedEntry].slice(-UNDO_RING_LIMIT),
        ...selectionAfterReplay(s, { cards: preservedCards, connections: nextBoard.connections }),
      }))
    },

    redo: () => {
      if (!profileMutationAdmitted()) return
      const entry = get().redoStack[get().redoStack.length - 1]
      takeNoticeAway()
      if (!entry) return
      if (isAgentUndoEntry(entry)) {
        replayAgentStep(entry, 'redo')
        return
      }
      if (isPatchUndoEntry(entry)) {
        replayRingEntry(entry, 'redo', [])
        return
      }
      const prepared = prepareActionForApply(currentHistoryBoard(), entry.action, 'forward')
      const preparedEntry = { ...entry, action: prepared }
      const nextBoard = applyHistoryAction(currentHistoryBoard(), prepared, 'forward')
      const preservedCards = preserveLiveCardSettings(get().cards, nextBoard.cards)
      stageKnownOriginsIntroducedBetween(get().cards, preservedCards)
      writeBoardState(
        (draft) => {
          draft.cards = preservedCards
          draft.connections = nextBoard.connections
          draft.outputs = nextBoard.outputs
        },
        {
          boardChange: {
            source: 'redo',
            targetCommitId: entry.commitId,
            label: 'label' in entry.action ? entry.action.label : undefined,
          },
        },
      )
      set((s) => ({
        undoStack: [...s.undoStack, preparedEntry].slice(-UNDO_RING_LIMIT),
        redoStack: s.redoStack.slice(0, -1),
        ...selectionAfterReplay(s, { cards: preservedCards, connections: nextBoard.connections }),
      }))
    },

    recordCardStructuralChange: (label, beforeCards, afterCards) => {
      const action = cardUpdateAction(label, beforeCards, afterCards)
      if (!action || action.type !== 'cardsUpdated') return
      adoptStructurallyChangedAgentCards(action)
      commitInteractionSummary(action, structuralEventDrafts(action.patches), 'routine-quiet')
    },
  }
}
