import {
  packagedTransferFreezeTokens,
  transferFreezeWaiters,
  activeBoardReplacementPromises,
  activeProfileTransitions,
  liveTextFlushers,
  packagedDeletingIds,
  waitingTexts,
  shared,
} from './sharedState'
import { packagedProfilePersistence } from './profileSession'

export function releaseTransferFreezeToken(token: symbol): void {
  packagedTransferFreezeTokens.delete(token)
  shared.saveWaitingText()
  if (packagedTransferFreezeTokens.size === 0 && transferFreezeWaiters.size > 0) {
    const waiters = [...transferFreezeWaiters]
    transferFreezeWaiters.clear()
    waiters.forEach((resolve) => resolve())
  }
}
export const BOARD_REPLACEMENT_DEFERRED_ERROR = new Error('board-replacement-deferred')

export function enqueueCandidateCommit<T>(work: () => Promise<T>): Promise<T> {
  shared.queuedCandidateCommitCount += 1
  const previous = shared.candidateCommitQueue
  const result = previous.catch(() => {}).then(work).finally(() => {
    shared.queuedCandidateCommitCount = Math.max(0, shared.queuedCandidateCommitCount - 1)
  })
  shared.candidateCommitQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

export function registerLiveTextFlusher(flush: () => void): () => void {
  liveTextFlushers.add(flush)
  return () => {
    liveTextFlushers.delete(flush)
  }
}

export function flushLiveText(): void {
  for (const flush of liveTextFlushers) flush()
}

export async function withPendingBoardReplacement<T>(
  work: (handoffToTransition: () => void) => Promise<T>,
): Promise<T> {
  flushLiveText()
  shared.pendingBoardReplacementCount += 1
  let resolveReplacement!: () => void
  const replacementToken = new Promise<void>((resolve) => {
    resolveReplacement = resolve
  })
  activeBoardReplacementPromises.add(replacementToken)
  let released = false
  const release = () => {
    if (released) return
    released = true
    shared.pendingBoardReplacementCount = Math.max(0, shared.pendingBoardReplacementCount - 1)
  }
  try {
    while (shared.queuedCandidateCommitCount > 0 || shared.activeCandidateCommitCount > 0) {
      await shared.candidateCommitQueue
    }
    return await work(release)
  } finally {
    release()
    activeBoardReplacementPromises.delete(replacementToken)
    resolveReplacement()
  }
}

export function trackActiveProfileTransition<T>(
  work: () => Promise<T>,
  options: { replacesActiveBoard?: boolean; onTransitionStarted?: () => void } = {},
): Promise<T> {
  let release!: () => void
  const token = new Promise<void>((resolve) => {
    release = resolve
  })
  activeProfileTransitions.add(token)
  if (options.replacesActiveBoard) shared.activeBoardReplacingTransitions += 1
  options.onTransitionStarted?.()
  return work().finally(() => {
    if (options.replacesActiveBoard) {
      shared.activeBoardReplacingTransitions = Math.max(0, shared.activeBoardReplacingTransitions - 1)
    }
    activeProfileTransitions.delete(token)
    release()
  })
}

export function isActiveBoardReplacing(): boolean {
  return shared.activeBoardReplacingTransitions > 0 || shared.pendingBoardReplacementCount > 0
}

export function isProfileMutationAdmitted(): boolean {
  if (shared.profileRendererMutationAdmissionFrozen || shared.activeBoardReplacingTransitions > 0) return false
  if (!packagedProfilePersistence()) return true
  const state = shared.useGraph.getState()
  return state.hydrated
    && state.profileStartupState === 'ready'
    && !shared.packagedReconciling
    && packagedTransferFreezeTokens.size === 0
    && !(state.currentIdeaId !== null && packagedDeletingIds.has(state.currentIdeaId))
}

export async function waitForActiveProfileTransitionsOnly(): Promise<void> {
  while (activeProfileTransitions.size > 0) {
    await Promise.all([...activeProfileTransitions])
  }
}

const textWaitsForTransfer = () => waitingTexts.size > 0 && packagedTransferFreezeTokens.size > 0

export async function waitForActiveProfileTransition(): Promise<void> {
  while (
    activeProfileTransitions.size > 0
    || textWaitsForTransfer()
    || shared.queuedCandidateCommitCount > 0
    || shared.activeCandidateCommitCount > 0
  ) {
    if (activeProfileTransitions.size > 0) {
      await Promise.all([...activeProfileTransitions])
    }
    if (shared.queuedCandidateCommitCount > 0 || shared.activeCandidateCommitCount > 0) {
      await shared.candidateCommitQueue
    }
    if (textWaitsForTransfer()) {
      await new Promise<void>((resolve) => { transferFreezeWaiters.add(resolve) })
    }
  }
}

export function freezeProfileRendererMutationAdmissionForUpdate(): void {
  flushLiveText()
  shared.profileRendererMutationAdmissionFrozen = true
}
