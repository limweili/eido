import { DatabaseSync } from 'node:sqlite'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCompleteProfileFixture } from '../src/persistence/fixtures/profileLogicalProjectionFixture'
import * as assetKernel from '../src/persistence/profileAssetKernel'
import { profileServiceFailure } from '../src/persistence/profileServiceContract'
import * as planner from '../src/persistence/profileAgentCommandPlan'
import type { ProfileAgentCommandRequest } from '../src/persistence/profileAgentCommandPlan'
import type { ProfileAgentCommandSurfaceVersion } from '../src/persistence/profileAgentCommandManifest'
import {
  GUI_PROFILE_PROJECTION_VERSION,
  type GuiProfileProjectionRequest,
} from '../src/persistence/profileGuiProjection'
import {
  projectProfileSnapshot,
  stampProfileCardAuthorship,
  validateProfileLogicalDocument,
  type ProfileLogicalDocument,
} from '../src/persistence/profileLogicalProjection'
import {
  PROFILE_CONTRACT_VERSIONS,
  type ProfileSnapshot,
} from '../src/persistence/profileServiceContract'
import * as historyCheck from './sqliteProfileHistoryCheck'
import {
  issueSqliteProfileOwnershipCapability,
  type SqliteProfileOwnershipCapability,
} from './sqliteProfileOwnerCapability'
import * as profileRecords from './sqliteProfileRecords'
import {
  createSqliteProfileRevisionStore,
  type SqliteProfileRevisionStoreOptions,
} from './sqliteProfileRevisionStore'
import * as sessions from './sqliteProfileSession'
import {
  createSqliteRuntimeOpener,
  openSqliteExclusiveRuntime,
  type SqliteDatabase,
  type SqliteExclusiveRuntime,
} from './sqliteRuntime'

const ROOT_PREFIX = path.join(tmpdir(), 'eido-gateway-cache-')
const roots: string[] = []
const owners: SqliteExclusiveRuntime[] = []
const stores: Array<{ close(): void }> = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const store of stores.splice(0)) store.close()
  for (const owner of owners.splice(0)) owner.close()
  for (const root of roots.splice(0)) {
    if (!root.startsWith(ROOT_PREFIX)) throw new Error('Refusing to remove an unexpected directory')
    rmSync(root, { recursive: true, force: true })
  }
})

describe('Gateway edits on one open Profile', () => {
  it('reads and verifies the disk before the first edit and audits it after every edit', async () => {
    const { open } = profile()
    const { store } = open()
    const reads = vi.spyOn(profileRecords, 'readDocument')
    const checks = vi.spyOn(historyCheck, 'validateRevisionHistory')
    const passes = async (operation: () => Promise<unknown>) => {
      reads.mockClear()
      checks.mockClear()
      expect(await operation()).toMatchObject({ ok: true })
      return { reads: reads.mock.calls.length, checks: checks.mock.calls.length }
    }

    expect(await passes(() => store.applyAgentCommandBatch(create(7, 'first'), 'cli')))
      .toEqual({ reads: 2, checks: 2 })
    expect(await passes(() => store.applyAgentCommandBatch(create(8, 'second'), 'cli')))
      .toEqual({ reads: 1, checks: 1 })
    const used = vi.spyOn(profileRecords, 'validatedLogicalDocument')
    expect(await passes(() => store.applyAgentCommandBatch(create(9, 'dry', true), 'cli')))
      .toEqual({ reads: 1, checks: 1 })
    expect(new Set(used.mock.calls.map(([document]) => document)).size).toBe(1)
    expect(await passes(() => store.applyAgentCommandBatch(create(9, 'third'), 'cli')))
      .toEqual({ reads: 1, checks: 1 })
    expect(await passes(() => store.query({ recordKinds: ['card'] })))
      .toEqual({ reads: 0, checks: 0 })
    expect(await passes(async () => store.commitGuiProjectionRevision(await moveCard(store, 10))))
      .toEqual({ reads: 0, checks: 0 })
  })

  it.each([
    ['a Card row', `UPDATE profile_records SET payload_json = '{}' WHERE record_id = 'card-note'`],
    ['an extra row', `INSERT INTO profile_records SELECT profile_id, 'card-stray', kind, owner_id,
      parent_id, 9, record_version, created_revision, 8, payload_json
      FROM profile_records WHERE record_id = 'card-note'`],
    ['a past receipt', `UPDATE profile_agent_command_events SET receipt_digest = '${'0'.repeat(64)}'`],
    ['a past change', `UPDATE profile_agent_command_record_changes SET after_json = 'null'`],
    ['a past revision', `UPDATE profile_revisions SET commit_id = 'forged' WHERE revision = 8`],
  ])('refuses the next edit when another connection corrupts %s', async (_name, sql) => {
    const { open, databasePath } = profile()
    const { store } = open()
    expect(await store.applyAgentCommandBatch(create(7, 'first'), 'cli')).toMatchObject({ ok: true })
    elsewhere(databasePath, sql)

    for (const dryRun of [true, false]) {
      expect(await store.applyAgentCommandBatch(create(8, 'second', dryRun), 'cli'))
        .toMatchObject({ ok: false, code: 'corrupt-or-recovery-required' })
    }
  })

  it.each([
    ['a replay', create(7, 'first')],
    ['a stale request', create(7, 'stale')],
    ['a reused key', { ...create(8, 'other'), idempotencyKey: 'key-first' }],
    ['a dry run', create(8, 'dry', true)],
    ['a command that cannot apply', deleteCard(8, 'card-absent')],
    ['an edit', create(8, 'second')],
  ])('refuses %s when the file was damaged outside SQLite', async (_name, request) => {
    const { open, databasePath } = profile()
    const { store, database } = open()
    expect(await store.applyAgentCommandBatch(create(7, 'first'), 'cli')).toMatchObject({ ok: true })
    writeOutsideSqlite(database(), databasePath, '"')

    expect(await store.applyAgentCommandBatch(request, 'cli'))
      .toMatchObject({ ok: false, code: 'corrupt-or-recovery-required' })
    expect(database().prepare('SELECT current_revision FROM profile_meta').get())
      .toEqual({ current_revision: 8 })
  })

  const planFaults = {
    fails: () => { throw new Error('Synthetic plan failure') },
    'reports a fault': () => profileServiceFailure('internal'),
    'reports damage': () => profileServiceFailure('corrupt-or-recovery-required'),
  }

  it.each(Object.entries(planFaults).flatMap(([how, planFault]) => [
    ['damaged', how, planFault, '"', 'corrupt-or-recovery-required'] as const,
    ['good', how, planFault, undefined, 'invalid'] as const,
  ]))('reads a %s file again before it blames a command whose plan %s', async (_name, _how, planFault, damage, code) => {
    const { open, databasePath } = profile()
    const { store, database } = open()
    expect(await store.applyAgentCommandBatch(create(7, 'first'), 'cli')).toMatchObject({ ok: true })
    if (damage) writeOutsideSqlite(database(), databasePath, damage)
    const plan = planner.planProfileAgentCommandBatch
    const second = create(8, 'second')
    vi.spyOn(planner, 'planProfileAgentCommandBatch').mockImplementation((document, request, ...rest) => {
      if ((request as ProfileAgentCommandRequest).idempotencyKey === second.idempotencyKey) return planFault()
      return plan(document, request, ...rest)
    })

    expect(await store.applyAgentCommandBatch(second, 'cli')).toMatchObject({ ok: false, code })
    expect(database().prepare('SELECT current_revision FROM profile_meta').get())
      .toEqual({ current_revision: 8 })
  })

  it.each([
    ['another Card', create(8, 'second')],
    ['the changed Card', deleteCard(8, 'card-note')],
  ])('accepts an edit of %s at once when valid text changed outside SQLite', async (name, request) => {
    const { open, databasePath } = profile()
    const { store, database } = open()
    expect(await store.applyAgentCommandBatch(create(7, 'first'), 'cli')).toMatchObject({ ok: true })
    writeOutsideSqlite(database(), databasePath, 'Different')
    const planned = vi.spyOn(planner, 'planProfileAgentCommandBatch')
    const reads = vi.spyOn(profileRecords, 'readDocument')

    const answer = await store.applyAgentCommandBatch(request, 'cli')
    expect(answer).toMatchObject({ ok: true, value: { revision: 9, replayed: false } })
    const texts = planned.mock.calls.map(([document]) => JSON.stringify(document).includes('Different'))
    expect([texts[0], texts.at(-1)]).toEqual([false, true])
    expect(reads.mock.calls.length).toBe(name === 'another Card' ? 3 : 2)
    expect(database().prepare(`SELECT COUNT(*) AS edits, COUNT(DISTINCT client_txn_id) AS txns
      FROM profile_agent_command_events`).get()).toEqual({ edits: 2, txns: 2 })
    expect(await store.applyAgentCommandBatch(request, 'cli')).toEqual({
      ok: true,
      value: { ...(answer.ok ? answer.value : {}), replayed: true },
    })
    await expectSameAsReopened(store, open)
  })

  it('starts again from the disk once, and only when it started from the kept document', async () => {
    let wrong = false
    let writes = 0
    const { open } = profile()
    const opened = open({
      beforeCommit: () => {
        writes += 1
        if (wrong) opened.database().exec(CHANGE_NOTE_TEXT)
      },
    })
    const edit = async (request: ProfileAgentCommandRequest) => {
      writes = 0
      const { ok } = await opened.store.applyAgentCommandBatch(request, 'cli')
      return { ok, writes }
    }
    wrong = true
    expect(await edit(create(7, 'cold'))).toEqual({ ok: false, writes: 1 })
    wrong = false
    expect(await edit(create(7, 'first'))).toEqual({ ok: true, writes: 1 })
    expect(await edit(create(8, 'second'))).toEqual({ ok: true, writes: 1 })
    wrong = true
    expect(await edit(create(9, 'third'))).toEqual({ ok: false, writes: 2 })
  })

  it.each(['COMMIT', 'ROLLBACK'])('does not start again after a failed %s', async (statement) => {
    let failing = false
    let writes = 0
    const { open } = profile()
    const { store } = open({
      beforeCommit: () => {
        writes += 1
        if (failing && statement === 'ROLLBACK') throw new Error('synthetic failure')
      },
      failStatement: (sql) => failing && sql === statement,
    })
    expect(await store.applyAgentCommandBatch(create(7, 'first'), 'cli')).toMatchObject({ ok: true })
    failing = true
    writes = 0
    expect(await store.applyAgentCommandBatch(create(8, 'second'), 'cli')).toMatchObject({
      ok: false,
      currentRevision: 8,
      ...(statement === 'ROLLBACK' ? { code: 'corrupt-or-recovery-required' } : {}),
    })
    expect(writes).toBe(1)
  })

  it.each(['another connection', 'the same connection'])('plans the next edit from what %s wrote', async (writer) => {
    const { open, databasePath } = profile()
    const { store, database } = open()
    expect(await store.applyAgentCommandBatch(create(7, 'first'), 'cli')).toMatchObject({ ok: true })
    if (writer === 'another connection') elsewhere(databasePath, CHANGE_NOTE_TEXT)
    else database().exec(CHANGE_NOTE_TEXT)

    expect(await store.applyAgentCommandBatch(deleteCard(8, 'card-note'), 'cli')).toMatchObject({ ok: true, value: { revision: 9 } })
    expect(database().prepare(`SELECT before_json FROM profile_agent_command_record_changes
      WHERE revision = 9 AND record_id = 'block-note'`).get())
      .toMatchObject({ before_json: expect.stringContaining('Text from elsewhere') })
  })

  it.each([
    ['valid text that no command planned', CHANGE_NOTE_TEXT],
    ['an untouched row', `UPDATE profile_records SET payload_json = '{}' WHERE record_id = 'card-note'`],
    ['a past change', `UPDATE profile_agent_command_record_changes SET after_json = 'null'
      WHERE revision = 8`],
    ['the new row', `UPDATE profile_records SET ordinal = 7 WHERE updated_revision = 9 AND kind = 'card'`],
    ['the new receipt', `UPDATE profile_agent_command_events SET receipt_digest = '${'0'.repeat(64)}'
      WHERE revision = 9`],
    ['the new bindings', `UPDATE profile_agent_command_events SET command_bindings_json = '[]'
      WHERE revision = 9`],
  ])('refuses to commit when %s is wrong after the write', async (_name, sql) => {
    let tamper = false
    const { open } = profile()
    const opened = open({ beforeCommit: () => { if (tamper) opened.database().exec(sql) } })
    expect(await opened.store.applyAgentCommandBatch(create(7, 'first'), 'cli'))
      .toMatchObject({ ok: true })
    tamper = true
    expect(await opened.store.applyAgentCommandBatch(create(8, 'second'), 'cli'))
      .toMatchObject({ ok: false, code: 'corrupt-or-recovery-required' })
    tamper = false

    expect(await opened.store.applyAgentCommandBatch(create(8, 'second'), 'cli'))
      .toMatchObject({ ok: true, value: { revision: 9, replayed: false } })
    await expectSameAsReopened(opened.store, open)
  })

  it('checks the link from an earlier app save before the first edit of that record commits', async () => {
    const { open, databasePath } = profile()
    const { store } = open()
    expect(await store.applyAgentCommandBatch(create(7, 'first'), 'cli')).toMatchObject({ ok: true })
    expect(await store.commitGuiProjectionRevision(await moveCard(store, 8))).toMatchObject({ ok: true })
    elsewhere(databasePath, `UPDATE profile_gui_projection_record_changes
      SET after_digest = '${'0'.repeat(64)}' WHERE record_id = 'card-note'`)

    expect(await store.applyAgentCommandBatch(deleteCard(9, 'card-note'), 'cli')).toMatchObject({ ok: false, code: 'corrupt-or-recovery-required' })
    expect(store.currentRevision()).toBe(9)
  })

  it.each(['a throw before commit', 'a head that did not move', 'a failed COMMIT'])('keeps nothing from %s', async (failure) => {
    let failing = false
    const { open } = profile()
    const { store } = open({
      beforeCommit: () => {
        if (failing && failure === 'a throw before commit') throw new Error('synthetic failure')
      },
      refuseHeadMove: () => failing && failure === 'a head that did not move',
      failStatement: (sql) => failing && failure === 'a failed COMMIT' && sql === 'COMMIT',
    })
    expect(await store.applyAgentCommandBatch(create(7, 'first'), 'cli')).toMatchObject({ ok: true })
    failing = true
    expect(await store.applyAgentCommandBatch(create(8, 'lost'), 'cli'))
      .toMatchObject({ ok: false, currentRevision: 8 })
    failing = false

    expect(await store.snapshot()).toMatchObject({ ok: true, value: { revision: 8 } })
    expect(JSON.stringify(await store.snapshot())).not.toContain('lost')
    expect(await store.applyAgentCommandBatch(create(8, 'kept'), 'cli'))
      .toMatchObject({ ok: true, value: { revision: 9 } })
    await expectSameAsReopened(store, open)
  })

  it('keeps an edit only after its COMMIT succeeds', async () => {
    let failing = false
    const kept: boolean[] = []
    const { open } = profile()
    watchSession((session) => ({
      ...session,
      adoptCommitted: (read) => {
        kept.push(opened.database().isTransaction)
        session.adoptCommitted(read)
      },
    }))
    const opened = open({ failStatement: (sql) => failing && sql === 'COMMIT' })
    failing = true
    expect(await opened.store.applyAgentCommandBatch(create(7, 'lost'), 'cli'))
      .toMatchObject({ ok: false, currentRevision: 7 })
    expect(kept).toEqual([])
    failing = false
    expect(await opened.store.applyAgentCommandBatch(create(7, 'kept'), 'cli')).toMatchObject({ ok: true })
    expect(kept).toEqual([false])
  })

  it.each([
    ['revision', { revision: 8 }],
    ['active Board', { activeIdeaId: 'idea-lost' }],
  ])('never serves a kept document whose %s is not the stored one', (_name, wrong) => {
    let session!: sessions.SqliteProfileSession
    watchSession((opened) => (session = opened))
    profile().open()

    session.transaction('read', (connection) => {
      const stored = session.currentDocument(connection)
      session.adoptCommitted(session.stampDocument(connection, {
        ...stored,
        head: { ...stored.head, ...wrong },
      }))
      expect(session.currentDocument(connection)).toEqual(stored)
    })
  })

  it('never lets the planner change the document it shares', async () => {
    const { open } = profile()
    const { store } = open()
    const plan = vi.spyOn(planner, 'planProfileAgentCommandBatch')
    expect(await store.applyAgentCommandBatch(create(7, 'first'), 'cli')).toMatchObject({ ok: true })
    const before = JSON.stringify(await store.logicalDocument())
    plan.mockClear()
    const reads = vi.spyOn(profileRecords, 'readDocument')
    expect(await store.applyAgentCommandBatch(create(8, 'second'), 'cli')).toMatchObject({ ok: true })
    expect(reads).toHaveBeenCalledTimes(1)
    const [shared] = plan.mock.calls[0]!
    expect(unfrozenPaths(shared)).toEqual([])
    expect(JSON.stringify({ ok: true, value: shared })).toBe(before)
  })

  it('round-trips a document once, and never trusts one that was only marked valid', () => {
    const fixture = createCompleteProfileFixture()
    const roundTrips = vi.spyOn(assetKernel, 'toProfileLogicalAssetPayload')
    const plan = (document: ProfileLogicalDocument) => {
      roundTrips.mockClear()
      const planned = planner.planProfileAgentCommandBatch(document, create(7, 'dry', true), {
        profileId: 'profile-synthetic',
        deriveId: (input) => `derived-${JSON.stringify(input).length}`,
        clientTxnId: 'txn-plan',
        committedAt: '2026-01-03T00:00:01.000Z',
        contentSha256: () => '0'.repeat(64),
        actor: {
          id: 'actor-planner', kind: 'agent', transport: 'test', client: 'test-client', sessionId: 'test-session',
        },
      })
      expect(planned.ok).toBe(true)
      return roundTrips.mock.calls.length
    }
    const fresh = projectProfileSnapshot(fixture.snapshot, fixture.projectAsset)
    const checked = validateProfileLogicalDocument(structuredClone(fresh))
    const marked = stampProfileCardAuthorship(checked, checked, {
      kind: 'user', client: 'test-client', sessionId: 'test-session',
    })

    const afterCheck = plan(checked)
    const firstMarked = plan(marked)
    expect(firstMarked).toBeGreaterThan(afterCheck)
    expect(plan(marked)).toBe(afterCheck)
  })

  it('plans in stored order after an app save that listed its records in another order', async () => {
    const { open } = profile()
    const { store, database } = open()
    const save = await moveCard(store, 7)
    expect(await store.commitGuiProjectionRevision({
      ...save,
      candidate: { ...save.candidate, records: [...save.candidate.records].reverse() },
    })).toMatchObject({ ok: true })
    const stored = database().prepare(`SELECT record_id FROM profile_records
      ORDER BY kind, owner_id, ordinal, record_id`).all().map((row) => row.record_id)
    const plan = vi.spyOn(planner, 'planProfileAgentCommandBatch')
    const reads = vi.spyOn(profileRecords, 'readDocument')
    expect(await store.applyAgentCommandBatch(create(8, 'second'), 'cli')).toMatchObject({ ok: true })
    expect(reads).toHaveBeenCalledTimes(1)
    const planned = plan.mock.calls[0]![0] as ProfileLogicalDocument
    expect(planned.records.map((record) => record.recordId)).toEqual(stored)
  })

  it('verifies referenced assets before every edit', async () => {
    const fixture = createCompleteProfileFixture()
    let assetsReadable = true
    let hydrated = 0
    const { open } = profile(fixture.snapshot, {
      materializeAsset: fixture.projectAsset,
      hydrateAsset: (payload) => {
        hydrated += 1
        if (!assetsReadable) throw new Error('synthetic unreadable asset')
        return fixture.hydrateAsset(payload)
      },
    })
    const { store } = open()
    expect(await store.applyAgentCommandBatch(create(7, 'first'), 'cli')).toMatchObject({ ok: true })
    hydrated = 0
    expect(await store.applyAgentCommandBatch(create(8, 'second'), 'cli')).toMatchObject({ ok: true })
    expect(hydrated).toBeGreaterThan(0)
    assetsReadable = false
    expect(await store.applyAgentCommandBatch(create(9, 'third'), 'cli')).toMatchObject({ ok: false })
    expect(store.currentRevision()).toBe(9)
  })

  it.each([1, 2, 3, 4, 5] as const)(
    'answers surface v%i exactly as a store reopened for every step',
    async (surface) => {
      const steps = (store: Store) => [
        () => store.applyAgentCommandBatch(create(7, 'first'), 'cli'),
        () => store.status(),
        () => store.applyAgentCommandBatch(create(8, 'dry', true), 'cli'),
        () => store.applyAgentCommandBatch(create(7, 'first'), 'cli'),
        () => store.applyAgentCommandBatch({ ...create(7, 'other'), idempotencyKey: 'key-first' }, 'cli'),
        () => store.applyAgentCommandBatch(create(7, 'stale'), 'cli'),
        async () => store.commitGuiProjectionRevision(await moveCard(store, 8, 40)),
        () => store.applyAgentCommandBatch(create(9, 'second'), 'mcp'),
        async () => store.commitGuiProjectionRevision(await moveCard(store, 10, -40)),
        () => store.query({ recordKinds: ['card', 'intent-event'] }),
        () => store.changes({ since: 7 }),
        () => store.logicalDocument(),
        () => store.snapshot(),
        () => store.profileHeaderAndSettings(),
      ]
      const run = async (reopen: boolean) => {
        const { open } = profile(assetFreeSnapshot(), { agentCommandSurfaceVersion: surface })
        let { store } = open()
        const answers: string[] = []
        for (let index = 0; index < steps(store).length; index += 1) {
          if (reopen) {
            store.close()
            store = open().store
          }
          answers.push(JSON.stringify(await steps(store)[index]!()))
        }
        return answers
      }

      const warm = await run(false)
      expect(warm).toEqual(await run(true))
      expect(warm.map((answer) => JSON.parse(answer).ok)).toEqual([
        true, true, true, true, false, false, true, true, true, true, true, true, true, true,
      ])
    },
  )
})

type Store = ReturnType<typeof createSqliteProfileRevisionStore>
type OpenHooks = Readonly<{
  beforeCommit?: () => void
  refuseHeadMove?: () => boolean
  failStatement?: (sql: string) => boolean
}>

const CHANGE_NOTE_TEXT = `UPDATE profile_records
  SET payload_json = replace(payload_json, 'Synthetic source note', 'Text from elsewhere')
  WHERE record_id = 'block-note'`

function watchSession(
  wrap: (session: sessions.SqliteProfileSession) => sessions.SqliteProfileSession,
): void {
  const openSession = sessions.openSqliteProfileSession
  vi.spyOn(sessions, 'openSqliteProfileSession')
    .mockImplementation((options) => wrap(openSession(options)))
}

function profile(
  seed: ProfileSnapshot = assetFreeSnapshot(),
  options: Pick<SqliteProfileRevisionStoreOptions, 'materializeAsset' | 'hydrateAsset'> & Readonly<{
    agentCommandSurfaceVersion?: ProfileAgentCommandSurfaceVersion
  }> = {},
) {
  const root = mkdtempSync(ROOT_PREFIX)
  roots.push(root)
  const databasePath = path.join(root, 'profile.sqlite')
  const ownershipCapability = own(databasePath)
  let sequence = 0
  let seeded = false
  const next = (name: string) => () => `${name}-${++sequence}`
  const open = (hooks: OpenHooks = {}) => {
    let connection: DatabaseSync | undefined
    const openRuntime = createSqliteRuntimeOpener({
      openDatabase: (location) => {
        connection = new DatabaseSync(location)
        const prepare = connection.prepare.bind(connection)
        connection.prepare = (sql) => prepare(
          sql.includes('SET current_revision') && hooks.refuseHeadMove?.() === true
            ? sql.replace('AND current_revision = ?', 'AND current_revision = -?')
            : sql,
        )
        const exec = connection.exec.bind(connection)
        connection.exec = (sql) => {
          if (hooks.failStatement?.(sql) === true) throw new Error('synthetic statement failure')
          exec(sql)
        }
        return connection as unknown as SqliteDatabase
      },
    })
    const store = createSqliteProfileRevisionStore({
      ...options,
      databasePath,
      ownershipCapability,
      ...(seeded ? {} : { seed }),
      openRuntime,
      now: () => '2026-01-03T00:00:01.000Z',
      agentActor: { client: 'test-client', sessionId: 'test-session' },
      createAgentClientTxnId: next('txn'),
      createIntentEventId: next('event'),
      createProfileAgentEventId: next('profile-event'),
      ...(hooks.beforeCommit ? { testHooks: { beforeCommit: hooks.beforeCommit } } : {}),
    })
    seeded = true
    stores.push(store)
    return { store, database: () => connection! }
  }
  return { databasePath, open }
}

function own(databasePath: string): SqliteProfileOwnershipCapability {
  const sidecarPath = `${databasePath}.owner.sqlite`
  const sidecarRuntime = openSqliteExclusiveRuntime(sidecarPath)
  owners.push(sidecarRuntime)
  sidecarRuntime.exec(`
CREATE TABLE profile_owner_generation (
  identity INTEGER PRIMARY KEY CHECK (identity = 1),
  generation INTEGER NOT NULL CHECK (generation >= 1),
  owner_token TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  acquired_at TEXT NOT NULL
);
INSERT INTO profile_owner_generation VALUES (
  1, 1, '${'synthetic-gateway-owner'.repeat(3)}', 'owner-synthetic', '2026-01-03T00:00:00.000Z'
);
`)
  return issueSqliteProfileOwnershipCapability({
    profileDatabasePath: databasePath,
    sidecarPath,
    sidecarRuntime,
  })
}

function elsewhere(databasePath: string, sql: string): void {
  const database = new DatabaseSync(databasePath)
  expect(Number(database.prepare(sql).run().changes)).toBeGreaterThan(0)
  database.close()
}

function writeOutsideSqlite(database: DatabaseSync, databasePath: string, text: string): void {
  database.exec('PRAGMA wal_checkpoint(TRUNCATE); PRAGMA cache_size = 0; PRAGMA shrink_memory')
  const offset = readFileSync(databasePath).indexOf('Synthetic source note')
  expect(offset).toBeGreaterThan(0)
  const file = openSync(databasePath, 'r+')
  writeSync(file, Buffer.from(text), 0, text.length, offset)
  closeSync(file)
}

async function expectSameAsReopened(
  store: Store,
  open: () => { store: Store },
): Promise<void> {
  const answers = async (from: Store) => ({
    status: await from.status(),
    snapshot: await from.snapshot(),
    document: await from.logicalDocument(),
    changes: await from.changes({ since: 7 }),
    query: await from.query({ recordKinds: ['card'] }),
  })
  const warm = await answers(store)
  store.close()
  expect(warm).toEqual(await answers(open().store))
}

function unfrozenPaths(value: unknown, at = '$'): string[] {
  if (typeof value !== 'object' || value === null) return []
  return [
    ...(Object.isFrozen(value) ? [] : [at]),
    ...Object.entries(value).flatMap(([key, child]) => unfrozenPaths(child, `${at}.${key}`)),
  ]
}

function create(
  expectedRevision: number,
  name: string,
  dryRun = false,
): ProfileAgentCommandRequest {
  return {
    version: 1,
    schemaVersion: 1,
    expectedRevision,
    idempotencyKey: `key-${name}`,
    dryRun,
    commands: [{
      version: 1,
      id: `create-${name}`,
      name: 'card.create',
      payload: { ideaId: 'idea-main', kind: 'note', position: { x: 900, y: 300 }, text: name },
    }],
  }
}

function deleteCard(expectedRevision: number, cardId: string): ProfileAgentCommandRequest {
  return {
    ...create(expectedRevision, 'delete'),
    commands: [{
      version: 1,
      id: 'delete',
      name: 'card.delete',
      payload: { ideaId: 'idea-main', cardId },
    }],
  }
}

async function moveCard(store: Store, expectedRevision: number, by = 1): Promise<{
  request: GuiProfileProjectionRequest
  candidate: ProfileLogicalDocument
}> {
  const read = await store.logicalDocument()
  if (!read.ok) throw new Error('Synthetic Profile is unreadable')
  const current = read.value
  return {
    request: {
      generation: 1,
      expectedRevision,
      clientTxnId: `gui-txn-${expectedRevision}`,
      idempotencyKey: `gui-key-${expectedRevision}`,
      committedAt: '2026-01-03T00:00:02.000Z',
      context: { trustedActorId: 'actor-gui', ordinaryNewIdeas: [] },
      projection: {
        projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
        profileId: 'profile-synthetic',
        activeIdeaId: 'idea-main',
        ideas: [],
        boardReplacements: {},
        userModTemplates: [],
        profileSettings: [],
        newModOrigins: {},
      },
    },
    candidate: {
      head: { ...current.head, revision: expectedRevision + 1 },
      records: current.records.map((record) => {
        if (record.recordId !== 'card-note') return record
        const payload = record.payload as { position: { x: number; y: number } }
        return {
          ...record,
          payload: { ...payload, position: { ...payload.position, x: payload.position.x + by } },
        } as typeof record
      }),
    },
  }
}

function assetFreeSnapshot(): ProfileSnapshot {
  const at = '2026-01-01T00:00:00.000Z'
  return {
    profileId: 'profile-synthetic',
    revision: 7,
    versions: PROFILE_CONTRACT_VERSIONS,
    activeIdeaId: 'idea-main',
    ideas: [{
      id: 'idea-main', name: 'Synthetic Main', createdAt: at, updatedAt: at, lastOpenedAt: at,
    }],
    boards: {
      'idea-main': {
        version: 1,
        cards: [{
          id: 'card-note',
          kind: 'note',
          position: { x: 120, y: 80 },
          blocks: [{ id: 'block-note', text: 'Synthetic source note', kind: 'line' }],
        }],
        connections: [],
        outputs: [],
        runs: [],
        updatedAt: at,
      },
    },
    modTemplates: [],
    modInstances: [],
    profileSettings: [],
    migrationLedger: [],
    recoveryPoints: [],
    compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
  }
}
