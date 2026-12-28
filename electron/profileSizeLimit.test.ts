import { randomBytes } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Card, CardAsset, FollowUpThread, IntentLogEvent, SavedBoard } from '../src/graph/types'
import { unavailableAssetUrl } from '../src/graph/unreadable'
import { createSeedMod } from '../src/mods'
import { createCompleteProfileFixture } from '../src/persistence/fixtures/profileLogicalProjectionFixture'
import { hydrateProfileLogicalDocument, projectProfileSnapshot } from '../src/persistence/profileLogicalProjection'
import { createDirectProfileModInstance } from '../src/persistence/profileModRecords'
import { PROFILE_ROOM_BYTES, profileRoomUsed } from '../src/persistence/profileRoom'
import { useProfile020, type OpenedProfile } from './fixtures/profile020'
import { acquireSqliteProfileOwner } from './sqliteProfileOwnerCoordinator'
import { keepProfileOpenable, measureProfileRoom, profileOpenedBytes } from './sqliteProfileRoom'
import { openSqliteRuntime } from './sqliteRuntime'

vi.mock('../src/persistence/profileRoom', async (original) => ({
  ...await original<typeof import('../src/persistence/profileRoom')>(),
  PROFILE_ROOM_BYTES: { largeSave: 0, anySave: 0, opens: 0 },
  PROFILE_LARGE_SAVE_BYTES: 50_000,
  PROFILE_OPENING_MARGIN_BYTES: 0,
}))

const disk = vi.hoisted(() => ({ locked: false }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const statSync = (...args: Parameters<typeof fs.statSync>) => {
    if (disk.locked && String(args[0]).includes('.blobs')) throw new Error('locked')
    return fs.statSync(...args)
  }
  return { ...fs, statSync, default: { ...fs, statSync } }
})

const limits = PROFILE_ROOM_BYTES as { largeSave: number; anySave: number; opens: number }
const { filesFrom020, open } = useProfile020()
const at = '2026-07-19T00:00:00.000Z'

beforeEach(() => setLimits(1_000_000_000))

function setLimits(largeSave: number, anySave = largeSave + 100_000, opens = 0) {
  Object.assign(limits, { largeSave, anySave, opens })
}

function pdf(name: string, size: number): CardAsset {
  const bytes = randomBytes(size)
  bytes.write('%PDF-1.4\n', 0, 'latin1')
  return {
    id: `${name}-file`, kind: 'file', name: `${name}.pdf`, mimeType: 'application/pdf', size, createdAt: at,
    dataUrl: `data:application/pdf;base64,${bytes.toString('base64')}`,
  }
}

const note = (id: string, text: string, assets?: CardAsset[]): Card => ({
  id, kind: 'note', position: { x: 0, y: 4_000 }, blocks: [{ id: `${id}-text`, text }], ...(assets ? { assets } : {}),
})
const adding = (...cards: Card[]) => (saved: SavedBoard): SavedBoard => ({ ...saved, cards: [...saved.cards, ...cards] })

function savedRoom(root: string): number {
  const runtime = openSqliteRuntime(path.join(root, 'profile.sqlite'))
  try {
    return measureProfileRoom(runtime, path.join(root, 'profile.sqlite'))
  } finally {
    runtime.close()
  }
}

async function measured(
  prepare: (eido: OpenedProfile) => Promise<unknown> = (eido) => eido.saveBoard(adding(note('before', 'typed'))),
) {
  const root = filesFrom020()
  const eido = await open(root)
  await prepare(eido)
  await eido.close()
  return { root, used: savedRoom(root) }
}

const agentNote = (revision: number, body: string) => ({
  transport: 'cli' as const,
  actor: { client: 'eido-test', sessionId: 'size-limit' },
  request: {
    version: 1, schemaVersion: 1, expectedRevision: revision, idempotencyKey: `agent-${revision}`, dryRun: false,
    commands: [{
      version: 1, id: 'create', name: 'card.create',
      payload: { ideaId: 'idea-main', kind: 'note', position: { x: 10, y: 20 }, body },
    }],
  },
}) as never

it('refuses a large save past the limit, keeps what was saved, and still takes small edits', async () => {
  const { root, used } = await measured()
  setLimits(used + 150_000)
  const eido = await open(root)
  const revision = await eido.currentRevision()
  await expect(eido.saveBoard(adding(note('big', 'has a file', [pdf('big', 200_000)]))))
    .rejects.toThrow('idea-remap-too-large')
  expect(await eido.currentRevision()).toBe(revision)
  expect((await eido.board()).cards.some(({ id }) => id === 'big')).toBe(false)

  await eido.saveBoard(adding(note('fits', 'has a file', [pdf('fits', 80_000)])))
  await expect(eido.saveBoard(adding(note('again', 'has a file', [pdf('again', 80_000)]))))
    .rejects.toThrow('idea-remap-too-large')
  await eido.saveBoard(adding(note('small', 'typed later')))
  expect((await eido.board()).cards.map(({ id }) => id)).toEqual(expect.arrayContaining(['fits', 'small']))
})

it('counts text more than files, because opening text needs more memory than opening files', async () => {
  const { root, used } = await measured()
  setLimits(used + 250_000)
  const eido = await open(root)
  await expect(eido.saveBoard(adding(note('long', 'w'.repeat(100_000))))).rejects.toThrow('idea-remap-too-large')
  await eido.saveBoard(adding(note('file', 'x', [pdf('file', 100_000)])))
})

it('takes small edits past the large save limit until the last limit', async () => {
  const { root, used } = await measured()
  setLimits(used - 1, used + 30_000)
  const eido = await open(root)
  await eido.saveBoard(adding(note('first', 'typed')))
  await expect(eido.saveBoard(adding(note('second', 'w'.repeat(15_000))))).rejects.toThrow('idea-remap-too-large')
  expect((await eido.board()).cards.some(({ id }) => id === 'first')).toBe(true)
})

it('lets a Profile that is already past every limit open and become smaller, but not larger', async () => {
  const { root, used } = await measured((eido) => eido.saveBoard(adding(note('long', 'w'.repeat(200_000)))))
  setLimits(used - 100_000, used - 50_000)
  const eido = await open(root)
  await expect(eido.saveBoard(adding(note('more', 'typed')))).rejects.toThrow('idea-remap-too-large')
  await eido.saveBoard((saved) => ({
    ...saved, cards: saved.cards.map((card) => card.id === 'long' ? note('long', 'w'.repeat(190_000)) : card),
  }))
  expect((await eido.board()).cards.find(({ id }) => id === 'long')?.blocks[0]?.text).toHaveLength(190_000)
})

it('refuses an Agent edit, a copied Board and an import that are too large', async () => {
  const source = await open(filesFrom020())
  await source.saveBoard(adding(note('long', 'w'.repeat(100_000))))
  const exported = path.join(filesFrom020(), 'board.zip')
  const revision = await source.currentRevision()
  await source.ok('export-idea-closure', {
    request: { version: 1, operationId: 'export', expectedRevision: revision, sourceIdeaId: 'idea-main' },
    destinationPath: exported,
  } as never)

  const { root, used } = await measured((eido) => eido.saveBoard(adding(note('long', 'w'.repeat(100_000)))))
  setLimits(used + 60_000)
  const eido = await open(root)
  const before = await eido.hydrate()
  const names = before.ideas.map(({ name }) => name)
  await expect(eido.ok('apply-agent-command-batch', agentNote(before.revision, 'w'.repeat(30_000))))
    .rejects.toThrow('idea-remap-too-large')
  await expect(eido.ok('duplicate-idea', {
    request: {
      version: 1, operationId: 'copy', idempotencyKey: 'copy', expectedRevision: before.revision, sourceIdeaId: 'idea-main',
    },
  } as never)).rejects.toThrow('idea-remap-too-large')
  await expect(eido.ok('import-idea-closure', {
    request: { version: 1, operationId: 'import', idempotencyKey: 'import', expectedRevision: before.revision },
    sourcePath: exported,
  } as never)).rejects.toThrow('idea-remap-too-large')

  const after = await eido.hydrate()
  expect(after.revision).toBe(before.revision)
  expect(after.ideas.map(({ name }) => name)).toEqual(names)
  await eido.ok('apply-agent-command-batch', agentNote(before.revision, 'fits'))
  expect(JSON.stringify((await eido.board()).cards)).toContain('fits')
})

it('lets only the app use the spare room past the last limit', async () => {
  const { root, used } = await measured()
  setLimits(used - 1, used - 1, 1_000_000_000)
  const eido = await open(root)
  await expect(eido.ok('apply-agent-command-batch', agentNote(await eido.currentRevision(), 'typed')))
    .rejects.toThrow('idea-remap-too-large')
  await eido.saveBoard(adding(note('typed', 'typed')))
  expect((await eido.board()).cards.some(({ id }) => id === 'typed')).toBe(true)
})

it('counts files in the size that opens, but not files that are missing from the disk', async () => {
  const { root } = await measured((eido) => eido.saveBoard(adding(note('file', 'x', [pdf('file', 1_000_001)]))))
  setLimits(0, 0, 1_000_000)
  const withFiles = await open(root)
  await expect(withFiles.saveBoard(adding(note('typed', 'typed')))).rejects.toThrow('idea-remap-too-large')
  await withFiles.close()
  rmSync(path.join(root, 'profile.sqlite.blobs', 'sha256'), { recursive: true })
  const eido = await open(root)
  await eido.saveBoard(adding(note('typed', 'typed')))
  expect((await eido.board()).cards.some(({ id }) => id === 'typed')).toBe(true)
})

it('counts the exact size that opens, with and without missing files', () => {
  const { snapshot, projectAsset, hydrateAsset } = createCompleteProfileFixture()
  const ideas = snapshot.ideas.map((idea) => ({ ...idea, name: 'caf\u00e9 \u677f \u{1f600}'.repeat(20) }))
  const document = projectProfileSnapshot({ ...snapshot, ideas }, projectAsset)
  const sizeOpened = (hydrate: typeof hydrateAsset) => Buffer.byteLength(JSON.stringify(
    hydrateProfileLogicalDocument(document, hydrate),
  ))
  const missing = new Set<string>()
  const opened = sizeOpened((file) => {
    missing.add(`${file.sha256}:${file.size}`)
    return hydrateAsset(file)
  })
  expect(missing.size).toBeGreaterThan(0)
  expect(profileOpenedBytes(document, new Set())).toBe(opened)
  expect(profileOpenedBytes(document, missing)).toBe(sizeOpened((file) => ({
    ...hydrateAsset(file), dataUrl: unavailableAssetUrl(file.sha256),
  })))
})

const deletedNote = (id: string, file: CardAsset): IntentLogEvent => ({
  id: `event-${id}`, type: 'card.deleted', at: '2027-01-01T00:00:00.000Z', actorId: 'eido-gui', cardId: id,
  data: { card: note(id, 'x', [file]), connections: [] },
}) as unknown as IntentLogEvent

const replyWith = ({ kind, name, mimeType, dataUrl }: CardAsset) => ({
  messages: [{
    id: 'reply', role: 'user', text: 'look', createdAt: at, status: 'complete',
    inputs: [{ sourceId: 'source', title: name, text: 'look', fingerprint: 'f', assets: [{ kind, name, mimeType, dataUrl }] }],
  }],
}) as unknown as FollowUpThread

it.each<[string, (saved: SavedBoard) => SavedBoard]>([
  ['text', adding(note('long', 'w \u2014 '.repeat(200_000)))],
  ['files on Cards', adding(note('file', 'x', [pdf('file', 1_000_001)]))],
  ['files of deleted Cards', (saved) => ({
    ...saved, intentLog: [...saved.intentLog ?? [], deletedNote('gone', pdf('gone', 1_000_001))],
  })],
  ['files in replies', (saved) => ({
    ...saved,
    outputs: saved.outputs.map((output, index) => index > 0 ? output : {
      ...output,
      versions: output.versions.map((version, place) => place > 0
        ? version
        : { ...version, followUpThread: replyWith(pdf('sent', 1_000_001)) }),
    }),
  })],
])('measures %s as the app does', async (_what, change) => {
  const root = filesFrom020()
  const eido = await open(root)
  const small = await eido.hydrate()
  await eido.saveBoard(change)
  const large = await eido.hydrate()
  await eido.close()
  const added = profileRoomUsed(large) - profileRoomUsed(small)
  const { used } = await measured(async () => undefined)
  expect(added).toBeGreaterThan(1_300_000)
  expect((savedRoom(root) - used) / added).toBeCloseTo(1, 1)
})

it('still measures a Profile that has damaged records', async () => {
  const { root, used } = await measured()
  const database = new DatabaseSync(path.join(root, 'profile.sqlite'))
  const damage = database.prepare('UPDATE profile_records SET payload_json = ? WHERE kind = ?')
  damage.run('{"size":', 'logical-asset')
  damage.run('{"assets":[', 'intent-event')
  damage.run('{"image":"data:', 'card')
  database.close()
  expect(savedRoom(root)).toBeGreaterThan(0)
  expect(savedRoom(root)).toBeLessThan(used)
})

it('does not count files that are missing from the disk, because they open as empty', async () => {
  const { root, used } = await measured((eido) => eido.saveBoard((saved) => ({
    ...adding(note('file', 'x', [pdf('file', 1_000_001)]))(saved),
    intentLog: [...saved.intentLog ?? [], deletedNote('gone', pdf('gone', 1_000_001))],
  })))
  rmSync(path.join(root, 'profile.sqlite.blobs', 'sha256'), { recursive: true })
  expect(used - savedRoom(root)).toBeGreaterThan(2_600_000)
  setLimits(200_000)
  const eido = await open(root)
  await eido.saveBoard(adding(note('typed', 'typed later')))
  expect((await eido.board()).cards.some(({ id }) => id === 'typed')).toBe(true)
})

it.each([9_000_000_000_000_000, 1e300, 99_999_999_999, -5])('opens a Profile that has a damaged file size of %s', async (size) => {
  const { root, used } = await measured((eido) => eido.saveBoard(adding(note('file', 'x', [pdf('file', 100_000)]))))
  const database = new DatabaseSync(path.join(root, 'profile.sqlite'))
  database.prepare("UPDATE profile_records SET payload_json = json_set(payload_json, '$.size', ?) WHERE kind = 'logical-asset'")
    .run(size)
  database.close()
  expect(savedRoom(root)).toBeLessThan(used)
})

type Step = (sql: string) => void

async function saveInOneGo(
  { root }: { root: string },
  use: (save: (steps: (step: Step) => void) => void) => void,
) {
  const databasePath = path.join(root, 'profile.sqlite')
  const runtime = openSqliteRuntime(databasePath)
  try {
    measureProfileRoom(runtime, databasePath)
    const { profile_id: profileId, current_revision: opened } = runtime.prepare(
      'SELECT profile_id, current_revision FROM profile_meta',
    ).get() as { profile_id: string; current_revision: number }
    use((steps) => runtime.transaction('write', (connection) => {
      connection.exec('PRAGMA defer_foreign_keys = ON')
      let fromRevision = opened
      steps((sql) => {
        const revision = fromRevision + 1
        connection.exec(sql.replaceAll('$next', String(revision)))
        keepProfileOpenable(connection, { profileId, fromRevision, revision })
        fromRevision = revision
      })
      throw new Error('disk full')
    }))
  } finally {
    runtime.close()
  }
}

const profileWith = (text: string) => `UPDATE profile_records SET updated_revision = $next,
  payload_json = json_set(payload_json, '$.more', '${text}') WHERE kind = 'profile'`

it.each([1, 2, 3, 6])('does not trust the sizes of a save that failed after %i steps', async (count) => {
  const prepared = await measured((eido) => eido.saveBoard(adding(note('long', 'w'.repeat(200_000)))))
  setLimits(prepared.used - 1, prepared.used + 1_000)
  await saveInOneGo(prepared, (save) => {
    expect(() => save((step) => {
      step("DELETE FROM profile_records WHERE payload_json LIKE '%wwwwwwww%'")
      for (let index = 1; index < count; index += 1) step(profileWith(`step ${index}`))
    })).toThrow('disk full')
    expect(() => save((step) => step(profileWith('w'.repeat(5_000))))).toThrow('too large')
  })
})

it('replaces the size of a failed save with the size of the next save', async () => {
  const prepared = await measured((eido) => eido.saveBoard(adding(note('long', 'w'.repeat(200_000)))))
  setLimits(prepared.used - 1, prepared.used + 1_000)
  const databasePath = path.join(prepared.root, 'profile.sqlite')
  const runtime = openSqliteRuntime(databasePath)
  try {
    measureProfileRoom(runtime, databasePath)
    const { profile_id: profileId, current_revision: opened } = runtime.prepare(
      'SELECT profile_id, current_revision FROM profile_meta',
    ).get() as { profile_id: string; current_revision: number }
    runtime.transaction('write', (connection) => {
      const step = (from: number, sql: string) => {
        connection.exec(sql.replaceAll('$next', String(from + 1)))
        keepProfileOpenable(connection, { profileId, fromRevision: from, revision: from + 1 })
      }
      connection.exec('PRAGMA defer_foreign_keys = ON; SAVEPOINT failed')
      step(opened, "DELETE FROM profile_records WHERE payload_json LIKE '%wwwwwwww%'")
      connection.exec('ROLLBACK TO failed')
      step(opened, profileWith('short'))
      expect(() => step(opened + 1, profileWith('w'.repeat(5_000)))).toThrow('too large')
      throw new Error('done')
    })
  } catch (error) {
    expect((error as Error).message).toBe('done')
  } finally {
    runtime.close()
  }
})

it('refuses a save on content that was not measured, and a save before any measure', async () => {
  const { root, used } = await measured()
  setLimits(used - 1, used - 1)
  const databasePath = path.join(root, 'profile.sqlite')
  const runtime = openSqliteRuntime(databasePath)
  const { profile_id: profileId } = runtime.prepare('SELECT profile_id FROM profile_meta').get() as { profile_id: string }
  try {
    const move = { profileId, fromRevision: 1_000, revision: 1_001 }
    expect(() => keepProfileOpenable(runtime, move)).toThrow('not measured')
    measureProfileRoom(runtime, databasePath)
    expect(() => keepProfileOpenable(runtime, move)).toThrow('too large')
  } finally {
    runtime.close()
  }
})

it('takes a save that writes a damaged file size again', async () => {
  const prepared = await measured((eido) => eido.saveBoard(adding(note('file', 'x', [pdf('file', 100_000)]))))
  await saveInOneGo(prepared, (save) => {
    expect(() => save((step) => step(`UPDATE profile_records SET updated_revision = $next,
      payload_json = json_set(payload_json, '$.size', 9000000000000000) WHERE kind = 'logical-asset'`))).toThrow('disk full')
  })
})

it('counts a missing file on every Card again when the file comes back', async () => {
  const file = pdf('shared', 300_000)
  const withFile = (id: string) => note(id, 'x', [{ ...file, id: `${id}-file` }])
  const { root, used } = await measured((eido) => eido.saveBoard(adding(...['a', 'b', 'c', 'd'].map(withFile))))
  rmSync(path.join(root, 'profile.sqlite.blobs', 'sha256'), { recursive: true })
  setLimits(used)
  const eido = await open(root)
  await expect(eido.saveBoard(adding(withFile('e')))).rejects.toThrow('idea-remap-too-large')
  await eido.close()
  await (await open(root)).saveBoard(adding(note('typed', 'typed later')))
})

it('counts a file that cannot be checked', async () => {
  const { root, used } = await measured((eido) => eido.saveBoard(adding(note('file', 'x', [pdf('file', 300_000)]))))
  disk.locked = true
  try {
    expect(savedRoom(root)).toBe(used)
  } finally {
    disk.locked = false
  }
})

it('measures a Mod twice, because the app holds it twice', async () => {
  const { snapshot } = createCompleteProfileFixture()
  const ideaId = snapshot.activeIdeaId
  const instance = createDirectProfileModInstance({
    boardRecordId: `board:${ideaId}`, cardId: 'heavy', instanceId: 'heavy-instance', createdAt: at,
    mod: { ...createSeedMod('switch', { title: 'Heavy' }), opaqueProvenance: { text: 'm'.repeat(1_000_000) } },
  })
  if (!instance.ok) throw new Error('Expected a Mod')
  const root = filesFrom020()
  const databasePath = path.join(root, 'mods', 'profile.sqlite')
  mkdirSync(path.dirname(databasePath))
  const board = snapshot.boards[ideaId]!
  const owner = acquireSqliteProfileOwner({
    databasePath,
    seed: {
      ...snapshot,
      boards: {
        ...snapshot.boards,
        [ideaId]: { ...board, cards: [...board.cards, { ...note('heavy', 'x'), kind: 'mod', modV2: instance.value.payload.mod }] },
      },
      modInstances: [...snapshot.modInstances, instance.value],
    },
  })
  if (!owner.ok) throw new Error('Expected a Profile')
  await owner.value.close()
  expect(savedRoom(path.dirname(databasePath))).toBeGreaterThan(5_000_000)
})
