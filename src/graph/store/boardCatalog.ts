import {
  createIdea as createSavedIdea,
  currentStorageStatus,
  deleteIdea as deleteSavedIdea,
  emptyBoard,
  listAllSavedBoardsReadOnly,
  listIdeas,
  loadIdea as loadSavedIdea,
  loadInitialIdea,
  makeDebouncedSaver,
  readIdeaBoardReadOnly,
  renameIdea as renameSavedIdea,
  saveIdeaBoard,
} from '../save'
import { sanitizeDuplicateExecutionState } from '../duplicateBoardSanitize'
import { ProfileRendererPersistenceError } from '../profileRendererPersistence'
import type { BrowserDevelopmentSaveRequest, SetGraph, GetGraph, GraphCore } from './types'
import {
  pendingBackgroundVersionChunks,
  packagedTransferFreezeTokens,
  packagedInFlightDeleteIds,
  packagedDeletingIds,
  sessionModOrigins,
  shared,
} from './sharedState'
import type { BackgroundWrites } from './backgroundWrites'
import { settleBoardSnapshotForDuplicate } from './boardNormalization'
import type { BoardSaving } from './boardSaving'
import type { ProfileRoomChecks } from './profileRoom'
import {
  isBoardDeletingForCatalogOp,
  enqueueStoreCatalogOp,
  markPackagedBoardDeleting,
  unmarkPackagedBoardDeleting,
  notifyPackagedDeletingWaiters,
} from './catalogQueue'
import type { FollowUpDestinations } from './followUps'
import { deriveIdeaVisualPreview, buildIdeaVisualPreviewsFromBoards } from './ideaPreviews'
import { forgetAiSettingsOfLeftBoards } from './leftBoardAiSettings'
import type { ProfileAuthority } from './profileAuthority'
import { flushDeferredPackagedProfileState, schedulePackagedProfileState } from './profileCapture'
import { packagedProfilePersistence, installPackagedIntentActorId } from './profileSession'
import {
  flushLiveText,
  withPendingBoardReplacement,
  trackActiveProfileTransition,
  releaseTransferFreezeToken,
} from './profileTransitions'

const IDEA_DELETE_UNDO_MS = 4_200
let ideaDeleteUndoTimer: ReturnType<typeof setTimeout> | null = null

export type BoardCatalogActions = {
  hydrate: () => Promise<void>
  loadIdea: (id: string) => Promise<void>
  createIdea: (name?: string) => Promise<string | null>
  renameIdea: (id: string, name: string) => Promise<void>
  renameCurrentIdea: (name: string) => Promise<void>
  duplicateIdea: (id: string, name?: string) => Promise<void>
  duplicateCurrentIdea: (name?: string) => Promise<void>
  deleteIdea: (id: string) => Promise<void>
  stageIdeaDelete: (id: string) => Promise<void>
  undoStagedIdeaDelete: () => void
  commitStagedIdeaDelete: () => Promise<void>
}

export function createBoardCatalogActions(
  set: SetGraph,
  get: GetGraph,
  {
    boardWithResolvedAiSettings,
    profileMutationAdmitted,
    captureBrowserDevelopmentSave,
    stopCurrentBoardFollowUps,
    replaceBoardWithSettings,
    applyProfileHydration,
    markProfileFailure,
    ensurePackagedCatalogReconciled,
    withIdeaLock,
    runBackgroundBoardWriteUnlocked,
    takeBufferedVersionChunks,
    requeueBufferedVersionChunks,
    applyVersionChunkBatchToLive,
    applyVersionChunkBatchToSaved,
    flushBufferedBackgroundChunksForIdea,
    boardRoomUsed,
    profileIsFull,
    admitNewContent,
  }: BoardSaving & ProfileRoomChecks & FollowUpDestinations & ProfileAuthority & BackgroundWrites & Pick<GraphCore, 'boardWithResolvedAiSettings' | 'replaceBoardWithSettings'>,
): BoardCatalogActions {
  return {
    hydrate: async () => {
      if (get().hydrated) return
      if (shared.hydrationPromise) return shared.hydrationPromise
      set({ profileStartupState: 'loading', profileStartupError: null })
      const profilePersistence = packagedProfilePersistence()
      if (profilePersistence) {
        shared.hydrationPromise = profilePersistence.hydrate()
          .then(() => undefined)
          .catch(async (error: unknown) => {
            if (
              error instanceof ProfileRendererPersistenceError
              && error.failure?.code === 'corrupt-or-recovery-required'
            ) {
              try {
                const inspection = await profilePersistence.inspectRecovery()
                set({
                  hydrated: false,
                  saveState: 'failed',
                  profileStartupState: 'recovery-required',
                  profileStartupError: null,
                  profileStartupErrorKind: null,
                  recoveryCandidates: [...inspection.candidates],
                  restoringRecoveryCandidateId: null,
                  startingFreshProfile: false,
                })
                return
              } catch (inspectionError) {
                markProfileFailure(inspectionError)
                return
              }
            }
            markProfileFailure(error)
          })
          .finally(() => {
            shared.hydrationPromise = null
          })
        return shared.hydrationPromise
      }
      shared.debouncedSave = makeDebouncedSaver<BrowserDevelopmentSaveRequest>(
        3_000,
        (s) => set({ saveState: s }),
        async ({ ideaId, board }) => {
          const idea = await saveIdeaBoard(ideaId, board)
          set((s) => ({
            ideas: s.ideas.map((item) => (item.id === idea.id ? idea : item)),
            storageStatus: currentStorageStatus(),
          }))
        },
      )
      shared.hydrationPromise = loadInitialIdea()
        .then(({ idea, board, ideas }) => {
          set({
            ...replaceBoardWithSettings(idea.id, board),
            ideas,
            ideaVisualPreviews: {
              [idea.id]: deriveIdeaVisualPreview(board),
            },
            currentIdeaId: idea.id,
            storageStatus: currentStorageStatus(),
            hydrated: true,
            saveState: 'saved',
            profileStartupState: 'ready',
            profileStartupError: null,
          })
          void listAllSavedBoardsReadOnly()
            .then((allBoards) => {
              const current = get()
              const previews = buildIdeaVisualPreviewsFromBoards(
                allBoards,
                current.ideas,
                current.currentIdeaId ?? undefined,
                { cards: current.cards, connections: current.connections },
              )
              set({ ideaVisualPreviews: previews })
            })
            .catch(() => undefined)
        })
        .catch((error: unknown) => {
          markProfileFailure(error)
        })
        .finally(() => {
          shared.hydrationPromise = null
        })
      return shared.hydrationPromise
    },

    loadIdea: async (id) => {
      if (id === get().currentIdeaId && !shared.packagedCatalogReconcileRequired && shared.storeCatalogOpDepth === 0) return
      stopCurrentBoardFollowUps()
      const requestSeq = ++shared.loadIdeaRequestSeq
      const profilePersistence = packagedProfilePersistence()
      if (profilePersistence) {
        const opSeq = ++shared.catalogAdmissionSeq
        if (isBoardDeletingForCatalogOp(id, opSeq)) return
        await enqueueStoreCatalogOp(async () => {
          await withPendingBoardReplacement(async (handoffToTransition) => {
            let freezeToken: symbol | undefined
            try {
              if (requestSeq !== shared.loadIdeaRequestSeq) return
              if (!(await ensurePackagedCatalogReconciled(profilePersistence))) return
              if (requestSeq !== shared.loadIdeaRequestSeq) return
              if (isBoardDeletingForCatalogOp(id, opSeq)) return
              if (!get().ideas.some((idea) => idea.id === id)) return
              if (id === get().currentIdeaId && !shared.packagedCatalogReconcileRequired) return
              if (pendingBackgroundVersionChunks.has(id)) {
                await flushBufferedBackgroundChunksForIdea(id)
              }
              await withIdeaLock(id, async () => {
                if (requestSeq !== shared.loadIdeaRequestSeq) return
                if (isBoardDeletingForCatalogOp(id, opSeq)) return
                if (!get().ideas.some((idea) => idea.id === id)) return
                if (id === get().currentIdeaId && !shared.packagedCatalogReconcileRequired) return
                if (pendingBackgroundVersionChunks.has(id)) {
                  const batch = takeBufferedVersionChunks(id)
                  if (batch) {
                    await runBackgroundBoardWriteUnlocked(
                      id,
                      () => {
                        if (applyVersionChunkBatchToLive(batch) === 'blocked') {
                          requeueBufferedVersionChunks(id, batch)
                        }
                      },
                      (board) => applyVersionChunkBatchToSaved(board, batch),
                      false,
                      false,
                    )
                  }
                }
                flushDeferredPackagedProfileState(profilePersistence)
                const prevIdeaId = get().currentIdeaId
                if (prevIdeaId) {
                  const prevPreview = deriveIdeaVisualPreview({
                    cards: get().cards,
                    connections: get().connections,
                  })
                  set((state) => ({
                    ideaVisualPreviews: {
                      ...state.ideaVisualPreviews,
                      [prevIdeaId]: prevPreview,
                    },
                  }))
                }
                const peeked = typeof profilePersistence.peekIdea === 'function'
                  ? profilePersistence.peekIdea(id)
                  : null
                if (peeked) {
                  applyProfileHydration(peeked)
                  set({ saveState: 'saving' })
                } else {
                  freezeToken = Symbol('packaged-load-idea-freeze')
                  packagedTransferFreezeTokens.add(freezeToken)
                  set({ saveState: 'saving' })
                }
                await trackActiveProfileTransition(async () => {
                  const loaded = await profilePersistence.loadIdea(id)
                  if (!loaded) {
                    set({ saveState: 'failed' })
                    return
                  }
                  if (peeked && loaded.idea.id === get().currentIdeaId) {
                    set({
                      ideas: [...loaded.ideas],
                      currentIdeaId: loaded.idea.id,
                      saveState: 'saved',
                    })
                  } else {
                    applyProfileHydration(loaded)
                  }
                }, {
                  replacesActiveBoard: !peeked,
                  onTransitionStarted: handoffToTransition,
                })
              })
            } catch (error) {
              if (!(error instanceof ProfileRendererPersistenceError && error.beforeCatalogSubmission)) {
                shared.packagedCatalogReconcileRequired = true
              }
              markProfileFailure(error)
            } finally {
              if (freezeToken) releaseTransferFreezeToken(freezeToken)
            }
          })
        })
        return
      }
      await withPendingBoardReplacement(async () => {
        if (pendingBackgroundVersionChunks.has(id)) {
          await flushBufferedBackgroundChunksForIdea(id)
        }
        await withIdeaLock(id, async () => {
          if (requestSeq !== shared.loadIdeaRequestSeq) return
          if (id === get().currentIdeaId) return
          if (pendingBackgroundVersionChunks.has(id)) {
            const batch = takeBufferedVersionChunks(id)
            if (batch) {
              await runBackgroundBoardWriteUnlocked(
                id,
                () => {
                  if (applyVersionChunkBatchToLive(batch) === 'blocked') {
                    requeueBufferedVersionChunks(id, batch)
                  }
                },
                (board) => applyVersionChunkBatchToSaved(board, batch),
                false,
                false,
              )
            }
          }
          set({ saveState: 'saving' })
          await shared.debouncedSave?.flush()
          const prevIdeaId = get().currentIdeaId
          const prevPreview = prevIdeaId
            ? deriveIdeaVisualPreview({
                cards: get().cards,
                connections: get().connections,
              })
            : null
          const loaded = await loadSavedIdea(id)
          if (requestSeq !== shared.loadIdeaRequestSeq) return
          if (!loaded) {
            set({ saveState: 'failed' })
            return
          }
          const ideas = await listIdeas()
          await shared.debouncedSave?.flush()
          if (requestSeq !== shared.loadIdeaRequestSeq) return
          set((state) => ({
            ...replaceBoardWithSettings(loaded.idea.id, loaded.board),
            currentIdeaId: loaded.idea.id,
            ideas,
            ideaVisualPreviews: {
              ...state.ideaVisualPreviews,
              ...(prevIdeaId && prevPreview ? { [prevIdeaId]: prevPreview } : {}),
              [loaded.idea.id]: deriveIdeaVisualPreview(loaded.board),
            },
            storageStatus: currentStorageStatus(),
            saveState: 'saved',
            ideaManagerOpen: false,
          }))
        })
      })
    },

    createIdea: async (name = 'Untitled idea') => {
      stopCurrentBoardFollowUps()
      const profilePersistence = packagedProfilePersistence()
      if (profilePersistence) {
        return enqueueStoreCatalogOp(async () => (
          withPendingBoardReplacement(async (handoffToTransition) => {
            const freezeToken = Symbol('packaged-create-idea-freeze')
            packagedTransferFreezeTokens.add(freezeToken)
            try {
              set({ saveState: 'saving' })
              return await trackActiveProfileTransition(async () => {
                try {
                  if (!(await ensurePackagedCatalogReconciled(profilePersistence))) return null
                  flushDeferredPackagedProfileState(profilePersistence)
                  const created = await profilePersistence.createOrdinaryIdea(name)
                  applyProfileHydration(created)
                  return created.idea.id
                } catch (error) {
                  if (!(error instanceof ProfileRendererPersistenceError && error.beforeCatalogSubmission)) {
                    shared.packagedCatalogReconcileRequired = true
                  }
                  markProfileFailure(error)
                  return null
                }
              }, { replacesActiveBoard: true, onTransitionStarted: handoffToTransition })
            } finally {
              releaseTransferFreezeToken(freezeToken)
            }
          })
        ))
      }
      return withPendingBoardReplacement(async () => {
        set({ saveState: 'saving' })
        try {
          await shared.debouncedSave?.flush()
          const created = await createSavedIdea(name, boardWithResolvedAiSettings(emptyBoard(), get().settings))
          const ideas = await listIdeas()
          await shared.debouncedSave?.flush()
          set((state) => ({
            ...replaceBoardWithSettings(created.idea.id, created.board),
            currentIdeaId: created.idea.id,
            ideas,
            ideaVisualPreviews: {
              ...state.ideaVisualPreviews,
              [created.idea.id]: deriveIdeaVisualPreview(created.board),
            },
            storageStatus: currentStorageStatus(),
            saveState: 'saved',
            ideaManagerOpen: false,
          }))
          return created.idea.id
        } catch {
          set({ saveState: 'failed' })
          return null
        }
      })
    },

    renameIdea: async (id, name) => {
      const profilePersistence = packagedProfilePersistence()
      if (profilePersistence) {
        const opSeq = ++shared.catalogAdmissionSeq
        if (isBoardDeletingForCatalogOp(id, opSeq)) return
        await enqueueStoreCatalogOp(async () => {
          if (isBoardDeletingForCatalogOp(id, opSeq)) return
          await trackActiveProfileTransition(async () => {
            try {
              if (!(await ensurePackagedCatalogReconciled(profilePersistence))) return
              if (isBoardDeletingForCatalogOp(id, opSeq)) return
              if (!get().ideas.some((idea) => idea.id === id)) return
              set({ saveState: 'saving' })
              flushDeferredPackagedProfileState(profilePersistence)
              const hydration = typeof profilePersistence.renameIdea === 'function'
                ? await profilePersistence.renameIdea(id, name)
                : id === get().currentIdeaId
                  ? await profilePersistence.renameCurrentIdea(name, id)
                  : null
              if (!hydration) {
                set({ saveState: 'failed' })
                return
              }
              if (hydration.idea.id !== get().currentIdeaId) {
                applyProfileHydration(hydration)
              } else {
                set((state) => {
                  const existingById = new Map(state.ideas.map((idea) => [idea.id, idea]))
                  const ideas = hydration.ideas.map((idea) => {
                    const existing = existingById.get(idea.id)
                    if (!existing) return idea
                    const existingUpdatedMs = Date.parse(existing.updatedAt)
                    const hydratedUpdatedMs = Date.parse(idea.updatedAt)
                    const updatedAt = Number.isFinite(existingUpdatedMs) && Number.isFinite(hydratedUpdatedMs)
                      ? (existingUpdatedMs >= hydratedUpdatedMs ? existing.updatedAt : idea.updatedAt)
                      : idea.updatedAt
                    const existingOpenedMs = Date.parse(existing.lastOpenedAt)
                    const hydratedOpenedMs = Date.parse(idea.lastOpenedAt)
                    const lastOpenedAt = Number.isFinite(existingOpenedMs) && Number.isFinite(hydratedOpenedMs)
                      ? (existingOpenedMs >= hydratedOpenedMs ? existing.lastOpenedAt : idea.lastOpenedAt)
                      : idea.lastOpenedAt
                    return { ...idea, updatedAt, lastOpenedAt }
                  })
                  return {
                    ideas,
                    currentIdeaId: hydration.idea.id,
                    saveState: shared.deferredPackagedProfileCapturePending ? state.saveState : 'saved',
                  }
                })
              }
            } catch (error) {
              if (!(error instanceof ProfileRendererPersistenceError && error.beforeCatalogSubmission)) {
                shared.packagedCatalogReconcileRequired = true
              }
              markProfileFailure(error)
            }
          })
        })
        return
      }
      set({ saveState: 'saving' })
      await shared.debouncedSave?.flush()
      const idea = await renameSavedIdea(id, name)
      if (!idea) {
        set({ saveState: 'failed' })
        return
      }
      const ideas = await listIdeas()
      await shared.debouncedSave?.flush()
      set({ ideas, saveState: 'saved', storageStatus: currentStorageStatus() })
    },

    renameCurrentIdea: async (name) => {
      if (!profileMutationAdmitted()) return
      const ideaId = get().currentIdeaId
      if (!ideaId) return
      await get().renameIdea(ideaId, name)
    },

    duplicateIdea: async (id, name) => {
      const profilePersistence = packagedProfilePersistence()
      if (profilePersistence) {
        const opSeq = ++shared.catalogAdmissionSeq
        if (isBoardDeletingForCatalogOp(id, opSeq)) return
        if (!admitNewContent(boardRoomUsed(id))) return
        if (id === get().currentIdeaId) {
          shared.stopLiveFollowUpStreams(get().outputs.flatMap((output) => output.versions.map((v) => v.id)))
        }
        await enqueueStoreCatalogOp(async () => {
          await withPendingBoardReplacement(async (handoffToTransition) => {
            const freezeToken = Symbol('packaged-duplicate-freeze')
            packagedTransferFreezeTokens.add(freezeToken)
            try {
              if (isBoardDeletingForCatalogOp(id, opSeq)) return
              if (!(await ensurePackagedCatalogReconciled(profilePersistence))) return
              if (isBoardDeletingForCatalogOp(id, opSeq)) return
              if (!get().ideas.some((idea) => idea.id === id)) return
              if (!admitNewContent(boardRoomUsed(id))) return
              await withIdeaLock(id, async () => {
                const isCurrent = id === get().currentIdeaId
                await trackActiveProfileTransition(async () => {
                  try {
                    if (isCurrent) {
                      shared.stopLiveFollowUpStreams(get().outputs.flatMap((output) => output.versions.map((v) => v.id)))
                      const settledSource = settleBoardSnapshotForDuplicate(get().snapshot())
                      if (settledSource.outputs !== get().outputs) {
                        set({ outputs: settledSource.outputs })
                      }
                      set({ saveState: 'saving' })
                      schedulePackagedProfileState(profilePersistence)
                      if (typeof profilePersistence.duplicateIdea === 'function') {
                        await profilePersistence.duplicateIdea(id, name)
                      } else {
                        await profilePersistence.duplicateCurrentIdea(name)
                      }
                      return
                    }
                    set({ saveState: 'saving' })
                    flushDeferredPackagedProfileState(profilePersistence)
                    if (typeof profilePersistence.duplicateIdea === 'function') {
                      await profilePersistence.duplicateIdea(id, name)
                    } else {
                      throw new Error('Duplicating an inactive board requires the latest Profile bridge')
                    }
                  } catch (error) {
                    markProfileFailure(error)
                  }
                }, { replacesActiveBoard: true, onTransitionStarted: handoffToTransition })
              })
            } finally {
              releaseTransferFreezeToken(freezeToken)
            }
          })
        })
        return
      }
      const isCurrent = id === get().currentIdeaId
      if (isCurrent) {
        shared.stopLiveFollowUpStreams(get().outputs.flatMap((output) => output.versions.map((v) => v.id)))
      }
      await withPendingBoardReplacement(async () => {
        await withIdeaLock(id, async () => {
          set({ saveState: 'saving' })
          await shared.debouncedSave?.flush()
          const source = get().ideas.find((idea) => idea.id === id)
          const sourceBoard = id === get().currentIdeaId
            ? get().snapshot()
            : await readIdeaBoardReadOnly(id)
          if (!sourceBoard) {
            set({ saveState: 'failed' })
            return
          }
          const created = await createSavedIdea(
            name || `${source?.name ?? 'Untitled idea'} copy`,
            sanitizeDuplicateExecutionState(settleBoardSnapshotForDuplicate(sourceBoard)),
          )
          const ideas = await listIdeas()
          await shared.debouncedSave?.flush()
          set((state) => ({
            ...replaceBoardWithSettings(created.idea.id, created.board),
            currentIdeaId: created.idea.id,
            ideas,
            ideaVisualPreviews: {
              ...state.ideaVisualPreviews,
              [created.idea.id]: deriveIdeaVisualPreview(created.board),
            },
            storageStatus: currentStorageStatus(),
            saveState: 'saved',
            ideaManagerOpen: false,
          }))
        })
      })
    },

    duplicateCurrentIdea: async (name) => {
      const ideaId = get().currentIdeaId
      if (!ideaId) return
      await get().duplicateIdea(ideaId, name)
    },

    deleteIdea: async (id) => {
      const profilePersistence = packagedProfilePersistence()
      if (profilePersistence) {
        if (packagedInFlightDeleteIds.has(id)) return
        const opSeq = ++shared.catalogAdmissionSeq
        const wasAlreadyDeleting = packagedDeletingIds.has(id)
        const wasActiveAtCall = id === get().currentIdeaId
        const replacedCountAtCall = shared.allBoardsReplacedCount
        const boardsWereReplaced = () => replacedCountAtCall !== shared.allBoardsReplacedCount
        if (wasActiveAtCall) stopCurrentBoardFollowUps()
        flushLiveText()
        markPackagedBoardDeleting(id, opSeq)
        packagedInFlightDeleteIds.add(id)
        const executePackagedDelete = async (handoffToTransition?: () => void) => {
          if (boardsWereReplaced()) return
          await withIdeaLock(id, async () => {
            set({ saveState: 'saving' })
            let deleteSubmitted = false
            const deletingActive = id === get().currentIdeaId
            await trackActiveProfileTransition(async () => {
              try {
                if (shared.packagedCatalogReconcileRequired) {
                  if (!(await ensurePackagedCatalogReconciled(profilePersistence))) {
                    if (!wasAlreadyDeleting) unmarkPackagedBoardDeleting(id)
                    return
                  }
                  if (!get().ideas.some((idea) => idea.id === id)) {
                    unmarkPackagedBoardDeleting(id)
                    return
                  }
                }
                const activeNow = id === get().currentIdeaId
                flushDeferredPackagedProfileState(profilePersistence)
                deleteSubmitted = true
                const hydration = await profilePersistence.deleteIdea(id, { inOneSave: profileIsFull() })
                if (typeof window !== 'undefined' && !hydration.ideas.some(idea => idea.id === id)) {
                  void window.eidoWorkspaces?.forgetBoardFolders?.(id).catch(() => undefined)
                }
                const survivingActiveId = get().currentIdeaId
                if (
                  !activeNow
                  && id !== survivingActiveId
                  && survivingActiveId !== null
                  && hydration.idea.id === survivingActiveId
                  && hydration.ideas.some((idea) => idea.id === survivingActiveId)
                ) {
                  installPackagedIntentActorId(hydration.intentActorId)
                  for (const [cardId, origin] of Object.entries(hydration.modOrigins)) {
                    if (!sessionModOrigins.has(cardId)) sessionModOrigins.set(cardId, origin)
                  }
                  set((state) => {
                    const existingById = new Map(state.ideas.map((idea) => [idea.id, idea]))
                    const nextIdeas = hydration.ideas.map((idea) => {
                      const existing = existingById.get(idea.id)
                      if (!existing) return idea
                      const existingUpdatedMs = Date.parse(existing.updatedAt)
                      const hydratedUpdatedMs = Date.parse(idea.updatedAt)
                      const updatedAt = Number.isFinite(existingUpdatedMs) && Number.isFinite(hydratedUpdatedMs)
                        ? (existingUpdatedMs >= hydratedUpdatedMs ? existing.updatedAt : idea.updatedAt)
                        : idea.updatedAt
                      const existingOpenedMs = Date.parse(existing.lastOpenedAt)
                      const hydratedOpenedMs = Date.parse(idea.lastOpenedAt)
                      const lastOpenedAt = Number.isFinite(existingOpenedMs) && Number.isFinite(hydratedOpenedMs)
                        ? (existingOpenedMs >= hydratedOpenedMs ? existing.lastOpenedAt : idea.lastOpenedAt)
                        : idea.lastOpenedAt
                      return { ...idea, updatedAt, lastOpenedAt }
                    })
                    const nextPreviews = { ...state.ideaVisualPreviews }
                    delete nextPreviews[id]
                    return {
                      ideas: nextIdeas,
                      ideaVisualPreviews: nextPreviews,
                      saveState: shared.deferredPackagedProfileCapturePending ? state.saveState : 'saved',
                    }
                  })
                } else {
                  applyProfileHydration(hydration)
                }
                if (!hydration.ideas.some((idea) => idea.id === id)) forgetAiSettingsOfLeftBoards(id)
                unmarkPackagedBoardDeleting(id)
              } catch (error) {
                if (!deleteSubmitted
                  || (error instanceof ProfileRendererPersistenceError && error.beforeCatalogSubmission)) {
                  if (!wasAlreadyDeleting) unmarkPackagedBoardDeleting(id)
                } else {
                  shared.packagedCatalogReconcileRequired = true
                }
                markProfileFailure(error)
              }
            }, { replacesActiveBoard: deletingActive, onTransitionStarted: handoffToTransition })
          })
        }
        try {
          await enqueueStoreCatalogOp(async () => {
            if (wasActiveAtCall || id === get().currentIdeaId) {
              await withPendingBoardReplacement(executePackagedDelete)
            } else {
              await executePackagedDelete()
            }
          })
        } finally {
          if (!boardsWereReplaced()) {
            packagedInFlightDeleteIds.delete(id)
            notifyPackagedDeletingWaiters(id)
          }
        }
        return
      }
      const runBrowserDelete = async () => {
        const wasCurrentAtCall = id === get().currentIdeaId
        if (wasCurrentAtCall) shared.browserDeletingIdeaId = id
        try {
          await withIdeaLock(id, async () => {
            const wasCurrent = wasCurrentAtCall || id === get().currentIdeaId
            if (wasCurrent) shared.browserDeletingIdeaId = id
            set({ saveState: 'saving' })
            try {
              await shared.debouncedSave?.flush()
              const nextId = await deleteSavedIdea(id)
              if (wasCurrent && nextId) {
                const loaded = await withIdeaLock(nextId, async () => {
                  const nextLoaded = await loadSavedIdea(nextId)
                  if (!nextLoaded) return null
                  const ideas = await listIdeas()
                  await shared.debouncedSave?.flush()
                  set((state) => {
                    const nextPreviews = { ...state.ideaVisualPreviews }
                    delete nextPreviews[id]
                    nextPreviews[nextLoaded.idea.id] = deriveIdeaVisualPreview(nextLoaded.board)
                    return {
                      ...replaceBoardWithSettings(nextLoaded.idea.id, nextLoaded.board),
                      currentIdeaId: nextLoaded.idea.id,
                      ideas,
                      ideaVisualPreviews: nextPreviews,
                      storageStatus: currentStorageStatus(),
                      saveState: 'saved',
                    }
                  })
                  return nextLoaded
                })
                if (loaded) return
              }
              const ideas = await listIdeas()
              await shared.debouncedSave?.flush()
              set((state) => {
                const nextPreviews = { ...state.ideaVisualPreviews }
                delete nextPreviews[id]
                return {
                  ideas,
                  ideaVisualPreviews: nextPreviews,
                  saveState: 'saved',
                  storageStatus: currentStorageStatus(),
                }
              })
            } catch (error) {
              if (wasCurrent) {
                shared.browserDeletingIdeaId = null
                const retrySource = captureBrowserDevelopmentSave()
                if (retrySource) shared.debouncedSave?.(retrySource)
              }
              set({ saveState: 'failed' })
              throw error
            }
          })
        } finally {
          if (shared.browserDeletingIdeaId === id) shared.browserDeletingIdeaId = null
        }
      }
      if (id === get().currentIdeaId) {
        stopCurrentBoardFollowUps()
        await withPendingBoardReplacement(runBrowserDelete)
        return
      }
      await runBrowserDelete()
    },

    stageIdeaDelete: (id) => {
      const replacedCountAtCall = shared.allBoardsReplacedCount
      const stage = async () => {
        await get().commitStagedIdeaDelete()
        if (replacedCountAtCall !== shared.allBoardsReplacedCount) return
        const idea = get().ideas.find((candidate) => candidate.id === id)
        if (!idea) return
        if (id === get().currentIdeaId) {
          await get().deleteIdea(id)
          return
        }
        set({ pendingIdeaDelete: { id: idea.id, name: idea.name } })
        ideaDeleteUndoTimer = setTimeout(() => {
          ideaDeleteUndoTimer = null
          void get().commitStagedIdeaDelete()
        }, IDEA_DELETE_UNDO_MS)
      }
      const staged = shared.lastStagedDelete.then(stage)
      shared.lastStagedDelete = staged.catch(() => undefined)
      return staged
    },

    undoStagedIdeaDelete: () => {
      if (ideaDeleteUndoTimer !== null) {
        clearTimeout(ideaDeleteUndoTimer)
        ideaDeleteUndoTimer = null
      }
      set({ pendingIdeaDelete: null })
    },

    commitStagedIdeaDelete: async () => {
      if (ideaDeleteUndoTimer !== null) {
        clearTimeout(ideaDeleteUndoTimer)
        ideaDeleteUndoTimer = null
      }
      const pending = get().pendingIdeaDelete
      if (!pending) return
      set({ pendingIdeaDelete: null })
      await get().deleteIdea(pending.id)
    },
  }
}
