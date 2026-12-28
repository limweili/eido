import { DatabaseSync } from 'node:sqlite'
import fs, { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IdeaSummary, SavedBoard } from '../src/graph/types'
import {
  GUI_PROFILE_PROJECTION_VERSION,
  type GuiOrdinaryNewIdeaAuthorization,
} from '../src/persistence/profileGuiProjection'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import { createSqliteProfileBlobStore } from './sqliteProfileBlobStore'
import { createSqliteProfileGuiProjectionAdapter } from './sqliteProfileGuiProjection'
import { issueSqliteProfileOwnershipCapability } from './sqliteProfileOwnerCapability'
import { createSqliteProfileRevisionStore } from './sqliteProfileRevisionStore'
import { openSqliteExclusiveRuntime, openSqliteRuntime, type SqliteRuntime } from './sqliteRuntime'

const PROFILE_ID = 'profile-board-create'
const SEEDED_AT = '2026-10-01T00:00:00.000Z'
const FIRST_MINUTE = '2026-10-01T00:01:00.000Z'
const SECOND_MINUTE = '2026-10-01T00:02:00.000Z'
const FIRST_EXPIRY = '2026-10-01T00:06:00.000Z'
const NINTH_MINUTE = '2026-10-01T00:09:00.000Z'
const NINTH_EXPIRY = '2026-10-01T00:14:00.000Z'

const CORRUPT = { ok: false, code: 'corrupt-or-recovery-required' }

const CHANGE_OTHER_CARD = `
UPDATE profile_records SET payload_json = replace(payload_json, 'Second Board', 'Changed elsewhere')
WHERE payload_json LIKE '%Second Board%'`

const DAMAGE: Readonly<Record<string, string>> = {
  'an unreadable record': `UPDATE profile_records SET payload_json = '{' WHERE record_id = 'block-other'`,
  'a missing record': `DELETE FROM profile_records WHERE record_id = 'card-other'`,
  'a missing revision': 'DELETE FROM profile_revisions WHERE revision = 2',
  'a changed save digest': `UPDATE profile_gui_projection_events SET request_digest = '${'0'.repeat(64)}'`,
  'an authorization of another Profile': `
INSERT INTO profile_gui_idea_authorizations VALUES (
  'authorization-foreign', 'profile-else', 1, 'idea-foreign', 'board:idea-foreign',
  '${FIRST_MINUTE}', '${FIRST_EXPIRY}', NULL, NULL
)`,
  'an authorization with unusable times': `
INSERT INTO profile_gui_idea_authorizations VALUES (
  'authorization-broken', '${PROFILE_ID}', 1, 'idea-broken', 'board:idea-broken',
  '${FIRST_EXPIRY}', '${FIRST_MINUTE}', NULL, NULL
)`,
  'a used authorization that no save claims': `
INSERT INTO profile_gui_idea_authorizations VALUES (
  'authorization-unclaimed', '${PROFILE_ID}', 1, 'idea-unclaimed', 'board:idea-unclaimed',
  '${FIRST_MINUTE}', '${FIRST_EXPIRY}', 2, 'key-unclaimed'
)`,
}

const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

describe('creating a Board in a SQLite Profile', () => {
  it('reads and audits the whole Profile once in a session, on its first operation', async () => {
    const root = profileRoot()
    const first = openProfile(root)
    await first.mustSave('Before reopening')
    first.close()

    const reopened = openProfile(root, 2)
    reopened.resetWork()
    const authorization = await reopened.mustAuthorize('idea-new')
    expect(reopened.work).toEqual({ documentReads: 1, historyAudits: 1 })

    expect(await reopened.createBoard(authorization)).toMatchObject({ ok: true, value: { revision: 3 } })
    await reopened.mustCreate('idea-next')
    await reopened.mustSave('After both Boards')
    expect(reopened.work).toEqual({ documentReads: 1, historyAudits: 1 })
    expect(await reopened.boardIds()).toEqual(['idea-active', 'idea-new', 'idea-next', 'idea-other'])
  })

  it('refuses a damaged Profile when creating a Board is the first operation', async () => {
    const root = profileRoot()
    const first = openProfile(root)
    await first.mustSave('Before the damage')
    first.close()
    const reopened = openProfile(root, 2)
    reopened.elsewhere(DAMAGE['a changed save digest']!)
    expect(await reopened.authorize('idea-new')).toMatchObject(CORRUPT)
  })

  it('reads a Card that another connection changed before the authorization', async () => {
    const profile = openProfile(profileRoot())
    await profile.mustSave('Warm')
    await laterThanTheLastWrite()
    profile.elsewhere(CHANGE_OTHER_CARD)
    profile.resetWork()
    const authorization = await profile.mustAuthorize('idea-new')
    expect(profile.work).toEqual({ documentReads: 1, historyAudits: 1 })
    expect((await profile.createBoard(authorization)).ok).toBe(true)
    expect(profile.work).toEqual({ documentReads: 2, historyAudits: 2 })
    expect(await profile.otherCardText()).toBe('Changed elsewhere')
  })

  it('reads a Card that another connection changed when the file times do not show it', async () => {
    replaceFileTimes((stats) => Object.assign(stats, { mtimeNs: 0n, ctimeNs: 0n }))
    const profile = openProfile(profileRoot())
    await profile.mustSave('Warm')
    profile.elsewhere(CHANGE_OTHER_CARD)
    profile.resetWork()
    await profile.mustCreate('idea-new')
    expect(profile.work).toEqual({ documentReads: 1, historyAudits: 1 })
    expect(await profile.otherCardText()).toBe('Changed elsewhere')
  })

  it('reads a Card that another connection changed between the authorization and the commit', async () => {
    const profile = openProfile(profileRoot())
    await profile.mustSave('Warm')
    const authorization = await profile.mustAuthorize('idea-new')
    profile.elsewhere(CHANGE_OTHER_CARD)
    profile.resetWork()
    expect((await profile.createBoard(authorization)).ok).toBe(true)
    expect(profile.work).toEqual({ documentReads: 1, historyAudits: 1 })
    expect(await profile.otherCardText()).toBe('Changed elsewhere')
  })

  it('sees an authorization that another connection added or removed', async () => {
    const profile = openProfile(profileRoot())
    await profile.mustSave('Warm')
    profile.elsewhere(`
INSERT INTO profile_gui_idea_authorizations VALUES (
  'authorization-elsewhere', '${PROFILE_ID}', 2, 'idea-new', 'board:idea-new',
  '${FIRST_MINUTE}', '${FIRST_EXPIRY}', NULL, NULL
)`)
    const authorization = await profile.mustAuthorize('idea-new', { createdAt: SECOND_MINUTE })
    expect(authorization.authorizationId).toBe('authorization-elsewhere')
    profile.elsewhere('DELETE FROM profile_gui_idea_authorizations')
    expect(await profile.createBoard(authorization)).toMatchObject({
      ok: false, code: 'invalid', currentRevision: 2,
    })
  })

  it.each([
    ['a new authorization', false],
    ['a replacement authorization', true],
  ])('keeps nothing from %s whose transaction rolled back', async (_name, replaces) => {
    const profile = openProfile(profileRoot())
    await profile.mustSave('Warm')
    if (replaces) await profile.mustAuthorize('idea-new', { authorizationId: 'authorization-old' })
    const before = profile.authorizationRows()
    const request = { createdAt: NINTH_MINUTE, expiresAt: NINTH_EXPIRY }

    profile.failNextWriteBeforeItCommits()
    expect(await profile.authorize('idea-new', request)).toMatchObject({ ok: false, code: 'internal' })
    expect(profile.authorizationRows()).toEqual(before)

    profile.resetWork()
    const authorization = await profile.mustAuthorize('idea-new', request)
    expect(profile.work).toEqual({ documentReads: 1, historyAudits: 1 })
    expect(profile.authorizationRows()).toEqual([
      expect.objectContaining({ authorization_id: authorization.authorizationId }),
    ])
    expect((await profile.createBoard(authorization, NINTH_MINUTE)).ok).toBe(true)
    expect(await profile.boardIds()).toContain('idea-new')
  })

  it.each([
    ['times', `expires_at = '${NINTH_EXPIRY}'`],
    ['base revision', 'base_revision = 1'],
    ['use', `consumed_revision = 1, consumed_idempotency_key = 'key-elsewhere'`],
  ])('refuses to create a Board when a trigger altered the saved %s', async (_name, assignment) => {
    const profile = openProfile(profileRoot())
    await profile.mustSave('Warm')
    profile.elsewhere(`
CREATE TRIGGER alter_authorization AFTER INSERT ON profile_gui_idea_authorizations BEGIN
  UPDATE profile_gui_idea_authorizations SET ${assignment}
  WHERE authorization_id = NEW.authorization_id;
END`)
    const authorization = await profile.mustAuthorize('idea-new')
    expect(await profile.createBoard(authorization)).toMatchObject({ ok: false })
    expect(await profile.boardIds()).toEqual(['idea-active', 'idea-other'])
  })

  it('shows a Card that a trigger from an earlier session changed while a Board was authorized', async () => {
    const root = profileRoot()
    const first = openProfile(root)
    first.elsewhere(`
CREATE TRIGGER change_card AFTER INSERT ON profile_gui_idea_authorizations BEGIN
  ${CHANGE_OTHER_CARD};
END`)
    first.close()
    const reopened = openProfile(root)
    expect(await reopened.otherCardText()).toBe('Second Board')
    await reopened.mustAuthorize('idea-new')
    expect(await reopened.otherCardText()).toBe('Changed elsewhere')
  })

  it('authorizes a Board id that SQLite cannot store and creates nothing', async () => {
    const profile = openProfile(profileRoot())
    await profile.mustSave('Warm')
    const authorization = await profile.mustAuthorize('idea-\ud800')
    expect(await profile.createBoard(authorization)).toMatchObject({ ok: false })
    expect(await profile.boardIds()).toEqual(['idea-active', 'idea-other'])
  })

  it.each([
    ['the database file', ''],
    ['the write-ahead log', '-wal'],
  ])('reads the whole Profile for every new Board after another program wrote %s', async (_name, suffix) => {
    const profile = openProfile(profileRoot())
    await profile.mustSave('Warm')
    const authorization = await profile.mustAuthorize('idea-new')
    await profile.rewriteFile(suffix)
    profile.resetWork()
    expect((await profile.createBoard(authorization)).ok).toBe(true)
    expect(profile.work).toEqual({ documentReads: 1, historyAudits: 1 })
    await profile.rewriteFile(suffix)
    profile.resetWork()
    await profile.mustCreate('idea-next')
    expect(profile.work).toEqual({ documentReads: 2, historyAudits: 2 })
    profile.resetWork()
    await profile.mustCreate('idea-last')
    expect(profile.work).toEqual({ documentReads: 2, historyAudits: 2 })
  })

  it.each(['authorization', 'commit'])('refuses a Profile file that another program damaged before the %s', async (step) => {
    const profile = openProfile(profileRoot(), 1, { pageCache: 1 })
    await profile.mustSave('Warm')
    const authorization = await profile.mustAuthorize('idea-new')
    await profile.damageFile()
    expect(step === 'commit'
      ? await profile.createBoard(authorization)
      : await profile.authorize('idea-next')).toMatchObject(CORRUPT)
  })

  it('reads the whole Profile again after another program wrote its file and restored the time', async () => {
    const root = profileRoot()
    openProfile(root).close()
    const time = new Date(SEEDED_AT)
    fs.utimesSync(path.join(root, 'profile.sqlite'), time, time)
    const reopened = openProfile(root)
    await reopened.mustSave('Warm')
    await reopened.rewriteFile('', (bytes) => bytes, true)
    reopened.resetWork()
    await reopened.mustCreate('idea-new')
    expect(reopened.work).toEqual({ documentReads: 2, historyAudits: 2 })
  })

  it('reads the whole Profile again after another program wrote its file on a disk without change times', async () => {
    replaceFileTimes((stats) => Object.assign(stats, { ctimeNs: 0n }))
    const profile = openProfile(profileRoot())
    await profile.mustSave('Warm')
    await profile.rewriteFile('')
    profile.resetWork()
    await profile.mustCreate('idea-new')
    expect(profile.work).toEqual({ documentReads: 2, historyAudits: 2 })
  })

  it('refuses a damaged Profile file after an ordinary save did not notice it', async () => {
    const profile = openProfile(profileRoot(), 1, { pageCache: 1 })
    await profile.mustSave('Warm')
    await profile.damageFile()
    await profile.mustSave('After the damage')
    expect(await profile.authorize('idea-new')).toMatchObject(CORRUPT)
  })

  it('refuses a damaged Profile file after a recovery copy did not notice it', async () => {
    const root = profileRoot()
    const profile = openProfile(root, 1, { pageCache: 1 })
    await profile.mustSave('Warm')
    await profile.damageFile()
    await profile.backup(path.join(root, 'copy.sqlite'))
    expect(await profile.authorize('idea-new')).toMatchObject(CORRUPT)
  })

  it('keeps the verified Profile after its own recovery copy', async () => {
    const root = profileRoot()
    const profile = openProfile(root)
    await profile.mustSave('Warm')
    await profile.backup(path.join(root, 'copy.sqlite'))
    profile.resetWork()
    await profile.mustCreate('idea-new')
    expect(profile.work).toEqual({ documentReads: 0, historyAudits: 0 })
  })

  it.each(['while the Profile is open', 'from the start'])('reads the whole Profile again when its file times are unknown %s', async (when) => {
    const root = profileRoot()
    if (when === 'from the start') hideFileTimes()
    const profile = openProfile(root)
    await profile.mustSave('Warm')
    if (when !== 'from the start') hideFileTimes()
    profile.resetWork()
    await profile.mustCreate('idea-new')
    expect(profile.work).toEqual({ documentReads: 2, historyAudits: 2 })
  })

  it('returns the unexpired authorization for a repeated request', async () => {
    const profile = openProfile(profileRoot())
    const first = await profile.mustAuthorize('idea-new')
    expect(await profile.authorize('idea-new')).toEqual({ ok: true, value: first })
    expect(await profile.authorize('idea-new', {
      authorizationId: 'authorization-later', createdAt: SECOND_MINUTE,
    })).toEqual({ ok: true, value: first })
    expect(profile.authorizationRows()).toHaveLength(1)
    expect((await profile.createBoard(first)).ok).toBe(true)
  })

  it('replaces an expired authorization and refuses the old one', async () => {
    const profile = openProfile(profileRoot())
    const old = await profile.mustAuthorize('idea-new', { authorizationId: 'authorization-old' })
    const invalid = { ok: false, code: 'invalid', currentRevision: 1 }
    expect(await profile.createBoard(old, NINTH_MINUTE)).toMatchObject({ ok: false, code: 'invalid' })

    const request = { createdAt: NINTH_MINUTE, expiresAt: NINTH_EXPIRY }
    expect(await profile.authorize('idea-new', { ...request, authorizationId: 'authorization-old' }))
      .toMatchObject(invalid)
    profile.resetWork()
    const replacement = await profile.mustAuthorize('idea-new', request)
    expect(replacement).toMatchObject({ ...request, authorizationId: 'authorization:idea-new' })
    expect(profile.authorizationRows()).toHaveLength(1)
    expect(await profile.createBoard(old)).toMatchObject(invalid)
    expect((await profile.createBoard(replacement, NINTH_MINUTE)).ok).toBe(true)
    expect(profile.work).toEqual({ documentReads: 0, historyAudits: 0 })
  })

  it('replaces an authorization that an ordinary save made stale', async () => {
    const profile = openProfile(profileRoot())
    const stale = await profile.mustAuthorize('idea-new', { authorizationId: 'authorization-old' })
    await profile.mustSave('Moved on')
    expect(await profile.createBoard(stale)).toMatchObject({ ok: false, code: 'invalid' })
    const current = await profile.mustAuthorize('idea-new', { createdAt: SECOND_MINUTE })
    expect(current).toMatchObject({ authorizationId: 'authorization:idea-new', baseRevision: 2 })
    expect((await profile.createBoard(current, SECOND_MINUTE)).ok).toBe(true)
  })

  it('refuses an authorization for another Profile, revision, Board or time', async () => {
    const profile = openProfile(profileRoot())
    await profile.mustAuthorize('idea-new', { createdAt: SECOND_MINUTE })
    const invalid = { ok: false, code: 'invalid', currentRevision: 1 }
    const before = profile.authorizationRows()
    profile.resetWork()
    expect(await profile.authorize('idea-next', { profileId: 'profile-else' })).toMatchObject(invalid)
    expect(await profile.authorize('idea-next', { baseRevision: 0 })).toMatchObject(invalid)
    expect(await profile.authorize('idea-other')).toMatchObject(invalid)
    expect(await profile.authorize('idea-next', { authorizationId: 'authorization:idea-new' }))
      .toMatchObject(invalid)
    expect(await profile.authorize('idea-new', { authorizationId: 'authorization-early' }))
      .toMatchObject(invalid)
    const malformed = await profile.authorize('idea-next', { boardId: 'board:idea-new' })
    expect(malformed).toMatchObject({ ok: false, code: 'invalid' })
    expect(malformed).not.toHaveProperty('currentRevision')
    expect(profile.authorizationRows()).toEqual(before)
    expect(profile.work).toEqual({ documentReads: 0, historyAudits: 0 })
    await profile.mustCreate('idea-next')
  })

  it('refuses to authorize a Board again after its authorization was used', async () => {
    const profile = openProfile(profileRoot())
    const used = await profile.mustAuthorize('idea-new')
    expect((await profile.createBoard(used)).ok).toBe(true)
    expect(await profile.createBoard(used)).toMatchObject({ ok: false, code: 'invalid' })
    expect(await profile.authorize('idea-new')).toMatchObject({
      ok: false, code: 'invalid', currentRevision: 2,
    })
    await profile.mustDelete('idea-new')
    expect(await profile.authorize('idea-new', {
      authorizationId: 'authorization-again', createdAt: NINTH_MINUTE, expiresAt: NINTH_EXPIRY,
    })).toMatchObject({ ok: false, code: 'invalid', currentRevision: 3 })
  })

  for (const damage of Object.keys(DAMAGE)) {
    it(`refuses ${damage} made by another connection wherever an ordinary save does`, async () => {
      const ordinary = openProfile(profileRoot())
      await ordinary.mustCreate('idea-earlier')
      ordinary.elsewhere(DAMAGE[damage]!)
      expect(await ordinary.save('After the damage')).toMatchObject(CORRUPT)

      const before = openProfile(profileRoot())
      await before.mustCreate('idea-earlier')
      before.elsewhere(DAMAGE[damage]!)
      expect(await before.authorize('idea-new')).toMatchObject(CORRUPT)

      const between = openProfile(profileRoot())
      await between.mustCreate('idea-earlier')
      const authorization = await between.mustAuthorize('idea-new')
      between.elsewhere(DAMAGE[damage]!)
      expect(await between.createBoard(authorization)).toMatchObject(CORRUPT)
    })
  }
})

function profileRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-board-create-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function openProfile(root: string, openedAtRevision = 1, { pageCache = 0 } = {}) {
  const databasePath = path.join(root, 'profile.sqlite')
  const sidecarPath = `${databasePath}.owner.sqlite`
  const sidecar = openSqliteExclusiveRuntime(sidecarPath)
  sidecar.exec(`
CREATE TABLE IF NOT EXISTS profile_owner_generation (
  identity INTEGER PRIMARY KEY CHECK (identity = 1),
  generation INTEGER NOT NULL CHECK (generation >= 1),
  owner_token TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  acquired_at TEXT NOT NULL
);
INSERT OR IGNORE INTO profile_owner_generation VALUES (
  1, 1, '${'synthetic-owner-token-'.repeat(4)}', 'owner-board-create', '${SEEDED_AT}'
);
`)
  const ownershipCapability = issueSqliteProfileOwnershipCapability({
    profileDatabasePath: databasePath,
    sidecarPath,
    sidecarRuntime: sidecar,
  })
  const work = { documentReads: 0, historyAudits: 0 }
  let failNextWrite = false
  const store = createSqliteProfileRevisionStore({
    databasePath,
    ownershipCapability,
    seed: seedSnapshot(),
    openRuntime: (location) => watchRuntime(openWithPageCache(location, pageCache), (sql) => {
      if (/created_revision[^]*FROM profile_records[^]*ORDER BY kind/.test(sql)) work.documentReads += 1
      if (sql.includes('COUNT(*) AS count FROM profile_gui_idea_authorizations')) work.historyAudits += 1
    }, () => {
      if (!failNextWrite) return
      failNextWrite = false
      throw new Error('Synthetic failure before the commit')
    }),
  })
  const adapter = createSqliteProfileGuiProjectionAdapter({
    store: () => store,
    blobStore: createSqliteProfileBlobStore({ profileDatabasePath: databasePath, ownershipCapability }),
  })
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    store.close()
    sidecar.close()
  }
  cleanups.push(close)

  let ideas: IdeaSummary[] = seedSnapshot().ideas
  let generation = 0
  let revision = openedAtRevision
  const snapshot = async () => {
    const result = await store.snapshot()
    if (!result.ok) throw new Error(`Synthetic Profile is unreadable: ${result.code}`)
    return result.value
  }
  const commit = async (
    projection: Readonly<{ activeIdeaId: string; ideas: IdeaSummary[]; boardReplacements: Record<string, SavedBoard> }>,
    committedAt: string,
    ordinaryNewIdeas: readonly GuiOrdinaryNewIdeaAuthorization[] = [],
  ) => {
    generation += 1
    const result = await adapter.commitGuiProjection({
      generation,
      expectedRevision: revision,
      clientTxnId: `txn-${revision}-${generation}`,
      idempotencyKey: `key-${revision}-${generation}`,
      committedAt,
      context: { trustedActorId: 'actor-board-create', ordinaryNewIdeas },
      projection: {
        projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
        profileId: PROFILE_ID,
        userModTemplates: [],
        profileSettings: [],
        newModOrigins: {},
        ...projection,
      },
    })
    if (result.ok) {
      ideas = projection.ideas
      revision = result.value.revision
    }
    return result
  }
  const profile = {
    work,
    close,
    resetWork() {
      work.documentReads = 0
      work.historyAudits = 0
    },
    failNextWriteBeforeItCommits() {
      failNextWrite = true
    },
    elsewhere(sql: string) {
      const connection = new DatabaseSync(databasePath, { enableForeignKeyConstraints: false })
      try {
        connection.exec(sql)
      } finally {
        connection.close()
      }
    },
    async rewriteFile(suffix: string, rewrite = (bytes: Buffer) => bytes, restoreTime = false) {
      await laterThanTheLastWrite()
      const file = `${databasePath}${suffix}`
      const { atime, mtime } = fs.statSync(file)
      writeFileSync(file, rewrite(readFileSync(file)), { flag: 'r+' })
      if (restoreTime) fs.utimesSync(file, atime, mtime)
    },
    async damageFile() {
      for (const suffix of ['', '-wal']) {
        await profile.rewriteFile(suffix, (bytes) => Buffer.from(
          bytes.toString('latin1').replaceAll('"Second Board"', 'XSecond Board"'),
          'latin1',
        ))
      }
    },
    backup: (destination: string) => store.createStandaloneBackup(destination),
    authorizationRows() {
      const connection = new DatabaseSync(databasePath, { readOnly: true })
      try {
        return connection.prepare('SELECT * FROM profile_gui_idea_authorizations ORDER BY authorization_id').all()
      } finally {
        connection.close()
      }
    },
    authorize(ideaId: string, changes: Partial<GuiOrdinaryNewIdeaAuthorization> = {}) {
      return store.issueGuiOrdinaryIdeaAuthorization({
        authorizationId: `authorization:${ideaId}`,
        profileId: PROFILE_ID,
        baseRevision: revision,
        ideaId,
        boardId: `board:${ideaId}`,
        createdAt: FIRST_MINUTE,
        expiresAt: FIRST_EXPIRY,
        ...changes,
      })
    },
    async mustAuthorize(ideaId: string, changes: Partial<GuiOrdinaryNewIdeaAuthorization> = {}) {
      const result = await profile.authorize(ideaId, changes)
      if (!result.ok) throw new Error(`Synthetic Board was not authorized: ${result.code}`)
      return result.value
    },
    createBoard(authorization: GuiOrdinaryNewIdeaAuthorization, committedAt = authorization.createdAt) {
      return commit({
        activeIdeaId: authorization.ideaId,
        ideas: [
          ...ideas.filter((candidate) => candidate.id !== authorization.ideaId),
          idea(authorization.ideaId, 'New', authorization.createdAt),
        ],
        boardReplacements: { [authorization.ideaId]: board([], authorization.createdAt) },
      }, committedAt, [authorization])
    },
    async mustCreate(ideaId: string) {
      const result = await profile.createBoard(await profile.mustAuthorize(ideaId))
      if (!result.ok) throw new Error(`Synthetic Board was not created: ${result.code}`)
    },
    save(text: string) {
      return commit({
        activeIdeaId: 'idea-active',
        ideas,
        boardReplacements: { 'idea-active': board([note('active', text)], SEEDED_AT) },
      }, FIRST_MINUTE)
    },
    async mustSave(text: string) {
      const result = await profile.save(text)
      if (!result.ok) throw new Error(`Synthetic save failed: ${result.code}`)
    },
    async mustDelete(ideaId: string) {
      const result = await commit({
        activeIdeaId: 'idea-active',
        ideas: ideas.filter((candidate) => candidate.id !== ideaId),
        boardReplacements: {},
      }, SECOND_MINUTE)
      if (!result.ok) throw new Error(`Synthetic Board was not deleted: ${result.code}`)
    },
    async boardIds() {
      return Object.keys((await snapshot()).boards).sort()
    },
    async otherCardText() {
      return (await snapshot()).boards['idea-other']!.cards[0]!.blocks[0]!.text
    },
  }
  return profile
}

function hideFileTimes(): void {
  replaceFileTimes((stats, file) => {
    if (file.endsWith('-wal')) throw new Error('Synthetic file time failure')
    return stats
  })
}

function replaceFileTimes(replace: (stats: object, file: string) => object): void {
  const { statSync } = fs
  const replaced = vi.spyOn(fs, 'statSync').mockImplementation(((file: string, options: never) => (
    replace(statSync(file, options), String(file))
  )) as never)
  syncBuiltinESMExports()
  cleanups.push(() => {
    replaced.mockRestore()
    syncBuiltinESMExports()
  })
}

function openWithPageCache(location: string, pages: number): SqliteRuntime {
  const runtime = openSqliteRuntime(location)
  if (pages > 0) runtime.exec(`PRAGMA cache_size = ${pages}`)
  return runtime
}

function laterThanTheLastWrite(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20))
}

function watchRuntime(
  runtime: SqliteRuntime,
  onStatement: (sql: string) => void,
  beforeWriteCommits: () => void,
): SqliteRuntime {
  const watched: SqliteRuntime = {
    ...runtime,
    prepare(sql) {
      onStatement(sql)
      return runtime.prepare(sql)
    },
    transaction: (mode, operation) => runtime.transaction(mode, () => {
      const result = operation(watched)
      if (mode === 'write') beforeWriteCommits()
      return result
    }),
  }
  return watched
}

function seedSnapshot(): ProfileSnapshot {
  return {
    profileId: PROFILE_ID,
    revision: 1,
    versions: PROFILE_CONTRACT_VERSIONS,
    activeIdeaId: 'idea-active',
    ideas: [idea('idea-active', 'Active', SEEDED_AT), idea('idea-other', 'Other', SEEDED_AT)],
    boards: {
      'idea-active': board([note('active', 'First Board')], SEEDED_AT),
      'idea-other': board([note('other', 'Second Board')], SEEDED_AT),
    },
    modTemplates: [],
    modInstances: [],
    profileSettings: [],
    migrationLedger: [],
    recoveryPoints: [],
    compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
  }
}

function idea(id: string, name: string, at: string): IdeaSummary {
  return { id, name, createdAt: at, updatedAt: at, lastOpenedAt: at }
}

function note(id: string, text: string): SavedBoard['cards'][number] {
  return {
    id: `card-${id}`,
    kind: 'note',
    position: { x: 0, y: 0 },
    blocks: [{ id: `block-${id}`, text, kind: 'line' }],
  }
}

function board(cards: SavedBoard['cards'], updatedAt: string): SavedBoard {
  return { version: 1, cards, connections: [], outputs: [], runs: [], updatedAt }
}
