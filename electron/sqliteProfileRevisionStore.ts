import { Data } from 'effect'
import {
  queryProfileAgentChangeTrail,
  type ProfileAgentChangeTrailPage,
  type ProfileAgentChangeTrailRequest,
} from '../src/persistence/profileAgentChangeTrail'
import {
  queryProfileAgentCardNeighbors,
  queryProfileAgentCardSetBounds,
  type NormalizedProfileAgentCardNeighborsRequest,
  type ProfileAgentCardNeighbors,
  type ProfileAgentCardSetBounds,
  type ProfileAgentCardSetBoundsRequest,
  type ProfileAgentSpatialResult,
} from '../src/persistence/profileAgentSpatialQuery'
import type { ProfileLogicalDocument } from '../src/persistence/profileLogicalProjection'
import { queryProfileLogicalDocument } from '../src/persistence/profileLogicalQuery'
import {
  inspectProfileLogicalResult,
  type NormalizedProfileResultInspectionRequest,
  type ProfileResultInspectionPage,
} from '../src/persistence/profileResultInspection'
import {
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
  type ProfileRevisionRecord,
} from '../src/persistence/profileRevisionKernel'
import {
  createProfileCapabilities,
  profileServiceFailure,
  validateInternalProfileAssetCommandBatch,
  validateProfileCommandBatch,
  type ProfileCapabilities,
  type ProfileCommandBatch,
  type ProfileCommandBatchReceipt,
  type ProfileQueryPage,
  type ProfileQueryRequest,
  type ProfileServiceResult,
  type ProfileSettingRecord,
  type ProfileSnapshot,
  type ProfileStatus,
} from '../src/persistence/profileServiceContract'
import { restoreReadableRecords } from '../src/persistence/profileUnreadableRecords'
import {
  readSqlitePreparedProfileAssetBatch,
  SqliteProfileBlobCapabilityError,
  type SqlitePreparedProfileAssetBatch,
} from './sqliteProfileBlobStore'
import {
  assertLiveSqliteProfileOwnershipCapability,
  SqliteProfileOwnershipCapabilityError,
} from './sqliteProfileOwnerCapability'
import { readAgentChangeTrailSource } from './sqliteProfileAgentChangeTrail'
import {
  createAgentCommandCommit,
  type SqliteProfileAgentCommandCommit,
} from './sqliteProfileAgentCommits'
import { createCommandCommits } from './sqliteProfileCommandCommits'
import { createGuiCommits, type SqliteProfileGuiCommits } from './sqliteProfileGuiCommits'
import {
  readLatestRecoveryOperation,
  type SqliteProfileRevisionInspection,
} from './sqliteProfileInspection'
import {
  createIdeaLifecycleCommits,
  type SqliteProfileIdeaLifecycleCommits,
} from './sqliteProfileLifecycleCommits'
import {
  logicalDocumentForQuery,
  readProfileAssetRoots,
  validatedLogicalDocument,
} from './sqliteProfileRecords'
import { parseJson, readInteger, readString } from './sqliteProfileRowValues'
import {
  openSqliteProfileSession,
  type SqliteProfileRevisionStoreOptions,
} from './sqliteProfileSession'
import { profileStoreReadFailure } from './sqliteProfileStoreFailures'
import { checkpointedInFull, type SqliteRuntime } from './sqliteRuntime'

export type { SqliteProfileGuiProjectionRevisionInput } from './sqliteProfileGuiCommits'
export type { SqliteProfileGuiProjectionCommitReceipt } from './sqliteProfileGuiEvidence'
export {
  claimSqliteProfileImportStage,
  createSqliteProfileImportStage,
  type SqliteProfileImportStage,
} from './sqliteProfileImportStage'
export {
  appendSqliteProfileRecoveryRevision,
  inspectSqliteProfileRevisionDatabase,
  type SqliteProfileRevisionInspection,
} from './sqliteProfileInspection'
export type { SqliteProfileIdeaLifecycleRevisionInput } from './sqliteProfileLifecycleCommits'
export { readProfileLogicalBlobRoots } from './sqliteProfileRecords'
export { salvageCurrentSqliteProfileSnapshot } from './sqliteProfileSalvage'
export type { SqliteProfileRevisionStoreOptions } from './sqliteProfileSession'

class ProfileCheckpointIncomplete extends Data.TaggedError('ProfileCheckpointIncomplete')<{
  message: string
}> {}

export type SqliteProfileRevisionStore = SqliteProfileGuiCommits & SqliteProfileIdeaLifecycleCommits & {
  status(): Promise<ProfileServiceResult<ProfileStatus>>
  capabilities(): Promise<ProfileServiceResult<ProfileCapabilities>>
  query(request: ProfileQueryRequest): Promise<ProfileServiceResult<ProfileQueryPage>>
  inspectResult(
    request: NormalizedProfileResultInspectionRequest,
  ): Promise<ProfileServiceResult<ProfileResultInspectionPage>>
  changes(
    request: ProfileAgentChangeTrailRequest,
  ): Promise<ProfileServiceResult<ProfileAgentChangeTrailPage>>
  agentCardNeighbors(
    request: NormalizedProfileAgentCardNeighborsRequest,
  ): Promise<ProfileServiceResult<ProfileAgentCardNeighbors>>
  agentCardSetBounds(
    request: ProfileAgentCardSetBoundsRequest,
  ): Promise<ProfileServiceResult<ProfileAgentCardSetBounds>>
  snapshot(): Promise<ProfileServiceResult<ProfileSnapshot>>
  applyCommandBatch(candidate: unknown): Promise<ProfileServiceResult<ProfileCommandBatchReceipt>>
  applyAgentCommandBatch: SqliteProfileAgentCommandCommit
  applyPreparedAssetCommandBatch(
    prepared: SqlitePreparedProfileAssetBatch,
  ): Promise<ProfileServiceResult<ProfileCommandBatchReceipt>>
  readRecord(recordId: string): Promise<ProfileServiceResult<ProfileRevisionRecord | null>>
  logicalDocument(): Promise<ProfileServiceResult<ProfileLogicalDocument>>
  referencedAssetDigests(): Promise<ProfileServiceResult<readonly string[]>>
  currentRevision(): number
  readableAgain(): ProfileLogicalDocument | undefined
  currentProfileIdentity(): Readonly<{
    profileId: string
    revision: number
    latestRecovery?: NonNullable<SqliteProfileRevisionInspection['latestRecovery']>
  }>
  confirmHeadRevision(expectedRevision: number): Promise<ProfileServiceResult<Readonly<{
    revision: number
    durable: boolean
    dirty: boolean
  }>>>
  profileHeaderAndSettings(): Promise<ProfileServiceResult<Readonly<{
    profileId: string
    revision: number
    activeIdeaId: string
    profileSettings: readonly ProfileSettingRecord[]
  }>>>
  createStandaloneBackup(destinationPath: string): Promise<void>
  retryableWork(): ProfileCommandBatch[]
  close(): void
}

export function createSqliteProfileRevisionStore(
  options: SqliteProfileRevisionStoreOptions,
): SqliteProfileRevisionStore {
  const session = openSqliteProfileSession(options)
  const commands = createCommandCommits(session)
  const verifiedEmptyRoots = new WeakSet<ProfileRevisionDocument>()

  const read = <Value>(
    operation: (
      document: ProfileRevisionDocument,
      connection: SqliteRuntime,
    ) => ProfileServiceResult<Value>,
  ): ProfileServiceResult<Value> => readRows((connection) => (
    operation(session.currentDocument(connection), connection)
  ))

  const readRows = <Value>(
    operation: (connection: SqliteRuntime) => ProfileServiceResult<Value>,
  ): ProfileServiceResult<Value> => {
    try {
      return session.transaction('read', operation)
    } catch (error) {
      return profileStoreReadFailure(error)
    }
  }

  const readVerifiedHead = <Value>(
    operation: (document: ProfileRevisionDocument, connection: SqliteRuntime) => Value,
  ): Value => session.transaction('read', (connection) => {
    const document = session.currentDocument(connection)
    validatedLogicalDocument(document)
    session.checkHistory(connection, document)
    return operation(document, connection)
  })

  return Object.freeze<SqliteProfileRevisionStore>({
    ...createGuiCommits(session),
    ...createIdeaLifecycleCommits(session),
    applyAgentCommandBatch: createAgentCommandCommit(session),
    async status() {
      return read((document) => {
        const snapshot = session.readHeader(document)
        return {
          ok: true,
          value: {
            profileId: snapshot.profileId,
            revision: snapshot.revision,
            versions: snapshot.versions,
            state: 'ready',
            owner: { mode: 'none', route: 'none' },
            dirty: commands.isPending() ? 'pending' : 'clean',
            compatibility: snapshot.compatibility,
          },
        }
      })
    },
    async capabilities() {
      try {
        session.assertAuthority()
        return { ok: true, value: createProfileCapabilities('sqlite') }
      } catch (error) {
        return profileStoreReadFailure(error)
      }
    },
    async query(request) {
      return read((document) => (
        queryProfileLogicalDocument(logicalDocumentForQuery(document), request)
      ))
    },
    async inspectResult(request) {
      return read((document) => (
        inspectProfileLogicalResult(logicalDocumentForQuery(document), request)
      ))
    },
    async changes(request) {
      return read((document, connection) => (
        queryProfileAgentChangeTrail(readAgentChangeTrailSource(connection, document), request)
      ))
    },
    async agentCardNeighbors(request) {
      return read((document) => profileAgentSpatialServiceResult(
        queryProfileAgentCardNeighbors(logicalDocumentForQuery(document), request),
      ))
    },
    async agentCardSetBounds(request) {
      return read((document) => profileAgentSpatialServiceResult(
        queryProfileAgentCardSetBounds(logicalDocumentForQuery(document), request),
      ))
    },
    async snapshot() {
      return read((document) => ({ ok: true, value: session.readSnapshot(document) }))
    },
    async applyCommandBatch(candidate) {
      const validation = validateProfileCommandBatch(candidate)
      if (!validation.ok) return validation
      return commands.apply(validation.value)
    },
    async applyPreparedAssetCommandBatch(prepared) {
      let batch: ProfileCommandBatch
      try {
        batch = readSqlitePreparedProfileAssetBatch(
          prepared,
          options.ownershipCapability,
          options.databasePath,
        )
      } catch (error) {
        return profileServiceFailure(
          error instanceof SqliteProfileBlobCapabilityError
            ? 'capability-denied'
            : error instanceof SqliteProfileOwnershipCapabilityError
              ? 'busy'
              : 'internal',
        )
      }
      const validation = validateInternalProfileAssetCommandBatch(batch)
      if (!validation.ok) return profileServiceFailure('internal')
      return commands.apply(validation.value)
    },
    async readRecord(recordId) {
      if (recordId.length === 0) return profileServiceFailure('invalid')
      return read((document) => {
        session.readHeader(document)
        const record = document.records.find((item) => item.recordId === recordId)
        return { ok: true, value: record ? structuredClone(record) : null }
      })
    },
    async logicalDocument() {
      return read((document, connection) => {
        session.checkHistory(connection, document)
        return { ok: true, value: validatedLogicalDocument(document) }
      })
    },
    async referencedAssetDigests() {
      return read((document) => {
        if (verifiedEmptyRoots.has(document)) return { ok: true, value: Object.freeze([]) }
        const roots = readProfileAssetRoots(document, options.hydrateAsset)
        if (roots.length === 0) verifiedEmptyRoots.add(document)
        return { ok: true, value: Object.freeze(roots.map((root) => root.sha256)) }
      })
    },
    currentRevision() {
      return readVerifiedHead((document) => document.head.revision)
    },
    readableAgain() {
      session.assertAuthority()
      return session.runtime.transaction('read', (connection) => (
        restoreReadableRecords(validatedLogicalDocument(session.currentDocument(connection)))
      ))
    },
    currentProfileIdentity() {
      return readVerifiedHead((document, connection) => Object.freeze({
        profileId: document.head.profileId,
        revision: document.head.revision,
        ...readLatestRecoveryOperation(connection, document),
      }))
    },
    async confirmHeadRevision(expectedRevision) {
      return readRows((connection) => {
        const headRow = connection.prepare(
          'SELECT current_revision FROM profile_meta',
        ).get()
        if (!headRow) throw new ProfileRevisionCorruptionError('SQLite Profile head is missing')
        const revision = readInteger(headRow, 'current_revision')
        const dirty = commands.isPending()
        return {
          ok: true,
          value: Object.freeze({
            revision,
            durable: revision === expectedRevision && !dirty,
            dirty,
          }),
        }
      })
    },
    async profileHeaderAndSettings() {
      return readRows((connection) => {
        const headRow = connection.prepare(
          'SELECT profile_id, current_revision, active_idea_id FROM profile_meta',
        ).get()
        if (!headRow) throw new ProfileRevisionCorruptionError('SQLite Profile head is missing')
        const profileId = readString(headRow, 'profile_id')
        const revision = readInteger(headRow, 'current_revision')
        const activeIdeaId = readString(headRow, 'active_idea_id')
        const profileSettings = connection.prepare(`
SELECT payload_json
FROM profile_records
WHERE profile_id = ? AND kind = 'profile-setting'
ORDER BY ordinal, record_id
`).all(profileId).map((row) => (
          parseJson(readString(row, 'payload_json'), 'Profile setting record') as ProfileSettingRecord
        ))
        return {
          ok: true,
          value: Object.freeze({
            profileId,
            revision,
            activeIdeaId,
            profileSettings: Object.freeze(profileSettings),
          }),
        }
      })
    },
    async createStandaloneBackup(destinationPath) {
      session.assertAuthority()
      if (!checkpointedInFull(session.runtime.checkpointFull())) {
        throw new ProfileCheckpointIncomplete({
          message: 'SQLite Profile could not be checkpointed before recovery backup',
        })
      }
      await session.runtime.backupTo(destinationPath)
      assertLiveSqliteProfileOwnershipCapability(
        options.ownershipCapability,
        options.databasePath,
      )
    },
    retryableWork: commands.retryableWork,
    close: session.close,
  })
}

function profileAgentSpatialServiceResult<Value>(
  result: ProfileAgentSpatialResult<Value>,
): ProfileServiceResult<Value> {
  if (result.ok) return result
  switch (result.reason) {
    case 'idea-not-found':
    case 'card-not-found':
      return profileServiceFailure('not-found')
    case 'profile-invalid':
      return profileServiceFailure('corrupt-or-recovery-required')
    case 'card-idea-mismatch':
    case 'invalid-request':
    case 'no-bounded-space':
      return profileServiceFailure('invalid')
  }
}
