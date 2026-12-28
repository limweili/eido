import { randomUUID } from 'node:crypto'
import type { ProfileGuiSaveIdentity } from '../src/persistence/profileGuiSaveScheduler'

export type CreateProfileSaveIdentity = (
  limits?: Readonly<{ notBefore?: string; before?: string }>,
) => ProfileGuiSaveIdentity

export function createMonotonicProfileSaveIdentityFactory(
  now: () => number = Date.now,
  createId: () => string = randomUUID,
): CreateProfileSaveIdentity {
  let lastCommittedAt = -1
  return ({ notBefore, before } = {}) => {
    const wallClock = now()
    if (!Number.isSafeInteger(wallClock) || wallClock < 0) {
      throw new Error('Installed Profile clock was invalid')
    }
    const committedAt = Math.max(
      Math.min(wallClock, before ? Date.parse(before) - 1 : wallClock),
      lastCommittedAt + 1,
      notBefore ? Date.parse(notBefore) : 0,
    )
    if (!Number.isSafeInteger(committedAt)) {
      throw new Error('Installed Profile clock could not advance safely')
    }
    lastCommittedAt = committedAt
    const clientTxnId = createId()
    const idempotencyKey = createId()
    if (!clientTxnId || !idempotencyKey || clientTxnId === idempotencyKey) {
      throw new Error('Installed Profile save identity was invalid')
    }
    return Object.freeze({
      clientTxnId,
      idempotencyKey,
      committedAt: new Date(committedAt).toISOString(),
    })
  }
}

export const createInstalledProfileSaveIdentity = createMonotonicProfileSaveIdentityFactory()
