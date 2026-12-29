import type { SavedBoard } from '../types'
import type {
  ProfileRendererHydration,
  ProfileRendererPersistence,
} from '../profileRendererPersistence'
import type { GraphState } from '../store'
import type { SetGraph, GetGraph, GraphCore } from './types'
import {
  packagedDeletingIds,
  sessionModOrigins,
  stagedModOrigins,
  packagedInFlightDeleteIds,
  packagedTransferFreezeTokens,
  activeBoardReplacementPromises,
  activeProfileTransitions,
  transferFreezeWaiters,
  packagedDeletingWaiters,
  shared,
  waitingTexts,
} from './sharedState'
import { boardAiSettingsFallback, settingsWithResolvedBoardAiSettings } from './aiSettings'
import { unmarkPackagedBoardDeleting, isBoardDeletionInFlight } from './catalogQueue'
import { buildIdeaVisualPreviewsFromBoards } from './ideaPreviews'
import {
  advancePackagedBoardActivationEpoch,
  cancelDeferredPackagedProfileCapture,
  deferPackagedProfileState,
  flushDeferredPackagedProfileState,
  isTextHeldForSave,
} from './profileCapture'
import {
  packagedProfilePersistence,
  installPackagedIntentActorId,
  requirePackagedIntentActorId,
  requirePackagedProfilePersistence,
} from './profileSession'
import { isActiveBoardReplacing } from './profileTransitions'
import { rememberRunsLeftRunning, rememberRunsOfRestoredBoards } from './endedRuns'
import { aiSettingsOfBoard, forgetAiSettingsOfLeftBoards } from './leftBoardAiSettings'
import { cutRunsAtRestore } from './restoredRuns'

export function createProfileAuthority(
  set: SetGraph,
  get: GetGraph,
  {
    boardWithResolvedAiSettings,
    replaceBoard,
  }: Pick<GraphCore, 'boardWithResolvedAiSettings' | 'replaceBoard'>,
) {
  const savedBoardWithoutTimestamp = (board: SavedBoard) => {
    const { updatedAt: _updatedAt, ...saved } = boardWithResolvedAiSettings(
      board,
      boardAiSettingsFallback(get().settings),
    )
    return saved
  }

  const rendererStateMatchesHydration = (hydration: ProfileRendererHydration): boolean => {
    const state = get()
    if (state.currentIdeaId !== hydration.idea.id) return false
    if (JSON.stringify(state.ideas) !== JSON.stringify(hydration.ideas)) return false
    if (JSON.stringify(state.settings.profileModLibrary ?? [])
      !== JSON.stringify(hydration.userModTemplates)) {
      return false
    }
    return JSON.stringify(savedBoardWithoutTimestamp(state.snapshot()))
      === JSON.stringify(savedBoardWithoutTimestamp(hydration.board))
  }

  const hydratedAutoSizeIds = new Set<string>()
  const rememberAutoSizedCards = (board: SavedBoard) => {
    hydratedAutoSizeIds.clear()
    for (const card of board.cards) {
      if (!card.size) hydratedAutoSizeIds.add(card.id)
    }
  }

  const profileHydrationState = (
    hydration: ProfileRendererHydration,
    resetOrigins = false,
    admitMutation = true,
  ): Partial<GraphState> => {
    advancePackagedBoardActivationEpoch()
    const survivingIds = new Set(hydration.ideas.map((idea) => idea.id))
    for (const deletingId of [...packagedDeletingIds]) {
      if (!survivingIds.has(deletingId)) unmarkPackagedBoardDeleting(deletingId)
    }
    if (resetOrigins) {
      sessionModOrigins.clear()
      stagedModOrigins.clear()
    }
    for (const card of hydration.board.cards) {
      if (card.modV2 && !hydration.modOrigins[card.id]) {
        throw new Error(`Profile hydration Mod Card ${card.id} has no exact native origin`)
      }
    }
    for (const [cardId, origin] of Object.entries(hydration.modOrigins)) {
      sessionModOrigins.set(cardId, origin)
    }
    rememberAutoSizedCards(hydration.board)
    const profilePersistence = packagedProfilePersistence()
    const cachedBoards = typeof profilePersistence?.getCachedBoards === 'function'
      ? profilePersistence.getCachedBoards()
      : {}
    const ideaVisualPreviews = buildIdeaVisualPreviewsFromBoards(
      cachedBoards,
      hydration.ideas,
      hydration.idea.id,
      hydration.board,
    )
    return {
      ...replaceBoard(hydration.board),
      settings: settingsWithResolvedBoardAiSettings(
        get().settings,
        aiSettingsOfBoard(hydration.idea.id, hydration.board),
        hydration.userModTemplates,
      ),
      ideas: [...hydration.ideas],
      ideaVisualPreviews,
      currentIdeaId: hydration.idea.id,
      storageStatus: null,
      hydrated: admitMutation ? true : get().hydrated,
      saveState: admitMutation ? 'saved' : get().saveState,
      lastSavedAt: null,
      profileStartupState: admitMutation ? 'ready' : get().profileStartupState,
      profileStartupError: null,
      profileStartupErrorKind: null,
      nativeTransferError: null,
      recoveryCandidates: admitMutation ? [] : get().recoveryCandidates,
      restoringRecoveryCandidateId: admitMutation ? null : get().restoringRecoveryCandidateId,
      startingFreshProfile: admitMutation ? false : get().startingFreshProfile,
      ideaManagerOpen: false,
      ...(resetOrigins ? { waitingText: {} } : {}),
    }
  }

  const applyProfileHydration = (
    hydration: ProfileRendererHydration,
    resetOrigins = false,
  ) => {
    cancelDeferredPackagedProfileCapture()
    installPackagedIntentActorId(hydration.intentActorId)
    set(profileHydrationState(hydration, resetOrigins))
  }

  const clearReconciledPackagedCatalogState = () => {
    shared.packagedCatalogReconcileRequired = false
    for (const id of [...packagedDeletingIds]) {
      if (!packagedInFlightDeleteIds.has(id)) unmarkPackagedBoardDeleting(id)
    }
  }

  shared.graphProfileHydrationApplier = (hydration, boardsWereRestored = false) => {
    installPackagedIntentActorId(hydration.intentActorId)
    shared.packagedHydrationApplySeq += 1
    cancelDeferredPackagedProfileCapture()
    clearReconciledPackagedCatalogState()
    const savedBoards = Object.values(packagedProfilePersistence()?.getCachedBoards?.() ?? {})
    rememberRunsLeftRunning(savedBoards)
    if (boardsWereRestored) {
      cutRunsAtRestore(savedBoards)
      forgetAiSettingsOfLeftBoards()
      rememberRunsOfRestoredBoards(savedBoards)
      waitingTexts.clear()
      shared.boardsReplacedWhileBusy = true
    }
    set(profileHydrationState(hydration, boardsWereRestored, false))
    if (boardsWereRestored) forgetAiSettingsOfLeftBoards()
    return undefined
  }

  shared.graphProfileHydrationAdmitter = () => {
    requirePackagedIntentActorId()
    shared.lastPersistenceSaveStatus = 'saved'
    set({
      hydrated: true,
      saveState: 'saved',
      profileStartupState: 'ready',
      profileStartupError: null,
      profileStartupErrorKind: null,
      nativeTransferError: null,
      recoveryCandidates: [],
      restoringRecoveryCandidateId: null,
      startingFreshProfile: false,
    })
    return undefined
  }

  shared.graphProfileTerminalApplier = (failure) => {
    if (failure.kind !== 'terminal') return
    set({
      hydrated: false,
      saveState: 'failed',
      profileStartupState: 'failed',
      profileStartupError: failure.error.message,
      profileStartupErrorKind: failure.error.failure?.code === 'idea-remap-too-large' ? 'too-large' : null,
      recoveryCandidates: [],
      restoringRecoveryCandidateId: null,
      startingFreshProfile: false,
      ideaManagerOpen: false,
    })
  }

  const markProfileFailure = (error: unknown) => {
    set({
      saveState: 'failed',
      profileStartupState: get().hydrated ? get().profileStartupState : 'failed',
      profileStartupError: error instanceof Error ? error.message : 'Profile persistence failed',
      restoringRecoveryCandidateId: null,
      startingFreshProfile: false,
    })
  }

  const restorePackagedSaveStateAfterPicker = () => {
    if (isTextHeldForSave()) return
    if (shared.packagedCatalogReconcileRequired) {
      set({ saveState: 'failed' })
    } else if (shared.deferredPackagedProfileCapturePending) {
      set({ saveState: 'saving' })
      deferPackagedProfileState(requirePackagedProfilePersistence(), () => set({ saveState: 'failed' }))
    } else {
      set({ saveState: 'saved' })
    }
  }

  const reconcilePackagedProfileAuthority = (
    profilePersistence: ProfileRendererPersistence,
  ): Promise<boolean> => {
    if (shared.activePackagedReconcilePromise) return shared.activePackagedReconcilePromise
    shared.packagedReconciling = true
    set({ saveState: 'saving' })
    const run = Promise.resolve().then(async (): Promise<boolean> => {
      try {
        if (shared.deferredPackagedProfileCapturePending) {
          const activeIdeaId = get().currentIdeaId
          if (activeIdeaId !== null && !packagedDeletingIds.has(activeIdeaId)) {
            flushDeferredPackagedProfileState(profilePersistence)
          } else {
            cancelDeferredPackagedProfileCapture()
          }
        }
        await profilePersistence.flush()
        await profilePersistence.hydrate()
        clearReconciledPackagedCatalogState()
        return true
      } catch (error) {
        markProfileFailure(error)
        return false
      } finally {
        shared.packagedReconciling = false
        shared.saveWaitingText()
        if (shared.activePackagedReconcilePromise === run) shared.activePackagedReconcilePromise = null
      }
    })
    shared.activePackagedReconcilePromise = run
    return run
  }

  const hasUnresolvedPackagedAuthority = (targetIdeaId?: string | null): boolean => (
    Boolean(packagedProfilePersistence())
    && get().profileStartupState === 'ready'
    && (
      shared.packagedCatalogReconcileRequired
      || (targetIdeaId != null && packagedDeletingIds.has(targetIdeaId))
    )
  )

  const shouldDeferForBoardAuthority = (
    targetIdeaId: string | null | undefined,
    allowAuthorityReconcile: boolean,
  ): boolean => (
    isActiveBoardReplacing()
    || packagedTransferFreezeTokens.size > 0
    || isBoardDeletionInFlight(targetIdeaId)
    || shared.activePackagedReconcilePromise !== null
    || (allowAuthorityReconcile && hasUnresolvedPackagedAuthority(targetIdeaId))
  )

  const waitForBoardReplacementsToSettle = async (
    targetIdeaId?: string | null,
    allowAuthorityReconcile = true,
  ): Promise<boolean> => {
    let attemptedAuthorityReconcile = !allowAuthorityReconcile
    let reconciled = false
    while (true) {
      while (
        activeBoardReplacementPromises.size > 0
        || activeProfileTransitions.size > 0
        || packagedTransferFreezeTokens.size > 0
        || isBoardDeletionInFlight(targetIdeaId)
        || shared.activePackagedReconcilePromise !== null
      ) {
        if (activeBoardReplacementPromises.size > 0) {
          await Promise.all([...activeBoardReplacementPromises])
        }
        if (activeProfileTransitions.size > 0) {
          await Promise.all([...activeProfileTransitions])
        }
        if (packagedTransferFreezeTokens.size > 0) {
          await new Promise<void>((resolve) => {
            if (packagedTransferFreezeTokens.size === 0) resolve()
            else transferFreezeWaiters.add(resolve)
          })
        }
        if (targetIdeaId && packagedInFlightDeleteIds.has(targetIdeaId)) {
          await new Promise<void>((resolve) => {
            if (!packagedInFlightDeleteIds.has(targetIdeaId)) {
              resolve()
              return
            }
            let waiters = packagedDeletingWaiters.get(targetIdeaId)
            if (!waiters) {
              waiters = new Set()
              packagedDeletingWaiters.set(targetIdeaId, waiters)
            }
            waiters.add(resolve)
          })
        }
        if (shared.activePackagedReconcilePromise) {
          const peerReconcileOk = await shared.activePackagedReconcilePromise
          if (!peerReconcileOk) {
            attemptedAuthorityReconcile = true
            reconciled = true
          }
        }
      }
      if (!attemptedAuthorityReconcile && hasUnresolvedPackagedAuthority(targetIdeaId)) {
        const profilePersistence = packagedProfilePersistence()
        if (profilePersistence && get().profileStartupState === 'ready') {
          attemptedAuthorityReconcile = true
          reconciled = true
          await reconcilePackagedProfileAuthority(profilePersistence)
          continue
        }
      }
      return reconciled
    }
  }

  const ensurePackagedCatalogReconciled = async (
    profilePersistence: ProfileRendererPersistence,
  ): Promise<boolean> => {
    if (shared.activePackagedReconcilePromise) {
      return shared.activePackagedReconcilePromise
    }
    if (!shared.packagedCatalogReconcileRequired) return true
    return reconcilePackagedProfileAuthority(profilePersistence)
  }

  return {
    rendererStateMatchesHydration,
    hydratedAutoSizeIds,
    rememberAutoSizedCards,
    applyProfileHydration,
    clearReconciledPackagedCatalogState,
    markProfileFailure,
    restorePackagedSaveStateAfterPicker,
    reconcilePackagedProfileAuthority,
    shouldDeferForBoardAuthority,
    waitForBoardReplacementsToSettle,
    ensurePackagedCatalogReconciled,
  }
}

export type ProfileAuthority = ReturnType<typeof createProfileAuthority>
