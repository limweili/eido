import { withoutBoardDeviceState } from '../../persistence/cardDeviceState'
import { newId } from '../../shared/ids'
import { duringFileOperation, restartHold } from '../../shared/unsentWork'
import {
  createIdea as createSavedIdea,
  currentStorageStatus,
  listIdeas,
  readIdeaBoardReadOnly,
} from '../save'
import { serializeIdeaExport } from '../ideaExport'
import type { IdeaSummary, SavedBoard } from '../types'
import {
  ProfileRendererPersistenceError,
  type ProfileRendererHydration,
  type ProfileRendererPersistence,
} from '../profileRendererPersistence'
import type { ProfileRecoveryPointSummary } from '../../persistence/profileServiceContract'
import type { SetGraph, GetGraph, GraphCore } from './types'
import {
  packagedTransferFreezeTokens,
  pendingPackagedRestoreResetTokens,
  sessionModOrigins,
  stagedModOrigins,
  shared,
} from './sharedState'
import { endWaitingBoardDeletes, enqueueStoreCatalogOp } from './catalogQueue'
import type { FollowUpDestinations } from './followUps'
import type { ProfileAuthority } from './profileAuthority'
import type { ProfileRoomChecks } from './profileRoom'
import {
  flushDeferredPackagedProfileState,
  cancelDeferredPackagedProfileCapture,
} from './profileCapture'
import { packagedProfilePersistence, requirePackagedProfilePersistence } from './profileSession'
import {
  flushLiveText,
  withPendingBoardReplacement,
  trackActiveProfileTransition,
  releaseTransferFreezeToken,
} from './profileTransitions'

function safeDownloadFileName(name: string): string {
  return name.trim().replace(/[^a-z0-9-_]+/gi, '-').replace(/^-+|-+$/g, '') || 'eido-idea'
}

export type FileActionResult = boolean | 'busy'

export type BoardTransferActions = {
  importIdea: (name: string, board: SavedBoard) => Promise<void>
  exportIdea: (id?: string | null) => Promise<FileActionResult>
  exportFullBackup: () => Promise<FileActionResult>
  importIdeaFromNative: () => Promise<FileActionResult>
  restoreFullBackupFromNative: () => Promise<FileActionResult>
  listEarlierCopies: () => Promise<readonly ProfileRecoveryPointSummary[]>
  restoreEarlierCopy: (copyId: string) => Promise<FileActionResult>
}

export function createBoardTransferActions(
  set: SetGraph,
  get: GetGraph,
  {
    boardWithResolvedAiSettings,
    stopCurrentBoardFollowUps,
    replaceBoardWithSettings,
    clearReconciledPackagedCatalogState,
    markProfileFailure,
    restorePackagedSaveStateAfterPicker,
    tellProfileRoom,
  }: ProfileRoomChecks & FollowUpDestinations & ProfileAuthority & Pick<GraphCore, 'boardWithResolvedAiSettings' | 'replaceBoardWithSettings'>,
): BoardTransferActions {
  const tellTooLarge = (error: unknown): boolean => {
    if (!(error instanceof ProfileRendererPersistenceError) || error.failure?.code !== 'idea-remap-too-large') return false
    restorePackagedSaveStateAfterPicker()
    tellProfileRoom('full')
    return true
  }

  type RestoreAllBoards = (persistence: ProfileRendererPersistence) => Promise<
    Readonly<{ cancelled: true }> | Readonly<{ hydration: ProfileRendererHydration }>
  >

  const replaceAllBoardsNow = async (
    profilePersistence: ProfileRendererPersistence,
    restore: RestoreAllBoards,
    repairing: boolean,
  ): Promise<boolean> => {
    const resetToken = Symbol('packaged-restore-origin-reset')
    const hydrationSeqBefore = shared.packagedHydrationApplySeq
    pendingPackagedRestoreResetTokens.add(resetToken)
    set({ saveState: 'saving', nativeTransferError: null })
    let transferIpcStarted = false
    try {
      return await withPendingBoardReplacement(async (handoffToTransition) => {
        const freezeToken = Symbol('packaged-restore-freeze')
        packagedTransferFreezeTokens.add(freezeToken)
        try {
          return await trackActiveProfileTransition(async () => {
            try {
              if (get().profileStartupState === 'ready') {
                flushDeferredPackagedProfileState(profilePersistence)
              }
              transferIpcStarted = true
              const result = await restore(profilePersistence)
              if ('cancelled' in result) {
                if (repairing) set({ saveState: 'failed' })
                else restorePackagedSaveStateAfterPicker()
                return false
              }
              shared.allBoardsReplacedCount += 1
              endWaitingBoardDeletes()
              get().undoStagedIdeaDelete()
              if (shared.packagedHydrationApplySeq === hydrationSeqBefore) {
                cancelDeferredPackagedProfileCapture()
                clearReconciledPackagedCatalogState()
                sessionModOrigins.clear()
                stagedModOrigins.clear()
                for (const [cardId, origin] of Object.entries(result.hydration.modOrigins)) {
                  sessionModOrigins.set(cardId, origin)
                }
              }
              return true
            } catch (error) {
              if (repairing) {
                if (get().profileStartupState !== 'failed') {
                  set({
                    saveState: 'failed',
                    profileStartupError: error instanceof Error ? error.message : 'Backup restore failed',
                    profileStartupErrorKind: 'restore-backup',
                  })
                }
                return false
              }
              if (tellTooLarge(error)) return false
              markProfileFailure(error)
              if (transferIpcStarted
                && !(error instanceof ProfileRendererPersistenceError && error.beforeTransferIpc)) {
                set({ nativeTransferError: 'restore' })
              }
              return false
            }
          }, { replacesActiveBoard: true, onTransitionStarted: handoffToTransition })
        } finally {
          releaseTransferFreezeToken(freezeToken)
        }
      })
    } finally {
      pendingPackagedRestoreResetTokens.delete(resetToken)
    }
  }

  const replaceAllBoards = (restore: RestoreAllBoards): Promise<FileActionResult> => duringFileOperation(async () => {
    const profilePersistence = packagedProfilePersistence()
    if (!profilePersistence) return false
    if (get().nativeTransferError !== null) set({ nativeTransferError: null })
    const otherFileOperationIsRunning = restartHold() === 'file'
    if (otherFileOperationIsRunning) return 'busy'
    if (packagedTransferFreezeTokens.size > 0 || shared.activeNativeTransferCount > 0) return 'busy'
    const repairing = get().profileStartupState === 'recovery-required'
    if (repairing) {
      if (get().startingFreshProfile || get().restoringRecoveryCandidateId !== null) return false
      set({ profileStartupError: null, profileStartupErrorKind: null })
    }
    stopCurrentBoardFollowUps()
    shared.activeNativeTransferCount += 1
    shared.activeRestoreCount += 1
    try {
      return await enqueueStoreCatalogOp(() => replaceAllBoardsNow(profilePersistence, restore, repairing))
    } finally {
      shared.activeRestoreCount = Math.max(0, shared.activeRestoreCount - 1)
      shared.activeNativeTransferCount = Math.max(0, shared.activeNativeTransferCount - 1)
    }
  })

  return {
    importIdea: async (name, board) => {
      if (packagedProfilePersistence()) {
        markProfileFailure(new Error('Packaged Ideas must use the native import picker'))
        return
      }
      set({ saveState: 'saving' })
      await shared.debouncedSave?.flush()
      const created = await createSavedIdea(name, boardWithResolvedAiSettings(withoutBoardDeviceState(board), get().settings))
      const ideas = await listIdeas()
      await shared.debouncedSave?.flush()
      set({
        ...replaceBoardWithSettings(created.idea.id, created.board),
        currentIdeaId: created.idea.id,
        ideas,
        storageStatus: currentStorageStatus(),
        saveState: 'saved',
        ideaManagerOpen: false,
      })
    },

    exportIdea: (id) => duringFileOperation(async () => {
      const targetId = id ?? get().currentIdeaId
      if (!targetId) return false
      const targetIdea = get().ideas.find((idea) => idea.id === targetId)
      const profilePersistence = packagedProfilePersistence()
      if (profilePersistence) {
        if (shared.activeRestoreCount > 0) return 'busy'
        return enqueueStoreCatalogOp(async () => {
          set({ saveState: 'saving', filesMissingFromExport: 0 })
          try {
            flushLiveText()
            flushDeferredPackagedProfileState(profilePersistence)
            const result = await profilePersistence.exportIdeaClosure({
              operationId: newId('idea-export'),
              sourceIdeaId: targetId,
              ...(targetIdea?.name ? { suggestedName: targetIdea.name } : {}),
            })
            restorePackagedSaveStateAfterPicker()
            if ('cancelled' in result) return false
            set({ filesMissingFromExport: result.missingFiles })
            return true
          } catch (error) {
            markProfileFailure(error)
            return false
          }
        })
      }
      const board = targetId === get().currentIdeaId
        ? get().snapshot()
        : await readIdeaBoardReadOnly(targetId)
      if (!board) return false
      const ideaSummary: IdeaSummary = targetIdea ?? {
        id: targetId,
        name: 'Untitled idea',
        createdAt: board.updatedAt,
        updatedAt: board.updatedAt,
        lastOpenedAt: board.updatedAt,
      }
      const payload = serializeIdeaExport(ideaSummary, board)
      if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        const blob = new Blob([payload], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        try {
          const anchor = document.createElement('a')
          anchor.href = url
          anchor.download = `${safeDownloadFileName(ideaSummary.name)}.eido-idea.json`
          document.body.appendChild(anchor)
          anchor.click()
          anchor.remove()
        } finally {
          URL.revokeObjectURL(url)
        }
      }
      return true
    }),

    exportFullBackup: () => duringFileOperation(async () => {
      const profilePersistence = packagedProfilePersistence()
      if (!profilePersistence) return false
      if (shared.activeRestoreCount > 0) return 'busy'
      return enqueueStoreCatalogOp(async () => {
        const operationId = shared.pendingNativeExportOperationId ?? newId('profile-export')
        shared.pendingNativeExportOperationId = operationId
        set({ saveState: 'saving', filesMissingFromExport: 0 })
        try {
          flushLiveText()
          flushDeferredPackagedProfileState(profilePersistence)
          const result = await profilePersistence.exportPortable({ operationId })
          shared.pendingNativeExportOperationId = undefined
          restorePackagedSaveStateAfterPicker()
          if ('cancelled' in result) return false
          set({ filesMissingFromExport: result.missingFiles })
          return true
        } catch (error) {
          markProfileFailure(error)
          return false
        }
      })
    }),

    importIdeaFromNative: () => duringFileOperation(async () => {
      const profilePersistence = packagedProfilePersistence()
      if (!profilePersistence) return false
      if (get().nativeTransferError !== null) set({ nativeTransferError: null })
      if (shared.activeNativeTransferCount > 0) return 'busy'
      stopCurrentBoardFollowUps()
      const request = shared.pendingNativeImportRequest ?? Object.freeze({
        operationId: newId('profile-import'),
        idempotencyKey: newId('profile-import-idempotency'),
      })
      shared.pendingNativeImportRequest = request
      shared.activeNativeTransferCount += 1
      set({ saveState: 'saving', nativeTransferError: null })
      let transferIpcStarted = false
      try {
        return await enqueueStoreCatalogOp(() => withPendingBoardReplacement(async (handoffToTransition) => {
          const freezeToken = Symbol('packaged-import-freeze')
          packagedTransferFreezeTokens.add(freezeToken)
          try {
            return await trackActiveProfileTransition(async () => {
              try {
                flushDeferredPackagedProfileState(profilePersistence)
                transferIpcStarted = true
                const result = await profilePersistence.importIdeaClosure(request)
                shared.pendingNativeImportRequest = undefined
                if ('cancelled' in result) {
                  restorePackagedSaveStateAfterPicker()
                  return false
                }
                clearReconciledPackagedCatalogState()
                if (shared.lastPersistenceSaveStatus === 'saving') {
                  set({ saveState: 'saving' })
                } else if (!shared.packagedCatalogReconcileRequired) {
                  set({ saveState: 'saved' })
                }
                return true
              } catch (error) {
                if (tellTooLarge(error)) {
                  shared.pendingNativeImportRequest = undefined
                  return false
                }
                markProfileFailure(error)
                if (transferIpcStarted
                  && !(error instanceof ProfileRendererPersistenceError && error.beforeTransferIpc)) {
                  set({ nativeTransferError: 'import' })
                }
                return false
              }
            }, { replacesActiveBoard: true, onTransitionStarted: handoffToTransition })
          } finally {
            releaseTransferFreezeToken(freezeToken)
          }
        }))
      } finally {
        shared.activeNativeTransferCount = Math.max(0, shared.activeNativeTransferCount - 1)
      }
    }),

    restoreFullBackupFromNative: () => replaceAllBoards((persistence) => (
      persistence.restorePortableBackup({
        operationId: newId('profile-restore-backup'),
        idempotencyKey: newId('profile-restore-backup-key'),
      })
    )),

    listEarlierCopies: async () => {
      const inspection = await requirePackagedProfilePersistence().inspectRecovery()
      return inspection.candidates.filter((candidate) => candidate.verified)
    },

    restoreEarlierCopy: (copyId) => replaceAllBoards((persistence) => persistence.restoreRecovery(copyId)),
  }
}
