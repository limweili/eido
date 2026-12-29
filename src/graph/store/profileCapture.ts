import {
  ProfileRendererPersistenceError,
  type ProfileRendererCheckpointPersistence,
  type ProfileRendererCommitState,
  type ProfileRendererFlushReceipt,
  type ProfileRendererPersistence,
  type ProfileRendererPersistenceSelection,
  type ProfileRendererSaveReceiptMeta,
  type ProfileRendererSaveStatus,
} from '../profileRendererPersistence'
import type { GuiNewModOrigin } from '../../persistence/profileGuiProjection'
import {
  stagedModOrigins,
  activeProfileTransitions,
  pendingBackgroundVersionChunks,
  packagedTransferFreezeTokens,
  sessionModOrigins,
  packagedDeletingIds,
  packagedInFlightDeleteIds,
  packagedDeletingWaiters,
  packagedDeletingAdmissionSeq,
  transferFreezeWaiters,
  pendingPackagedRestoreResetTokens,
  waitingTexts,
  activeBoardReplacementPromises,
  backgroundChunkFlushTimers,
  boardOperationLocks,
  shared,
} from './sharedState'
import { forgetRunsLeftRunning } from './endedRuns'
import { forgetAiSettingsOfLeftBoards } from './leftBoardAiSettings'
import { forgetRestoredRunCut } from './restoredRuns'
import { requirePackagedProfilePersistence } from './profileSession'
import { waitForActiveProfileTransition, enqueueCandidateCommit, flushLiveText } from './profileTransitions'

export const PACKAGED_PROFILE_CAPTURE_QUIET_MS = 750
export const PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS = 4_000
let deferredPackagedProfileCaptureTimer: ReturnType<typeof setTimeout> | null = null
let deferredPackagedProfileMaxWaitTimer: ReturnType<typeof setTimeout> | null = null
let deferredPackagedProfileCaptureFrame: number | null = null
let saveHeldText: (() => void) | null = null

let lastScheduledPackagedSaveAt: string | null = null
let lastScheduledPackagedSaveIdeaId: string | null = null
let lastScheduledPackagedSaveEpoch: number | null = null
let packagedBoardActivationEpoch = 0
const scheduledSaveEpochByGeneration = new Map<
  number,
  Readonly<{ ideaId: string; activationEpoch: number; savedAt: string }>
>()

export function advancePackagedBoardActivationEpoch(): void {
  packagedBoardActivationEpoch += 1
  lastScheduledPackagedSaveAt = null
  lastScheduledPackagedSaveIdeaId = null
  lastScheduledPackagedSaveEpoch = null
  scheduledSaveEpochByGeneration.clear()
}

function maxIsoTimestampString(left: string, right: string): string {
  const leftMs = Date.parse(left)
  const rightMs = Date.parse(right)
  if (!Number.isFinite(leftMs)) return right
  if (!Number.isFinite(rightMs)) return left
  return rightMs >= leftMs ? right : left
}

export function captureCurrentProfileRendererCommitState(): ProfileRendererCommitState {
  const state = shared.useGraph.getState()
  if (!state.currentIdeaId || !state.ideas.some((idea) => idea.id === state.currentIdeaId)) {
    throw new Error('Profile renderer state has no active Idea')
  }
  const board = state.snapshot()
  const activeIdea = state.ideas.find((idea) => idea.id === state.currentIdeaId)!
  lastScheduledPackagedSaveAt = maxIsoTimestampString(activeIdea.updatedAt, board.updatedAt)
  lastScheduledPackagedSaveIdeaId = state.currentIdeaId
  lastScheduledPackagedSaveEpoch = packagedBoardActivationEpoch
  return Object.freeze({
    activeIdeaId: state.currentIdeaId,
    ideas: state.ideas,
    board,
    userModTemplates: state.settings.profileModLibrary ?? [],
    newModOrigins: Object.freeze(Object.fromEntries(stagedModOrigins)),
  })
}

export function acknowledgeScheduledOrigins(origins: Readonly<Record<string, GuiNewModOrigin>>): void {
  for (const [cardId, origin] of Object.entries(origins)) {
    if (stagedModOrigins.get(cardId) === origin) stagedModOrigins.delete(cardId)
  }
}

export function schedulePackagedProfileState(
  persistence: ProfileRendererPersistence = requirePackagedProfilePersistence(),
  state: ProfileRendererCommitState = captureCurrentProfileRendererCommitState(),
): number {
  const activeIdea = state.ideas.find((idea) => idea.id === state.activeIdeaId)
  const savedAt = activeIdea
    ? maxIsoTimestampString(activeIdea.updatedAt, state.board.updatedAt)
    : state.board.updatedAt
  const epoch = packagedBoardActivationEpoch
  const generation = persistence.schedule(state)
  cancelDeferredPackagedProfileCapture()
  scheduledSaveEpochByGeneration.set(generation, Object.freeze({
    ideaId: state.activeIdeaId,
    activationEpoch: epoch,
    savedAt,
  }))
  if (scheduledSaveEpochByGeneration.size > 128) {
    const oldest = scheduledSaveEpochByGeneration.keys().next().value
    if (oldest !== undefined) scheduledSaveEpochByGeneration.delete(oldest)
  }
  acknowledgeScheduledOrigins(state.newModOrigins)
  return generation
}

function clearDeferredPackagedProfileTimers(): void {
  if (deferredPackagedProfileCaptureTimer !== null) {
    clearTimeout(deferredPackagedProfileCaptureTimer)
    deferredPackagedProfileCaptureTimer = null
  }
  if (deferredPackagedProfileMaxWaitTimer !== null) {
    clearTimeout(deferredPackagedProfileMaxWaitTimer)
    deferredPackagedProfileMaxWaitTimer = null
  }
  if (deferredPackagedProfileCaptureFrame !== null) {
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(deferredPackagedProfileCaptureFrame)
    }
    deferredPackagedProfileCaptureFrame = null
  }
}

export function cancelDeferredPackagedProfileCapture(): void {
  clearDeferredPackagedProfileTimers()
  shared.deferredPackagedProfileCapturePending = false
  saveHeldText = null
}

export function holdTextForSave(save: () => void): void {
  saveHeldText = save
}

export function isTextHeldForSave(): boolean {
  return saveHeldText !== null
}

export function saveTextHeldForSave(): void {
  if (shared.storeCatalogOpDepth === 0) saveHeldText?.()
}

export function deferPackagedProfileState(
  persistence: ProfileRendererPersistence,
  onFailure: () => void,
): void {
  if (deferredPackagedProfileCaptureTimer !== null) {
    clearTimeout(deferredPackagedProfileCaptureTimer)
    deferredPackagedProfileCaptureTimer = null
  }
  if (deferredPackagedProfileCaptureFrame !== null) {
    if (typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(deferredPackagedProfileCaptureFrame)
    }
    deferredPackagedProfileCaptureFrame = null
  }
  shared.deferredPackagedProfileCapturePending = true

  const capture = () => {
    if (!shared.deferredPackagedProfileCapturePending) return
    if (activeProfileTransitions.size > 0 || shared.activeCandidateCommitCount > 0) {
      if (deferredPackagedProfileCaptureTimer !== null) {
        clearTimeout(deferredPackagedProfileCaptureTimer)
        deferredPackagedProfileCaptureTimer = null
      }
      if (deferredPackagedProfileMaxWaitTimer !== null) {
        clearTimeout(deferredPackagedProfileMaxWaitTimer)
        deferredPackagedProfileMaxWaitTimer = null
      }
      if (deferredPackagedProfileCaptureFrame !== null) {
        if (typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(deferredPackagedProfileCaptureFrame)
        }
        deferredPackagedProfileCaptureFrame = null
      }
      void waitForActiveProfileTransition().then(() => {
        if (!shared.deferredPackagedProfileCapturePending) return
        clearDeferredPackagedProfileTimers()
        try {
          schedulePackagedProfileState(persistence)
        } catch {
          onFailure()
        }
      })
      return
    }
    clearDeferredPackagedProfileTimers()
    try {
      schedulePackagedProfileState(persistence)
    } catch {
      onFailure()
    }
  }

  const beginQuietPeriod = () => {
    deferredPackagedProfileCaptureFrame = null
    if (!shared.deferredPackagedProfileCapturePending) return
    if (deferredPackagedProfileCaptureTimer !== null) {
      clearTimeout(deferredPackagedProfileCaptureTimer)
    }
    deferredPackagedProfileCaptureTimer = setTimeout(
      capture,
      PACKAGED_PROFILE_CAPTURE_QUIET_MS,
    )
  }

  deferredPackagedProfileCaptureTimer = setTimeout(
    capture,
    PACKAGED_PROFILE_CAPTURE_QUIET_MS,
  )
  if (deferredPackagedProfileMaxWaitTimer === null) {
    deferredPackagedProfileMaxWaitTimer = setTimeout(
      capture,
      PACKAGED_PROFILE_CAPTURE_MAX_WAIT_MS,
    )
  }
  if (typeof requestAnimationFrame === 'function') {
    deferredPackagedProfileCaptureFrame = requestAnimationFrame(beginQuietPeriod)
  }
}

export function flushDeferredPackagedProfileState(
  persistence: ProfileRendererPersistence,
  state?: ProfileRendererCommitState,
): void {
  if (!shared.deferredPackagedProfileCapturePending) return
  clearDeferredPackagedProfileTimers()
  schedulePackagedProfileState(persistence, state)
}

export function profileRendererCheckpointPersistence(): ProfileRendererCheckpointPersistence {
  const persistence = requirePackagedProfilePersistence()
  return Object.freeze({
    waitForTransition: async () => {
      await waitForActiveProfileTransition()
      await shared.useGraph.getState().flushBackgroundIdeaWrites()
    },
    runSerializedCheckpoint: async (captureCurrentState, prepareForCheckpoint) => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        if (prepareForCheckpoint) await prepareForCheckpoint()
        await shared.storeCatalogOpChain
        shared.saveWaitingText()
        await waitForActiveProfileTransition()
        await shared.useGraph.getState().flushBackgroundIdeaWrites()
        const outcome = await enqueueCandidateCommit<
          | { kind: 'retry' }
          | { kind: 'done'; receipt: ProfileRendererFlushReceipt }
        >(async () => {
          if (
            activeProfileTransitions.size > 0
            || shared.pendingBoardReplacementCount > 0
            || pendingBackgroundVersionChunks.size > 0
          ) {
            return { kind: 'retry' }
          }
          const state = shared.useGraph.getState()
          if (!state.hydrated || state.profileStartupState !== 'ready') {
            throw new ProfileRendererPersistenceError('Profile renderer is not ready for checkpoint')
          }
          flushLiveText()
          cancelDeferredPackagedProfileCapture()
          schedulePackagedProfileState(persistence, captureCurrentState())
          const receipt = await persistence.flush()
          return { kind: 'done', receipt }
        })
        if (outcome.kind === 'done') return outcome.receipt
      }
      throw new ProfileRendererPersistenceError('Profile checkpoint could not settle during active transitions')
    },
    schedule: (state) => schedulePackagedProfileState(persistence, state),
    flush: () => {
      if (
        activeProfileTransitions.size === 0
        && shared.queuedCandidateCommitCount === 0
        && shared.activeCandidateCommitCount === 0
        && pendingBackgroundVersionChunks.size === 0
      ) {
        flushDeferredPackagedProfileState(persistence)
        const pending = persistence.flush()
        shared.queuedCandidateCommitCount += 1
        const tracked = shared.candidateCommitQueue
          .catch(() => {})
          .then(() => pending)
          .finally(() => {
            shared.queuedCandidateCommitCount = Math.max(0, shared.queuedCandidateCommitCount - 1)
          })
        shared.candidateCommitQueue = tracked.then(() => undefined, () => undefined)
        return pending
      }
      return (async () => {
        for (let attempt = 0; attempt < 8; attempt += 1) {
          await waitForActiveProfileTransition()
          await shared.useGraph.getState().flushBackgroundIdeaWrites()
          const outcome = await enqueueCandidateCommit<
            | { kind: 'retry' }
            | { kind: 'done'; receipt: ProfileRendererFlushReceipt }
          >(async () => {
            if (
              activeProfileTransitions.size > 0
              || shared.pendingBoardReplacementCount > 0
              || pendingBackgroundVersionChunks.size > 0
            ) {
              return { kind: 'retry' }
            }
            flushDeferredPackagedProfileState(persistence)
            const receipt = await persistence.flush()
            return { kind: 'done', receipt }
          })
          if (outcome.kind === 'done') return outcome.receipt
        }
        throw new ProfileRendererPersistenceError('Profile checkpoint could not settle during active transitions')
      })()
    },
  })
}

export function applyProfileRendererSaveStatus(
  status: ProfileRendererSaveStatus,
  meta?: ProfileRendererSaveReceiptMeta,
): void {
  const waits = status === 'saved' && isTextHeldForSave() && shared.storeCatalogOpDepth > 0
  showProfileRendererSaveStatus(status, waits ? 'saving' : status, meta)
  if (status === 'saved') saveTextHeldForSave()
}

function showProfileRendererSaveStatus(
  status: ProfileRendererSaveStatus,
  saveState: ProfileRendererSaveStatus,
  meta?: ProfileRendererSaveReceiptMeta,
): void {
  shared.lastPersistenceSaveStatus = status
  if (status === 'saved') {
    if (packagedTransferFreezeTokens.size > 0 || shared.packagedReconciling) return
    if (shared.packagedCatalogReconcileRequired) {
      shared.useGraph.setState({ saveState: 'failed' })
      return
    }
    const currentIdeaId = shared.useGraph.getState().currentIdeaId
    let confirmedSavedAt: string | null = null
    if (meta !== undefined) {
      if (!meta.catalogMutation && currentIdeaId !== null && meta.activeIdeaId === currentIdeaId) {
        const origin = scheduledSaveEpochByGeneration.get(meta.generation)
        if (origin
          && origin.ideaId === currentIdeaId
          && origin.activationEpoch === packagedBoardActivationEpoch) {
          confirmedSavedAt = origin.savedAt
        }
      }
    } else if (lastScheduledPackagedSaveAt
      && lastScheduledPackagedSaveIdeaId !== null
      && lastScheduledPackagedSaveIdeaId === currentIdeaId
      && lastScheduledPackagedSaveEpoch === packagedBoardActivationEpoch) {
      confirmedSavedAt = lastScheduledPackagedSaveAt
    }
    if (confirmedSavedAt) {
      const nextSavedAt = confirmedSavedAt
      shared.useGraph.setState((state) => ({
        saveState,
        lastSavedAt: state.lastSavedAt
          ? maxIsoTimestampString(state.lastSavedAt, nextSavedAt)
          : nextSavedAt,
      }))
      return
    }
  }
  shared.useGraph.setState({ saveState })
}

export function configureGraphPersistence(selection: ProfileRendererPersistenceSelection): void {
  if (shared.configuredPersistenceSelection) {
    throw new Error('Graph persistence has already been configured')
  }
  shared.configuredPersistenceSelection = selection
  if (selection.kind === 'packaged-profile') {
    if (!shared.graphProfileHydrationApplier
      || !shared.graphProfileAuthoritativeApplier
      || !shared.graphProfileHydrationAdmitter
      || !shared.graphProfileTerminalApplier) {
      throw new Error('Graph Profile state sink is unavailable')
    }
    selection.persistence.connectStateSink(Object.freeze({
      applyHydration: shared.graphProfileHydrationApplier,
      applyAuthoritativeUpdate: shared.graphProfileAuthoritativeApplier,
      admitHydration: shared.graphProfileHydrationAdmitter,
      flushDeferredEdits: (state: ProfileRendererCommitState) => (
        flushDeferredPackagedProfileState(selection.persistence, state)
      ),
      applySaveStatus: applyProfileRendererSaveStatus,
      applyTerminalFailure: shared.graphProfileTerminalApplier,
    }))
    shared.useGraph.setState((state) => ({
      persistenceKind: selection.kind,
      storageStatus: null,
      settings: { ...state.settings, profileModLibrary: [] },
    }))
    return
  }
  shared.useGraph.setState({ persistenceKind: selection.kind })
}

export function resetGraphPersistenceForTests(): void {
  cancelDeferredPackagedProfileCapture()
  shared.loadIdeaRequestSeq = 0
  shared.configuredPersistenceSelection = undefined
  shared.configuredApiCredentialBridge = undefined
  shared.apiCredentialLoad = undefined
  sessionModOrigins.clear()
  stagedModOrigins.clear()
  shared.packagedIntentActorId = undefined
  shared.pendingNativeExportOperationId = undefined
  shared.pendingNativeImportRequest = undefined
  shared.debouncedSave = null
  shared.browserDeletingIdeaId = null
  packagedDeletingIds.clear()
  packagedInFlightDeleteIds.clear()
  if (packagedDeletingWaiters.size > 0) {
    const allWaiters = [...packagedDeletingWaiters.values()]
    packagedDeletingWaiters.clear()
    for (const group of allWaiters) {
      for (const resolve of group) resolve()
    }
  }
  shared.catalogAdmissionSeq = 0
  packagedDeletingAdmissionSeq.clear()
  shared.packagedReconciling = false
  shared.packagedCatalogReconcileRequired = false
  shared.activePackagedReconcilePromise = null
  packagedTransferFreezeTokens.clear()
  if (transferFreezeWaiters.size > 0) {
    const waiters = [...transferFreezeWaiters]
    transferFreezeWaiters.clear()
    waiters.forEach((resolve) => resolve())
  }
  shared.activeNativeTransferCount = 0
  shared.activeRestoreCount = 0
  pendingPackagedRestoreResetTokens.clear()
  forgetRestoredRunCut()
  forgetAiSettingsOfLeftBoards()
  forgetRunsLeftRunning()
  shared.packagedHydrationApplySeq = 0
  shared.allBoardsReplacedCount = 0
  shared.lastStagedDelete = Promise.resolve()
  shared.boardsReplacedWhileBusy = false
  waitingTexts.clear()
  shared.lastPersistenceSaveStatus = 'saved'
  shared.storeCatalogOpDepth = 0
  shared.storeCatalogOpChain = Promise.resolve()
  lastScheduledPackagedSaveAt = null
  lastScheduledPackagedSaveIdeaId = null
  lastScheduledPackagedSaveEpoch = null
  packagedBoardActivationEpoch = 0
  scheduledSaveEpochByGeneration.clear()
  shared.hydrationPromise = null
  shared.profileRendererMutationAdmissionFrozen = false
  activeProfileTransitions.clear()
  activeBoardReplacementPromises.clear()
  shared.activeBoardReplacingTransitions = 0
  shared.pendingBoardReplacementCount = 0
  shared.queuedCandidateCommitCount = 0
  shared.activeCandidateCommitCount = 0
  shared.deferredLivePersistWhileCandidateActive = false
  shared.authoritativeUpdateCount = 0
  shared.candidateCommitQueue = Promise.resolve()
  pendingBackgroundVersionChunks.clear()
  for (const timer of backgroundChunkFlushTimers.values()) clearTimeout(timer)
  backgroundChunkFlushTimers.clear()
  boardOperationLocks.clear()
}
