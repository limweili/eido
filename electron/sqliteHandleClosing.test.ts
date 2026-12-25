import crypto from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Effect } from 'effect'
import { afterEach, expect, it, vi } from 'vitest'
import { createCompleteProfileFixture } from '../src/persistence/fixtures/profileLogicalProjectionFixture'
import {
  issueSqliteProfileOwnershipCapability,
  type SqliteProfileOwnershipCapability,
} from './sqliteProfileOwnerCapability'
import { createSqliteProfileRevisionStore } from './sqliteProfileRevisionStore'
import { openSqliteExclusiveRuntime, openSqliteRuntime } from './sqliteRuntime'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function createRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-sqlite-handle-'))
  roots.push(root)
  return root
}

it('rolls back a transaction that hands back unfinished Effect work', () => {
  const runtime = openSqliteRuntime(path.join(createRoot(), 'eido.sqlite'))
  try {
    runtime.exec('CREATE TABLE kept (value TEXT NOT NULL)')
    expect(() => runtime.transaction('write', (connection) => {
      connection.exec("INSERT INTO kept (value) VALUES ('half')")
      return Effect.void
    })).toThrow('SQLite transactions must run their work instead of returning it')
    expect(runtime.prepare('SELECT COUNT(*) AS count FROM kept').get()?.count).toBe(0)
  } finally {
    runtime.close()
  }
})

it('reports a closed database as a plain error', () => {
  const runtime = openSqliteRuntime(path.join(createRoot(), 'eido.sqlite'))
  runtime.close()
  expect(() => runtime.integrityCheck()).toThrow(expect.objectContaining({
    name: 'Error',
    message: 'SQLite runtime is closed',
  }))
})

function withProfileOwner(
  use: (databasePath: string, ownershipCapability: SqliteProfileOwnershipCapability) => void,
): void {
  const databasePath = path.join(createRoot(), 'eido.sqlite')
  const sidecarPath = `${databasePath}.owner.sqlite`
  const owner = openSqliteExclusiveRuntime(sidecarPath)
  owner.exec(`
CREATE TABLE profile_owner_generation (
  identity INTEGER PRIMARY KEY, generation INTEGER NOT NULL, owner_token TEXT NOT NULL,
  owner_id TEXT NOT NULL, acquired_at TEXT NOT NULL
);
INSERT INTO profile_owner_generation VALUES (
  1, 1, '${'synthetic-owner-token'.repeat(3)}', 'owner-synthetic', '2026-01-03T00:00:00.000Z'
);
`)
  try {
    use(databasePath, issueSqliteProfileOwnershipCapability({
      profileDatabasePath: databasePath,
      sidecarPath,
      sidecarRuntime: owner,
    }))
  } finally {
    owner.close()
  }
}

it('closes the Profile database when the agent identity is refused', () => {
  withProfileOwner((databasePath, ownershipCapability) => {
    const opened = vi.fn(openSqliteRuntime)
    expect(() => createSqliteProfileRevisionStore({
      databasePath,
      seed: createCompleteProfileFixture().snapshot,
      ownershipCapability,
      openRuntime: opened,
      agentActor: { client: '', sessionId: '' },
    })).toThrow('SQLite Profile Agent actor identity is invalid')
    const runtime = opened.mock.results[0]!.value as ReturnType<typeof openSqliteRuntime>
    expect(() => runtime.integrityCheck()).toThrow('SQLite runtime is closed')
  })
})

it.each([
  ['an empty Profile without a seed', () => undefined, 1],
  ['a file that is no database', (databasePath: string) => writeFileSync(databasePath, 'x'.repeat(4096)), 0],
])('uses up the released number of random ids when it refuses %s', (_name, damage, drawn) => {
  withProfileOwner((databasePath, ownershipCapability) => {
    damage(databasePath)
    const randomUUID = vi.spyOn(crypto, 'randomUUID')
    syncBuiltinESMExports()
    try {
      expect(() => createSqliteProfileRevisionStore({ databasePath, ownershipCapability })).toThrow()
      expect(randomUUID).toHaveBeenCalledTimes(drawn)
    } finally {
      randomUUID.mockRestore()
      syncBuiltinESMExports()
    }
  })
})
