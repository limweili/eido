import type { AiProvider } from '../../brain/aiProviderTypes'
import { flattenTranscript, withRoundMessages } from '../../brain/transcript'
import type {
  ConversationProvenance,
  ConversationTurnRecord,
  RunContextBudget,
  RunRecord,
  SourceContextSnapshot,
  TranscriptMessage,
} from '../types'
import { findDraftItem } from '../commitFunnel'
import type { GetGraph, GraphCore, StartRunFields } from './types'
import type { BackgroundWrites } from './backgroundWrites'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import { applyConversationProgressTo, conversationGoesOn, type ConversationProgress } from './conversationProgress'
import type { ProfileAuthority } from './profileAuthority'
import { closedBoard } from './profileSession'
import { shared } from './sharedState'
import { forgetRunLeftRunning } from './endedRuns'
import {
  planConversationContinuation,
  planRunStart,
  type ConversationContinuation,
  type StartedRun,
} from './runStarts'
import type { RunStartsOnBoard } from './runStartsOnBoard'
import { forgetRestoredRunCut } from './restoredRuns'
import type { RunSettlement } from './runSettlement'

export type ConversationRunInit = {
  model: string
  provider?: AiProvider
  usedCardIds: string[]
  usedConnectionIds: string[]
  modIds?: string[]
  appliedMods?: RunRecord['appliedMods']
  conversation: ConversationProvenance
  participantProviders?: Readonly<Record<string, AiProvider>>
  seedTranscript?: TranscriptMessage[]
  sourceContext?: SourceContextSnapshot
  contextBudget?: RunContextBudget
  triggeredBy?: RunRecord['triggeredBy']
  aiAccessPhases?: RunRecord['aiAccessPhases']
}

const conversationRunFields = (init: ConversationRunInit): StartRunFields => ({
  model: init.model,
  provider: init.provider,
  usedCardIds: init.usedCardIds,
  usedConnectionIds: init.usedConnectionIds,
  modIds: init.modIds ?? init.conversation.topLevelMods.map((mod) => mod.cardId),
  appliedMods: init.appliedMods ?? [],
  compiledInstruction: '',
  conversation: init.conversation,
  participantProviders: init.participantProviders,
  contextBudget: init.contextBudget,
  triggeredBy: init.triggeredBy,
  aiAccessPhases: init.aiAccessPhases,
  seedTranscript: init.seedTranscript ?? [],
  sourceContext: init.sourceContext,
})

export type ConversationRunActions = {
  beginConversationRun: (conversationCardId: string, init: ConversationRunInit) => StartedRun
  beginConversationRunOnBoard: (
    ideaId: string,
    conversationCardId: string,
    init: ConversationRunInit,
    mayStart: () => boolean,
  ) => Promise<StartedRun | undefined>
  continueConversationRun: (
    conversationCardId: string,
    versionId: string,
    provenance: ConversationProvenance,
    sourceContext?: SourceContextSnapshot,
    mods?: Pick<RunRecord, 'modIds' | 'appliedMods'>,
    aiAccessPhase?: NonNullable<RunRecord['aiAccessPhases']>[number],
  ) => { runId: string; versionId: string }
  continueConversationRunOnBoard: (
    ideaId: string,
    continuation: ConversationContinuation,
    mayStart: () => boolean,
  ) => Promise<{ runId: string; versionId: string } | undefined>
  waitForConversationBoard: (ideaId: string | null) => Promise<void>
  updateConversationProvenance: (runId: string, partial: Partial<ConversationProvenance>) => void
  appendTranscriptMessage: (versionId: string, message: TranscriptMessage) => void
  holdTranscriptMessage: (ideaId: string | null, versionId: string, message: TranscriptMessage) => () => Promise<boolean>
  appendTranscriptChunk: (versionId: string, messageId: string, chunk: string) => void
  resetTranscriptMessage: (versionId: string, messageId: string) => void
  finishTranscriptMessage: (versionId: string, messageId: string) => void
  recordConversationTurn: (runId: string, turn: ConversationTurnRecord) => void
  showConversationProgress: (runId: string, progress: ConversationProgress) => void
  saveConversationProgress: (
    runId: string,
    progress: () => ConversationProgress,
    ideaId: string | null,
  ) => Promise<'saved' | 'waiting' | 'gone'>
  closedConversationGoesOn: (runId: string, ideaId: string) => boolean
  finishConversationRun: (runId: string) => void
  failConversationRun: (runId: string, message: string) => void
  cancelConversationRun: (runId: string) => void
  dismissSourceChanges: (versionId: string, signature: string) => void
}

export function createConversationRunActions(
  get: GetGraph,
  {
    profileMutationAdmitted,
    waitForBoardReplacementsToSettle,
    writeBoardState,
    commit,
    visitOutputVersions,
    monotonicIsoTimestamp,
    mutateTargetIdeaBoard,
    startRun,
    startRunOnBoard,
    settleRun,
  }: BoardSaving & ProfileAuthority & BoardCommits & BackgroundWrites & RunSettlement & RunStartsOnBoard & Pick<GraphCore, 'startRun'>,
): ConversationRunActions {
  return {
    beginConversationRun: (conversationCardId, init) =>
      startRun(conversationCardId, 'conversation', conversationRunFields(init)),

    beginConversationRunOnBoard: (ideaId, conversationCardId, init, mayStart) => startRunOnBoard(
      ideaId,
      mayStart,
      () => get().beginConversationRun(conversationCardId, init),
      (board, settings) => planRunStart(board, settings, conversationCardId, 'conversation', conversationRunFields(init)),
    ),

    continueConversationRun: (
      conversationCardId,
      versionId,
      provenance,
      sourceContext,
      mods,
      aiAccessPhase,
    ) => {
      if (!profileMutationAdmitted()) {
        throw new Error('Cannot continue a conversation while the active Board is changing')
      }
      const { apply, events, started } = planConversationContinuation(get(), get().settings, {
        conversationCardId, versionId, provenance, sourceContext, mods, aiAccessPhase,
      })
      forgetRestoredRunCut(started.runId)
      forgetRunLeftRunning(started.runId)

      commit('Continue conversation', apply, events)

      return started
    },

    continueConversationRunOnBoard: (ideaId, continuation, mayStart) => startRunOnBoard(
      ideaId,
      mayStart,
      () => get().continueConversationRun(
        continuation.conversationCardId,
        continuation.versionId,
        continuation.provenance,
        continuation.sourceContext,
        continuation.mods,
        continuation.aiAccessPhase,
      ),
      (board, settings) => {
        const planned = planConversationContinuation(board, settings, continuation)
        forgetRestoredRunCut(planned.started.runId)
        forgetRunLeftRunning(planned.started.runId)
        return planned
      },
    ),

    waitForConversationBoard: async (ideaId) => {
      await waitForBoardReplacementsToSettle(ideaId, false)
    },

    updateConversationProvenance: (runId, partial) => {
      writeBoardState((draft) => {
        const run = findDraftItem(draft.runs, (r) => r.id === runId && r.conversation)
        if (run?.conversation) run.conversation = { ...run.conversation, ...partial }
      })
    },

    appendTranscriptMessage: (versionId, message) => {
      writeBoardState((draft) => {
        visitOutputVersions(draft, versionId, (version) => {
          version.transcript = [...(version.transcript ?? []), message]
        })
      })
    },

    holdTranscriptMessage: (ideaId, versionId, message) => {
      const replacedCountAtSend = shared.allBoardsReplacedCount
      return async () => {
        let isKept = false
        const keep = (board: Parameters<typeof visitOutputVersions>[0]) => {
          if (shared.allBoardsReplacedCount !== replacedCountAtSend) return
          visitOutputVersions(board, versionId, (version) => {
            isKept = true
            version.transcript = withRoundMessages(version.transcript ?? [], [message])
            version.text = flattenTranscript(version.transcript)
          })
        }
        await waitForBoardReplacementsToSettle(ideaId, false)
        await mutateTargetIdeaBoard(
          ideaId,
          () => { writeBoardState(keep) },
          (board) => {
            keep(board)
            if (!isKept) return null
            board.updatedAt = monotonicIsoTimestamp(board.updatedAt)
            return board
          },
          true,
        )
        return isKept
      }
    },

    appendTranscriptChunk: (versionId, messageId, chunk) => {
      writeBoardState(
        (draft) => {
          visitOutputVersions(draft, versionId, (version) => {
            version.transcript = (version.transcript ?? []).map((m) =>
              m.id === messageId ? { ...m, text: m.text + chunk } : m,
            )
          })
        },
        { persist: false, refreshBrowserPendingSave: true },
      )
    },

    resetTranscriptMessage: (versionId, messageId) => {
      writeBoardState(
        (draft) => {
          visitOutputVersions(draft, versionId, (version) => {
            const message = version.transcript?.find((candidate) => candidate.id === messageId)
            if (!message?.streaming) return
            message.text = ''
            version.text = flattenTranscript(version.transcript ?? [])
          })
        },
        { persist: false, refreshBrowserPendingSave: true },
      )
    },

    finishTranscriptMessage: (versionId, messageId) => {
      writeBoardState((draft) => {
        visitOutputVersions(draft, versionId, (version) => {
          const transcript = (version.transcript ?? []).map((m) =>
            m.id === messageId ? { ...m, streaming: false } : m,
          )
          version.transcript = transcript
          version.text = flattenTranscript(transcript)
        })
      })
    },

    recordConversationTurn: (runId, turn) => {
      writeBoardState((draft) => {
        const run = findDraftItem(draft.runs, (r) => r.id === runId && r.conversation)
        if (run?.conversation) {
          run.conversation = { ...run.conversation, turns: [...run.conversation.turns, turn] }
        }
      })
    },

    showConversationProgress: (runId, progress) => {
      writeBoardState((draft) => { applyConversationProgressTo(draft, runId, progress) })
    },

    saveConversationProgress: async (runId, progress, ideaId) => {
      let outcome: 'saved' | 'waiting' | 'gone' = 'waiting'
      const apply = (
        board: Parameters<typeof applyConversationProgressTo>[0],
        knownCards?: Parameters<typeof applyConversationProgressTo>[3],
      ) => {
        outcome = applyConversationProgressTo(board, runId, progress(), knownCards) ? 'saved' : 'gone'
        return outcome === 'saved'
      }
      await mutateTargetIdeaBoard(
        ideaId,
        () => { writeBoardState((draft) => { apply(draft) }) },
        (board) => {
          if (!apply(board, closedBoard(ideaId)?.cards)) return null
          board.updatedAt = monotonicIsoTimestamp(board.updatedAt)
          return board
        },
        true,
      )
      return outcome
    },

    closedConversationGoesOn: (runId, ideaId) => {
      const board = closedBoard(ideaId)
      return !board || conversationGoesOn(board, runId)
    },

    finishConversationRun: (runId) => settleRun(runId, 'done'),

    failConversationRun: (runId, message) => settleRun(runId, 'failed', message),

    cancelConversationRun: (runId) => settleRun(runId, 'canceled'),

    dismissSourceChanges: (versionId, signature) => {
      writeBoardState((draft) => {
        visitOutputVersions(draft, versionId, (version) => {
          version.sourceChangeDismissedSignature = signature
        })
      })
    },
  }
}
