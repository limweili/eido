import type { AiProvider } from '../../brain/aiProviderTypes'
import { newId } from '../../shared/ids'
import type { RunRecord, RunToolStep, SavedBoard, SourceContextSnapshot } from '../types'
import { findDraftItem, type CommitResult } from '../commitFunnel'
import { placeCreatedCard } from '../cardPlacement'
import { versionToGoBackTo } from '../graphHelpers'
import type { ResultPlacementContext } from '../resultCardPlacement'
import type { SettleRunOptions, GetGraph, GraphCore, StartRunFields } from './types'
import { boardOperationLocks, pendingBackgroundVersionChunks, shared } from './sharedState'
import type { BackgroundWrites } from './backgroundWrites'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import { cloneForLog } from './cardHelpers'
import { isActiveBoardReplacing } from './profileTransitions'
import { isRunWritable } from './restoredRuns'
import { runsOfSends, versionChosenBeforeRun, type RunSettlement } from './runSettlement'
import { planRunStart, type StartedRun } from './runStarts'
import type { RunStartsOnBoard } from './runStartsOnBoard'

export type GroupDigestInit = {
  text: string
  model: string
  provider?: AiProvider
  usedCardIds: string[]
  usedConnectionIds: string[]
  digestKey: string
  triggeredBy?: RunRecord['triggeredBy']
  partOfSend?: boolean
  sourceContext?: SourceContextSnapshot
}

const groupDigestFields = (compiled: GroupDigestInit): StartRunFields => ({
  model: compiled.model,
  provider: compiled.provider,
  usedCardIds: compiled.usedCardIds,
  usedConnectionIds: compiled.usedConnectionIds,
  modIds: [],
  appliedMods: [],
  compiledInstruction: compiled.text,
  digestKey: compiled.digestKey,
  triggeredBy: compiled.triggeredBy,
  partOfSend: compiled.partOfSend,
  sourceContext: compiled.sourceContext,
})

export type RunActions = {
  beginRun: (askAiCardId: string, compiled: {
    text: string
    model: string
    provider?: AiProvider
    usedCardIds: string[]
    usedConnectionIds: string[]
    modIds: string[]
    appliedMods: RunRecord['appliedMods']
    usedGroupDigests?: RunRecord['usedGroupDigests']
    sourceContext?: SourceContextSnapshot
    contextBudget?: RunRecord['contextBudget']
    plan?: RunRecord['plan']
    triggeredBy?: RunRecord['triggeredBy']
    aiAccessPhases?: RunRecord['aiAccessPhases']
    resultPlacementContext?: ResultPlacementContext
    agentic?: true
  }) => { runId: string; versionId: string; outputId: string; resultCardId: string; createdResultCard: boolean }
  beginGroupDigestRun: (groupCardId: string, compiled: GroupDigestInit) => StartedRun
  beginGroupDigestRunOnBoard: (
    ideaId: string,
    groupCardId: string,
    compiled: GroupDigestInit,
    mayStart: () => boolean,
  ) => Promise<StartedRun | undefined>
  appendVersionText: (versionId: string, chunk: string, targetIdeaId?: string | null) => void
  resetVersionText: (versionId: string, targetIdeaId?: string | null) => void
  recordRunToolStep: (runId: string, step: RunToolStep, targetIdeaId?: string | null) => void
  finishRun: (runId: string, targetIdeaId?: string | null, opts?: SettleRunOptions) => Promise<void>
  failRun: (
    runId: string,
    message: string,
    targetIdeaId?: string | null,
    opts?: SettleRunOptions,
  ) => Promise<void>
  cancelRun: (runId: string, targetIdeaId?: string | null, opts?: SettleRunOptions) => Promise<void>
  takeRunBack: (runId: string, ideaId: string | null) => Promise<void>
  chooseVersion: (outputId: string, versionId: string) => CommitResult
  setVersionAccepted: (outputId: string, versionId: string, accepted?: boolean) => CommitResult
  createVersionNote: (
    versionId: string,
    text: string,
    position: { x: number; y: number },
    source: 'version' | 'followup' | 'conversation',
    sourceMessageId?: string,
  ) => string | null
}

function dropRun(board: Pick<SavedBoard, 'runs' | 'outputs'>, { id: runId, producedVersionId }: RunRecord): void {
  board.runs = board.runs.filter(({ id }) => id !== runId)
  board.outputs = board.outputs.flatMap((output) => {
    if (!output.versions.some(({ id }) => id === producedVersionId)) return output
    const { chosenVersionId, ...rest } = output
    const left = { ...rest, versions: output.versions.filter(({ id }) => id !== producedVersionId) }
    if (!left.versions.length) return []
    const chosenId = chosenVersionId === producedVersionId
      ? versionToGoBackTo(left, versionChosenBeforeRun.get(runId))?.id
      : chosenVersionId
    return chosenId === undefined ? left : { ...left, chosenVersionId: chosenId }
  })
}

export function createRunActions(
  get: GetGraph,
  {
    profileMutationAdmitted,
    writeBoardState,
    planCardInsertion,
    commit,
    locateVersion,
    monotonicIsoTimestamp,
    isVersionWritableByActiveRun,
    cancelBackgroundChunkFlushTimer,
    clearBufferedVersionChunk,
    bufferVersionChunk,
    applyVersionChunkBatchToLive,
    mutateTargetIdeaBoard,
    visitOutputVersions,
    startRun,
    startRunOnBoard,
    settleRun,
  }: BoardSaving & BoardCommits & BackgroundWrites & RunSettlement & RunStartsOnBoard & Pick<GraphCore, 'startRun'>,
): RunActions {
  return {
    beginRun: (askAiCardId, compiled) =>
      startRun(askAiCardId, 'ask', {
        model: compiled.model,
        provider: compiled.provider,
        usedCardIds: compiled.usedCardIds,
        usedConnectionIds: compiled.usedConnectionIds,
        usedGroupDigests: compiled.usedGroupDigests,
        modIds: compiled.modIds,
        appliedMods: compiled.appliedMods,
        compiledInstruction: compiled.text,
        contextBudget: compiled.contextBudget,
        plan: compiled.plan,
        triggeredBy: compiled.triggeredBy,
        aiAccessPhases: compiled.aiAccessPhases,
        sourceContext: compiled.sourceContext,
        resultPlacementContext: compiled.resultPlacementContext,
        agentic: compiled.agentic,
      }),

    beginGroupDigestRun: (groupCardId, compiled) =>
      startRun(groupCardId, 'groupDigest', groupDigestFields(compiled)),

    beginGroupDigestRunOnBoard: (ideaId, groupCardId, compiled, mayStart) => startRunOnBoard(
      ideaId,
      mayStart,
      () => get().beginGroupDigestRun(groupCardId, compiled),
      (board, settings) => planRunStart(board, settings, groupCardId, 'groupDigest', groupDigestFields(compiled)),
    ),

    recordRunToolStep: (runId, step, targetIdeaId) => {
      mutateTargetIdeaBoard(
        targetIdeaId,
        () => {
          const liveRun = get().graph().runById(runId)
          if (!liveRun || !isRunWritable(liveRun)) return
          writeBoardState(
            (draft) => {
              const run = findDraftItem(draft.runs, (candidate) => candidate.id === runId)
              if (!run || run.status !== 'running') return
              run.toolSteps = [...(run.toolSteps ?? []), step]
            },
            { persist: false, refreshBrowserPendingSave: true },
          )
        },
        (board) => {
          const run = board.runs.find((candidate) => candidate.id === runId)
          if (!run || !isRunWritable(run)) return null
          run.toolSteps = [...(run.toolSteps ?? []), step]
          board.updatedAt = monotonicIsoTimestamp(board.updatedAt)
          return board
        },
      )
    },

    appendVersionText: (versionId, chunk, targetIdeaId) => {
      const currentIdeaId = get().currentIdeaId
      const effectiveIdeaId = targetIdeaId === undefined ? currentIdeaId : targetIdeaId
      if (effectiveIdeaId && (
        effectiveIdeaId !== currentIdeaId
        || boardOperationLocks.has(effectiveIdeaId)
        || isActiveBoardReplacing()
        || (!profileMutationAdmitted() && !shared.profileRendererMutationAdmissionFrozen)
      )) {
        bufferVersionChunk(effectiveIdeaId, versionId, chunk)
        return
      }
      if (effectiveIdeaId && pendingBackgroundVersionChunks.has(effectiveIdeaId)) {
        if (!profileMutationAdmitted()) return
        const peeked = pendingBackgroundVersionChunks.get(effectiveIdeaId)
        if (peeked && peeked.size > 0) {
          const outcome = applyVersionChunkBatchToLive(peeked)
          if (outcome === 'blocked') {
            if (!shared.profileRendererMutationAdmissionFrozen) {
              bufferVersionChunk(effectiveIdeaId, versionId, chunk)
            }
            return
          }
          cancelBackgroundChunkFlushTimer(effectiveIdeaId)
          pendingBackgroundVersionChunks.delete(effectiveIdeaId)
        }
      }
      mutateTargetIdeaBoard(
        targetIdeaId,
        () => {
          const producingRun = get().graph().runForVersion(versionId)
          if (producingRun && !isRunWritable(producingRun)) return
          writeBoardState(
            (draft) => {
              visitOutputVersions(draft, versionId, (version) => {
                version.text += chunk
              })
            },
            { persist: false, refreshBrowserPendingSave: true },
          )
        },
        (board) => {
          if (!isVersionWritableByActiveRun(board.runs, versionId)) return null
          let found = false
          visitOutputVersions(board, versionId, (version) => {
            version.text += chunk
            found = true
          })
          if (!found) return null
          board.updatedAt = monotonicIsoTimestamp(board.updatedAt)
          return board
        },
      )
    },

    resetVersionText: (versionId, targetIdeaId) => {
      const currentIdeaId = get().currentIdeaId
      const effectiveIdeaId = targetIdeaId === undefined ? currentIdeaId : targetIdeaId
      if (effectiveIdeaId) clearBufferedVersionChunk(effectiveIdeaId, versionId)
      mutateTargetIdeaBoard(
        targetIdeaId,
        () => {
          const producingRun = get().graph().runForVersion(versionId)
          if (producingRun && !isRunWritable(producingRun)) return
          writeBoardState(
            (draft) => {
              visitOutputVersions(draft, versionId, (version) => {
                version.text = ''
              })
            },
            { persist: false, refreshBrowserPendingSave: true },
          )
        },
        (board) => {
          if (!isVersionWritableByActiveRun(board.runs, versionId)) return null
          let found = false
          visitOutputVersions(board, versionId, (version) => {
            version.text = ''
            found = true
          })
          if (!found) return null
          board.updatedAt = monotonicIsoTimestamp(board.updatedAt)
          return board
        },
      )
    },

    finishRun: (runId, targetIdeaId, opts) => settleRun(runId, 'done', undefined, targetIdeaId, opts),

    failRun: (runId, message, targetIdeaId, opts) => settleRun(runId, 'failed', message, targetIdeaId, opts),

    cancelRun: (runId, targetIdeaId, opts) => settleRun(runId, 'canceled', undefined, targetIdeaId, opts),

    takeRunBack: async (runId, ideaId) => {
      await mutateTargetIdeaBoard(
        ideaId,
        () => {
          const run = get().graph().runById(runId)
          if (run && !writeBoardState((draft) => { dropRun(draft, run) })) throw new Error('The Board takes no change now')
        },
        (board) => {
          const run = board.runs.find(({ id }) => id === runId)
          if (!run) return null
          dropRun(board, run)
          return board
        },
        true,
      )
      versionChosenBeforeRun.delete(runId)
      runsOfSends.delete(runId)
    },

    chooseVersion: (outputId, versionId) => {
      const output = get().outputs.find((o) => o.id === outputId)
      if (!output || output.chosenVersionId === versionId) return commit('Choose version', () => {}, [])
      return commit(
        'Choose version',
        (draft) => {
          const target = findDraftItem(draft.outputs, (o) => o.id === outputId)
          if (!target) return
          target.chosenVersionId = versionId
        },
        [
          {
            type: 'version.chosen',
            versionId,
            data: {
              outputId,
              ...(output?.chosenVersionId === undefined
                ? {}
                : { previousVersionId: output.chosenVersionId }),
              nextVersionId: versionId,
            },
          },
        ],
      )
    },

    setVersionAccepted: (outputId, versionId, accepted) => {
      const version = get().outputs
        .find((output) => output.id === outputId)
        ?.versions.find((candidate) => candidate.id === versionId)
      const nextAccepted = accepted ?? !version?.accepted
      if (!version || Boolean(version.accepted) === nextAccepted) {
        return commit(nextAccepted ? 'Keep version' : 'Unkeep version', () => {}, [])
      }
      return commit(
        nextAccepted ? 'Keep version' : 'Unkeep version',
        (draft) => {
          const target = draft.outputs
            .find((output) => output.id === outputId)
            ?.versions.find((candidate) => candidate.id === versionId)
          if (target) target.accepted = nextAccepted
        },
        [],
      )
    },

    createVersionNote: (versionId, text, position, source, sourceMessageId) => {
      if (!profileMutationAdmitted()) return null
      if (!text.trim()) return null
      const located = locateVersion(versionId)
      const beforeCards = get().cards
      const note = placeCreatedCard(beforeCards, {
        id: newId('note'),
        kind: 'note',
        blocks: [{ id: newId('blk'), text }],
        position,
      })
      const insertCards = planCardInsertion(beforeCards, [note])
      const textLength = text.length
      commit(
        'Create version note',
        insertCards,
        [
          { type: 'card.created', cardId: note.id, data: { card: cloneForLog(note) } },
          {
            type: 'version.note.created',
            versionId,
            cardId: note.id,
            data: {
              ...(located === undefined
                ? {}
                : { outputId: located.output.id, resultCardId: located.output.resultCardId }),
              noteCardId: note.id,
              source,
              ...(sourceMessageId === undefined ? {} : { sourceMessageId }),
              textLength,
            },
          },
        ],
      )
      return note.id
    },
  }
}
