import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSqliteProfileBlobStore } from './sqliteProfileBlobStore'
import { createSqliteProfileGuiProjectionAdapter } from './sqliteProfileGuiProjection'
import { issueSqliteProfileOwnershipCapability } from './sqliteProfileOwnerCapability'
import { createSqliteProfileRevisionStore } from './sqliteProfileRevisionStore'
import {
  createSqliteRuntimeOpener,
  openSqliteExclusiveRuntime,
  type SqliteDatabase,
} from './sqliteRuntime'
import { createPerfBoard, PERF_BOARD_SIZES, type PerfBoardName } from '../src/graph/perfFixtures'
import {
  GUI_PROFILE_PROJECTION_VERSION,
  mergeGuiProfileProjectionFromLogical,
  type GuiProfileProjectionRequest,
} from '../src/persistence/profileGuiProjection'
import { projectProfileSnapshot } from '../src/persistence/profileLogicalProjection'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import type { SavedBoard } from '../src/graph/types'

const CASES: PerfBoardName[] = ['smoke', 'medium', 'large']
const WARMUPS = 1
const SAMPLES = 2

describe('installed Profile save cost report', () => {
  it('times repeated one-Card deltas through the GUI adapter', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'eido-save-delta-'))
    const board = jsonOnly(createPerfBoard('medium'))
    const { store, databasePath, ownershipCapability, sidecar } = openStore(root, snapshotWith(board, otherBoard()))
    try {
      const adapter = createSqliteProfileGuiProjectionAdapter({
        store: () => store,
        blobStore: createSqliteProfileBlobStore({ profileDatabasePath: databasePath, ownershipCapability }),
      })
      const samples: number[] = []
      const warmups = 4
      for (let i = 0; i < warmups + 21; i += 1) {
        const current = await store.snapshot()
        if (!current.ok) throw new Error('Profile snapshot is unavailable')
        const edited = editBoard(current.value.boards['idea-active']!)
        const request = saveRequest(current.value, edited, i)
        const delta: GuiProfileProjectionRequest = {
          ...request,
          projection: {
            ...request.projection,
            boardReplacements: {},
            boardDeltas: {
              'idea-active': {
                version: edited.version,
                updatedAt: edited.updatedAt,
                baseIntentLogLength: edited.intentLog?.length ?? 0,
                upsertedCards: [edited.cards[0]!],
              },
            },
          },
        }
        const start = performance.now()
        const saved = await adapter.commitGuiProjection(delta)
        const elapsed = performance.now() - start
        if (!saved.ok) throw new Error(`Delta commit failed: ${saved.code}`)
        expect(saved.value.revision).toBe(current.value.revision + 1)
        expect(saved.value.changedRecordIds).toContain(edited.cards[0]!.blocks[0]!.id)
        if (i >= warmups) samples.push(elapsed)
      }
      const final = await store.snapshot()
      if (!final.ok) throw new Error('Profile re-read failed')
      expect(final.value.boards['idea-active']!.cards[0]!.blocks[0]!.text)
        .toBe(board.cards[0]!.blocks[0]!.text + '!'.repeat(warmups + samples.length))
      console.log('One-Card GUI delta', { samples: samples.length, medianMs: format(median(samples)) })
    } finally {
      store.close()
      sidecar.close()
      rmSync(root, { recursive: true, force: true })
    }
  }, 120_000)

  it('times the checkpoint save that Idea switching, quitting, and updating wait for', async () => {
    const rows: Record<string, unknown>[] = []

    for (const caseName of CASES) {
      const board = jsonOnly(createPerfBoard(caseName))
      const other = otherBoard()
      const captureMs = median(sample(() => {
        JSON.parse(JSON.stringify(board)) as SavedBoard
      }))

      const mergeSamples: number[] = []
      const commitSamples: number[] = []
      const readSamples: number[] = []
      const secondMergeSamples: number[] = []
      const secondCommitSamples: number[] = []
      let databaseBytes = 0
      let changedRecords = 0

      for (let iteration = 0; iteration < WARMUPS + SAMPLES; iteration += 1) {
        const root = mkdtempSync(path.join(tmpdir(), 'eido-save-cost-'))
        try {
          const { store, sidecar } = openStore(root, snapshotWith(board, other))
          const current = await store.snapshot()
          if (!current.ok) throw new Error('Profile snapshot is unavailable')

          const edited = editBoard(board)
          const request = saveRequest(current.value, edited, iteration)

          const currentDocument = logicalDocumentOf(current.value)
          const mergeStart = performance.now()
          const merged = mergeGuiProfileProjectionFromLogical(currentDocument, request, {
            projectAsset: () => {
              throw new Error('Benchmark boards carry no assets')
            },
            materializeUserModTemplate: () => {
              throw new Error('Benchmark boards carry no Mod templates')
            },
            materializeNewModInstance: () => {
              throw new Error('Benchmark boards carry no new Mods')
            },
          })
          const mergeMs = performance.now() - mergeStart

          const commitStart = performance.now()
          const committed = await store.commitGuiProjectionRevision({
            request,
            candidate: merged.logicalDocument,
          })
          const commitMs = performance.now() - commitStart
          if (!committed.ok) throw new Error(`Profile commit failed: ${committed.code}`)

          const readStart = performance.now()
          const reread = await store.snapshot()
          const readMs = performance.now() - readStart
          if (!reread.ok) throw new Error('Profile re-read failed')

          const secondCurrent = await store.snapshot()
          if (!secondCurrent.ok) throw new Error('Profile snapshot is unavailable')
          const secondRequest = saveRequest(
            secondCurrent.value,
            editBoard(editBoard(board)),
            iteration + 1000,
          )
          const secondDocument = logicalDocumentOf(secondCurrent.value)
          const secondMergeStart = performance.now()
          const secondMerged = mergeGuiProfileProjectionFromLogical(secondDocument, secondRequest, {
            projectAsset: () => {
              throw new Error('Benchmark boards carry no assets')
            },
            materializeUserModTemplate: () => {
              throw new Error('Benchmark boards carry no Mod templates')
            },
            materializeNewModInstance: () => {
              throw new Error('Benchmark boards carry no new Mods')
            },
          })
          const secondMergeMs = performance.now() - secondMergeStart
          const secondCommitStart = performance.now()
          const secondCommitted = await store.commitGuiProjectionRevision({
            request: secondRequest,
            candidate: secondMerged.logicalDocument,
          })
          const secondCommitMs = performance.now() - secondCommitStart
          if (!secondCommitted.ok) throw new Error('Second Profile commit failed')
          changedRecords = secondCommitted.value.changedRecordIds.length

          if (iteration >= WARMUPS) {
            secondMergeSamples.push(secondMergeMs)
            secondCommitSamples.push(secondCommitMs)
            mergeSamples.push(mergeMs)
            commitSamples.push(commitMs)
            readSamples.push(readMs)
          }
          databaseBytes = statSync(path.join(root, 'profile.sqlite')).size
          store.close()
          sidecar.close()
        } finally {
          rmSync(root, { recursive: true, force: true })
        }
      }

      const mergeMs = median(mergeSamples)
      const commitMs = median(commitSamples)
      const readMs = median(readSamples)
      rows.push({
        fixture: caseName,
        cards: PERF_BOARD_SIZES[caseName].cards,
        events: PERF_BOARD_SIZES[caseName].timelineEvents,
        captureMs: format(captureMs),
        mergeMs: format(mergeMs),
        commitMs: format(commitMs),
        saveTotalMs: format(captureMs + mergeMs + commitMs),
        warmMergeMs: format(median(secondMergeSamples)),
        warmCommitMs: format(median(secondCommitSamples)),
        changedRecords,
        readSnapshotMs: format(readMs),
        databaseMb: (databaseBytes / (1024 * 1024)).toFixed(1),
      })
    }

    console.log('\nInstalled Profile checkpoint save cost')
    console.table(rows)
    expect(rows).toHaveLength(CASES.length)
  }, 600_000)
})

function openStore(root: string, seed: ProfileSnapshot) {
  const databasePath = path.join(root, 'profile.sqlite')
  const sidecarPath = `${databasePath}.owner.sqlite`
  const sidecar = openSqliteExclusiveRuntime(sidecarPath)
  sidecar.exec(`
CREATE TABLE profile_owner_generation (
  identity INTEGER PRIMARY KEY CHECK (identity = 1),
  generation INTEGER NOT NULL CHECK (generation >= 1),
  owner_token TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  acquired_at TEXT NOT NULL
);
INSERT INTO profile_owner_generation (
  identity, generation, owner_token, owner_id, acquired_at
) VALUES (
  1, 1, 'synthetic-owner-token-synthetic-owner-token-synthetic-owner-token',
  'owner-save-cost', '2026-08-27T00:00:00.000Z'
);
`)
  const ownershipCapability = issueSqliteProfileOwnershipCapability({
    profileDatabasePath: databasePath,
    sidecarPath,
    sidecarRuntime: sidecar,
  })
  const store = createSqliteProfileRevisionStore({
    databasePath,
    ownershipCapability,
    seed,
    openRuntime: createSqliteRuntimeOpener({
      openDatabase: (location) => new DatabaseSync(location) as unknown as SqliteDatabase,
    }),
    now: () => '2026-08-27T00:00:01.000Z',
  })
  return { store, databasePath, ownershipCapability, sidecar }
}

function snapshotWith(active: SavedBoard, inactive: SavedBoard): ProfileSnapshot {
  return {
    profileId: 'profile-save-cost',
    revision: 1,
    versions: PROFILE_CONTRACT_VERSIONS,
    activeIdeaId: 'idea-active',
    ideas: [idea('idea-active', 'Active'), idea('idea-other', 'Other')],
    boards: { 'idea-active': active, 'idea-other': inactive },
    modTemplates: [],
    modInstances: [],
    profileSettings: [],
    migrationLedger: [],
    recoveryPoints: [],
    compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
  }
}

function otherBoard(): SavedBoard {
  return {
    version: 1,
    cards: [{
      id: 'card-other-idea',
      kind: 'note',
      position: { x: 100, y: 100 },
      blocks: [{ id: 'block-other-idea', text: 'Second Idea', kind: 'line' }],
    }],
    connections: [],
    outputs: [],
    runs: [],
    updatedAt: '2026-08-27T00:00:00.000Z',
  } as unknown as SavedBoard
}

function idea(id: string, name: string) {
  return {
    id,
    name,
    createdAt: '2026-08-27T00:00:00.000Z',
    updatedAt: '2026-08-27T00:00:00.000Z',
    lastOpenedAt: '2026-08-27T00:00:00.000Z',
  }
}

function editBoard(board: SavedBoard): SavedBoard {
  const [first, ...rest] = board.cards
  if (!first) throw new Error('Benchmark board has no Cards')
  return {
    ...board,
    cards: [
      { ...first, blocks: [{ ...first.blocks[0]!, text: `${first.blocks[0]!.text}!` }] },
      ...rest,
    ],
  }
}

function logicalDocumentOf(current: ProfileSnapshot) {
  return projectProfileSnapshot({ ...current, recoveryPoints: [] }, () => {
    throw new Error('Benchmark boards carry no assets')
  })
}

function saveRequest(
  current: ProfileSnapshot,
  edited: SavedBoard,
  iteration: number,
): GuiProfileProjectionRequest {
  return {
    generation: 1,
    expectedRevision: current.revision,
    clientTxnId: `save-cost-txn-${iteration}`,
    idempotencyKey: `save-cost-key-${iteration}`,
    committedAt: '2026-08-27T00:00:02.000Z',
    context: { trustedActorId: 'actor-save-cost', ordinaryNewIdeas: [] },
    projection: {
      projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
      profileId: current.profileId,
      activeIdeaId: current.activeIdeaId,
      ideas: current.ideas,
      boardReplacements: { 'idea-active': edited },
      userModTemplates: [],
      profileSettings: [],
      newModOrigins: {},
    },
  }
}

function jsonOnly(board: SavedBoard): SavedBoard {
  const plain = JSON.parse(JSON.stringify(board)) as SavedBoard
  return {
    ...plain,
    cards: plain.cards.map(({ modV2: _modV2, ...card }) => card),
  }
}

function sample(work: () => void): number[] {
  const samples: number[] = []
  for (let iteration = 0; iteration < WARMUPS + SAMPLES; iteration += 1) {
    const start = performance.now()
    work()
    if (iteration >= WARMUPS) samples.push(performance.now() - start)
  }
  return samples
}

function median(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN
}

function format(value: number): string {
  return value.toFixed(1)
}
