import {
  packagedDeletingWaiters,
  packagedInFlightDeleteIds,
  packagedDeletingIds,
  packagedDeletingAdmissionSeq,
  shared,
} from './sharedState'
import { saveTextHeldForSave } from './profileCapture'
import { packagedProfilePersistence } from './profileSession'

export function notifyPackagedDeletingWaiters(id: string): void {
  const waiters = packagedDeletingWaiters.get(id)
  if (!waiters || waiters.size === 0) return
  packagedDeletingWaiters.delete(id)
  for (const resolve of waiters) resolve()
}

export function isBoardDeletionInFlight(ideaId?: string | null): boolean {
  return Boolean(ideaId && packagedInFlightDeleteIds.has(ideaId))
}

export function markPackagedBoardDeleting(id: string, admissionSeq: number): void {
  packagedDeletingIds.add(id)
  if (!packagedDeletingAdmissionSeq.has(id)) {
    packagedDeletingAdmissionSeq.set(id, admissionSeq)
  }
}

export function unmarkPackagedBoardDeleting(id: string): void {
  packagedDeletingIds.delete(id)
  packagedDeletingAdmissionSeq.delete(id)
  notifyPackagedDeletingWaiters(id)
}

export function endWaitingBoardDeletes(): void {
  for (const id of packagedInFlightDeleteIds) unmarkPackagedBoardDeleting(id)
  packagedInFlightDeleteIds.clear()
}

export function isBoardDeletingForCatalogOp(id: string, opSeq: number): boolean {
  if (!packagedDeletingIds.has(id)) return false
  const deleteSeq = packagedDeletingAdmissionSeq.get(id)
  return deleteSeq === undefined || opSeq > deleteSeq
}

export function enqueueStoreCatalogOp<Result>(operation: () => Promise<Result>): Promise<Result> {
  const previousTail = shared.storeCatalogOpChain
  const startImmediately = shared.storeCatalogOpDepth === 0
  shared.storeCatalogOpDepth += 1
  let resolveTail!: () => void
  shared.storeCatalogOpChain = new Promise<void>((resolve) => {
    resolveTail = resolve
  })
  const run = async (): Promise<Result> => {
    try {
      const agentEdit = packagedProfilePersistence()?.waitForProfileOperation()
      if (agentEdit) await agentEdit.catch(() => undefined)
      return await operation()
    } finally {
      shared.storeCatalogOpDepth -= 1
      shared.saveWaitingText()
      saveTextHeldForSave()
      resolveTail()
    }
  }
  return startImmediately
    ? run()
    : previousTail.then(run, run)
}
