import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Effect, Fiber } from 'effect'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createSqliteProfileBlobStore, type SqliteProfileBlobStore } from './sqliteProfileBlobStore'
import { issueSqliteProfileOwnershipCapability } from './sqliteProfileOwnerCapability'
import { createSqliteProfileRecoveryManager } from './sqliteProfileRecovery'
import type { SqliteProfileRevisionStore } from './sqliteProfileRevisionStore'
import { openSqliteExclusiveRuntime, type SqliteExclusiveRuntime } from './sqliteRuntime'

describe('cancelling Profile file work', () => {
  let root = ''
  let databasePath = ''
  let sidecar: SqliteExclusiveRuntime
  let blobStore: SqliteProfileBlobStore

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'eido-profile-cancel-'))
    databasePath = path.join(root, 'profile.sqlite')
    const sidecarPath = `${databasePath}.owner.sqlite`
    sidecar = openSqliteExclusiveRuntime(sidecarPath)
    sidecar.exec(`
CREATE TABLE profile_owner_generation (
  identity INTEGER PRIMARY KEY CHECK (identity = 1),
  generation INTEGER NOT NULL,
  owner_token TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  acquired_at TEXT NOT NULL
);
INSERT INTO profile_owner_generation VALUES (1, 1, '${'owner-token-'.repeat(4)}', 'owner', '2026-07-19T04:00:00.000Z');
`)
    blobStore = createSqliteProfileBlobStore({
      profileDatabasePath: databasePath,
      ownershipCapability: issueSqliteProfileOwnershipCapability({
        profileDatabasePath: databasePath,
        sidecarPath,
        sidecarRuntime: sidecar,
      }),
    })
  })

  afterEach(() => {
    sidecar.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('waits for a running recovery copy, because SQLite cannot stop one', async () => {
    const manager = createSqliteProfileRecoveryManager({
      profileDatabasePath: databasePath,
      sidecarRuntime: sidecar,
      blobStore,
    })
    manager.initialize({ profileId: 'profile-synthetic', revision: 7 })
    const reached = signal()
    let stopCopy = () => {}
    const store = {
      currentProfileIdentity: () => ({ profileId: 'profile-synthetic', revision: 7 }),
      createStandaloneBackup: () => new Promise<void>((_resolve, reject) => {
        stopCopy = () => reject(new Error('synthetic disk failure'))
        reached.fire()
      }),
    } as unknown as SqliteProfileRevisionStore
    const fiber = Effect.runFork(manager.createRecoveryPoint(store))
    await reached.promise
    let ended = false
    const interrupted = Effect.runPromise(Fiber.interrupt(fiber)).then(() => { ended = true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(ended).toBe(false)

    stopCopy()
    await interrupted
    expect(ended).toBe(true)
  })
})

function signal(): Readonly<{ promise: Promise<void>; fire: () => void }> {
  let fire = () => {}
  const promise = new Promise<void>((resolve) => { fire = resolve })
  return { promise, fire: () => fire() }
}
