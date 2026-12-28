import { currentStorageStatus, saveIdeaBoard, updateExistingIdeaBoard } from '../save'
import type { Output, OutputVersion, RunRecord, SavedBoard } from '../types'
import { readDraftArray, type BoardCommitState } from '../commitFunnel'
import type { SetGraph, GetGraph } from './types'
import {
  boardOperationLocks,
  pendingPackagedRestoreResetTokens,
  pendingBackgroundVersionChunks,
  activeProfileTransitions,
  backgroundChunkFlushTimers,
  shared,
} from './sharedState'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import type { ProfileAuthority } from './profileAuthority'
import { schedulePackagedProfileState } from './profileCapture'
import { packagedProfilePersistence } from './profileSession'
import { isRunWritable } from './restoredRuns'
import {
  waitForActiveProfileTransitionsOnly,
  BOARD_REPLACEMENT_DEFERRED_ERROR,
} from './profileTransitions'

const BACKGROUND_CHUNK_COALESCE_MS = 200

export function createBackgroundWrites(
  set: SetGraph,
  get: GetGraph,
  {
    profileMutationAdmitted,
    captureBrowserDevelopmentSave,
    shouldDeferForBoardAuthority,
    writeBoardState,
  }: BoardSaving & ProfileAuthority & BoardCommits,
) {
  const locateVersion = (versionId: string, outputs = get().outputs) => {
    for (const output of outputs) {
      const version = output.versions.find((candidate) => candidate.id === versionId)
      if (version) return { output, version }
    }
    return undefined
  }

  const withIdeaLock = <T>(ideaId: string, work: () => Promise<T>): Promise<T> => {
    const previous = boardOperationLocks.get(ideaId)
    const result = previous
      ? previous.catch(() => {}).then(work)
      : (() => {
          try {
            return work()
          } catch (error) {
            return Promise.reject(error)
          }
        })()
    const tail = result
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        if (boardOperationLocks.get(ideaId) === tail) {
          boardOperationLocks.delete(ideaId)
        }
      })
    boardOperationLocks.set(ideaId, tail)
    return result
  }

  const flushPendingBackgroundBoardWrites = async (ideaId?: string | null): Promise<void> => {
    const MAX_BACKGROUND_DRAIN_ATTEMPTS = 32
    if (ideaId !== undefined && ideaId !== null) {
      for (let attempt = 0; attempt < MAX_BACKGROUND_DRAIN_ATTEMPTS; attempt += 1) {
        if (!pendingBackgroundVersionChunks.has(ideaId) && !boardOperationLocks.has(ideaId)) {
          return
        }
        let madeProgress = false
        if (pendingBackgroundVersionChunks.has(ideaId)) {
          const flushed = await flushBufferedBackgroundChunksForIdea(ideaId)
          if (flushed) {
            madeProgress = true
          } else {
            if (activeProfileTransitions.size > 0) {
              await waitForActiveProfileTransitionsOnly()
              continue
            }
            return
          }
        }
        if (boardOperationLocks.has(ideaId)) {
          await boardOperationLocks.get(ideaId)
          madeProgress = true
        }
        if (!madeProgress) return
      }
      return
    }
    for (let attempt = 0; attempt < MAX_BACKGROUND_DRAIN_ATTEMPTS; attempt += 1) {
      if (pendingBackgroundVersionChunks.size === 0 && boardOperationLocks.size === 0) {
        return
      }
      let appliedAnyChunk = false
      const chunkFlushTails = new Map<string, Promise<void>>()
      for (const pendingId of [...pendingBackgroundVersionChunks.keys()]) {
        const pendingFlush = flushBufferedBackgroundChunksForIdea(pendingId)
        const flushTail = boardOperationLocks.get(pendingId)
        if (flushTail) chunkFlushTails.set(pendingId, flushTail)
        const flushed = await pendingFlush
        if (flushed) appliedAnyChunk = true
      }
      let awaitedNonChunkLocks = false
      if (boardOperationLocks.size > 0) {
        for (const [lockedId, lock] of boardOperationLocks.entries()) {
          if (chunkFlushTails.get(lockedId) !== lock) {
            awaitedNonChunkLocks = true
            break
          }
        }
        await Promise.all([...boardOperationLocks.values()])
      }
      if (!appliedAnyChunk && !awaitedNonChunkLocks) {
        if (activeProfileTransitions.size > 0) {
          await waitForActiveProfileTransitionsOnly()
          continue
        }
        return
      }
    }
  }

  const monotonicIsoTimestamp = (existingIso?: string, nowMs = Date.now()): string => {
    const existingMs = existingIso ? Date.parse(existingIso) : Number.NaN
    const nextMs = Number.isFinite(existingMs) ? Math.max(existingMs, nowMs) : nowMs
    return new Date(nextMs).toISOString()
  }

  const reconcileIdeaUpdatedAt = (ideaId: string, updatedAt: string): void => {
    const nextMs = Date.parse(updatedAt)
    if (!Number.isFinite(nextMs)) return
    set((s) => {
      let changed = false
      const ideas = s.ideas.map((idea) => {
        if (idea.id !== ideaId) return idea
        const currentMs = Date.parse(idea.updatedAt)
        if (Number.isFinite(currentMs) && currentMs >= nextMs) return idea
        changed = true
        return { ...idea, updatedAt }
      })
      return changed ? { ideas } : s
    })
  }

  const isVersionWritableByActiveRun = (
    runs: readonly RunRecord[],
    versionId: string,
  ): boolean => {
    const run = runs.find((candidate) => candidate.producedVersionId === versionId)
    return !run || isRunWritable(run)
  }

  const runBackgroundBoardWriteUnlocked = async (
    targetIdeaId: string,
    mutateLive: (holdingIdeaLock?: boolean) => void | Promise<void>,
    mutateSaved: (board: SavedBoard) => SavedBoard | null,
    propagateError = false,
    requirePersisted = false,
    isAlreadySatisfied?: () => boolean,
    onStaged?: () => void,
    deferOnReplacement = false,
    allowAuthorityReconcile = () => false,
  ): Promise<void> => {
    const deliverLiveAfterHandoff = async (): Promise<void> => {
      if ((propagateError || requirePersisted) && !profileMutationAdmitted()) {
        if (
          deferOnReplacement
          && shouldDeferForBoardAuthority(targetIdeaId, allowAuthorityReconcile())
        ) {
          throw BOARD_REPLACEMENT_DEFERRED_ERROR
        }
        throw new Error(
          `Board ${targetIdeaId} mutation admission is closed during active Board transition`,
        )
      }
      const pending = mutateLive(true)
      if (pending) {
        await pending
      } else if (propagateError || requirePersisted) {
        await persistLiveBoardDurably()
      }
    }
    const mustWait = propagateError || requirePersisted || pendingPackagedRestoreResetTokens.size > 0
    if (mustWait && activeProfileTransitions.size > 0) {
      await waitForActiveProfileTransitionsOnly()
    }
    if (
      deferOnReplacement
      && shouldDeferForBoardAuthority(targetIdeaId, allowAuthorityReconcile())
    ) {
      throw BOARD_REPLACEMENT_DEFERRED_ERROR
    }
    if (get().currentIdeaId === targetIdeaId) {
      await deliverLiveAfterHandoff()
      return
    }
    if (!get().ideas.some((idea) => idea.id === targetIdeaId)) {
      if (requirePersisted) {
        throw new Error(`Board ${targetIdeaId} is no longer available for durable acknowledgement`)
      }
      return
    }
    const profilePersistence = packagedProfilePersistence()
    if (profilePersistence?.updateIdeaBoard) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = await profilePersistence.updateIdeaBoard(
          targetIdeaId,
          (board) => mutateSaved(board),
          (idea) => {
            onStaged?.()
            reconcileIdeaUpdatedAt(idea.id, idea.updatedAt)
          },
        )
        if (result === 'active') {
          await waitForActiveProfileTransitionsOnly()
          if (get().currentIdeaId === targetIdeaId) {
            await deliverLiveAfterHandoff()
            return
          }
          if (attempt === 0 && get().ideas.some((idea) => idea.id === targetIdeaId)) {
            continue
          }
          if (propagateError || requirePersisted) {
            throw new Error(
              `Board ${targetIdeaId} could not accept background update during active Board transition`,
            )
          }
          return
        }
        if (!result) {
          if (requirePersisted && !isAlreadySatisfied?.()) {
            throw new Error(`Board ${targetIdeaId} could not be persisted durably`)
          }
          return
        }
        reconcileIdeaUpdatedAt(result.id, result.updatedAt)
        return
      }
      return
    }
    await shared.debouncedSave?.flush()
    if (!get().ideas.some((idea) => idea.id === targetIdeaId)) {
      if (requirePersisted) {
        throw new Error(`Board ${targetIdeaId} is no longer available for durable acknowledgement`)
      }
      return
    }
    const updatedIdea = await updateExistingIdeaBoard(
      targetIdeaId,
      (board) => mutateSaved(board),
    )
    if (!updatedIdea) {
      if (requirePersisted && !isAlreadySatisfied?.()) {
        throw new Error(`Board ${targetIdeaId} could not be persisted durably`)
      }
      return
    }
    reconcileIdeaUpdatedAt(updatedIdea.id, updatedIdea.updatedAt)
  }

  const enqueueBackgroundBoardWrite = (
    targetIdeaId: string,
    mutateLive: (holdingIdeaLock?: boolean) => void | Promise<void>,
    mutateSaved: (board: SavedBoard) => SavedBoard | null,
    propagateError = false,
    requirePersisted = false,
    isAlreadySatisfied?: () => boolean,
    deferOnReplacement = false,
    allowAuthorityReconcile?: () => boolean,
  ): Promise<void> => {
    const task = withIdeaLock(targetIdeaId, () => runBackgroundBoardWriteUnlocked(
      targetIdeaId,
      mutateLive,
      mutateSaved,
      propagateError,
      requirePersisted,
      isAlreadySatisfied,
      undefined,
      deferOnReplacement,
      allowAuthorityReconcile,
    ))
    if (!propagateError) {
      void task.catch(() => {})
      return Promise.resolve()
    }
    return task
  }

  const persistLiveBoardDurably = async (
    options: { alreadyScheduled?: boolean } = {},
  ): Promise<void> => {
    const profilePersistence = packagedProfilePersistence()
    if (profilePersistence) {
      while (shared.activeCandidateCommitCount > 0) await shared.candidateCommitQueue
      if (!get().hydrated || !get().currentIdeaId) {
        throw new Error('Profile persistence is not ready for durable acknowledgement')
      }
      try {
        if (!options.alreadyScheduled) {
          schedulePackagedProfileState(profilePersistence)
        }
        await profilePersistence.flush()
      } catch (error) {
        set({ saveState: 'failed' })
        throw error
      }
      return
    }
    if (!get().hydrated) {
      throw new Error('Board storage is not hydrated for durable acknowledgement')
    }
    if (!get().currentIdeaId) {
      throw new Error('No active Board is loaded for durable acknowledgement')
    }
    if (shared.debouncedSave) {
      if (!options.alreadyScheduled) {
        const source = captureBrowserDevelopmentSave()
        if (!source) {
          throw new Error('Board persistence source is unavailable for durable acknowledgement')
        }
        shared.debouncedSave(source)
      }
      await shared.debouncedSave.flush()
      return
    }
    const source = captureBrowserDevelopmentSave()
    if (!source) {
      throw new Error('Board persistence source is unavailable for durable acknowledgement')
    }
    const request = typeof source === 'function' ? source() : source
    try {
      set({ saveState: 'saving' })
      const idea = await saveIdeaBoard(request.ideaId, request.board)
      reconcileIdeaUpdatedAt(idea.id, idea.updatedAt)
      set({ saveState: 'saved', storageStatus: currentStorageStatus() })
    } catch (error) {
      set({ saveState: 'failed' })
      throw error
    }
  }

  const cancelBackgroundChunkFlushTimer = (ideaId: string): void => {
    const timer = backgroundChunkFlushTimers.get(ideaId)
    if (timer !== undefined) {
      clearTimeout(timer)
      backgroundChunkFlushTimers.delete(ideaId)
    }
  }

  const takeBufferedVersionChunks = (ideaId: string): Map<string, string> | null => {
    cancelBackgroundChunkFlushTimer(ideaId)
    const bucket = pendingBackgroundVersionChunks.get(ideaId)
    if (!bucket || bucket.size === 0) return null
    pendingBackgroundVersionChunks.delete(ideaId)
    return bucket
  }

  const clearBufferedVersionChunk = (ideaId: string, versionId: string): void => {
    const bucket = pendingBackgroundVersionChunks.get(ideaId)
    if (!bucket) return
    bucket.delete(versionId)
    if (bucket.size === 0) {
      pendingBackgroundVersionChunks.delete(ideaId)
      cancelBackgroundChunkFlushTimer(ideaId)
    }
  }

  const bufferVersionChunk = (ideaId: string, versionId: string, chunk: string): void => {
    if (!chunk) return
    let bucket = pendingBackgroundVersionChunks.get(ideaId)
    if (!bucket) {
      bucket = new Map()
      pendingBackgroundVersionChunks.set(ideaId, bucket)
    }
    bucket.set(versionId, (bucket.get(versionId) ?? '') + chunk)
    scheduleBackgroundChunkFlush(ideaId)
  }

  const requeueBufferedVersionChunks = (
    ideaId: string,
    batch: Map<string, string>,
  ): void => {
    let bucket = pendingBackgroundVersionChunks.get(ideaId)
    if (!bucket) {
      bucket = new Map()
      pendingBackgroundVersionChunks.set(ideaId, bucket)
    }
    for (const [versionId, text] of batch) {
      if (!text) continue
      const newer = bucket.get(versionId) ?? ''
      bucket.set(versionId, text + newer)
    }
    scheduleBackgroundChunkFlush(ideaId)
  }

  type LiveVersionChunkBatchResult = 'applied' | 'obsolete' | 'blocked'

  const applyVersionChunkBatchToLive = (
    batch: Map<string, string>,
  ): LiveVersionChunkBatchResult => {
    if (!profileMutationAdmitted()) return 'blocked'
    const writableEntries: [string, string][] = []
    const state = get()
    const graph = state.graph()
    for (const [versionId, text] of batch) {
      if (!text) continue
      const producingRun = graph.runForVersion(versionId)
      if (producingRun && !isRunWritable(producingRun)) continue
      if (!locateVersion(versionId, state.outputs)) continue
      writableEntries.push([versionId, text])
    }
    if (writableEntries.length === 0) return 'obsolete'
    const wrote = writeBoardState(
      (draft) => {
        for (const [versionId, text] of writableEntries) {
          visitOutputVersions(draft, versionId, (version) => {
            version.text += text
          }, state.outputs)
        }
      },
      { persist: false, refreshBrowserPendingSave: true },
    )
    if (wrote) return 'applied'
    return profileMutationAdmitted() ? 'obsolete' : 'blocked'
  }

  const applyVersionChunkBatchToSaved = (
    board: SavedBoard,
    batch: Map<string, string>,
  ): SavedBoard | null => {
    let changed = false
    for (const [versionId, text] of batch) {
      if (!text || !isVersionWritableByActiveRun(board.runs, versionId)) continue
      visitOutputVersions(board, versionId, (version) => {
        version.text += text
        changed = true
      })
    }
    if (!changed) return null
    board.updatedAt = monotonicIsoTimestamp(board.updatedAt)
    return board
  }

  const flushBufferedBackgroundChunksForIdea = (ideaId: string): Promise<boolean> => {
    if (!pendingBackgroundVersionChunks.has(ideaId)) return Promise.resolve(true)
    return withIdeaLock(ideaId, async () => {
      const batch = takeBufferedVersionChunks(ideaId)
      if (!batch) return true
      let requeued = false
      let staged = false
      try {
        await runBackgroundBoardWriteUnlocked(
          ideaId,
          () => {
            if (applyVersionChunkBatchToLive(batch) === 'blocked') {
              requeued = true
              requeueBufferedVersionChunks(ideaId, batch)
            }
          },
          (board) => applyVersionChunkBatchToSaved(board, batch),
          false,
          false,
          undefined,
          () => {
            staged = true
          },
        )
      } catch {
        if (staged) {
          set({ saveState: 'failed' })
        } else {
          requeued = true
          requeueBufferedVersionChunks(ideaId, batch)
        }
      }
      return !requeued
    })
  }

  const scheduleBackgroundChunkFlush = (ideaId: string): void => {
    if (backgroundChunkFlushTimers.has(ideaId)) return
    const timer = setTimeout(() => {
      backgroundChunkFlushTimers.delete(ideaId)
      const pending = flushBufferedBackgroundChunksForIdea(ideaId)
      void pending.finally(() => {
        if (pendingBackgroundVersionChunks.has(ideaId)) {
          scheduleBackgroundChunkFlush(ideaId)
        }
      })
    }, BACKGROUND_CHUNK_COALESCE_MS)
    backgroundChunkFlushTimers.set(ideaId, timer)
  }

  const mutateTargetIdeaBoard = (
    targetIdeaId: string | null | undefined,
    mutateLive: (holdingIdeaLock?: boolean) => void | Promise<void>,
    mutateSaved: (board: SavedBoard) => SavedBoard | null,
    propagateError = false,
    requirePersisted = false,
    deferOnReplacement = false,
    allowAuthorityReconcile?: () => boolean,
  ): Promise<void> => {
    const currentIdeaId = get().currentIdeaId
    const effectiveIdeaId = targetIdeaId === undefined ? currentIdeaId : targetIdeaId
    if (effectiveIdeaId === currentIdeaId) {
      if (effectiveIdeaId && (
        boardOperationLocks.has(effectiveIdeaId)
        || ((propagateError || requirePersisted) && activeProfileTransitions.size > 0)
      )) {
        return enqueueBackgroundBoardWrite(
          effectiveIdeaId,
          mutateLive,
          mutateSaved,
          propagateError,
          requirePersisted,
          undefined,
          deferOnReplacement,
          allowAuthorityReconcile,
        )
      }
      try {
        const pending = mutateLive(false)
        if (!pending) return Promise.resolve()
        if (!propagateError) {
          void pending.catch(() => {})
          return Promise.resolve()
        }
        return pending
      } catch (error) {
        return propagateError ? Promise.reject(error) : Promise.resolve()
      }
    }
    if (effectiveIdeaId === null) {
      if (requirePersisted) {
        return Promise.reject(
          new Error('Originating Board is no longer active for durable acknowledgement'),
        )
      }
      return Promise.resolve()
    }
    return enqueueBackgroundBoardWrite(
      effectiveIdeaId,
      mutateLive,
      mutateSaved,
      propagateError,
      requirePersisted,
      undefined,
      deferOnReplacement,
      allowAuthorityReconcile,
    )
  }

  const visitOutputVersions = (
    draft: Pick<BoardCommitState, 'outputs'>,
    versionId: string | undefined,
    visit: (version: OutputVersion) => void,
    outputs: readonly Output[] = readDraftArray(draft.outputs),
  ) => {
    const matches = (candidate: OutputVersion) => candidate.id === versionId
    for (let i = 0; i < outputs.length; i++) {
      const index = outputs[i].versions.findIndex(matches)
      if (index !== -1) visit(draft.outputs[i].versions[index])
    }
  }

  return {
    locateVersion,
    withIdeaLock,
    flushPendingBackgroundBoardWrites,
    monotonicIsoTimestamp,
    reconcileIdeaUpdatedAt,
    isVersionWritableByActiveRun,
    runBackgroundBoardWriteUnlocked,
    enqueueBackgroundBoardWrite,
    persistLiveBoardDurably,
    cancelBackgroundChunkFlushTimer,
    takeBufferedVersionChunks,
    clearBufferedVersionChunk,
    bufferVersionChunk,
    requeueBufferedVersionChunks,
    applyVersionChunkBatchToLive,
    applyVersionChunkBatchToSaved,
    flushBufferedBackgroundChunksForIdea,
    mutateTargetIdeaBoard,
    visitOutputVersions,
  }
}

export type BackgroundWrites = ReturnType<typeof createBackgroundWrites>
