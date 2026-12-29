import {
  ASK_V3_META_KEY,
  pickDistinctModels,
  readAskV3State,
  writeAskV3Meta,
  type AskV3State,
} from '../../brain/askMode'
import { isAiProvider, type AiProvider } from '../../brain/aiProviderTypes'
import {
  CARD_AI_PROVIDER_SETTING,
  CARD_CLI_REASONING_SETTING,
  CARD_CLI_WORKSPACE_SETTING,
  cardAiProvider,
  resolveCardAiSettings,
} from '../../brain/cardAiSettings'
import { RESEARCH_JOB_SETTING, researchJobOf } from '../../brain/researchJobMeta'
import {
  DEFAULT_RESEARCH_DEPTH,
  RESEARCH_DEPTH_SETTING,
  researchDepthOf,
} from '../../brain/researchDepth'
import type { ResearchReasoningDepth } from '../../brain/linkup'
import {
  REACH_MODE_SETTING,
  DEFAULT_REACH_MODE,
  reachModeOf,
  type ReachMode,
} from '../../brain/reachMode'
import {
  clearSetting,
  hasSetting,
  readSetting,
  setCardEnvelope,
  withCardEnvelope,
  writeSetting,
} from '../../persistence/settingsEnvelope'
import { newId } from '../../shared/ids'
import { isProfileReviewExecution } from '../../shared/profileReviewPolicy'
import { isAgentUnadoptedCard } from '../cardAuthorship'
import { unreadableCard } from '../unreadable'
import { cardFootprint } from '../cardOrganization'
import {
  nearestReasoningEffort,
  type Card,
  type Connection,
  type ConversationStyle,
  type ReasoningEffort,
} from '../types'
import { findDraftItem } from '../commitFunnel'
import { placeCreatedCard, reconcileGroupMembership } from '../cardPlacement'
import type { SetGraph, GetGraph } from './types'
import { shared } from './sharedState'
import { normalizeProviderModelSettingsMap } from './aiSettings'
import {
  isSendTakenBack,
  isSendUnwritten,
  noteWaitingSend,
  undoStacksWithOpenSend,
  undoStacksWithSend,
  undoStacksWithoutUnsentSend,
  type Send,
} from './askSends'
import type { BackgroundWrites } from './backgroundWrites'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import { cloneForLog } from './cardHelpers'
import type { ProfileAuthority } from './profileAuthority'
import { rendererUserCardAuthorship } from './profileSession'
import { BOARD_REPLACEMENT_DEFERRED_ERROR, enqueueCandidateCommit } from './profileTransitions'




export type AskWriteOptions = Readonly<{ streamedText?: boolean; send?: Send }>

export type CardAiActions = {
  setCardReach: (id: string, reach: 'off' | ReachMode) => void
  setCardResearchDepth: (id: string, depth: ResearchReasoningDepth) => void
  recordCardResearchJob: (cardId: string, jobId: string, targetIdeaId?: string | null) => Promise<void>
  clearCardResearchJob: (cardId: string, expectedJobId?: string, targetIdeaId?: string | null) => void
  setCardProvider: (id: string, provider: AiProvider) => void
  setCardAiModel: (id: string, model: string, provider: AiProvider, effort?: ReasoningEffort) => void
  updateAskV3State: (
    id: string,
    updater: (current: AskV3State) => AskV3State,
    options?: AskWriteOptions,
  ) => void
  openSend: (send: Send) => void
  closeSend: (send: Send) => void
  forgetUnsentSend: (send: Send) => void
  createDebateFromSelection: (noteIds: string[]) => string | undefined
  createNoteFromAskMessage: (askCardId: string, text: string, title?: string) => string | undefined
  setConversationStyle: (id: string, style: ConversationStyle) => void
  setConversationTurns: (id: string, turns: number) => void
}

export function createCardAiActions(
  set: SetGraph,
  get: GetGraph,
  {
    profileMutationAdmitted,
    shouldDeferForBoardAuthority,
    waitForBoardReplacementsToSettle,
    boardCommitState,
    writeBoardState,
    writeUserCardEdit,
    commit,
    monotonicIsoTimestamp,
    persistLiveBoardDurably,
    mutateTargetIdeaBoard,
  }: BoardSaving & ProfileAuthority & BoardCommits & BackgroundWrites,
): CardAiActions {
  return {
    setCardReach: (id, reach) => {
      writeUserCardEdit(id, (card) => {
        if (card.kind !== 'askAi') return card
        const wantsOn = reach !== 'off'
        const hasSomeKey = hasSetting(card, REACH_MODE_SETTING)
        const hasResearchKey = hasSomeKey && reachModeOf(card) === 'research'
        const wantsKey = reach === 'research'
        const alreadyOn = card.agentic === true
        if (alreadyOn === wantsOn && hasResearchKey === wantsKey && hasSomeKey === wantsKey) {
          return card
        }
        const next = withCardEnvelope(
          card,
          writeSetting(card, REACH_MODE_SETTING, wantsKey ? 'research' : DEFAULT_REACH_MODE),
        )
        if (wantsOn) next.agentic = true
        else delete next.agentic
        return next
      })
    },

    setCardResearchDepth: (id, depth) => {
      writeUserCardEdit(id, (card) => {
        if (card.kind !== 'askAi') return card
        const hasKey = hasSetting(card, RESEARCH_DEPTH_SETTING)
        const wantsKey = depth !== DEFAULT_RESEARCH_DEPTH
        if (hasKey === wantsKey && researchDepthOf(card) === depth) return card
        return withCardEnvelope(card, writeSetting(card, RESEARCH_DEPTH_SETTING, depth))
      })
    },

    recordCardResearchJob: (cardId, jobId, targetIdeaId) => {
      const submittedAt = new Date().toISOString()
      const originatingIdeaId = get().currentIdeaId
      let attemptedAuthorityReconcile = false
      const executeRecordAttempt = (
        attemptTargetIdeaId: string | null | undefined,
      ): Promise<void> => mutateTargetIdeaBoard(
        attemptTargetIdeaId,
        () => {
          const liveTargetId = attemptTargetIdeaId === undefined ? originatingIdeaId : attemptTargetIdeaId
          const applyAndPersistLive = () => {
            if (
              shouldDeferForBoardAuthority(liveTargetId, !attemptedAuthorityReconcile)
              || get().currentIdeaId !== liveTargetId
            ) {
              throw BOARD_REPLACEMENT_DEFERRED_ERROR
            }
            if (!profileMutationAdmitted()) {
              throw new Error('Board mutation admission is closed for research job acknowledgement')
            }
            const existingCard = get().cards.find((candidate) => candidate.id === cardId)
            if (!existingCard || existingCard.kind !== 'askAi') {
              throw new Error(`Ask AI card ${cardId} not found for research job acknowledgement`)
            }
            const existingJob = researchJobOf(existingCard)
            if (existingJob && existingJob.id !== jobId) {
              throw new Error(
                `Ask AI card ${cardId} already holds standing research job ${existingJob.id}; refusing to overwrite with ${jobId}`,
              )
            }
            if (!existingJob) {
              const wrote = writeBoardState(
                (draft) => {
                  const card = findDraftItem(draft.cards, (candidate) => candidate.id === cardId)
                  if (!card || card.kind !== 'askAi') return
                  setCardEnvelope(card, writeSetting(card, RESEARCH_JOB_SETTING, {
                    id: jobId,
                    submittedAt,
                  }))
                },
                { persist: false },
              )
              if (!wrote && researchJobOf(get().cards.find((c) => c.id === cardId))?.id !== jobId) {
                throw new Error(`Could not record research job acknowledgement on Ask AI card ${cardId}`)
              }
            }
            return persistLiveBoardDurably()
          }
          if (shared.queuedCandidateCommitCount > 0 || shared.activeCandidateCommitCount > 0) {
            return enqueueCandidateCommit(applyAndPersistLive)
          }
          const pending = applyAndPersistLive()
          shared.queuedCandidateCommitCount += 1
          const tracked = shared.candidateCommitQueue
            .catch(() => {})
            .then(() => pending)
            .finally(() => {
              shared.queuedCandidateCommitCount = Math.max(0, shared.queuedCandidateCommitCount - 1)
            })
          shared.candidateCommitQueue = tracked.then(() => undefined, () => undefined)
          return pending
        },
        (board) => {
          const card = board.cards.find((candidate) => candidate.id === cardId)
          if (!card || card.kind !== 'askAi') {
            throw new Error(`Ask AI card ${cardId} not found for research job acknowledgement`)
          }
          const existingJob = researchJobOf(card)
          if (existingJob && existingJob.id !== jobId) {
            throw new Error(
              `Ask AI card ${cardId} already holds standing research job ${existingJob.id}; refusing to overwrite with ${jobId}`,
            )
          }
          if (!existingJob) {
            setCardEnvelope(card, writeSetting(card, RESEARCH_JOB_SETTING, {
              id: jobId,
              submittedAt,
            }))
          }
          board.updatedAt = monotonicIsoTimestamp(board.updatedAt)
          return board
        },
        true,
        true,
        true,
        () => !attemptedAuthorityReconcile,
      )

      const executeRecordWithReplacementWait = async (
        attemptStart: number,
      ): Promise<void> => {
        const targetForRetry = targetIdeaId === undefined ? originatingIdeaId : targetIdeaId
        for (let attempt = attemptStart; attempt < 8; attempt += 1) {
          if (shouldDeferForBoardAuthority(targetForRetry, !attemptedAuthorityReconcile)) {
            if (await waitForBoardReplacementsToSettle(targetForRetry, !attemptedAuthorityReconcile)) {
              attemptedAuthorityReconcile = true
            }
          }
          try {
            await executeRecordAttempt(targetForRetry)
            return
          } catch (error) {
            if (error === BOARD_REPLACEMENT_DEFERRED_ERROR) {
              continue
            }
            throw error
          }
        }
        throw new Error(
          `Research job ${jobId} acknowledgement could not complete during repeated Board replacements`,
        )
      }

      const initialTargetId = targetIdeaId === undefined ? originatingIdeaId : targetIdeaId
      if (shouldDeferForBoardAuthority(initialTargetId, !attemptedAuthorityReconcile)) {
        return executeRecordWithReplacementWait(0)
      }
      try {
        return executeRecordAttempt(targetIdeaId).catch((error) => {
          if (error === BOARD_REPLACEMENT_DEFERRED_ERROR) {
            return executeRecordWithReplacementWait(1)
          }
          throw error
        })
      } catch (error) {
        if (error === BOARD_REPLACEMENT_DEFERRED_ERROR) {
          return executeRecordWithReplacementWait(1)
        }
        return Promise.reject(error)
      }
    },

    clearCardResearchJob: (cardId, expectedJobId, targetIdeaId) => {
      mutateTargetIdeaBoard(
        targetIdeaId,
        () => {
          writeBoardState((draft) => {
            const card = findDraftItem(draft.cards, (candidate) => candidate.id === cardId)
            if (!card || !hasSetting(card, RESEARCH_JOB_SETTING)) return
            if (expectedJobId !== undefined && researchJobOf(card)?.id !== expectedJobId) return
            setCardEnvelope(card, clearSetting(card, RESEARCH_JOB_SETTING))
          })
        },
        (board) => {
          const card = board.cards.find((candidate) => candidate.id === cardId)
          if (!card || !hasSetting(card, RESEARCH_JOB_SETTING)) return null
          if (expectedJobId !== undefined && researchJobOf(card)?.id !== expectedJobId) return null
          setCardEnvelope(card, clearSetting(card, RESEARCH_JOB_SETTING))
          board.updatedAt = monotonicIsoTimestamp(board.updatedAt)
          return board
        },
      )
    },

    setCardProvider: (id, provider) => {
      if (!isAiProvider(provider)) return
      const { settings, graph, setCardAiModel } = get()
      const card = graph().cardById(id)
      const selectedModel = provider === (settings.provider ?? 'openrouter')
        ? settings.model
        : normalizeProviderModelSettingsMap(settings.providerModels)[provider].model
      setCardAiModel(id, (cardAiProvider(card, settings) === provider && card?.model) || selectedModel, provider)
    },

    setCardAiModel: (id, model, provider, effort) => {
      if (isProfileReviewExecution() || !isAiProvider(provider) || !model.trim()) return
      const { settings } = get()
      writeBoardState((draft) => {
        const card = draft.cards.find((item) => item.id === id)
        if (!card || (card.kind !== 'askAi' && card.kind !== 'group')) return
        const previous = cardAiProvider(card, settings)
        const changed = previous !== provider
        const requested = effort ?? (changed ? undefined : readSetting(card, CARD_CLI_REASONING_SETTING))
        const next = requested && CARD_CLI_REASONING_SETTING.accepts(requested)
          ? nearestReasoningEffort(provider, requested, model.trim()) : undefined
        if (card.model === model.trim() && readSetting(card, CARD_AI_PROVIDER_SETTING) === provider
          && readSetting(card, CARD_CLI_REASONING_SETTING) === next) return

        if (changed) {
          setCardEnvelope(card, clearSetting(card, CARD_CLI_WORKSPACE_SETTING))
          for (const wire of draft.connections) {
            const participant = wire.meta?.aiParticipant
            if (wire.to.cardId === id && participant && !participant.provider) participant.provider = previous
          }
        }
        card.model = model.trim()
        setCardEnvelope(card, writeSetting(card, CARD_AI_PROVIDER_SETTING, provider))
        setCardEnvelope(card, writeSetting(card, CARD_CLI_REASONING_SETTING, next))
        if (card.kind === 'askAi' && card.meta?.[ASK_V3_META_KEY]) {
          const room = readAskV3State(card.meta)
          const standaloneParticipants = room.standaloneParticipants.map((speaker) => {
            if (speaker.id === 'default') return { id: speaker.id, model: model.trim() }
            return changed && !speaker.provider ? { ...speaker, provider: previous } : speaker
          })
          if (standaloneParticipants.length) card.meta = writeAskV3Meta(card.meta, { ...room, standaloneParticipants })
        }
        if (isAgentUnadoptedCard(card)) card.lastModifiedBy = rendererUserCardAuthorship()
      })
    },

    updateAskV3State: (id, updater, options) => {
      const send = options?.send
      if (!profileMutationAdmitted() || (send && isSendTakenBack(send.id))) return
      const settings = get().settings
      const before = send && get().graph().cardById(id)
      writeBoardState((draft) => {
        const card = draft.cards.find((candidate) => candidate.id === id)
        if (!card || card.kind !== 'askAi') return
        const ai = resolveCardAiSettings(card, settings)
        const current = readAskV3State(card.meta, {
          primaryModel: ai.model,
          pinnedModels: settings.recommendedModelCatalog,
          savedModels: ai.models,
          provider: ai.provider,
        })
        const next = updater(current)
        card.meta = writeAskV3Meta(card.meta, next)
      }, options?.streamedText
        ? { persist: false, refreshBrowserPendingSave: true, pendingSaveTiming: 'after-current-save' }
        : {})
      const after = send && get().graph().cardById(id)
      if (!send || !before || !after || before === after) return
      set(({ undoStack, redoStack, outputs }) => undoStacksWithSend({ undoStack, redoStack }, send, before, after, outputs))
    },

    openSend: (send) => {
      if (!profileMutationAdmitted()) return
      noteWaitingSend(send, true)
      set(({ undoStack, redoStack, outputs }) => undoStacksWithOpenSend({ undoStack, redoStack }, send, outputs))
    },

    closeSend: (send) => {
      noteWaitingSend(send, false)
      if (isSendUnwritten(get(), send)) get().forgetUnsentSend(send)
    },

    forgetUnsentSend: (send) => {
      const board = boardCommitState()
      set(({ undoStack, redoStack }) => undoStacksWithoutUnsentSend({ undoStack, redoStack }, send, board))
    },

    createDebateFromSelection: (noteIds) => {
      if (!profileMutationAdmitted()) return undefined
      const state = get()
      const selectedNotes = noteIds
        .map((noteId) => state.cards.find((card) => card.id === noteId && card.kind === 'note'))
        .filter((card): card is Card => Boolean(card) && !unreadableCard(card!))
      if (selectedNotes.length < 2) return undefined

      const maxRight = Math.max(
        ...selectedNotes.map((note) => note.position.x + cardFootprint(note).width),
      )
      const minY = Math.min(...selectedNotes.map((note) => note.position.y))
      const models = pickDistinctModels(selectedNotes.length, {
        primaryModel: state.settings.model,
        pinnedModels: state.settings.recommendedModelCatalog,
        savedModels: state.settings.models,
        provider: state.settings.provider ?? 'openrouter',
      })
      const askId = newId('askAi')
      const askCard = placeCreatedCard(state.cards, {
        id: askId,
        kind: 'askAi',
        blocks: [{ id: newId('blk'), text: '' }],
        model: models[0] ?? state.settings.model,
        position: { x: maxRight + 72, y: minY },
        size: { width: 540, height: 420 },
        meta: {
          [ASK_V3_META_KEY]: { versions: [], standaloneParticipants: [], ownAiRemoved: true },
        },
      })
      const newConnections: Connection[] = selectedNotes.map((note, index) => ({
        id: newId('conn'),
        meta: { aiParticipant: { model: models[index] ?? state.settings.model, provider: state.settings.provider ?? 'openrouter' } },
        from: { cardId: note.id },
        to: { cardId: askId },
        strength: 'strong',
        polarity: 'helps',
        role: 'feeds',
      }))

      commit(
        'Create debate',
        (draft) => {
          draft.cards = reconcileGroupMembership([...draft.cards, askCard])
          draft.connections.push(...newConnections)
        },
        [
          { type: 'card.created', cardId: askId, data: { card: cloneForLog(askCard) } },
          ...newConnections.map((connection) => ({
            type: 'connection.created' as const,
            connectionId: connection.id,
            data: { connection: cloneForLog(connection) },
          })),
        ],
      )
      set({ selection: { kind: 'card', id: askId }, selectedCardIds: [askId] })
      return askId
    },

    createNoteFromAskMessage: (askCardId, text, title) => {
      if (!profileMutationAdmitted()) return undefined
      const state = get()
      const askCard = state.cards.find((card) => card.id === askCardId)
      if (!askCard) return undefined
      const askSize = cardFootprint(askCard)
      const noteId = newId('note')
      const noteCard = placeCreatedCard(state.cards, {
        id: noteId,
        kind: 'note',
        ...(title ? { title } : {}),
        blocks: [{ id: newId('blk'), text }],
        position: {
          x: askCard.position.x + askSize.width + 56,
          y: askCard.position.y,
        },
      })
      commit(
        'Turn into a note',
        (draft) => {
          draft.cards = reconcileGroupMembership([...draft.cards, noteCard])
        },
        [{ type: 'card.created', cardId: noteId, data: { card: cloneForLog(noteCard) } }],
      )
      return noteId
    },

    setConversationStyle: (id, style) => {
      writeUserCardEdit(id, (card) =>
        card.kind === 'conversation' && card.conversationStyle !== style
          ? { ...card, conversationStyle: style }
          : card,
      )
    },

    setConversationTurns: (id, turns) => {
      const clamped = Math.max(1, Math.min(20, Math.round(turns) || 1))
      writeUserCardEdit(id, (card) =>
        card.kind === 'conversation' && card.conversationTurns !== clamped
          ? { ...card, conversationTurns: clamped }
          : card,
      )
    },
  }
}
