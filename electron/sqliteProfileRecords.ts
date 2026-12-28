import { Data } from 'effect'
import type { UnreadableRecord } from '../src/graph/unreadable'
import { hydrateProfileLogicalAsset } from '../src/persistence/profileAssetKernel'
import {
  enumerateProfileAssetDigests,
  hydrateProfileLogicalDocument,
  ProfileLogicalProjectionError,
  validateProfileLogicalDocument,
  type ProfileAssetHydrator,
  type ProfileAssetProjector,
  type ProfileLogicalDocument,
  type ProfileLogicalRecordSpec,
} from '../src/persistence/profileLogicalProjection'
import { PROFILE_PORTABLE_ARCHIVE_V1_BOUNDS } from '../src/persistence/profilePortableArchive'
import {
  canonicalProfileJson,
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
  type ProfileRevisionRecord,
} from '../src/persistence/profileRevisionKernel'
import {
  PROFILE_CONTRACT_VERSIONS,
  ProfileUnsupportedFutureVersionError,
  type ProfileSnapshot,
} from '../src/persistence/profileServiceContract'
import type { SavedProfileRecords } from '../src/persistence/profileUnreadableRecords'
import {
  parseJson,
  readColumn,
  readExpectedVersion,
  readInteger,
  readString,
  requireString,
  sha256Hex,
} from './sqliteProfileRowValues'
import { keepProfileOpenable } from './sqliteProfileRoom'
import type { SqliteRow, SqliteRuntime } from './sqliteRuntime'

class ProfileHeadMissing extends Data.TaggedError('ProfileHeadMissing')<{
  message: string
}> {}

class ProfileFormatUnsupported extends Data.TaggedError('ProfileFormatUnsupported')<{
  message: string
}> {}

export class ProfileHeadMoved extends Data.TaggedError('ProfileHeadMoved')<{
  message: string
}> {}

class ProfileRecordNotWritten extends Data.TaggedError('ProfileRecordNotWritten')<{
  message: string
}> {}

class ProfileAssetRootsInconsistent extends Data.TaggedError('ProfileAssetRootsInconsistent')<{
  message: string
}> {}

export function readProfileLogicalBlobRoots(
  document: ProfileLogicalDocument,
): readonly Readonly<{ sha256: string; size: number }>[] {
  const sizes = new Map<string, number>()
  hydrateProfileLogicalDocument(document, (payload) => {
    const existing = sizes.get(payload.sha256)
    if (existing !== undefined && existing !== payload.size) {
      throw new ProfileAssetRootsInconsistent({
        message: 'Portable Profile asset digest has inconsistent sizes',
      })
    }
    sizes.set(payload.sha256, payload.size)
    return hydrateProfileLogicalAsset(payload, `data:${payload.mimeType};base64,`)
  }, { validateLocalAssetBytes: false })
  const digests = enumerateProfileAssetDigests(document)
  if (digests.length !== sizes.size || digests.some((digest) => !sizes.has(digest))) {
    throw new ProfileAssetRootsInconsistent({
      message: 'Portable Profile asset root closure is inconsistent',
    })
  }
  return Object.freeze(digests.map((sha256) => Object.freeze({
    sha256,
    size: sizes.get(sha256)!,
  })))
}

export function toRevisionDocument(document: ProfileLogicalDocument): ProfileRevisionDocument {
  return Object.freeze({
    head: Object.freeze({ ...document.head }),
    records: Object.freeze(document.records.map((record) => Object.freeze({
      ...record,
      createdRevision: document.head.revision,
      updatedRevision: document.head.revision,
    }))),
  })
}

export const validatedLogicalDocuments = new WeakMap<ProfileRevisionDocument, ProfileLogicalDocument>()

export function validatedLogicalDocument(document: ProfileRevisionDocument): ProfileLogicalDocument {
  const cached = validatedLogicalDocuments.get(document)
  if (cached) return cached
  const validated = validateProfileLogicalDocument(toLogicalDocument(document))
  validatedLogicalDocuments.set(document, validated)
  return validated
}

export function logicalDocumentForQuery(document: ProfileRevisionDocument): ProfileLogicalDocument {
  try {
    return validatedLogicalDocument(document)
  } catch (error) {
    if (!(error instanceof ProfileLogicalProjectionError)) throw error
    return toLogicalDocument(document)
  }
}

export function toLogicalDocument(document: ProfileRevisionDocument): ProfileLogicalDocument {
  if (!Number.isSafeInteger(document.head.revision) || document.head.revision < 0) {
    throw new ProfileRevisionCorruptionError('SQLite Profile revision head is invalid')
  }
  return {
    head: document.head,
    records: document.records.map((record) => {
      if (
        !Number.isSafeInteger(record.createdRevision)
        || !Number.isSafeInteger(record.updatedRevision)
        || record.createdRevision < 0
        || record.updatedRevision < record.createdRevision
        || record.updatedRevision > document.head.revision
      ) throw new ProfileRevisionCorruptionError('SQLite Profile record revision range is invalid')
      return {
        recordId: record.recordId,
        kind: record.kind,
        ownerId: record.ownerId,
        parentId: record.parentId,
        ordinal: record.ordinal,
        recordVersion: record.recordVersion,
        payload: record.payload as ProfileLogicalRecordSpec['payload'],
      }
    }),
  }
}

export function hydrateRevisionDocument(
  document: ProfileRevisionDocument,
  hydrateAsset?: ProfileAssetHydrator,
): ProfileSnapshot {
  try {
    return hydrateProfileLogicalDocument(
      validatedLogicalDocument(document),
      hydrateAsset ?? unavailableAssetHydrator,
      { roundTrip: false },
    )
  } catch (error) {
    if (error instanceof ProfileLogicalProjectionError) {
      throw new ProfileRevisionCorruptionError(error.message)
    }
    throw error
  }
}

export function readProfileAssetRoots(
  document: ProfileRevisionDocument,
  hydrateAsset?: ProfileAssetHydrator,
): readonly Readonly<{ sha256: string; size: number }>[] {
  const sizes = new Map<string, number>()
  try {
    const logicalDocument = validatedLogicalDocument(document)
    const digests = enumerateProfileAssetDigests(logicalDocument)
    hydrateProfileLogicalDocument(logicalDocument, (payload) => {
      const existingSize = sizes.get(payload.sha256)
      if (existingSize !== undefined && existingSize !== payload.size) {
        throw new ProfileRevisionCorruptionError('Logical Profile asset digest has inconsistent sizes')
      }
      sizes.set(payload.sha256, payload.size)
      return (hydrateAsset ?? unavailableAssetHydrator)(payload)
    }, { roundTrip: false, detach: false })
    if (digests.length !== sizes.size || digests.some((digest) => !sizes.has(digest))) {
      throw new ProfileRevisionCorruptionError('Logical Profile asset root closure is inconsistent')
    }
    return Object.freeze(digests.map((sha256) => Object.freeze({
      sha256,
      size: sizes.get(sha256)!,
    })))
  } catch (error) {
    if (error instanceof ProfileLogicalProjectionError) {
      throw new ProfileRevisionCorruptionError(error.message)
    }
    throw error
  }
}

export const unavailableAssetProjector: ProfileAssetProjector = () => {
  throw new Error('SQLite Profile asset materialization is not installed')
}

export const unavailableAssetHydrator: ProfileAssetHydrator = () => {
  throw new ProfileRevisionCorruptionError('SQLite Profile asset hydration is not installed')
}

export function seedProfile(runtime: SqliteRuntime, document: ProfileRevisionDocument, seededAt: string): void {
  const logicalRecordsById = new Map(toLogicalDocument(document).records.map((record) => (
    [record.recordId, record] as const
  )))
  const seedProfileAgentEventManifest = document.records
    .filter((record) => record.kind === 'profile-agent-event')
    .sort((left, right) => left.ordinal - right.ordinal)
    .map((record) => Object.freeze({
      recordId: record.recordId,
      logicalRecordDigest: logicalRecordDigest(logicalRecordsById.get(record.recordId)!),
    }))
  const seedProfileAgentEventManifestJson = canonicalProfileJson(seedProfileAgentEventManifest)
  if (Buffer.byteLength(seedProfileAgentEventManifestJson, 'utf8')
    > PROFILE_PORTABLE_ARCHIVE_V1_BOUNDS.maxProfileBytes) {
    throw new ProfileRevisionCorruptionError('SQLite Profile seed Agent event manifest exceeds its bound')
  }
  runtime.prepare(`
INSERT INTO profile_meta (
  profile_id, format, profile_version, schema_version, record_version, asset_version,
  app_version, command_version, export_version, source, current_revision, active_idea_id,
  seed_profile_agent_event_manifest_json, updated_at
) VALUES (?, 'eido-profile', ?, ?, ?, ?, ?, ?, ?, 'friends-alpha', ?, ?, ?, ?)
`).run(
    document.head.profileId,
    document.head.versions.profile,
    document.head.versions.schema,
    document.head.versions.record,
    document.head.versions.asset,
    document.head.versions.app,
    document.head.versions.command,
    document.head.versions.export,
    document.head.revision,
    document.head.activeIdeaId,
    seedProfileAgentEventManifestJson,
    seededAt,
  )
  runtime.prepare(`
INSERT INTO profile_revisions (
  profile_id, revision, previous_revision, commit_id, committed_at
) VALUES (?, ?, NULL, ?, ?)
`).run(
    document.head.profileId,
    document.head.revision,
    `seed:${document.head.profileId}:${document.head.revision}`,
    seededAt,
  )
  for (const record of document.records) insertRecord(runtime, document.head.profileId, record)
}

function readDocumentHead(runtime: SqliteRuntime): ProfileRevisionDocument['head'] {
  const headRow = runtime.prepare('SELECT * FROM profile_meta').get()
  if (!headRow) throw new ProfileHeadMissing({ message: 'SQLite Profile head is missing' })
  if (readString(headRow, 'format') !== 'eido-profile' || readString(headRow, 'source') !== 'friends-alpha') {
    throw new ProfileFormatUnsupported({
      message: 'SQLite Profile authority format is unsupported',
    })
  }
  const profileId = readString(headRow, 'profile_id')
  return {
    profileId,
    revision: readInteger(headRow, 'current_revision'),
    versions: {
      profile: readExpectedVersion(
        headRow,
        'profile_version',
        PROFILE_CONTRACT_VERSIONS.profile,
      ),
      schema: readExpectedVersion(
        headRow,
        'schema_version',
        PROFILE_CONTRACT_VERSIONS.schema,
      ),
      record: readExpectedVersion(
        headRow,
        'record_version',
        PROFILE_CONTRACT_VERSIONS.record,
      ),
      asset: readExpectedVersion(
        headRow,
        'asset_version',
        PROFILE_CONTRACT_VERSIONS.asset,
      ),
      app: readExpectedVersion(
        headRow,
        'app_version',
        PROFILE_CONTRACT_VERSIONS.app,
      ),
      command: readExpectedVersion(
        headRow,
        'command_version',
        PROFILE_CONTRACT_VERSIONS.command,
      ),
      export: readExpectedVersion(
        headRow,
        'export_version',
        PROFILE_CONTRACT_VERSIONS.export,
      ),
    },
    activeIdeaId: readString(headRow, 'active_idea_id'),
  }
}

export function readDocument(runtime: SqliteRuntime): ProfileRevisionDocument {
  const head = readDocumentHead(runtime)
  const records = runtime.prepare(`
SELECT record_id, kind, owner_id, parent_id, ordinal, record_version,
       created_revision, updated_revision, payload_json
FROM profile_records
WHERE profile_id = ?
ORDER BY kind, owner_id, ordinal, record_id
`).all(head.profileId).map((row) => readRecordRow(row))
  return { head, records }
}

export function readSavedRecords(runtime: SqliteRuntime): SavedProfileRecords {
  const head = readDocumentHead(runtime)
  return {
    head,
    records: runtime.prepare(`
SELECT record_id, kind, owner_id, parent_id, ordinal, record_version, payload_json
FROM profile_records
WHERE profile_id = ?
ORDER BY kind, owner_id, ordinal, record_id
`).all(head.profileId).map((row) => {
      const parent = readColumn(row, 'parent_id')
      const text = readString(row, 'payload_json')
      let content: Pick<UnreadableRecord, 'payload' | 'unparsed'>
      try {
        content = { payload: parseJson(text, 'Profile record payload') }
      } catch {
        content = { unparsed: text }
      }
      return {
        recordId: readString(row, 'record_id'),
        kind: readString(row, 'kind'),
        ownerId: readString(row, 'owner_id'),
        parentId: parent === null ? null : requireString(parent, 'parent_id'),
        ordinal: readInteger(row, 'ordinal'),
        recordVersion: readInteger(row, 'record_version'),
        ...content,
      }
    }),
  }
}

export function readRecordRow(row: SqliteRow): ProfileRevisionRecord {
  const kind = readString(row, 'kind') as ProfileRevisionRecord['kind']
  try {
    const parent = readColumn(row, 'parent_id')
    const payloadJson = readString(row, 'payload_json')
    return {
      recordId: readString(row, 'record_id'),
      kind,
      ownerId: readString(row, 'owner_id'),
      parentId: parent === null ? null : requireString(parent, 'parent_id'),
      ordinal: readInteger(row, 'ordinal'),
      recordVersion: readRecordVersion(row),
      createdRevision: readInteger(row, 'created_revision'),
      updatedRevision: readInteger(row, 'updated_revision'),
      payload: parseJson(payloadJson, 'Profile record payload'),
    }
  } catch (error) {
    if (error instanceof ProfileUnsupportedFutureVersionError) throw error
    if (kind === 'logical-asset') {
      throw new ProfileRevisionCorruptionError('SQLite Profile logical asset record is invalid')
    }
    if (kind === 'mod-template' || kind === 'mod-instance') {
      throw new ProfileRevisionCorruptionError('SQLite Profile Mod record is invalid')
    }
    throw new ProfileRevisionCorruptionError('SQLite Profile record is invalid')
  }
}

function readRecordVersion(row: SqliteRow): typeof PROFILE_CONTRACT_VERSIONS.record {
  if (readInteger(row, 'record_version') !== PROFILE_CONTRACT_VERSIONS.record) {
    throw new ProfileRevisionCorruptionError('SQLite Profile record_version is invalid')
  }
  return PROFILE_CONTRACT_VERSIONS.record
}

export function logicalRecordDigest(record: ProfileLogicalRecordSpec): string {
  return sha256Hex(canonicalProfileJson(record))
}

export function writePlanRecords(
  runtime: SqliteRuntime,
  profileId: string,
  plan: {
    upsertedRecords: readonly ProfileRevisionRecord[]
    insertedRecords: readonly ProfileRevisionRecord[]
    deletedRecordIds: readonly string[]
  },
): void {
  const remove = runtime.prepare(`
DELETE FROM profile_records
WHERE profile_id = ? AND record_id = ?
`)
  for (const recordId of plan.deletedRecordIds) {
    const result = remove.run(profileId, recordId)
    if (Number(result.changes) !== 1) {
      throw new ProfileRecordNotWritten({ message: `SQLite Profile record ${recordId} was not deleted` })
    }
  }
  const update = runtime.prepare(`
UPDATE profile_records
SET owner_id = ?, parent_id = ?, ordinal = ?, record_version = ?,
    updated_revision = ?, payload_json = ?
WHERE profile_id = ? AND record_id = ? AND kind = ?
`)
  for (const record of plan.upsertedRecords) {
    const result = update.run(
      record.ownerId,
      record.parentId,
      record.ordinal,
      record.recordVersion,
      record.updatedRevision,
      canonicalProfileJson(record.payload),
      profileId,
      record.recordId,
      record.kind,
    )
    if (Number(result.changes) !== 1) {
      throw new ProfileRecordNotWritten({
        message: `SQLite Profile record ${record.recordId} was not updated`,
      })
    }
  }
  for (const record of plan.insertedRecords) insertRecord(runtime, profileId, record)
}

export function insertRecord(runtime: SqliteRuntime, profileId: string, record: ProfileRevisionRecord): void {
  runtime.prepare(`
INSERT INTO profile_records (
  profile_id, record_id, kind, owner_id, parent_id, ordinal, record_version,
  created_revision, updated_revision, payload_json
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`).run(
    profileId,
    record.recordId,
    record.kind,
    record.ownerId,
    record.parentId,
    record.ordinal,
    record.recordVersion,
    record.createdRevision,
    record.updatedRevision,
    canonicalProfileJson(record.payload),
  )
}

export function moveProfileHead(runtime: SqliteRuntime, move: Readonly<{
  profileId: string
  fromRevision: number
  revision: number
  activeIdeaId: string
  updatedAt: string
  openedBytes?: (missing: ReadonlySet<string>) => number
}>): boolean {
  keepProfileOpenable(runtime, move)
  const result = runtime.prepare(`
UPDATE profile_meta
SET current_revision = ?, active_idea_id = ?, updated_at = ?
WHERE profile_id = ? AND current_revision = ?
`).run(move.revision, move.activeIdeaId, move.updatedAt, move.profileId, move.fromRevision)
  return Number(result.changes) === 1
}
