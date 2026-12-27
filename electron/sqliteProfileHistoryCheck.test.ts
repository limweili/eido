import { mkdtempSync, rmSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Card, IntentLogEvent, SavedBoard } from '../src/graph/types'
import { GUI_PROFILE_PROJECTION_VERSION } from '../src/persistence/profileGuiProjection'
import {
  canonicalProfileJson,
  type ProfileRevisionDocument,
} from '../src/persistence/profileRevisionKernel'
import {
  PROFILE_CONTRACT_VERSIONS,
  type ProfileServiceResult,
  type ProfileSnapshot,
} from '../src/persistence/profileServiceContract'
import { validateRevisionHistory } from './sqliteProfileHistoryCheck'
import {
  acquireSqliteProfileOwner,
  type SqliteProfileOwnerCoordinator,
} from './sqliteProfileOwnerCoordinator'
import { readDocument } from './sqliteProfileRecords'
import { sha256Hex } from './sqliteProfileRowValues'
import {
  createSqliteRuntimeOpener,
  type SqliteDatabase,
  type SqliteRow,
  type SqliteRuntime,
} from './sqliteRuntime'

const ACTOR = 'actor-history-check'
const EPOCH = Date.parse('2026-07-19T00:00:00.000Z')
const roots: string[] = []
const owners: SqliteProfileOwnerCoordinator[] = []
const openTestRuntime = createSqliteRuntimeOpener({
  openDatabase: (location) => new DatabaseSync(location) as unknown as SqliteDatabase,
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.allSettled(owners.splice(0).map((owner) => owner.close()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('SQLite Profile history check', { timeout: 20_000 }, () => {
  it('looks up changed and deleted records without scanning the whole save for each one', async () => {
    const count = 100
    const profile = createProfile()
    const ids = Array.from({ length: count }, (_, index) => `card-many-${index}`)
    await profile.saveBoard((board) => {
      board.cards.push(...ids.map(note))
      board.intentLog = [...(board.intentLog ?? []), ...ids.map((id) => created(id, profile.at()))]
    })
    await profile.saveBoard((board) => {
      board.cards = board.cards.filter((card) => !ids.includes(card.id))
    })

    await profile.close()
    const includes = Array.prototype.includes
    let searchesOfWholeSave = 0
    vi.spyOn(Array.prototype, 'includes').mockImplementation(function (this: unknown[], ...args) {
      if (this.length >= count) searchesOfWholeSave += 1
      return includes.apply(this, args)
    })
    profile.check()

    expect(searchesOfWholeSave).toBe(0)
  })

  it('reads each saved revision a fixed number of times however many saves there are', async () => {
    const profile = createProfile()
    const readsPerRevision = async (saves: number) => {
      for (let index = 0; index < saves; index += 1) {
        await profile.saveBoard((board) => { board.cards[0]!.position.x += 1 })
      }
      await profile.close()
      let reads = 0
      let rows = 0
      profile.check({
        observeRevisions: (revisions) => {
          rows = revisions.length
          return revisions.map((row) => new Proxy(row, {
            get(target, key) {
              if (key === 'revision') reads += 1
              return Reflect.get(target, key)
            },
          }))
        },
      })
      return reads / rows
    }

    const few = await readsPerRevision(4)
    expect(await readsPerRevision(36)).toBeLessThanOrEqual(few + 1)
  })

  it('runs no additional records.some search for each additional command save', async () => {
    const profile = createProfile()
    const passes = async (saves: number) => {
      for (let index = 0; index < saves; index += 1) await profile.command(`edit ${index}`)
      await profile.close()
      let count = 0
      profile.check({
        observeDocument: (document) => {
          const records = [...document.records]
          const some = records.some.bind(records)
          records.some = ((...args: Parameters<typeof some>) => {
            count += 1
            return some(...args)
          }) as typeof records.some
          return { ...document, records }
        },
      })
      return count
    }

    const once = await passes(1)
    expect(await passes(5)).toBe(once)
  })

  it('rejects an appended Intent event that its save updated instead of inserted', async () => {
    const profile = createProfile()
    await profile.saveBoard((board) => {
      board.intentLog = [...(board.intentLog ?? []), created('card-first', profile.at())]
    })
    await profile.close()
    profile.check()

    profile.damage(`
UPDATE profile_gui_projection_record_changes
SET change_kind = 'update', before_digest = '${sha256Hex('before')}'
WHERE record_id = 'event-card-first'
`)
    expect(() => profile.check()).toThrow('SQLite Profile GUI projection revision is invalid')
  })

  it.each([
    ['an unknown Board', 'idea-unknown'],
    ['a Board whose name was the only change', 'idea-second'],
    ['a Board whose content was the only change', 'idea-first'],
  ])('rejects a new Board authorization moved to %s', async (_label, ideaId) => {
    const profile = createProfile()
    await profile.saveNewBoard('idea-authorized')
    await profile.close()
    profile.check()

    profile.damage(`
UPDATE profile_gui_idea_authorizations
SET idea_id = '${ideaId}', board_id = 'board:${ideaId}'
`)
    expect(() => profile.check()).toThrow('SQLite Profile GUI authorization evidence is invalid')
  })

  it('accepts a record that is missing because a later save deleted it again', async () => {
    const profile = createProfile()
    for (const present of [true, false, true, false]) await profile.togglePresence('card-again', present)
    await profile.close()

    expect(() => profile.check()).not.toThrow()
  })

  it('rejects a missing record whose only deletion came before the save that restored it', async () => {
    const profile = createProfile()
    for (const present of [true, false, true]) await profile.togglePresence('card-again', present)
    await profile.saveBoard((board) => { board.cards[0]!.position.x += 1 })
    await profile.close()
    profile.check()

    profile.damage("DELETE FROM profile_records WHERE record_id IN ('card-again', 'block-card-again')")
    expect(() => profile.check()).toThrow('SQLite Profile GUI changed-record evidence is invalid')
  })

  it('accepts a record that an Agent deleted after the save that added it', async () => {
    const profile = createProfile()
    await profile.togglePresence('card-agent', true)
    await profile.agentDelete('card-agent')
    await profile.close()

    expect(() => profile.check()).not.toThrow()
  })

  it('accepts a record that a later save deleted after an Agent deletion was undone', async () => {
    const profile = createProfile()
    await profile.togglePresence('card-agent', true)
    await profile.agentDelete('card-agent')
    await profile.togglePresence('card-agent', true)
    await profile.togglePresence('card-agent', false)
    await profile.close()

    expect(() => profile.check()).not.toThrow()
  })

  it('rejects a command save whose Intent event is missing', async () => {
    const profile = createProfile()
    const eventId = await profile.command('edited')
    await profile.saveBoard((board) => { board.cards[0]!.position.x += 1 })
    await profile.close()
    profile.check()

    profile.damage(`DELETE FROM profile_records WHERE record_id = '${eventId}'`)
    expect(() => profile.check()).toThrow('SQLite Profile Intent event is claimed by multiple receipts')
  })

  it('rejects a command save whose Intent event is missing and whose event id belongs to a Block', async () => {
    const profile = createProfile()
    const eventId = await profile.command('edited')
    await profile.saveBoard((board) => { board.cards[0]!.position.x += 1 })
    await profile.close()
    profile.check()

    profile.damage(`
DELETE FROM profile_records WHERE record_id = '${eventId}';
UPDATE profile_records
SET record_id = '${eventId}', payload_json = replace(payload_json, 'block-card-second', '${eventId}')
WHERE record_id = 'block-card-second';
`)
    expect(profile.document().records.find((record) => record.recordId === eventId)?.kind).toBe('block')
    expect(() => profile.check()).toThrow('SQLite Profile Intent event is claimed by multiple receipts')
  })

  it.each(['recovery', 'lifecycle', 'gui'] as const)('rejects a %s event without a saved revision', async (kind) => {
    const profile = createProfile()
    await profile.saveBoard((board) => { board.cards[0]!.position.x += 1 })
    await profile.close()
    const head = profile.appendRecoveryRevision(3)
    profile.check()

    profile.damage({
      recovery: `
INSERT INTO profile_recovery_events
SELECT profile_id, ${head - 1}, candidate_id, source_revision, observed_high_water, 'orphan', recovered_at
FROM profile_recovery_events`,
      lifecycle: `
INSERT INTO profile_lifecycle_events
SELECT profile_id, ${head - 1}, 'import-idea', 'orphan', 'orphan', '', '', '', '', committed_at
FROM profile_revisions WHERE revision = ${head}`,
      gui: `
INSERT INTO profile_gui_projection_events
SELECT profile_id, ${head - 1}, generation, 'orphan', 'orphan', request_digest, request_json,
       '${canonicalProfileJson({
        previousRevision: head - 2,
        revision: head - 1,
        commitId: 'gui:orphan',
        generation: 1,
        clientTxnId: 'orphan',
        idempotencyKey: 'orphan',
        deletedRecordIds: [],
        changedRecordIds: [],
        appendedIntentEventIds: [],
        authorizationIds: [],
        replayed: false,
      })}', '[]', '[]', '[]', committed_at, trusted_actor_id
FROM profile_gui_projection_events`,
    }[kind])
    expect(() => profile.check()).toThrow('SQLite Profile head is not closed over its revision history')
  })
})

function createProfile() {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-history-check-'))
  roots.push(root)
  const databasePath = path.join(root, 'profile.sqlite')
  let clock = 0
  let owner: SqliteProfileOwnerCoordinator | undefined
  const at = () => new Date(EPOCH + clock * 1_000).toISOString()
  const open = (seed?: ProfileSnapshot) => {
    const result = acquireSqliteProfileOwner({
      databasePath,
      ownerId: 'owner-history-check',
      route: 'active-owner',
      createOwnerToken: () => 'history-check-token'.repeat(16),
      openProfileRuntime: openTestRuntime,
      now: at,
      ...(seed ? { seed } : {}),
    })
    if (!result.ok) throw new Error(`Synthetic Profile is unavailable: ${result.code}`)
    owners.push(result.value)
    return result.value
  }
  const live = () => owner ??= open()
  owner = open(seedSnapshot())
  const commit = async (
    snapshot: ProfileSnapshot,
    projection: Record<string, unknown>,
    ordinaryNewIdeas: readonly unknown[] = [],
  ) => {
    must(await live().commitGuiProjection({
      generation: 1,
      expectedRevision: snapshot.revision,
      clientTxnId: `txn-${snapshot.revision}`,
      idempotencyKey: `key-${snapshot.revision}`,
      committedAt: at(),
      context: { trustedActorId: ACTOR, ordinaryNewIdeas },
      projection: {
        projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
        profileId: snapshot.profileId,
        activeIdeaId: snapshot.activeIdeaId,
        ideas: snapshot.ideas,
        boardReplacements: {},
        userModTemplates: [],
        profileSettings: snapshot.profileSettings,
        newModOrigins: {},
        ...projection,
      },
    }))
  }
  const damage = (sql: string) => {
    const database = new DatabaseSync(databasePath, { enableForeignKeyConstraints: false })
    try {
      database.exec(sql)
    } finally {
      database.close()
    }
  }
  const profile = {
    at,
    damage,
    async saveBoard(change: (board: SavedBoard) => void) {
      clock += 1
      const snapshot = must(await live().snapshot())
      const board = structuredClone(snapshot.boards['idea-first']!)
      change(board)
      await commit(snapshot, { boardReplacements: { 'idea-first': board } })
    },
    async togglePresence(id: string, present: boolean) {
      await profile.saveBoard((board) => {
        board.cards = present ? [...board.cards, note(id)] : board.cards.filter((card) => card.id !== id)
      })
    },
    async saveNewBoard(id: string) {
      clock += 1
      const authorization = must(await live().authorizeOrdinaryIdeaCreate(id))
      const snapshot = must(await live().snapshot())
      await commit(snapshot, {
        activeIdeaId: id,
        ideas: [
          ...snapshot.ideas.map((entry) => entry.id === 'idea-second' ? { ...entry, name: 'Renamed' } : entry),
          idea(id, at()),
        ],
        boardReplacements: {
          'idea-first': { ...snapshot.boards['idea-first']!, updatedAt: at() },
          [id]: { ...boardOf([note(`card-${id}`)]), updatedAt: at() },
        },
      }, [authorization])
    },
    async command(text: string) {
      clock += 1
      const { revision } = must(await live().snapshot())
      const receipt = must(await live().applyCommandBatch({
        version: PROFILE_CONTRACT_VERSIONS.command,
        schemaVersion: PROFILE_CONTRACT_VERSIONS.schema,
        expectedRevision: revision,
        actor: { id: ACTOR, kind: 'user', transport: 'test' },
        clientTxnId: `command-txn-${revision}`,
        idempotencyKey: `command-key-${revision}`,
        dryRun: false,
        commands: [{
          version: PROFILE_CONTRACT_VERSIONS.command,
          id: `command-${revision}`,
          name: 'card.update-content',
          payload: { ideaId: 'idea-first', cardId: 'card-first', blockId: 'block-card-first', text },
        }],
      }))
      return receipt.intentEvents[0]!.id
    },
    async agentDelete(cardId: string) {
      clock += 1
      const { revision } = must(await live().snapshot())
      must(await live().applyAgentCommandBatch({
        version: 1,
        schemaVersion: 1,
        expectedRevision: revision,
        idempotencyKey: `agent-key-${revision}`,
        dryRun: false,
        commands: [{
          version: 1,
          id: 'agent-delete',
          name: 'card.delete',
          payload: { ideaId: 'idea-first', cardId },
        }],
      }, 'cli'))
    },
    async close() {
      await owner?.close()
      owner = undefined
    },
    appendRecoveryRevision(gap: number) {
      const source = profile.head()
      const revision = source + gap
      damage(`
INSERT INTO profile_revisions (
  profile_id, revision, previous_revision, commit_id, committed_at, actor_id, actor_kind, client_txn_id
) SELECT profile_id, ${revision}, ${source}, 'recovery:recovered', '${at()}', 'profile-recovery', 'system', 'recovered'
FROM profile_meta;
INSERT INTO profile_recovery_events
SELECT profile_id, ${revision}, 'candidate', ${source}, ${revision - 1}, 'recovered', '${at()}'
FROM profile_meta;
UPDATE profile_meta SET current_revision = ${revision};
`)
      return revision
    },
    document() {
      const runtime = openTestRuntime(databasePath)
      try {
        return readDocument(runtime)
      } finally {
        runtime.close()
      }
    },
    head() {
      return profile.document().head.revision
    },
    check({ observeRevisions, observeDocument = (document) => document }: {
      observeRevisions?: (rows: SqliteRow[]) => SqliteRow[]
      observeDocument?: (document: ProfileRevisionDocument) => ProfileRevisionDocument
    } = {}) {
      const runtime = openTestRuntime(databasePath)
      const observed: SqliteRuntime = observeRevisions ? {
        ...runtime,
        prepare(sql) {
          const statement = runtime.prepare(sql)
          return sql.includes('FROM profile_revisions') && sql.includes('ORDER BY revision')
            ? { ...statement, all: (...parameters) => observeRevisions(statement.all(...parameters)) }
            : statement
        },
      } : runtime
      try {
        validateRevisionHistory(observed, observeDocument(readDocument(runtime)))
      } finally {
        runtime.close()
      }
    },
  }
  return profile
}

function must<Value>(result: ProfileServiceResult<Value>): Value {
  if (!result.ok) throw new Error(`Synthetic Profile step failed: ${result.code}`)
  return result.value
}

function note(id: string): Card {
  return {
    id,
    kind: 'note',
    position: { x: 40, y: 60 },
    blocks: [{ id: `block-${id}`, text: id, kind: 'line' }],
  }
}

function created(cardId: string, at: string): IntentLogEvent {
  return {
    id: `event-${cardId}`,
    at,
    type: 'card.created',
    cardId,
    data: { card: note(cardId) },
    actorId: ACTOR,
  }
}

function boardOf(cards: Card[]): SavedBoard {
  return { version: 1, cards, connections: [], outputs: [], runs: [], updatedAt: new Date(EPOCH).toISOString() }
}

function idea(id: string, at: string) {
  return { id, name: id, createdAt: at, updatedAt: at, lastOpenedAt: at }
}

function seedSnapshot(): ProfileSnapshot {
  const at = new Date(EPOCH).toISOString()
  return {
    profileId: 'profile-history-check',
    revision: 1,
    versions: PROFILE_CONTRACT_VERSIONS,
    activeIdeaId: 'idea-first',
    ideas: [idea('idea-first', at), idea('idea-second', at)],
    boards: {
      'idea-first': boardOf([note('card-first')]),
      'idea-second': boardOf([note('card-second')]),
    },
    modTemplates: [],
    modInstances: [],
    profileSettings: [],
    migrationLedger: [],
    recoveryPoints: [],
    compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
  }
}
