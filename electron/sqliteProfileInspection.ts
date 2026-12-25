import {
  ProfileLogicalProjectionError,
  type ProfileAssetHydrator,
  type ProfileLogicalDocument,
} from '../src/persistence/profileLogicalProjection'
import { canonicalProfilePortableDocumentBytes } from '../src/persistence/profilePortableArchive'
import {
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
} from '../src/persistence/profileRevisionKernel'
import type { ProfileSnapshot } from '../src/persistence/profileServiceContract'
import { setAsideUnreadableRecords } from '../src/persistence/profileUnreadableRecords'
import { validateRevisionHistory } from './sqliteProfileHistoryCheck'
import {
  hydrateRevisionDocument,
  readDocument,
  readProfileAssetRoots,
  readProfileLogicalBlobRoots,
  readSavedRecords,
  toLogicalDocument,
  validatedLogicalDocument,
} from './sqliteProfileRecords'
import { readInteger, readString, sha256Hex } from './sqliteProfileRowValues'
import {
  CREATE_SCHEMA_SQL,
  ensureCurrentProfileSchema,
  profileAgentEventSchemaGenerationState,
  profileAgentHistorySchemaState,
} from './sqliteProfileSchema'
import {
  checkpointedInFull,
  openSqliteRuntime,
  withSqliteRuntime,
  type SqliteRuntime,
} from './sqliteRuntime'

export type SqliteProfileRevisionInspection = Readonly<{
  profileId: string
  revision: number
  versions: ProfileSnapshot['versions']
  logicalDigest: string
  blobRoots: readonly Readonly<{ sha256: string; size: number }>[]
  setAside?: ProfileLogicalDocument
  latestRecovery?: Readonly<{
    operationId: string
    candidateId: string
    sourceRevision: number
    observedHighWater: number
  }>
}>

export function inspectSqliteProfileRevisionDatabase(options: {
  databasePath: string
  hydrateAsset?: ProfileAssetHydrator
  metadataOnly?: boolean
  setAsideUnreadable?: boolean
  legacyReadOnlyRecovery?: true
  openRuntime?: (databasePath: string) => SqliteRuntime
}): SqliteProfileRevisionInspection {
  return withSqliteRuntime(options.openRuntime ?? openSqliteRuntime, options.databasePath, (runtime) => {
    if (!runtime.integrityCheck().ok) {
      throw new ProfileRevisionCorruptionError('SQLite Profile integrity check failed')
    }
    return runtime.transaction('read', (connection) => {
      const setAside = options.setAsideUnreadable ? readWithSetAside(connection) : undefined
      if (setAside) {
        return Object.freeze({
          profileId: setAside.head.profileId,
          revision: setAside.head.revision,
          versions: Object.freeze({ ...setAside.head.versions }),
          logicalDigest: sha256Hex(canonicalProfilePortableDocumentBytes(setAside)),
          blobRoots: readProfileLogicalBlobRoots(setAside),
          setAside,
        })
      }
      const document = readDocument(connection)
      const blobRoots = options.metadataOnly
        ? readProfileLogicalBlobRoots(toLogicalDocument(document))
        : readProfileAssetRoots(document, options.hydrateAsset)
      validateRevisionHistory(connection, document, {
        allowMissingAgentSchema: options.legacyReadOnlyRecovery === true,
      })
      return describeRevision(connection, document, blobRoots)
    })
  })
}

function describeRevision(
  connection: SqliteRuntime,
  document: ProfileRevisionDocument,
  blobRoots: SqliteProfileRevisionInspection['blobRoots'],
): SqliteProfileRevisionInspection {
  return Object.freeze({
    profileId: document.head.profileId,
    revision: document.head.revision,
    versions: Object.freeze({ ...document.head.versions }),
    logicalDigest: sha256Hex(canonicalProfilePortableDocumentBytes(toLogicalDocument(document))),
    blobRoots,
    ...readLatestRecoveryOperation(connection, document),
  })
}

function readWithSetAside(connection: SqliteRuntime): ProfileLogicalDocument | undefined {
  try {
    validatedLogicalDocument(readDocument(connection))
    return undefined
  } catch (error) {
    if (!(error instanceof ProfileRevisionCorruptionError)
      && !(error instanceof ProfileLogicalProjectionError)) throw error
    return setAsideUnreadableRecords(readSavedRecords(connection))
  }
}

export function appendSqliteProfileRecoveryRevision(options: {
  databasePath: string
  candidateId: string
  sourceRevision: number
  observedHighWater: number
  revision: number
  operationId: string
  recoveredAt: string
  hydrateAsset?: ProfileAssetHydrator
  openRuntime?: (databasePath: string) => SqliteRuntime
}): SqliteProfileRevisionInspection {
  return withSqliteRuntime(options.openRuntime ?? openSqliteRuntime, options.databasePath, (runtime) => {
    runtime.transaction('write', (connection) => {
      profileAgentHistorySchemaState(connection)
      profileAgentEventSchemaGenerationState(connection)
      connection.exec(CREATE_SCHEMA_SQL)
      ensureCurrentProfileSchema(connection)
      const document = readDocument(connection)
      hydrateRevisionDocument(document, options.hydrateAsset)
      validateRevisionHistory(connection, document)
      if (
        document.head.revision !== options.sourceRevision
        || !Number.isSafeInteger(options.observedHighWater)
        || options.observedHighWater < options.sourceRevision
        || !Number.isSafeInteger(options.revision)
        || options.revision !== options.observedHighWater + 1
        || options.candidateId.length === 0
        || options.operationId.length === 0
        || options.recoveredAt.length === 0
      ) throw new ProfileRevisionCorruptionError('SQLite Profile recovery revision is invalid')
      connection.prepare(`
INSERT INTO profile_revisions (
  profile_id, revision, previous_revision, commit_id, committed_at,
  actor_id, actor_kind, actor_transport, client_txn_id, idempotency_key,
  batch_digest, batch_json, receipt_json
) VALUES (?, ?, ?, ?, ?, 'profile-recovery', 'system', NULL, ?, NULL, NULL, NULL, NULL)
`).run(
        document.head.profileId,
        options.revision,
        options.sourceRevision,
        `recovery:${options.operationId}`,
        options.recoveredAt,
        options.operationId,
      )
      connection.prepare(`
INSERT INTO profile_recovery_events (
  profile_id, revision, candidate_id, source_revision,
  observed_high_water, operation_id, recovered_at
) VALUES (?, ?, ?, ?, ?, ?, ?)
`).run(
        document.head.profileId,
        options.revision,
        options.candidateId,
        options.sourceRevision,
        options.observedHighWater,
        options.operationId,
        options.recoveredAt,
      )
      const updated = connection.prepare(`
UPDATE profile_meta
SET current_revision = ?, updated_at = ?
WHERE profile_id = ? AND current_revision = ?
`).run(
        options.revision,
        options.recoveredAt,
        document.head.profileId,
        options.sourceRevision,
      )
      if (Number(updated.changes) !== 1) {
        throw new ProfileRevisionCorruptionError('SQLite Profile recovery compare-and-swap failed')
      }
    })
    if (!checkpointedInFull(runtime.checkpointFull())) {
      throw new ProfileRevisionCorruptionError('Recovered SQLite Profile checkpoint is incomplete')
    }
    if (!runtime.integrityCheck().ok) {
      throw new ProfileRevisionCorruptionError('Recovered SQLite Profile integrity check failed')
    }
    return runtime.transaction('read', (connection) => {
      const document = readDocument(connection)
      const blobRoots = readProfileAssetRoots(document, options.hydrateAsset)
      validateRevisionHistory(connection, document)
      return describeRevision(connection, document, blobRoots)
    })
  })
}

export function readLatestRecoveryOperation(
  runtime: SqliteRuntime,
  document: ProfileRevisionDocument,
): Pick<SqliteProfileRevisionInspection, 'latestRecovery'> {
  const row = runtime.prepare(`
SELECT operation_id, candidate_id, source_revision, observed_high_water
FROM profile_recovery_events
WHERE profile_id = ? AND revision = ?
`).get(document.head.profileId, document.head.revision)
  return row
    ? {
        latestRecovery: Object.freeze({
          operationId: readString(row, 'operation_id'),
          candidateId: readString(row, 'candidate_id'),
          sourceRevision: readInteger(row, 'source_revision'),
          observedHighWater: readInteger(row, 'observed_high_water'),
        }),
      }
    : {}
}
