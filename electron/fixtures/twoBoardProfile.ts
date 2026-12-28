import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { ProfileGatewaySessionService } from '../../src/persistence/profileAgentGateway'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../../src/persistence/profileServiceContract'
import { issueSqliteProfileOwnershipCapability } from '../sqliteProfileOwnerCapability'
import { createSqliteProfileRevisionStore } from '../sqliteProfileRevisionStore'
import type { SavedBoard } from '../../src/graph/types'
import { createSqliteRuntimeOpener, openSqliteExclusiveRuntime, type SqliteDatabase } from '../sqliteRuntime'

const AT = '2026-07-22T00:00:00.000Z'

export function openSyntheticTwoBoardProfile(change: (main: SavedBoard) => SavedBoard = main => main) {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-board-tools-'))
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
INSERT INTO profile_owner_generation VALUES (
  1, 1, 'synthetic-owner-token-synthetic-owner-token-synthetic-owner-token', 'owner-board-tools', '${AT}'
);
`)
  let sequence = 0
  const store = createSqliteProfileRevisionStore({
    databasePath,
    ownershipCapability: issueSqliteProfileOwnershipCapability({ profileDatabasePath: databasePath, sidecarPath, sidecarRuntime: sidecar }),
    seed: twoBoards(change),
    openRuntime: createSqliteRuntimeOpener({
      openDatabase: location => new DatabaseSync(location) as unknown as SqliteDatabase,
    }),
    agentCommandSurfaceVersion: 5,
    agentActor: { client: 'board-tools', sessionId: 'session-board-tools' },
    now: () => AT,
    createAgentClientTxnId: () => `board-tools-txn-${++sequence}`,
    createIntentEventId: () => `board-tools-intent-${++sequence}`,
  })
  const service: ProfileGatewaySessionService = {
    status: () => store.status(),
    capabilities: () => store.capabilities(),
    query: request => store.query(request),
    inspectResult: request => store.inspectResult(request),
    agentCardNeighbors: request => store.agentCardNeighbors(request),
    applyAgentCommandBatch: request => store.applyAgentCommandBatch(request, 'mcp'),
    close: async () => undefined,
  }
  return {
    service,
    async cards(ideaId: string): Promise<string[]> {
      const page = await store.query({ recordKinds: ['card'], ownerIds: [`board:${ideaId}`], projection: ['id'], limit: 50, byteLimit: 65_536 })
      if (!page.ok) throw new Error('Synthetic Board query failed')
      return page.value.items.map(({ recordId }) => recordId).sort()
    },
    async close() {
      await store.close()
      sidecar.close()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function twoBoards(change: (main: SavedBoard) => SavedBoard): ProfileSnapshot {
  const board = (prefix: string, texts: readonly string[]) => ({
    version: 1 as const,
    cards: texts.map((text, index) => ({
      id: `${prefix}-${index + 1}`,
      kind: 'note' as const,
      position: { x: index * 400, y: 0 },
      blocks: [{ id: `${prefix}-block-${index + 1}`, text, kind: 'line' as const }],
    })),
    connections: [],
    outputs: [],
    runs: [],
    updatedAt: AT,
  })
  return {
    profileId: 'profile-board-tools',
    revision: 7,
    versions: PROFILE_CONTRACT_VERSIONS,
    activeIdeaId: 'idea-main',
    ideas: ['main', 'other'].map(name => ({
      id: `idea-${name}`, name: `Synthetic ${name}`, createdAt: AT, updatedAt: AT, lastOpenedAt: AT,
    })),
    boards: { 'idea-main': change(board('main', ['Plan the launch', 'Write the budget'])), 'idea-other': board('other', ['Secret plan']) },
    modTemplates: [],
    modInstances: [],
    profileSettings: [],
    migrationLedger: [],
    recoveryPoints: [],
    compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
  }
}
