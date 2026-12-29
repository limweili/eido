import { newId } from '../../shared/ids'
import { currentStorageStatus, makeSavedBoard, saveIdeaBoard } from '../save'
import type { IntentLogEvent, IntentLogEventDraft, SavedBoard } from '../types'
import { captureCommitPatches, type BoardCommitState, type CommitHistory, type CommitResult } from '../commitFunnel'
import type { ProfileRendererCommitState } from '../profileRendererPersistence'
import type { SetGraph, GetGraph, GraphCore } from './types'
import { stagedModOrigins, shared } from './sharedState'
import { boardAiSettingsFrom } from './aiSettings'
import type { BackgroundWrites } from './backgroundWrites'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import type { ProfileAuthority } from './profileAuthority'
import { schedulePackagedProfileState } from './profileCapture'
import { packagedProfilePersistence } from './profileSession'
import { BOARD_REPLACEMENT_DEFERRED_ERROR, enqueueCandidateCommit } from './profileTransitions'

export function createDurableCommits(
  set: SetGraph,
  get: GetGraph,
  {
    profileMutationAdmittedBase,
    profileMutationAdmitted,
    persist,
    shouldDeferForBoardAuthority,
    boardCommitState,
    stampForCommit,
    appendStampedEvents,
    eventsAfterAuthoritativeUpdate,
    commit,
    reconcileIdeaUpdatedAt,
    runBackgroundBoardWriteUnlocked,
    enqueueBackgroundBoardWrite,
    persistLiveBoardDurably,
  }: BoardSaving & ProfileAuthority & BoardCommits & BackgroundWrites & Pick<GraphCore, 'persist' | 'appendStampedEvents' | 'eventsAfterAuthoritativeUpdate'>,
) {
  const persistCandidateCommitDurably = async (
    label: string,
    updater: (draft: BoardCommitState) => void,
    buildEvents: () => IntentLogEventDraft[],
    history: CommitHistory = 'user',
    options: {
      validate?: () => void
      afterCommit?: () => void
      onCandidateCommitted?: () => void
      afterCommitInsideQueue?: (
        context: { flushFailed: boolean },
      ) => Promise<boolean | void> | boolean | void
      reconcileBackground?: {
        mutateSaved: (board: SavedBoard) => SavedBoard | null
        isAlreadySatisfied: () => boolean
      }
      holdingIdeaLock?: boolean
      allowHandoffReturn?: boolean
      deferOnReplacement?: boolean
      allowAuthorityReconcile?: () => boolean
    } = {},
  ): Promise<CommitResult> => {
    const targetBoardId = get().currentIdeaId
    if (
      options.deferOnReplacement
      && shouldDeferForBoardAuthority(targetBoardId, options.allowAuthorityReconcile?.() ?? false)
    ) {
      throw BOARD_REPLACEMENT_DEFERRED_ERROR
    }
    if (!profileMutationAdmitted() || shared.pendingBoardReplacementCount > 0) {
      throw new Error('Board mutation admission is closed for durable persistence')
    }
    const hasDurableBackend = Boolean(packagedProfilePersistence() || (get().hydrated && targetBoardId))
    if (!hasDurableBackend) {
      if (!profileMutationAdmitted()) {
        throw new Error('Board mutation admission is closed for durable persistence')
      }
      options.validate?.()
      const events = buildEvents()
      const result = commit(label, updater, events, history)
      options.afterCommit?.()
      return result
    }

    type PlacedEvents = Readonly<{ stamped: IntentLogEvent[]; insertIntentAt?: number }>
    type CandidateOutcome =
      | { kind: 'done'; result: CommitResult }
      | {
          kind: 'handoff'
          commitId: string
          changed: boolean
          events: IntentLogEventDraft[]
          at: string
          placeEvents: () => PlacedEvents
          hasFlushError?: boolean
          flushError?: unknown
        }

    const outcome = await enqueueCandidateCommit<CandidateOutcome>(async () => {
      if (
        options.deferOnReplacement
        && (
          shouldDeferForBoardAuthority(targetBoardId, options.allowAuthorityReconcile?.() ?? false)
          || get().currentIdeaId !== targetBoardId
        )
      ) {
        throw BOARD_REPLACEMENT_DEFERRED_ERROR
      }
      if (!profileMutationAdmitted()) {
        throw new Error('Board mutation admission is closed for durable persistence')
      }
      if (get().currentIdeaId !== targetBoardId) {
        throw new Error('Active Board changed before durable commit could complete')
      }
      options.validate?.()
      const events = buildEvents()
      const base = boardCommitState()
      const { next, forwardPatches } = captureCommitPatches(base, updater)
      const changed = forwardPatches.length > 0
      if (!changed && events.length === 0) {
        return { kind: 'done', result: { commitId: null, changed: false } }
      }
      const commitId = newId('commit')
      const at = new Date().toISOString()
      const stamped = stampForCommit(events, commitId, at)
      const stateBeforePersist = get()
      const baseEventCount = stateBeforePersist.intentLog.length
      const updateCountBeforePersist = shared.authoritativeUpdateCount
      const placeEvents = (): PlacedEvents => (
        shared.authoritativeUpdateCount === updateCountBeforePersist
          ? { stamped, insertIntentAt: baseEventCount }
          : { stamped: eventsAfterAuthoritativeUpdate(stamped) }
      )
      const currentLog = stateBeforePersist.intentLog
      const intentLog = stamped.length ? [...currentLog, ...stamped] : currentLog
      const candidateBoard = makeSavedBoard({
        cards: next.cards,
        connections: next.connections,
        outputs: next.outputs,
        runs: next.runs,
        highlights: next.highlights,
        highlightTags: next.highlightTags,
        intentLog,
        compactionSummaries: next.compactionSummaries,
        aiSettings: boardAiSettingsFrom(stateBeforePersist.settings, stateBeforePersist.foreignAiSettings),
        settings: stateBeforePersist.boardSettings,
        updatedAt: at,
      })
      const seqBeforePersist = stateBeforePersist.boardChangeSeq
      const settingsBeforePersist = stateBeforePersist.settings
      const intentLogBeforePersist = stateBeforePersist.intentLog

      let holdingCandidateSlot = true
      let committedToStore = false
      shared.activeCandidateCommitCount += 1
      shared.deferredLivePersistWhileCandidateActive = false
      const releaseCandidateSlot = () => {
        if (!holdingCandidateSlot) return
        holdingCandidateSlot = false
        shared.activeCandidateCommitCount = Math.max(0, shared.activeCandidateCommitCount - 1)
      }

      let flushError: unknown
      let hasFlushError = false
      try {
        const profilePersistence = packagedProfilePersistence()
        if (profilePersistence) {
          if (
            !stateBeforePersist.hydrated
            || !targetBoardId
            || !stateBeforePersist.ideas.some((idea) => idea.id === targetBoardId)
          ) {
            throw new Error('Profile persistence is not ready for durable acknowledgement')
          }
          const candidateState: ProfileRendererCommitState = Object.freeze({
            activeIdeaId: targetBoardId,
            ideas: stateBeforePersist.ideas,
            board: candidateBoard,
            userModTemplates: stateBeforePersist.settings.profileModLibrary ?? [],
            newModOrigins: Object.freeze(Object.fromEntries(stagedModOrigins)),
          })
          const committedGenBefore = profilePersistence.getCommittedGeneration?.() ?? 0
          let scheduledGeneration = 0
          try {
            scheduledGeneration = schedulePackagedProfileState(profilePersistence, candidateState)
            await profilePersistence.flush()
          } catch (error) {
            set({ saveState: 'failed' })
            const committedGenAfter = profilePersistence.getCommittedGeneration?.() ?? 0
            const candidateDurablyCommitted = (
              scheduledGeneration > committedGenBefore
              && committedGenAfter >= scheduledGeneration
            )
            if (!candidateDurablyCommitted) {
              throw error
            }
            flushError = error
            hasFlushError = true
          }
        } else {
          if (!stateBeforePersist.hydrated || !targetBoardId) {
            throw new Error('Board storage is not ready for durable acknowledgement')
          }
          if (shared.debouncedSave) {
            await shared.debouncedSave.flush()
          }
          try {
            set({ saveState: 'saving' })
            const idea = await saveIdeaBoard(targetBoardId, candidateBoard)
            reconcileIdeaUpdatedAt(idea.id, idea.updatedAt)
            set({ saveState: 'saved', storageStatus: currentStorageStatus() })
          } catch (error) {
            set({ saveState: 'failed' })
            throw error
          }
        }
        committedToStore = true
        options.onCandidateCommitted?.()

        const stateAfterPersist = get()
        const hadConcurrentLiveEdit = (
          shared.deferredLivePersistWhileCandidateActive
          || stateAfterPersist.boardChangeSeq !== seqBeforePersist
          || stateAfterPersist.settings !== settingsBeforePersist
          || stateAfterPersist.intentLog !== intentLogBeforePersist
        )
        shared.deferredLivePersistWhileCandidateActive = false

        if (stateAfterPersist.currentIdeaId !== targetBoardId || !profileMutationAdmittedBase()) {
          releaseCandidateSlot()
          if (stateAfterPersist.profileStartupState === 'failed') {
            throw new Error('Profile persistence failed before durable commit completed')
          }
          return {
            kind: 'handoff',
            commitId,
            changed,
            events,
            at,
            placeEvents,
            hasFlushError,
            flushError,
          }
        }

        try {
          options.validate?.()
        } catch (validationError) {
          if (stamped.length > 0) {
            const placed = placeEvents()
            set((s) => ({ ...appendStampedEvents(s, placed.stamped, placed.insertIntentAt) }))
          }
          releaseCandidateSlot()
          try {
            await persistLiveBoardDurably()
          } catch {
          }
          throw validationError
        }

        const result = commit(label, updater, events, history, {
          skipPersist: true,
          commitId,
          at,
          ...placeEvents(),
          bypassDeletingGuard: true,
        })
        options.afterCommit?.()
        releaseCandidateSlot()

        const flushedInsideQueue = options.afterCommitInsideQueue
          ? await options.afterCommitInsideQueue({ flushFailed: hasFlushError })
          : false
        if (hadConcurrentLiveEdit && flushedInsideQueue !== true) {
          if (hasFlushError) {
            try {
              await persistLiveBoardDurably()
            } catch {
            }
          } else {
            await persistLiveBoardDurably()
          }
        }
        if (hasFlushError) {
          throw flushError
        }
        return { kind: 'done', result }
      } finally {
        releaseCandidateSlot()
        if (!committedToStore && shared.deferredLivePersistWhileCandidateActive && profileMutationAdmitted()) {
          shared.deferredLivePersistWhileCandidateActive = false
          persist()
        }
      }
    })

    if (outcome.kind === 'done') {
      return outcome.result
    }
    if (options.reconcileBackground && targetBoardId) {
      const reconcileLive = () => {
        options.validate?.()
        const liveResult = commit(label, updater, outcome.events, history, {
          skipPersist: false,
          commitId: outcome.commitId,
          at: outcome.at,
          ...outcome.placeEvents(),
        })
        if (liveResult.changed || outcome.events.length > 0) options.afterCommit?.()
      }
      if (options.holdingIdeaLock) {
        await runBackgroundBoardWriteUnlocked(
          targetBoardId,
          reconcileLive,
          options.reconcileBackground.mutateSaved,
          true,
          true,
          options.reconcileBackground.isAlreadySatisfied,
        )
      } else {
        await enqueueBackgroundBoardWrite(
          targetBoardId,
          reconcileLive,
          options.reconcileBackground.mutateSaved,
          true,
          true,
          options.reconcileBackground.isAlreadySatisfied,
        )
      }
      if (outcome.hasFlushError) {
        throw outcome.flushError
      }
      return { commitId: outcome.commitId, changed: outcome.changed }
    }
    if (outcome.hasFlushError) {
      throw outcome.flushError
    }
    if (options.allowHandoffReturn) {
      return { commitId: outcome.commitId, changed: outcome.changed }
    }
    throw new Error('Active Board changed before durable commit could be reconciled')
  }

  return {
    persistCandidateCommitDurably,
  }
}

export type DurableCommits = ReturnType<typeof createDurableCommits>
