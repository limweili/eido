import type { AiProvider } from '../../brain/aiProviderTypes'
import { flattenTranscript } from '../../brain/transcript'
import { newId } from '../../shared/ids'
import { resolveProfileReviewModel } from '../../shared/profileReviewPolicy'
import type {
  ConversationProvenance,
  ConversationTurnRecord,
  RunContextBudget,
  RunRecord,
  SourceContextSnapshot,
  TranscriptMessage,
} from '../types'
import { findDraftItem } from '../commitFunnel'
import type { GetGraph, GraphCore } from './types'
import type { BackgroundWrites } from './backgroundWrites'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import { cloneForLog } from './cardHelpers'
import { cloneAiAccessPhases } from './runs'
import { forgetRestoredRunCut, isRunCutByRestore } from './restoredRuns'
import type { RunSettlement } from './runSettlement'

export type ConversationRunActions = {
  beginConversationRun: (
    conversationCardId: string,
    init: {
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
    },
  ) => { runId: string; versionId: string; outputId: string; resultCardId: string }
  continueConversationRun: (
    conversationCardId: string,
    versionId: string,
    provenance: ConversationProvenance,
    sourceContext?: SourceContextSnapshot,
    mods?: Pick<RunRecord, 'modIds' | 'appliedMods'>,
    aiAccessPhase?: NonNullable<RunRecord['aiAccessPhases']>[number],
  ) => { runId: string; versionId: string }
  updateConversationProvenance: (runId: string, partial: Partial<ConversationProvenance>) => void
  appendTranscriptMessage: (versionId: string, message: TranscriptMessage) => void
  appendTranscriptChunk: (versionId: string, messageId: string, chunk: string) => void
  resetTranscriptMessage: (versionId: string, messageId: string) => void
  finishTranscriptMessage: (versionId: string, messageId: string) => void
  recordConversationTurn: (runId: string, turn: ConversationTurnRecord) => void
  finishConversationRun: (runId: string) => void
  failConversationRun: (runId: string, message: string) => void
  cancelConversationRun: (runId: string) => void
  dismissSourceChanges: (versionId: string, signature: string) => void
}

export function createConversationRunActions(
  get: GetGraph,
  {
    profileMutationAdmitted,
    writeBoardState,
    commit,
    visitOutputVersions,
    startRun,
    settleRun,
  }: BoardSaving & BoardCommits & BackgroundWrites & RunSettlement & Pick<GraphCore, 'startRun'>,
): ConversationRunActions {
  const isTranscriptCut = (versionId: string) => isRunCutByRestore(get().graph().runForVersion(versionId)?.id)

  return {
    beginConversationRun: (conversationCardId, init) =>
      startRun(conversationCardId, 'conversation', {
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
      }),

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
      const index = get().graph()
      const producing = index.runForVersion(versionId)
      const existing = producing?.kind === 'conversation' ? producing : undefined
      const now = new Date().toISOString()
      const provider = get().settings.provider ?? 'openrouter'
      const model = resolveProfileReviewModel(get().settings.model)
      if (existing && (
        (existing.provider ?? 'openrouter') !== provider
        || resolveProfileReviewModel(existing.model) !== model
      )) {
        throw new Error('Conversation provider or model changed')
      }
      const modIds = mods?.modIds ?? existing?.modIds ?? provenance.topLevelMods.map((mod) => mod.cardId)
      const appliedMods = mods?.appliedMods ?? existing?.appliedMods ?? []
      const aiAccessPhases = aiAccessPhase === undefined
        ? cloneAiAccessPhases(existing?.aiAccessPhases)
        : cloneAiAccessPhases([...(existing?.aiAccessPhases ?? []), aiAccessPhase])

      const continued: RunRecord = existing
        ? (({ errorMessage: _errorMessage, finishedAt: _finishedAt, ...activeRun }) => ({
            ...activeRun,
            model,
            provider,
            status: 'running' as const,
            modIds,
            appliedMods,
            ...(aiAccessPhases === undefined ? {} : { aiAccessPhases }),
            conversation: { ...provenance, turns: existing.conversation?.turns ?? [] },
          }))(existing)
        : {
            id: newId('run'),
            startedAt: now,
            askAiCardId: conversationCardId,
            model,
            provider,
            usedCardIds: [],
            usedConnectionIds: [],
            modIds,
            appliedMods,
            compiledInstruction: '',
            status: 'running',
            producedVersionId: versionId,
            kind: 'conversation',
            conversation: provenance,
            ...(aiAccessPhases === undefined ? {} : { aiAccessPhases }),
          }
      const runId = continued.id
      forgetRestoredRunCut(runId)

      commit(
        'Continue conversation',
        (draft) => {
          for (const output of draft.outputs) {
            const version = output.versions.find((v) => v.id === versionId)
            if (!version) continue
            version.provisional = false
            delete version.provisionalReason
            delete version.provisionalMessage
            if (sourceContext !== undefined) version.sourceContext = sourceContext
            delete version.sourceChangeDismissedSignature
            output.chosenVersionId = versionId
          }
          const target = findDraftItem(draft.runs, (r) => r.id === runId)
          if (target) {
            target.status = 'running'
            delete target.finishedAt
            delete target.errorMessage
            target.model = continued.model
            target.provider = continued.provider
            target.modIds = continued.modIds
            target.appliedMods = continued.appliedMods
            if (continued.aiAccessPhases !== undefined) {
              target.aiAccessPhases = continued.aiAccessPhases
            }
            target.conversation = continued.conversation
          } else {
            draft.runs.push(continued)
          }
        },
        [
          existing
            ? { type: 'run.continued', runId, data: { run: cloneForLog(continued) } }
            : { type: 'run.started', runId, data: { run: cloneForLog(continued) } },
        ],
      )

      return { runId, versionId }
    },

    updateConversationProvenance: (runId, partial) => {
      writeBoardState((draft) => {
        const run = findDraftItem(draft.runs, (r) => r.id === runId && r.conversation)
        if (run?.conversation) run.conversation = { ...run.conversation, ...partial }
      })
    },

    appendTranscriptMessage: (versionId, message) => {
      if (isTranscriptCut(versionId)) return
      writeBoardState((draft) => {
        visitOutputVersions(draft, versionId, (version) => {
          version.transcript = [...(version.transcript ?? []), message]
        })
      })
    },

    appendTranscriptChunk: (versionId, messageId, chunk) => {
      if (isTranscriptCut(versionId)) return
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
      if (isTranscriptCut(versionId)) return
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
      if (isTranscriptCut(versionId)) return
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
      if (isRunCutByRestore(runId)) return
      writeBoardState((draft) => {
        const run = findDraftItem(draft.runs, (r) => r.id === runId && r.conversation)
        if (run?.conversation) {
          run.conversation = { ...run.conversation, turns: [...run.conversation.turns, turn] }
        }
      })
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
