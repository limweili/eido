import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { afterEach } from 'vitest'
import type { SavedBoard } from '../../src/graph/types'
import type { ProfileSnapshot } from '../../src/persistence/profileServiceContract'
import { createProfileUtilityHost } from '../profileUtilityHost'
import { acquireSqliteProfileOwner, type SqliteProfileOwnerCoordinatorOptions } from '../sqliteProfileOwnerCoordinator'
import { createProfileUtilityRequest, type ProfileUtilityOperation, type ProfileUtilityOperationPayloads } from '../profileUtilityProtocol'

const FIXTURE = fileURLToPath(new URL('./profile-0.2.0.json.gz', import.meta.url))
export const NOTES_020 = ['old session 0', 'old session 1', 'old session 2']

const roots: string[] = []
const hosts: ReturnType<typeof createProfileUtilityHost>[] = []

export type ProfileFiles = Readonly<Record<string, string>>

export type OpenedProfile = Awaited<ReturnType<typeof open>>

export function useProfile020() {
  afterEach(async () => {
    for (const host of hosts.splice(0)) {
      await host.handle(createProfileUtilityRequest('close', 'close', {})).catch(() => undefined)
    }
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })
  return { filesFrom020, filesIn, open, profileFrom }
}

function filesFrom020(): string {
  return profileFrom(JSON.parse(gunzipSync(readFileSync(FIXTURE)).toString('utf8')) as ProfileFiles)
}

function filesIn(root: string): ProfileFiles {
  return Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((location) => [
      path.relative(root, location).split(path.sep).join('/'), readFileSync(location).toString('base64'),
    ]))
}

function profileFrom(files: ProfileFiles): string {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-020-'))
  roots.push(root)
  for (const [name, content] of Object.entries(files)) {
    const location = path.join(root, ...name.split('/'))
    mkdirSync(path.dirname(location), { recursive: true })
    writeFileSync(location, Buffer.from(content, 'base64'))
  }
  const profile = lstatSync(path.join(root, 'profile.sqlite'), { bigint: true })
  const owner = new DatabaseSync(path.join(root, 'profile.sqlite.owner.sqlite'))
  owner.prepare(`UPDATE profile_owner_generation
    SET profile_device = ?, profile_inode = ?, profile_birthtime = ?`)
    .run(String(profile.dev), String(profile.ino), String(profile.birthtimeNs))
  owner.close()
  return root
}

async function open(
  root: string,
  recoveryTestHooks?: SqliteProfileOwnerCoordinatorOptions['recoveryTestHooks'],
  others: Pick<SqliteProfileOwnerCoordinatorOptions, 'openProfileRuntime'> = {},
) {
  const host = createProfileUtilityHost(recoveryTestHooks ? {
    acquireProfileOwner: (options) => acquireSqliteProfileOwner({ ...options, ...others, recoveryTestHooks }),
  } : {})
  hosts.push(host)
  const ready = await host.initialize({
    route: 'active-owner',
    databasePath: path.join(root, 'profile.sqlite'),
    portableTempRoot: path.join(root, 'portable-operations'),
  })
  if (ready.kind !== 'ready') throw new Error(`Expected the Profile to open: ${JSON.stringify(ready)}`)
  let sequence = 0
  async function ok<Operation extends ProfileUtilityOperation>(
    operation: Operation,
    payload: ProfileUtilityOperationPayloads[Operation],
  ) {
    const response = await host.handle(createProfileUtilityRequest(`request-${++sequence}`, operation, payload))
    if (!response.result.ok) throw new Error(`${operation} failed: ${JSON.stringify(response.result)}`)
    return response.result.value as never
  }
  const hydrate = async () => await ok('hydrate', {}) as ProfileSnapshot
  const board = async (ideaId = 'idea-main') => (await hydrate()).boards[ideaId]!
  const cards = async () => (await board()).cards
  const inspect = async () => await ok('inspect-recovery', {}) as {
    currentRevision: number
    candidates: { id: string; createdAt: string; verified: boolean }[]
  }
  const copies = async () => (await inspect()).candidates.filter(({ verified }) => verified)
  return {
    state: ready.state,
    ok,
    copies,
    hydrate,
    board,
    saveBoard: async (change: (saved: SavedBoard) => SavedBoard, ideaId = 'idea-main') => {
      const snapshot = await hydrate()
      const saved = snapshot.boards[ideaId]!
      const committedAt = new Date(Math.max(
        ...snapshot.ideas.map(({ updatedAt }) => Date.parse(updatedAt)), Date.parse(saved.updatedAt),
      ) + 1_000).toISOString()
      const key = `save-${++sequence}`
      await ok('commit-gui-projection', {
        generation: sequence,
        expectedRevision: snapshot.revision,
        clientTxnId: key,
        idempotencyKey: key,
        committedAt,
        context: { trustedActorId: 'eido-gui', ordinaryNewIdeas: [] },
        rendererProjection: {
          projectionVersion: 2,
          activeIdeaId: snapshot.activeIdeaId,
          ideas: snapshot.ideas,
          boardReplacements: { [ideaId]: { ...change(saved), updatedAt: committedAt } },
          userModTemplates: [],
          newModOrigins: {},
        },
      } as never)
    },
    currentRevision: async () => (await inspect()).currentRevision,
    restoreCopyFrom: async (day: string) => {
      await ok('restore-recovery', {
        candidateId: (await copies()).find(({ createdAt }) => createdAt.startsWith(day))!.id,
      })
    },
    restoreBackup: async (from: string) => {
      await ok('restore-portable-backup', {
        request: { version: 1, operationId: 'restore-020', idempotencyKey: 'restore-020' },
        sourcePath: path.join(from, 'backup.zip'),
      })
    },
    close: async () => { await host.handle(createProfileUtilityRequest('close-now', 'close', {})) },
    notes: async () => (await cards()).flatMap(({ blocks }) => blocks.map(({ text }) => text))
      .filter((text) => text?.startsWith('old session')),
    assetCount: async () => (await cards()).reduce((count, card) => count + (card.assets?.length ?? 0), 0),
  }
}
