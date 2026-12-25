import { ProfileRevisionCorruptionError } from '../src/persistence/profileRevisionKernel'
import {
  PROFILE_CONTRACT_VERSIONS,
  PROFILE_QUERYABLE_RECORD_KINDS,
} from '../src/persistence/profileServiceContract'
import { readExpectedVersion, readInteger, readString } from './sqliteProfileRowValues'
import type { SqliteRuntime } from './sqliteRuntime'

export const CREATE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS profile_meta (
  profile_id TEXT PRIMARY KEY,
  format TEXT NOT NULL CHECK (format = 'eido-profile'),
  profile_version INTEGER NOT NULL,
  schema_version INTEGER NOT NULL,
  record_version INTEGER NOT NULL,
  asset_version INTEGER NOT NULL,
  app_version INTEGER NOT NULL,
  command_version INTEGER NOT NULL,
  export_version INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source = 'friends-alpha'),
  current_revision INTEGER NOT NULL CHECK (current_revision >= 0),
  active_idea_id TEXT NOT NULL,
  seed_profile_agent_event_manifest_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_revisions (
  profile_id TEXT NOT NULL REFERENCES profile_meta(profile_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  previous_revision INTEGER CHECK (previous_revision >= 0),
  commit_id TEXT NOT NULL UNIQUE,
  committed_at TEXT NOT NULL,
  actor_id TEXT,
  actor_kind TEXT,
  actor_transport TEXT,
  client_txn_id TEXT,
  idempotency_key TEXT UNIQUE,
  batch_digest TEXT,
  batch_json TEXT,
  receipt_json TEXT,
  PRIMARY KEY (profile_id, revision)
);

CREATE TABLE IF NOT EXISTS profile_records (
  profile_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'profile', 'compatibility-state', 'idea', 'board', 'card', 'block',
    'logical-asset', 'mod-instance', 'connection', 'output', 'output-version',
    'transcript-message', 'follow-up-message', 'run', 'intent-event', 'board-settings',
    'highlight', 'highlight-tag', 'compaction-summary', 'mod-template',
    'profile-agent-event', 'profile-setting', 'migration-ledger-entry'
  )),
  owner_id TEXT NOT NULL,
  parent_id TEXT,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  record_version INTEGER NOT NULL CHECK (record_version = ${PROFILE_CONTRACT_VERSIONS.record}),
  created_revision INTEGER NOT NULL CHECK (created_revision >= 0),
  updated_revision INTEGER NOT NULL CHECK (updated_revision >= created_revision),
  payload_json TEXT NOT NULL,
  PRIMARY KEY (profile_id, record_id),
  FOREIGN KEY (profile_id, created_revision)
    REFERENCES profile_revisions(profile_id, revision),
  FOREIGN KEY (profile_id, updated_revision)
    REFERENCES profile_revisions(profile_id, revision)
);

CREATE INDEX IF NOT EXISTS profile_records_owner_order
  ON profile_records(profile_id, kind, owner_id, ordinal);
CREATE INDEX IF NOT EXISTS profile_records_revision
  ON profile_records(profile_id, updated_revision);

CREATE TABLE IF NOT EXISTS profile_owner_fence (
  profile_id TEXT PRIMARY KEY REFERENCES profile_meta(profile_id) ON DELETE CASCADE,
  owner_token TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK (generation >= 1),
  owner_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profile_recovery_events (
  profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  candidate_id TEXT NOT NULL,
  source_revision INTEGER NOT NULL CHECK (source_revision >= 0),
  observed_high_water INTEGER NOT NULL CHECK (observed_high_water >= source_revision),
  operation_id TEXT NOT NULL UNIQUE,
  recovered_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, revision),
  FOREIGN KEY (profile_id, revision)
    REFERENCES profile_revisions(profile_id, revision)
);

CREATE TABLE IF NOT EXISTS profile_lifecycle_events (
  profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('duplicate-idea', 'import-idea')),
  operation_id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  request_digest TEXT NOT NULL,
  request_json TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  inserted_record_ids_json TEXT NOT NULL,
  committed_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, revision),
  FOREIGN KEY (profile_id, revision)
    REFERENCES profile_revisions(profile_id, revision)
);

CREATE TABLE IF NOT EXISTS profile_gui_projection_events (
  profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  generation INTEGER NOT NULL CHECK (generation >= 1),
  client_txn_id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  request_digest TEXT NOT NULL,
  request_json TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  changed_record_ids_json TEXT NOT NULL,
  appended_intent_event_ids_json TEXT NOT NULL,
  authorization_ids_json TEXT NOT NULL,
  committed_at TEXT NOT NULL,
  trusted_actor_id TEXT NOT NULL,
  PRIMARY KEY (profile_id, revision),
  FOREIGN KEY (profile_id, revision)
    REFERENCES profile_revisions(profile_id, revision)
);

CREATE TABLE IF NOT EXISTS profile_gui_projection_record_changes (
  profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  record_id TEXT NOT NULL,
  change_kind TEXT NOT NULL CHECK (change_kind IN ('insert', 'update', 'delete')),
  before_digest TEXT,
  after_digest TEXT,
  PRIMARY KEY (profile_id, revision, record_id),
  FOREIGN KEY (profile_id, revision)
    REFERENCES profile_gui_projection_events(profile_id, revision)
);

CREATE TABLE IF NOT EXISTS profile_agent_command_events (
  profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  version INTEGER NOT NULL CHECK (version = 1),
  installed_surface_version INTEGER NOT NULL DEFAULT 1
    CHECK (installed_surface_version IN (1, 2, 3, 4)),
  idempotency_key TEXT NOT NULL UNIQUE,
  client_txn_id TEXT NOT NULL UNIQUE,
  trusted_actor_id TEXT NOT NULL,
  actor_transport TEXT NOT NULL CHECK (actor_transport IN ('cli', 'mcp')),
  request_digest TEXT NOT NULL,
  request_json TEXT NOT NULL,
  receipt_digest TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  changes_digest TEXT NOT NULL,
  intent_event_ids_json TEXT NOT NULL,
  profile_agent_event_ids_json TEXT NOT NULL DEFAULT '[]',
  command_bindings_json TEXT NOT NULL,
  committed_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, revision),
  FOREIGN KEY (profile_id, revision)
    REFERENCES profile_revisions(profile_id, revision)
);

CREATE TABLE IF NOT EXISTS profile_agent_command_record_changes (
  profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  record_id TEXT NOT NULL,
  change_kind TEXT NOT NULL CHECK (change_kind IN ('insert', 'update', 'delete')),
  before_json TEXT,
  after_json TEXT,
  PRIMARY KEY (profile_id, revision, record_id),
  FOREIGN KEY (profile_id, revision)
    REFERENCES profile_agent_command_events(profile_id, revision),
  CHECK (
    (change_kind = 'insert' AND before_json IS NULL AND after_json IS NOT NULL)
    OR (change_kind = 'update' AND before_json IS NOT NULL AND after_json IS NOT NULL)
    OR (change_kind = 'delete' AND before_json IS NOT NULL AND after_json IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS profile_gui_idea_authorizations (
  authorization_id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  base_revision INTEGER NOT NULL CHECK (base_revision >= 0),
  idea_id TEXT NOT NULL UNIQUE,
  board_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_revision INTEGER,
  consumed_idempotency_key TEXT,
  CHECK (
    (consumed_revision IS NULL AND consumed_idempotency_key IS NULL)
    OR (consumed_revision IS NOT NULL AND consumed_idempotency_key IS NOT NULL)
  ),
  FOREIGN KEY (profile_id, base_revision)
    REFERENCES profile_revisions(profile_id, revision),
  FOREIGN KEY (profile_id, consumed_revision)
    REFERENCES profile_revisions(profile_id, revision)
);
`

export function preflightExistingProfileVersionAxes(runtime: SqliteRuntime, hasSeed: boolean): void {
  profileAgentHistorySchemaState(runtime)
  profileGuiRecordChangeDigestSchemaState(runtime)
  const profileMetaExists = runtime.prepare(`
SELECT 1 AS present
FROM sqlite_schema
WHERE type = 'table' AND name = 'profile_meta'
`).get()
  if (!profileMetaExists) {
    if (hasSeed) return
    throw new ProfileRevisionCorruptionError('SQLite Profile database has no authority schema')
  }
  const count = readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_meta').get(),
    'count',
  )
  if (count === 0 && hasSeed) return
  if (count !== 1) {
    throw new ProfileRevisionCorruptionError('SQLite Profile must contain exactly one authority head')
  }
  const headRow = runtime.prepare('SELECT * FROM profile_meta').get()
  for (const [key, expected] of [
    ['profile_version', PROFILE_CONTRACT_VERSIONS.profile],
    ['schema_version', PROFILE_CONTRACT_VERSIONS.schema],
    ['record_version', PROFILE_CONTRACT_VERSIONS.record],
    ['asset_version', PROFILE_CONTRACT_VERSIONS.asset],
    ['app_version', PROFILE_CONTRACT_VERSIONS.app],
    ['command_version', PROFILE_CONTRACT_VERSIONS.command],
    ['export_version', PROFILE_CONTRACT_VERSIONS.export],
  ] as const) readExpectedVersion(headRow, key, expected)
  profileAgentEventSchemaGenerationState(runtime)
}

export function profileAgentHistorySchemaState(runtime: SqliteRuntime): 'missing' | 'present' {
  const rows = runtime.prepare(`
SELECT name
FROM sqlite_schema
WHERE type = 'table' AND name IN (
  'profile_agent_command_events',
  'profile_agent_command_record_changes'
)
ORDER BY name
`).all()
  if (rows.length === 0) return 'missing'
  if (rows.length === 2) return 'present'
  throw new ProfileRevisionCorruptionError('SQLite Profile Agent history schema is incomplete')
}

export function profileGuiRecordChangeDigestSchemaState(runtime: SqliteRuntime): 'missing' | 'present' {
  const columns = runtime.prepare('PRAGMA table_info(profile_gui_projection_record_changes)').all()
  const names = new Set(columns.map((row) => readString(row, 'name')))
  const hasBefore = names.has('before_digest')
  const hasAfter = names.has('after_digest')
  if (!hasBefore && !hasAfter) return 'missing'
  if (hasBefore && hasAfter) return 'present'
  throw new ProfileRevisionCorruptionError('SQLite Profile GUI change-digest schema is incomplete')
}

function profileAgentEventSeedAnchorSchemaState(runtime: SqliteRuntime): 'missing' | 'present' {
  const columns = runtime.prepare('PRAGMA table_info(profile_meta)').all()
  return columns.some((row) => readString(row, 'name') === 'seed_profile_agent_event_manifest_json')
    ? 'present'
    : 'missing'
}

export function profileAgentEventSchemaGenerationState(
  runtime: SqliteRuntime,
): 'shipped-v1' | 'current' {
  const manifestState = profileAgentEventSeedAnchorSchemaState(runtime)
  const recordKindState = profileAgentEventRecordKindSchemaState(runtime)
  const pairGeneration = manifestState === 'missing' && recordKindState === 'shipped-v1'
    ? 'shipped-v1'
    : manifestState === 'present' && recordKindState === 'current'
      ? 'current'
      : undefined
  if (pairGeneration === undefined) {
    throw new ProfileRevisionCorruptionError(
      'SQLite Profile seed Agent event manifest is incompatible with its record-kind schema',
    )
  }
  if (profileAgentHistorySchemaState(runtime) === 'missing') return pairGeneration
  const agentGeneration = agentHistoryV2SchemaState(runtime) === 'missing'
    ? 'shipped-v1'
    : 'current'
  if (pairGeneration === agentGeneration) return pairGeneration
  throw new ProfileRevisionCorruptionError(
    'SQLite Profile Agent history schema generations are incompatible',
  )
}

function ensureProfileAgentEventSeedAnchorSchema(runtime: SqliteRuntime): void {
  if (profileAgentEventSeedAnchorSchemaState(runtime) === 'present') return
  runtime.exec(`
ALTER TABLE profile_meta
  ADD COLUMN seed_profile_agent_event_manifest_json TEXT NOT NULL DEFAULT '[]';
`)
  if (profileAgentEventSeedAnchorSchemaState(runtime) !== 'present') {
    throw new ProfileRevisionCorruptionError('SQLite Profile seed Agent event anchor migration failed')
  }
}

function ensureGuiRecordChangeDigestSchema(runtime: SqliteRuntime): void {
  if (profileGuiRecordChangeDigestSchemaState(runtime) === 'present') return
  runtime.exec(`
ALTER TABLE profile_gui_projection_record_changes ADD COLUMN before_digest TEXT;
ALTER TABLE profile_gui_projection_record_changes ADD COLUMN after_digest TEXT;
`)
  if (profileGuiRecordChangeDigestSchemaState(runtime) !== 'present') {
    throw new ProfileRevisionCorruptionError('SQLite Profile GUI change-digest migration failed')
  }
}

function profileAgentEventRecordKindSchemaState(
  runtime: SqliteRuntime,
): 'shipped-v1' | 'current' | 'incompatible' {
  const row = runtime.prepare(`
SELECT sql
FROM sqlite_schema
WHERE type = 'table' AND name = 'profile_records'
`).get()
  const sql = readString(row, 'sql')
  const kindClause = /\bkind\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(\s*kind\s+IN\s*\(([\s\S]*?)\)\s*\)/
    .exec(sql)?.[1]
  if (kindClause === undefined) return 'incompatible'
  const kinds = [...kindClause.matchAll(/'([^']+)'/g)].map((match) => match[1]!)
  if (kindClause.replace(/'[^']+'/g, '').replace(/[\s,]/g, '').length > 0
    || new Set(kinds).size !== kinds.length) return 'incompatible'
  const currentKinds = [...PROFILE_QUERYABLE_RECORD_KINDS]
  if (sameStringSet(kinds, currentKinds)) return 'current'
  if (sameStringSet(
    kinds,
    currentKinds.filter((kind) => kind !== 'profile-agent-event'),
  )) return 'shipped-v1'
  return 'incompatible'
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  const rightSet = new Set(right)
  return left.length === right.length && left.every((value) => rightSet.has(value))
}

function ensureProfileAgentEventRecordKindSchema(runtime: SqliteRuntime): void {
  const state = profileAgentEventRecordKindSchemaState(runtime)
  if (state === 'current') return
  if (state !== 'shipped-v1') {
    throw new ProfileRevisionCorruptionError('SQLite Profile record-kind schema is incompatible')
  }
  runtime.exec(`
CREATE TABLE profile_records_v2 (
  profile_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN (
    'profile', 'compatibility-state', 'idea', 'board', 'card', 'block',
    'logical-asset', 'mod-instance', 'connection', 'output', 'output-version',
    'transcript-message', 'follow-up-message', 'run', 'intent-event', 'board-settings',
    'highlight', 'highlight-tag', 'compaction-summary', 'mod-template',
    'profile-agent-event', 'profile-setting', 'migration-ledger-entry'
  )),
  owner_id TEXT NOT NULL,
  parent_id TEXT,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  record_version INTEGER NOT NULL CHECK (record_version = ${PROFILE_CONTRACT_VERSIONS.record}),
  created_revision INTEGER NOT NULL CHECK (created_revision >= 0),
  updated_revision INTEGER NOT NULL CHECK (updated_revision >= created_revision),
  payload_json TEXT NOT NULL,
  PRIMARY KEY (profile_id, record_id),
  FOREIGN KEY (profile_id, created_revision)
    REFERENCES profile_revisions(profile_id, revision),
  FOREIGN KEY (profile_id, updated_revision)
    REFERENCES profile_revisions(profile_id, revision)
);
INSERT INTO profile_records_v2 (
  profile_id, record_id, kind, owner_id, parent_id, ordinal, record_version,
  created_revision, updated_revision, payload_json
)
SELECT
  profile_id, record_id, kind, owner_id, parent_id, ordinal, record_version,
  created_revision, updated_revision, payload_json
FROM profile_records;
DROP TABLE profile_records;
ALTER TABLE profile_records_v2 RENAME TO profile_records;
CREATE INDEX profile_records_owner_order
  ON profile_records(profile_id, kind, owner_id, ordinal);
CREATE INDEX profile_records_revision
  ON profile_records(profile_id, updated_revision);
`)
  if (profileAgentEventRecordKindSchemaState(runtime) !== 'current') {
    throw new ProfileRevisionCorruptionError('SQLite Profile record-kind migration failed')
  }
}

function ensureAgentHistoryV2Schema(runtime: SqliteRuntime): void {
  if (agentHistoryV2SchemaState(runtime) === 'missing') {
    runtime.exec(`
ALTER TABLE profile_agent_command_events
  ADD COLUMN installed_surface_version INTEGER NOT NULL DEFAULT 1
  CHECK (installed_surface_version IN (1, 2, 3));
ALTER TABLE profile_agent_command_events
  ADD COLUMN profile_agent_event_ids_json TEXT NOT NULL DEFAULT '[]';
`)
  }
  if (agentHistoryV2SchemaState(runtime) !== 'present') {
    throw new ProfileRevisionCorruptionError('SQLite Profile Agent history v2 schema migration failed')
  }
  const constraint = agentHistorySurfaceConstraintState(runtime)
  if (constraint === 'v3' || constraint === 'v4' || constraint === 'v5') return
  if (constraint !== 'v2') {
    throw new ProfileRevisionCorruptionError('SQLite Profile Agent surface constraint is incompatible')
  }
  rebuildAgentHistorySurfaceConstraint(runtime, 3)
  if (agentHistorySurfaceConstraintState(runtime) !== 'v3') {
    throw new ProfileRevisionCorruptionError('SQLite Profile Agent history v3 schema migration failed')
  }
}

export function ensureAgentHistorySurfaceV4Schema(runtime: SqliteRuntime): void {
  const constraint = agentHistorySurfaceConstraintState(runtime)
  if (constraint === 'v4') return
  if (constraint !== 'v3') {
    throw new ProfileRevisionCorruptionError('SQLite Profile Agent surface constraint is incompatible')
  }
  rebuildAgentHistorySurfaceConstraint(runtime, 4)
  if (agentHistorySurfaceConstraintState(runtime) !== 'v4') {
    throw new ProfileRevisionCorruptionError('SQLite Profile Agent history v4 schema migration failed')
  }
}

export function ensureAgentHistorySurfaceV5Schema(runtime: SqliteRuntime): void {
  const constraint = agentHistorySurfaceConstraintState(runtime)
  if (constraint === 'v5') return
  if (constraint !== 'v3' && constraint !== 'v4') {
    throw new ProfileRevisionCorruptionError('SQLite Profile Agent surface constraint is incompatible')
  }
  rebuildAgentHistorySurfaceConstraint(runtime, 5)
  if (agentHistorySurfaceConstraintState(runtime) !== 'v5') {
    throw new ProfileRevisionCorruptionError('SQLite Profile Agent history v5 schema migration failed')
  }
}

export function agentHistoryV2SchemaState(runtime: SqliteRuntime): 'missing' | 'present' {
  const names = new Set(runtime.prepare(`
PRAGMA table_info(profile_agent_command_events)
`).all().map((row) => readString(row, 'name')))
  const hasSurfaceVersion = names.has('installed_surface_version')
  const hasProfileEventIds = names.has('profile_agent_event_ids_json')
  if (hasSurfaceVersion && hasProfileEventIds) return 'present'
  if (hasSurfaceVersion || hasProfileEventIds) {
    throw new ProfileRevisionCorruptionError('SQLite Profile Agent history v2 schema is incomplete')
  }
  return 'missing'
}

function agentHistorySurfaceConstraintState(
  runtime: SqliteRuntime,
): 'v2' | 'v3' | 'v4' | 'v5' | 'incompatible' {
  const row = runtime.prepare(`
SELECT sql FROM sqlite_master
WHERE type = 'table' AND name = 'profile_agent_command_events'
`).get()
  if (!row) return 'incompatible'
  const normalized = readString(row, 'sql')
    .toLowerCase()
    .replace(/[\s"`\[\]]/g, '')
  if (normalized.includes('check(installed_surface_versionin(1,2,3,4,5))')) return 'v5'
  if (normalized.includes('check(installed_surface_versionin(1,2,3,4))')) return 'v4'
  if (normalized.includes('check(installed_surface_versionin(1,2,3))')) return 'v3'
  if (normalized.includes('check(installed_surface_versionin(1,2))')) return 'v2'
  return 'incompatible'
}

function rebuildAgentHistorySurfaceConstraint(
  runtime: SqliteRuntime,
  targetVersion: 3 | 4 | 5,
): void {
  const suffix = targetVersion === 3 ? 'v3' : targetVersion === 4 ? 'v4' : 'v5'
  const allowedVersions = targetVersion === 3
    ? '1, 2, 3'
    : targetVersion === 4
      ? '1, 2, 3, 4'
      : '1, 2, 3, 4, 5'
  const parentCount = readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_agent_command_events').get(),
    'count',
  )
  const childCount = readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_agent_command_record_changes').get(),
    'count',
  )
  runtime.exec(`
CREATE TABLE profile_agent_command_events_${suffix} (
  profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  version INTEGER NOT NULL CHECK (version = 1),
  installed_surface_version INTEGER NOT NULL DEFAULT 1
    CHECK (installed_surface_version IN (${allowedVersions})),
  idempotency_key TEXT NOT NULL UNIQUE,
  client_txn_id TEXT NOT NULL UNIQUE,
  trusted_actor_id TEXT NOT NULL,
  actor_transport TEXT NOT NULL CHECK (actor_transport IN ('cli', 'mcp')),
  request_digest TEXT NOT NULL,
  request_json TEXT NOT NULL,
  receipt_digest TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  changes_digest TEXT NOT NULL,
  intent_event_ids_json TEXT NOT NULL,
  profile_agent_event_ids_json TEXT NOT NULL DEFAULT '[]',
  command_bindings_json TEXT NOT NULL,
  committed_at TEXT NOT NULL,
  PRIMARY KEY (profile_id, revision),
  FOREIGN KEY (profile_id, revision)
    REFERENCES profile_revisions(profile_id, revision)
);
INSERT INTO profile_agent_command_events_${suffix} (
  profile_id, revision, version, installed_surface_version, idempotency_key,
  client_txn_id, trusted_actor_id, actor_transport, request_digest, request_json,
  receipt_digest, receipt_json, changes_digest, intent_event_ids_json,
  profile_agent_event_ids_json, command_bindings_json, committed_at
)
SELECT
  profile_id, revision, version, installed_surface_version, idempotency_key,
  client_txn_id, trusted_actor_id, actor_transport, request_digest, request_json,
  receipt_digest, receipt_json, changes_digest, intent_event_ids_json,
  profile_agent_event_ids_json, command_bindings_json, committed_at
FROM profile_agent_command_events;

CREATE TABLE profile_agent_command_record_changes_${suffix} (
  profile_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  record_id TEXT NOT NULL,
  change_kind TEXT NOT NULL CHECK (change_kind IN ('insert', 'update', 'delete')),
  before_json TEXT,
  after_json TEXT,
  PRIMARY KEY (profile_id, revision, record_id),
  FOREIGN KEY (profile_id, revision)
    REFERENCES profile_agent_command_events_${suffix}(profile_id, revision),
  CHECK (
    (change_kind = 'insert' AND before_json IS NULL AND after_json IS NOT NULL)
    OR (change_kind = 'update' AND before_json IS NOT NULL AND after_json IS NOT NULL)
    OR (change_kind = 'delete' AND before_json IS NOT NULL AND after_json IS NULL)
  )
);
INSERT INTO profile_agent_command_record_changes_${suffix} (
  profile_id, revision, record_id, change_kind, before_json, after_json
)
SELECT profile_id, revision, record_id, change_kind, before_json, after_json
FROM profile_agent_command_record_changes;
`)
  const copiedParentCount = readInteger(
    runtime.prepare(`SELECT COUNT(*) AS count FROM profile_agent_command_events_${suffix}`).get(),
    'count',
  )
  const copiedChildCount = readInteger(
    runtime.prepare(`SELECT COUNT(*) AS count FROM profile_agent_command_record_changes_${suffix}`).get(),
    'count',
  )
  if (copiedParentCount !== parentCount || copiedChildCount !== childCount
    || agentHistoryRowsDiffer(runtime, 'profile_agent_command_events', `profile_agent_command_events_${suffix}`, [
      'profile_id', 'revision', 'version', 'installed_surface_version', 'idempotency_key',
      'client_txn_id', 'trusted_actor_id', 'actor_transport', 'request_digest', 'request_json',
      'receipt_digest', 'receipt_json', 'changes_digest', 'intent_event_ids_json',
      'profile_agent_event_ids_json', 'command_bindings_json', 'committed_at',
    ])
    || agentHistoryRowsDiffer(
      runtime,
      'profile_agent_command_record_changes',
      `profile_agent_command_record_changes_${suffix}`,
      ['profile_id', 'revision', 'record_id', 'change_kind', 'before_json', 'after_json'],
    )) {
    throw new ProfileRevisionCorruptionError('SQLite Profile Agent history migration changed evidence')
  }
  runtime.exec(`
DROP TABLE profile_agent_command_record_changes;
DROP TABLE profile_agent_command_events;
ALTER TABLE profile_agent_command_events_${suffix} RENAME TO profile_agent_command_events;
ALTER TABLE profile_agent_command_record_changes_${suffix} RENAME TO profile_agent_command_record_changes;
`)
  if (runtime.prepare('PRAGMA foreign_key_check').all().length !== 0) {
    throw new ProfileRevisionCorruptionError('SQLite Profile Agent history migration broke foreign keys')
  }
}

function agentHistoryRowsDiffer(
  runtime: SqliteRuntime,
  leftTable: string,
  rightTable: string,
  columns: readonly string[],
): boolean {
  const projection = columns.join(', ')
  return runtime.prepare(`
SELECT 1 AS differs FROM (
  SELECT ${projection} FROM ${leftTable}
  EXCEPT
  SELECT ${projection} FROM ${rightTable}
) LIMIT 1
`).get() !== undefined || runtime.prepare(`
SELECT 1 AS differs FROM (
  SELECT ${projection} FROM ${rightTable}
  EXCEPT
  SELECT ${projection} FROM ${leftTable}
) LIMIT 1
`).get() !== undefined
}

export function ensureCurrentProfileSchema(runtime: SqliteRuntime): void {
  ensureProfileAgentEventSeedAnchorSchema(runtime)
  ensureProfileAgentEventRecordKindSchema(runtime)
  ensureGuiRecordChangeDigestSchema(runtime)
  ensureAgentHistoryV2Schema(runtime)
}
