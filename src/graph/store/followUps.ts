import { followUpImagesNotSent, withFollowUpImagesNotSent } from '../../brain/followUpImagesNotSent'
import { setCardEnvelope } from '../../persistence/settingsEnvelope'
import { graphIndexForBoard } from '../graphIndex'
import type {
  FollowUpMessage,
  FollowUpStatus,
  Output,
  OutputVersion,
  RunToolStep,
  SavedBoard,
} from '../types'
import { findDraftItem, type CommitResult } from '../commitFunnel'
import type { GetGraph } from './types'
import {
  boardOperationLocks,
  activeProfileTransitions,
  type FollowUpStreamStopper,
  shared,
} from './sharedState'
import type { BackgroundWrites } from './backgroundWrites'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import { cloneForLog } from './cardHelpers'
import type { DurableCommits } from './durableCommits'
import type { ProfileAuthority } from './profileAuthority'
import { packagedProfilePersistence } from './profileSession'
import {
  isActiveBoardReplacing,
  enqueueCandidateCommit,
  BOARD_REPLACEMENT_DEFERRED_ERROR,
} from './profileTransitions'











export function registerFollowUpStreamStopper(stopper: FollowUpStreamStopper): void {
  shared.stopLiveFollowUpStreams = stopper
}

export function createFollowUpDestinations(get: GetGraph) {
  const stopCurrentBoardFollowUps = () => {
    shared.stopLiveFollowUpStreams(
      get().outputs.flatMap((output) => output.versions.map((version) => version.id)),
    )
  }

  const followUpsLosingAuthoritativeDestination = (
    nextBoard: SavedBoard,
    nextIdeaId: string,
  ): string[] => {
    const currentOutputs = get().outputs
    if (get().currentIdeaId !== nextIdeaId) {
      return currentOutputs.flatMap((output) => output.versions.map((version) => version.id))
    }

    const nextResultCardIds = new Set(
      graphIndexForBoard(nextBoard).cardsByKind('result').map((card) => card.id),
    )
    const nextLocations = new Map<string, { output: Output; version: OutputVersion }>()
    for (const output of nextBoard.outputs) {
      for (const version of output.versions) {
        nextLocations.set(version.id, { output, version })
      }
    }

    return currentOutputs.flatMap((output) => output.versions.flatMap((version) => {
      const next = nextLocations.get(version.id)
      const destinationPreserved = next
        && nextResultCardIds.has(next.output.resultCardId)
        && next.output.id === output.id
        && next.output.resultCardId === output.resultCardId
        && next.version.number === version.number
        && next.version.fromRunId === version.fromRunId
        && next.version.createdAt === version.createdAt
      return destinationPreserved ? [] : [version.id]
    }))
  }

  return {
    stopCurrentBoardFollowUps,
    followUpsLosingAuthoritativeDestination,
  }
}

export type FollowUpDestinations = ReturnType<typeof createFollowUpDestinations>

export type FollowUpActions = {
  beginFollowUpTurn: (
    versionId: string,
    userMessage: FollowUpMessage,
    assistantMessage: FollowUpMessage,
    imagesNotSent?: readonly string[],
  ) => Promise<void>
  stopFollowUpMessageDurably: (
    versionId: string,
    messageId: string,
    targetIdeaId?: string | null,
  ) => Promise<void>
  appendFollowUpChunk: (versionId: string, messageId: string, chunk: string) => void
  resetFollowUpMessageText: (versionId: string, messageId: string) => void
  recordFollowUpToolStep: (versionId: string, messageId: string, step: RunToolStep) => void
  finishFollowUpMessage: (versionId: string, messageId: string, status: FollowUpStatus) => CommitResult
  discardUnsentFollowUp: (versionId: string, userId: string, assistantId: string) => CommitResult
}

export function createFollowUpActions(
  get: GetGraph,
  {
    profileMutationAdmittedBase,
    profileMutationAdmitted,
    shouldDeferForBoardAuthority,
    waitForBoardReplacementsToSettle,
    writeBoardState,
    commit,
    locateVersion,
    monotonicIsoTimestamp,
    enqueueBackgroundBoardWrite,
    persistLiveBoardDurably,
    persistCandidateCommitDurably,
    visitOutputVersions,
  }: BoardSaving & ProfileAuthority & BoardCommits & BackgroundWrites & DurableCommits,
): FollowUpActions {
  const followUpEventData = (versionId: string, message: FollowUpMessage, outputs = get().outputs) => {
    const located = locateVersion(versionId, outputs)
    return {
      outputId: located?.output.id,
      resultCardId: located?.output.resultCardId,
      message: cloneForLog(message),
    }
  }

  

  

  return {
    beginFollowUpTurn: async (versionId, userMessage, assistantMessage, imagesNotSent = []) => {
      if (!profileMutationAdmitted() || isActiveBoardReplacing()) {
        throw new Error('Board mutation admission is closed for follow-up')
      }
      if (!locateVersion(versionId)) {
        throw new Error('Destination Result version is unavailable for follow-up')
      }
      const targetBoardId = get().currentIdeaId
      let stoppedDuringAdmission = false
      let candidateCommitted = false
      let result: CommitResult
      try {
        result = await persistCandidateCommitDurably(
          'Append follow-up turn',
          (draft) => {
            visitOutputVersions(draft, versionId, (version) => {
              version.followUpThread = {
                collapsed: false,
                ...version.followUpThread,
                messages: [...(version.followUpThread?.messages ?? []), userMessage, assistantMessage],
              }
            })
            if (imagesNotSent.length === 0) return
            const resultCardId = locateVersion(versionId, draft.outputs)?.output.resultCardId
            const result = findDraftItem(draft.cards, (card) => card.id === resultCardId)
            if (result) setCardEnvelope(result, withFollowUpImagesNotSent(result, userMessage, [...new Set(imagesNotSent)]).meta)
          },
          () => [
            { type: 'followup.message.added', versionId, data: followUpEventData(versionId, userMessage) },
            { type: 'followup.message.added', versionId, data: followUpEventData(versionId, assistantMessage) },
          ],
          'user',
          {
            validate: () => {
              if (!locateVersion(versionId)) {
                throw new Error('Destination Result version is unavailable for follow-up')
              }
            },
            allowHandoffReturn: true,
            onCandidateCommitted: () => {
              candidateCommitted = true
            },
            afterCommitInsideQueue: async (context) => {
              if (
                shared.pendingBoardReplacementCount > 0
                || shared.activeBoardReplacingTransitions > 0
                || !profileMutationAdmitted()
                || (targetBoardId && get().currentIdeaId !== targetBoardId)
                || context.flushFailed
              ) {
                if ((targetBoardId && get().currentIdeaId !== targetBoardId) || !profileMutationAdmittedBase()) {
                  return false
                }
                const liveMessage = locateVersion(versionId)?.version.followUpThread?.messages.find(
                  (message) => message.id === assistantMessage.id,
                )
                if (liveMessage?.status === 'streaming') {
                  const finishedMessage = { ...liveMessage, status: 'stopped' as const }
                  const stopCommit = commit(
                    'Finish follow-up message',
                    (draft) => {
                      visitOutputVersions(draft, versionId, (version) => {
                        if (!version.followUpThread) return
                        version.followUpThread.messages = version.followUpThread.messages.map((message) =>
                          message.id === assistantMessage.id ? { ...message, status: 'stopped' } : message,
                        )
                      })
                    },
                    [{
                      type: 'followup.message.finished',
                      versionId,
                      data: followUpEventData(versionId, finishedMessage),
                    }],
                    'ending',
                    { skipPersist: true, bypassDeletingGuard: true },
                  )
                  const afterStop = locateVersion(versionId)?.version.followUpThread?.messages.find(
                    (message) => message.id === assistantMessage.id,
                  )
                  if (!stopCommit.changed || afterStop?.status !== 'stopped') {
                    return false
                  }
                }
                await persistLiveBoardDurably()
                stoppedDuringAdmission = true
                return true
              }
              return false
            },
          },
        )
      } catch (error) {
        if (stoppedDuringAdmission && (
          shared.pendingBoardReplacementCount > 0
          || shared.activeBoardReplacingTransitions > 0
          || !profileMutationAdmitted()
          || (targetBoardId && get().currentIdeaId !== targetBoardId)
        )) {
          throw new Error('plan-changed')
        }
        if (candidateCommitted && !stoppedDuringAdmission && targetBoardId) {
          await get().stopFollowUpMessageDurably(versionId, assistantMessage.id, targetBoardId).catch(() => {})
        }
        throw error
      }
      if (!result.changed) {
        throw new Error('Could not persist follow-up messages onto active Board')
      }
      if (stoppedDuringAdmission) {
        throw new Error('plan-changed')
      }
      if (
        targetBoardId
        && (get().currentIdeaId !== targetBoardId || !profileMutationAdmitted() || isActiveBoardReplacing())
      ) {
        await get().stopFollowUpMessageDurably(versionId, assistantMessage.id, targetBoardId)
        throw new Error('plan-changed')
      }
    },

    stopFollowUpMessageDurably: async (versionId, messageId, targetIdeaId) => {
      const effectiveIdeaId = targetIdeaId === undefined ? get().currentIdeaId : targetIdeaId
      const hasDurableBackend = Boolean(
        packagedProfilePersistence() || (get().hydrated && effectiveIdeaId),
      )
      if (!hasDurableBackend) {
        if (effectiveIdeaId === get().currentIdeaId) {
          get().finishFollowUpMessage(versionId, messageId, 'stopped')
        }
        return
      }

      const stopSavedBoard = (board: SavedBoard): { board: SavedBoard | null; alreadyStopped: boolean } => {
        let updated = false
        let foundStreaming = false
        visitOutputVersions(board, versionId, (version) => {
          if (!version.followUpThread) return
          version.followUpThread.messages = version.followUpThread.messages.map((message) => {
            if (message.id !== messageId) return message
            if (message.status !== 'streaming') return message
            foundStreaming = true
            updated = true
            return { ...message, status: 'stopped' }
          })
        })
        if (!foundStreaming) {
          return { board: null, alreadyStopped: true }
        }
        if (!updated) return { board: null, alreadyStopped: false }
        board.updatedAt = monotonicIsoTimestamp(board.updatedAt)
        return { board, alreadyStopped: false }
      }

      let attemptedAuthorityReconcile = false
      for (let attempt = 0; attempt < 8; attempt += 1) {
        if (
          shared.pendingBoardReplacementCount === 0
          && shared.activeBoardReplacingTransitions > 0
          && effectiveIdeaId === get().currentIdeaId
        ) {
          const liveMessage = locateVersion(versionId)?.version.followUpThread?.messages.find(
            (message) => message.id === messageId,
          )
          if (!liveMessage || liveMessage.status !== 'streaming') {
            await persistLiveBoardDurably({ alreadyScheduled: true })
            return
          }
        }
        if (shouldDeferForBoardAuthority(effectiveIdeaId, !attemptedAuthorityReconcile)) {
          if (await waitForBoardReplacementsToSettle(effectiveIdeaId, !attemptedAuthorityReconcile)) {
            attemptedAuthorityReconcile = true
          }
        }
        let alreadyStopped = false
        const mutateSaved = (board: SavedBoard): SavedBoard | null => {
          const outcome = stopSavedBoard(board)
          alreadyStopped = outcome.alreadyStopped
          return outcome.board
        }
        const mutateLive = async (): Promise<void> => {
          const liveOutcome = await enqueueCandidateCommit<'done' | 'retry'>(async () => {
            if (
              shouldDeferForBoardAuthority(effectiveIdeaId, !attemptedAuthorityReconcile)
              || effectiveIdeaId !== get().currentIdeaId
            ) {
              return 'retry'
            }
            const liveMessage = locateVersion(versionId)?.version.followUpThread?.messages.find(
              (message) => message.id === messageId,
            )
            if (liveMessage?.status === 'streaming') {
              if (!profileMutationAdmitted()) {
                throw new Error('Board mutation admission is closed for follow-up stop')
              }
              get().finishFollowUpMessage(versionId, messageId, 'stopped')
            }
            await persistLiveBoardDurably()
            return 'done'
          })
          if (liveOutcome === 'retry') {
            throw BOARD_REPLACEMENT_DEFERRED_ERROR
          }
        }
        if (effectiveIdeaId && (
          effectiveIdeaId !== get().currentIdeaId
          || boardOperationLocks.has(effectiveIdeaId)
          || activeProfileTransitions.size > 0
        )) {
          try {
            await enqueueBackgroundBoardWrite(
              effectiveIdeaId,
              mutateLive,
              mutateSaved,
              true,
              true,
              () => alreadyStopped,
              true,
              () => !attemptedAuthorityReconcile,
            )
            return
          } catch (error) {
            if (error === BOARD_REPLACEMENT_DEFERRED_ERROR) continue
            throw error
          }
        }
        if (effectiveIdeaId === get().currentIdeaId) {
          try {
            await mutateLive()
            return
          } catch (error) {
            if (error === BOARD_REPLACEMENT_DEFERRED_ERROR) continue
            throw error
          }
        }
        throw new Error('Originating Board is no longer available for follow-up cleanup')
      }
      throw new Error('Follow-up cleanup could not complete during repeated Board replacements')
    },

    appendFollowUpChunk: (versionId, messageId, chunk) => {
      writeBoardState(
        (draft) => {
          visitOutputVersions(draft, versionId, (version) => {
            if (!version.followUpThread) return
            version.followUpThread.messages = version.followUpThread.messages.map((m) =>
              m.id === messageId ? { ...m, text: m.text + chunk } : m,
            )
          })
        },
        { persist: false, refreshBrowserPendingSave: true },
      )
    },

    resetFollowUpMessageText: (versionId, messageId) => {
      writeBoardState(
        (draft) => {
          visitOutputVersions(draft, versionId, (version) => {
            if (!version.followUpThread) return
            version.followUpThread.messages = version.followUpThread.messages.map((m) =>
              m.id === messageId ? { ...m, text: '' } : m,
            )
          })
        },
        { persist: false, refreshBrowserPendingSave: true },
      )
    },

    recordFollowUpToolStep: (versionId, messageId, step) => {
      writeBoardState(
        (draft) => {
          visitOutputVersions(draft, versionId, (version) => {
            if (!version.followUpThread) return
            version.followUpThread.messages = version.followUpThread.messages.map((m) =>
              m.id === messageId ? { ...m, toolSteps: [...(m.toolSteps ?? []), step] } : m,
            )
          })
        },
        { persist: false, refreshBrowserPendingSave: true },
      )
    },

    finishFollowUpMessage: (versionId, messageId, status) => {
      const located = locateVersion(versionId)
      const existing = located?.version.followUpThread?.messages.find((message) => message.id === messageId)
      if (!existing || existing.status === status) return commit('Finish follow-up message', () => {}, [])
      const finishedMessage = { ...existing, status }
      return commit(
        'Finish follow-up message',
        (draft) => {
          visitOutputVersions(draft, versionId, (version) => {
            if (!version.followUpThread) return
            version.followUpThread.messages = version.followUpThread.messages.map((m) =>
              m.id === messageId ? { ...m, status } : m,
            )
          })
        },
        [{ type: 'followup.message.finished', versionId, data: followUpEventData(versionId, finishedMessage) }],
        'ending',
      )
    },

    discardUnsentFollowUp: (versionId, userId, assistantId) => {
      const messages = locateVersion(versionId)?.version.followUpThread?.messages ?? []
      const [user, pending] = messages.slice(-2)
      if (user?.id !== userId || user.role !== 'user' || pending?.id !== assistantId
        || pending.role !== 'assistant' || pending.status !== 'streaming' || pending.text || pending.toolSteps?.length) {
        return commit('Cancel unsent follow-up', () => {}, [])
      }
      return commit('Cancel unsent follow-up', (draft) => {
        visitOutputVersions(draft, versionId, (version) => {
          if (!version.followUpThread) return
          version.followUpThread.messages.splice(-2)
          if (version.followUpThread.messages.length === 0) delete version.followUpThread
        })
        const resultCardId = locateVersion(versionId, draft.outputs)?.output.resultCardId
        const result = findDraftItem(draft.cards, (card) => card.id === resultCardId)
        if (result && followUpImagesNotSent(result, user)) {
          setCardEnvelope(result, withFollowUpImagesNotSent(result, user, []).meta)
        }
      }, [{
        type: 'followup.message.finished', versionId,
        data: followUpEventData(versionId, { ...pending, status: 'stopped' }),
      }], 'ending')
    },
  }
}
