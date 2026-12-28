import { newId } from '../../shared/ids'
import { saveIdeaBoard } from '../save'
import type { SetGraph, GetGraph } from './types'
import { packagedDeletingIds, sessionModOrigins, stagedModOrigins, shared } from './sharedState'
import type { BoardSaving } from './boardSaving'
import type { FollowUpDestinations } from './followUps'
import type { ProfileAuthority } from './profileAuthority'
import { flushDeferredPackagedProfileState, schedulePackagedProfileState } from './profileCapture'
import { packagedProfilePersistence } from './profileSession'
import { trackActiveProfileTransition } from './profileTransitions'

export type SaveRecoveryActions = {
  retrySave: () => Promise<void>
  restoreProfileRecovery: (candidateId: string) => Promise<void>
  startFreshProfile: () => Promise<void>
  deleteBoardAfterRefusedSave: (id: string) => Promise<boolean>
  backUpAfterRefusedSave: () => Promise<Readonly<{ missingFiles: number }> | 'cancelled' | 'failed'>
}

export function createSaveRecoveryActions(
  set: SetGraph,
  get: GetGraph,
  {
    profileMutationAdmitted,
    captureBrowserDevelopmentSave,
    stopCurrentBoardFollowUps,
    markProfileFailure,
    reconcilePackagedProfileAuthority,
  }: BoardSaving & FollowUpDestinations & ProfileAuthority,
): SaveRecoveryActions {
  return {
    retrySave: async () => {
      const profilePersistence = packagedProfilePersistence()
      if (profilePersistence) {
        while (shared.activeCandidateCommitCount > 0 || shared.storeCatalogOpDepth > 0) {
          await shared.candidateCommitQueue
          await shared.storeCatalogOpChain
        }
        if (get().profileStartupState !== 'ready') return
        if (shared.packagedCatalogReconcileRequired || packagedDeletingIds.size > 0 || shared.activePackagedReconcilePromise) {
          await reconcilePackagedProfileAuthority(profilePersistence)
          return
        }
        if (!profileMutationAdmitted()) return
        set({ saveState: 'saving' })
        try {
          if (shared.deferredPackagedProfileCapturePending) {
            flushDeferredPackagedProfileState(profilePersistence)
          } else {
            schedulePackagedProfileState(profilePersistence)
          }
          await profilePersistence.flush()
          set({ saveState: 'saved' })
        } catch (error) {
          markProfileFailure(error)
        }
        return
      }
      const ideaId = get().currentIdeaId
      if (!ideaId) return
      set({ saveState: 'saving' })
      try {
        if (shared.debouncedSave) {
          shared.debouncedSave(captureBrowserDevelopmentSave() ?? { ideaId, board: get().snapshot() })
          await shared.debouncedSave.flush()
        } else {
          await saveIdeaBoard(ideaId, get().snapshot())
        }
        set({ saveState: 'saved' })
      } catch {
        set({ saveState: 'failed' })
      }
    },

    restoreProfileRecovery: async (candidateId) => {
      const profilePersistence = packagedProfilePersistence()
      if (!profilePersistence || get().profileStartupState !== 'recovery-required') return
      if (get().startingFreshProfile || shared.activeNativeTransferCount > 0) return
      if (!get().recoveryCandidates.some((candidate) => candidate.id === candidateId && candidate.verified)) return
      stopCurrentBoardFollowUps()
      set({
        restoringRecoveryCandidateId: candidateId,
        profileStartupError: null,
        profileStartupErrorKind: null,
      })
      await trackActiveProfileTransition(async () => {
        try {
          sessionModOrigins.clear()
          stagedModOrigins.clear()
          await profilePersistence.restoreRecovery(candidateId)
        } catch (error) {
          if (get().profileStartupState === 'failed') return
          set({
            hydrated: false,
            saveState: 'failed',
            profileStartupState: 'recovery-required',
            profileStartupError: error instanceof Error ? error.message : 'Profile recovery failed',
            profileStartupErrorKind: 'restore',
            restoringRecoveryCandidateId: null,
          })
        }
      }, { replacesActiveBoard: true })
    },

    deleteBoardAfterRefusedSave: async (id) => {
      try {
        const saved = await packagedProfilePersistence()?.openSavedProfileAfterRefusedSave?.()
        if (!saved) return false
        await saved.deleteIdea(id, { inOneSave: true })
      } catch {
        return false
      }
      if (typeof window !== 'undefined') {
        void window.eidoWorkspaces?.forgetBoardFolders?.(id).catch(() => undefined)
      }
      return true
    },

    backUpAfterRefusedSave: async () => {
      try {
        const saved = await packagedProfilePersistence()?.openSavedProfileAfterRefusedSave?.()
        if (!saved) return 'failed'
        const result = await saved.exportPortable({ operationId: newId('profile-export') })
        return 'cancelled' in result ? 'cancelled' : { missingFiles: result.missingFiles }
      } catch {
        return 'failed'
      }
    },

    startFreshProfile: async () => {
      const profilePersistence = packagedProfilePersistence()
      if (!profilePersistence || get().profileStartupState !== 'recovery-required') return
      if (get().startingFreshProfile || get().restoringRecoveryCandidateId !== null) return
      if (shared.activeNativeTransferCount > 0) return
      set({
        startingFreshProfile: true,
        profileStartupError: null,
        profileStartupErrorKind: null,
      })
      try {
        sessionModOrigins.clear()
        stagedModOrigins.clear()
        await profilePersistence.startFreshProfile()
      } catch (error) {
        if (get().profileStartupState === 'failed') return
        set({
          hydrated: false,
          saveState: 'failed',
          profileStartupState: 'recovery-required',
          profileStartupError: error instanceof Error ? error.message : 'Profile start-fresh failed',
          profileStartupErrorKind: 'start-fresh',
          startingFreshProfile: false,
        })
      }
    },
  }
}
