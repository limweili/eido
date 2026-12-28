import {
  PROFILE_AGENT_INSTALLED_ACTOR_ID,
  type ProfileAgentCommandBatchReceipt,
  type ProfileAgentInstalledTransport,
} from '../src/persistence/profileAgentCommandInstallation'
import { PROFILE_AGENT_COMMAND_LIMITS } from '../src/persistence/profileAgentCommandPlan'
import {
  decodeProfileAgentEventRecord,
  PROFILE_AGENT_EVENT_RECORD_VERSION,
} from '../src/persistence/profileAgentEvent'
import {
  enumerateProfileLogicalAssetIds,
  ProfileLogicalProjectionError,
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
  validateInternalProfileAssetCommandBatch,
  validateProfileCommandBatch,
} from '../src/persistence/profileServiceContract'
import {
  auditAgentCommandRevision,
  type DurableRecordTransition,
} from './sqliteProfileAgentCommandAudit'
import {
  deriveProfileAgentRecordId,
  parseAgentCommandReceipt,
  parseAgentRecordChanges,
  readStoredAgentRequestEvidence,
} from './sqliteProfileAgentEvidence'
import {
  rewindAgentLogicalDocument,
  validateAgentDurableChangeEvidenceBounds,
  validateAgentEventEvidenceBounds,
  validateAgentModStampProvenanceClaims,
  validateAgentRecordTransitionChains,
  type AgentModStampProvenanceClaim,
} from './sqliteProfileAgentHistoryCheck'
import { parseReceipt } from './sqliteProfileCommandEvidence'
import {
  parseGuiProjectionReceipt,
  readStoredGuiProjectionRequestEvidence,
  type SqliteProfileGuiProjectionCommitReceipt,
} from './sqliteProfileGuiEvidence'
import {
  parseLifecycleReceipt,
  validLifecycleInsertion,
  validLifecycleSurvivingRecord,
} from './sqliteProfileLifecycleEvidence'
import {
  logicalRecordDigest,
  toLogicalDocument,
  validatedLogicalDocument,
} from './sqliteProfileRecords'
import {
  canonicalTimestamp,
  hasExactKeys,
  isNonEmptyStringArray,
  isObjectRecord,
  isUniqueStringArray,
  nonEmptyString,
  nonNegativeSafeInteger,
  parseJson,
  readColumn,
  readInteger,
  readLiteralOne,
  readString,
  sha256Hex,
  validSha256,
} from './sqliteProfileRowValues'
import {
  agentHistoryV2SchemaState,
  profileAgentEventSchemaGenerationState,
  profileAgentHistorySchemaState,
  profileGuiRecordChangeDigestSchemaState,
} from './sqliteProfileSchema'
import type { SqliteRow, SqliteRuntime } from './sqliteRuntime'

export function validateRevisionHistory(
  runtime: SqliteRuntime,
  document: ProfileRevisionDocument,
  options: Readonly<{ allowMissingAgentSchema?: boolean }> = {},
): void {
  const profileCount = readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_meta').get(),
    'count',
  )
  if (profileCount !== 1) {
    throw new ProfileRevisionCorruptionError('SQLite Profile must contain exactly one authority head')
  }
  const profileAgentEventSchemaGeneration = profileAgentEventSchemaGenerationState(runtime)
  const anchoredSeedProfileAgentEventManifest = profileAgentEventSchemaGeneration === 'current'
    ? readSeedProfileAgentEventManifest(runtime, document.records.length)
    : Object.freeze([])
  const agentSchemaPresent = profileAgentHistorySchemaState(runtime) === 'present'
  const agentHistoryV2SchemaPresent = agentSchemaPresent
    && agentHistoryV2SchemaState(runtime) === 'present'
  if (!agentSchemaPresent && options.allowMissingAgentSchema !== true) {
    throw new ProfileRevisionCorruptionError('SQLite Profile Agent history schema is missing')
  }
  const guiDigestSchemaPresent = profileGuiRecordChangeDigestSchemaState(runtime) === 'present'
  if (agentSchemaPresent && !guiDigestSchemaPresent) {
    throw new ProfileRevisionCorruptionError('SQLite Profile GUI change-digest schema is missing')
  }
  const recoveryRows = runtime.prepare(`
SELECT revision, candidate_id, source_revision, observed_high_water,
       operation_id, recovered_at
FROM profile_recovery_events
WHERE profile_id = ?
`).all(document.head.profileId)
  const totalRecoveryRows = readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_recovery_events').get(),
    'count',
  )
  if (totalRecoveryRows !== recoveryRows.length) {
    throw new ProfileRevisionCorruptionError('SQLite Profile contains foreign recovery history')
  }
  const recoveryByRevision = new Map<number, SqliteRow>()
  for (const row of recoveryRows) {
    const revision = readInteger(row, 'revision')
    if (recoveryByRevision.has(revision)) {
      throw new ProfileRevisionCorruptionError('SQLite Profile recovery revisions are duplicated')
    }
    recoveryByRevision.set(revision, row)
  }
  const lifecycleRows = runtime.prepare(`
SELECT revision, kind, operation_id, idempotency_key, request_digest,
       request_json, receipt_json, inserted_record_ids_json, committed_at
FROM profile_lifecycle_events
WHERE profile_id = ?
`).all(document.head.profileId)
  const totalLifecycleRows = readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_lifecycle_events').get(),
    'count',
  )
  if (totalLifecycleRows !== lifecycleRows.length) {
    throw new ProfileRevisionCorruptionError('SQLite Profile contains foreign lifecycle history')
  }
  let logicalRecordsById: ReadonlyMap<string, ProfileLogicalRecordSpec> | undefined
  const lifecycleByRevision = new Map<number, SqliteRow>()
  for (const row of lifecycleRows) {
    const revision = readInteger(row, 'revision')
    if (lifecycleByRevision.has(revision) || recoveryByRevision.has(revision)) {
      throw new ProfileRevisionCorruptionError('SQLite Profile lifecycle revisions are duplicated or ambiguous')
    }
    lifecycleByRevision.set(revision, row)
  }
  const guiRows = runtime.prepare(`
SELECT revision, generation, client_txn_id, idempotency_key, request_digest,
       request_json, receipt_json, changed_record_ids_json,
       appended_intent_event_ids_json, authorization_ids_json,
       committed_at, trusted_actor_id
FROM profile_gui_projection_events
WHERE profile_id = ?
`).all(document.head.profileId)
  const totalGuiRows = readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_gui_projection_events').get(),
    'count',
  )
  if (totalGuiRows !== guiRows.length) {
    throw new ProfileRevisionCorruptionError('SQLite Profile contains foreign GUI projection history')
  }
  const guiByRevision = new Map<number, SqliteRow>()
  for (const row of guiRows) {
    const revision = readInteger(row, 'revision')
    if (guiByRevision.has(revision)
      || recoveryByRevision.has(revision)
      || lifecycleByRevision.has(revision)) {
      throw new ProfileRevisionCorruptionError('SQLite Profile GUI revisions are duplicated or ambiguous')
    }
    guiByRevision.set(revision, row)
  }
  const guiRecordChangeRows = runtime.prepare(`
SELECT revision, record_id, change_kind,
       ${guiDigestSchemaPresent ? 'before_digest, after_digest' : 'NULL AS before_digest, NULL AS after_digest'}
FROM profile_gui_projection_record_changes
WHERE profile_id = ?
`).all(document.head.profileId)
  const totalGuiRecordChangeRows = readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_gui_projection_record_changes').get(),
    'count',
  )
  if (totalGuiRecordChangeRows !== guiRecordChangeRows.length) {
    throw new ProfileRevisionCorruptionError('SQLite Profile contains foreign GUI record-change history')
  }
  const guiRecordChangesByRevision = new Map<number, SqliteRow[]>()
  for (const row of guiRecordChangeRows) {
    const revision = readInteger(row, 'revision')
    const recordId = readString(row, 'record_id')
    const changeKind = readString(row, 'change_kind')
    const beforeDigest = readColumn(row, 'before_digest')
    const afterDigest = readColumn(row, 'after_digest')
    const legacyBarrier = beforeDigest === null && afterDigest === null
    const validDigestShape = legacyBarrier
      || (changeKind === 'insert' && beforeDigest === null && validSha256(afterDigest))
      || (changeKind === 'update' && validSha256(beforeDigest) && validSha256(afterDigest))
      || (changeKind === 'delete' && validSha256(beforeDigest) && afterDigest === null)
    if (!guiByRevision.has(revision)
      || recordId.length === 0
      || (changeKind !== 'insert' && changeKind !== 'update' && changeKind !== 'delete')
      || !validDigestShape) {
      throw new ProfileRevisionCorruptionError('SQLite Profile GUI record-change history is invalid')
    }
    const changes = guiRecordChangesByRevision.get(revision) ?? []
    changes.push(row)
    guiRecordChangesByRevision.set(revision, changes)
  }
  const agentEvidenceSizeRows = agentSchemaPresent ? runtime.prepare(`
SELECT revision,
       length(CAST(request_json AS BLOB)) AS request_bytes,
       length(CAST(receipt_json AS BLOB)) AS receipt_bytes,
       length(CAST(intent_event_ids_json AS BLOB)) AS intent_ids_bytes,
       length(CAST(${agentHistoryV2SchemaPresent
    ? 'profile_agent_event_ids_json'
    : "'[]'"} AS BLOB)) AS profile_event_ids_bytes,
       length(CAST(command_bindings_json AS BLOB)) AS bindings_bytes
FROM profile_agent_command_events
WHERE profile_id = ?
`).all(document.head.profileId) : []
  validateAgentEventEvidenceBounds(agentEvidenceSizeRows)
  const agentRows = agentSchemaPresent ? runtime.prepare(`
SELECT agent.revision, revisions.previous_revision, revisions.commit_id,
       revisions.committed_at AS revision_committed_at,
       revisions.actor_id AS revision_actor_id,
       revisions.actor_kind AS revision_actor_kind,
       revisions.actor_transport AS revision_actor_transport,
       revisions.client_txn_id AS revision_client_txn_id,
       revisions.idempotency_key AS revision_idempotency_key,
       revisions.batch_digest AS revision_batch_digest,
       revisions.batch_json AS revision_batch_json,
       revisions.receipt_json AS revision_receipt_json,
       agent.version,
       ${agentHistoryV2SchemaPresent
    ? 'agent.installed_surface_version'
    : '1 AS installed_surface_version'},
       agent.idempotency_key, agent.client_txn_id,
       agent.trusted_actor_id, agent.actor_transport, agent.request_digest,
       agent.request_json, agent.receipt_digest, agent.receipt_json,
       agent.changes_digest, agent.intent_event_ids_json,
       ${agentHistoryV2SchemaPresent
    ? 'agent.profile_agent_event_ids_json'
    : "'[]' AS profile_agent_event_ids_json"},
       agent.command_bindings_json, agent.committed_at
FROM profile_agent_command_events AS agent
JOIN profile_revisions AS revisions
  ON revisions.profile_id = agent.profile_id AND revisions.revision = agent.revision
WHERE agent.profile_id = ?
`).all(document.head.profileId) : []
  const totalAgentRows = agentSchemaPresent ? readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_agent_command_events').get(),
    'count',
  ) : 0
  if (totalAgentRows !== agentRows.length) {
    throw new ProfileRevisionCorruptionError('SQLite Profile contains foreign Agent command history')
  }
  const agentByRevision = new Map<number, SqliteRow>()
  for (const row of agentRows) {
    const revision = readInteger(row, 'revision')
    if (agentByRevision.has(revision)
      || recoveryByRevision.has(revision)
      || lifecycleByRevision.has(revision)
      || guiByRevision.has(revision)) {
      throw new ProfileRevisionCorruptionError('SQLite Profile Agent revisions are duplicated or ambiguous')
    }
    agentByRevision.set(revision, row)
  }
  const agentRecordChangeSizeRows = agentSchemaPresent ? runtime.prepare(`
SELECT revision, record_id, change_kind,
       CASE WHEN before_json IS NULL THEN 4 ELSE length(CAST(before_json AS BLOB)) END AS before_bytes,
       CASE WHEN after_json IS NULL THEN 4 ELSE length(CAST(after_json AS BLOB)) END AS after_bytes
FROM profile_agent_command_record_changes
WHERE profile_id = ?
`).all(document.head.profileId) : []
  validateAgentDurableChangeEvidenceBounds(agentRecordChangeSizeRows, agentByRevision)
  const agentRecordChangeRows = agentSchemaPresent ? runtime.prepare(`
SELECT revision, record_id, change_kind, before_json, after_json
FROM profile_agent_command_record_changes
WHERE profile_id = ?
`).all(document.head.profileId) : []
  const totalAgentRecordChangeRows = agentSchemaPresent ? readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_agent_command_record_changes').get(),
    'count',
  ) : 0
  if (totalAgentRecordChangeRows !== agentRecordChangeRows.length) {
    throw new ProfileRevisionCorruptionError('SQLite Profile contains foreign Agent record-change history')
  }
  const agentRecordChangesByRevision = new Map<number, SqliteRow[]>()
  for (const row of agentRecordChangeRows) {
    const revision = readInteger(row, 'revision')
    const recordId = readString(row, 'record_id')
    const changeKind = readString(row, 'change_kind')
    if (!agentByRevision.has(revision)
      || recordId.length === 0
      || (changeKind !== 'insert' && changeKind !== 'update' && changeKind !== 'delete')) {
      throw new ProfileRevisionCorruptionError('SQLite Profile Agent record-change history is invalid')
    }
    const changes = agentRecordChangesByRevision.get(revision) ?? []
    changes.push(row)
    agentRecordChangesByRevision.set(revision, changes)
  }
  const authorizationRows = runtime.prepare(`
SELECT authorization_id, profile_id, base_revision, idea_id, board_id,
       created_at, expires_at, consumed_revision, consumed_idempotency_key
FROM profile_gui_idea_authorizations
WHERE profile_id = ?
`).all(document.head.profileId)
  const totalAuthorizationRows = readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_gui_idea_authorizations').get(),
    'count',
  )
  if (totalAuthorizationRows !== authorizationRows.length) {
    throw new ProfileRevisionCorruptionError('SQLite Profile contains foreign GUI Idea authorization history')
  }
  const authorizationById = new Map<string, SqliteRow>()
  for (const row of authorizationRows) {
    const authorizationId = readString(row, 'authorization_id')
    const profileId = readString(row, 'profile_id')
    const baseRevision = readInteger(row, 'base_revision')
    const ideaId = readString(row, 'idea_id')
    const boardId = readString(row, 'board_id')
    const createdAt = readString(row, 'created_at')
    const expiresAt = readString(row, 'expires_at')
    const consumedRevisionColumn = readColumn(row, 'consumed_revision')
    const consumedKeyColumn = readColumn(row, 'consumed_idempotency_key')
    if (authorizationById.has(authorizationId)
      || profileId !== document.head.profileId
      || baseRevision > document.head.revision
      || boardId !== `board:${ideaId}`
      || !canonicalTimestamp(createdAt)
      || !canonicalTimestamp(expiresAt)
      || Date.parse(createdAt) >= Date.parse(expiresAt)
      || consumedRevisionColumn === undefined
      || consumedKeyColumn === undefined
      || (consumedRevisionColumn === null) !== (consumedKeyColumn === null)
      || (consumedRevisionColumn !== null
        && (!nonNegativeSafeInteger(consumedRevisionColumn)
          || !nonEmptyString(consumedKeyColumn)))) {
      throw new ProfileRevisionCorruptionError('SQLite Profile GUI Idea authorization is invalid')
    }
    authorizationById.set(authorizationId, row)
  }
  if (lifecycleRows.length > 0 || guiRows.length > 0 || agentRows.length > 0) {
    try {
      const logicalDocument = validatedLogicalDocument(document)
      logicalRecordsById = new Map(logicalDocument.records.map((record) => [record.recordId, record] as const))
    } catch (error) {
      if (error instanceof ProfileLogicalProjectionError) {
        throw new ProfileRevisionCorruptionError(error.message)
      }
      throw error
    }
  }
  const guiReceiptByRevision = new Map<number, SqliteProfileGuiProjectionCommitReceipt>()
  const guiDeletionRevisionsByRecordId = new Map<string, number[]>()
  for (const row of guiRows) {
    const revision = readInteger(row, 'revision')
    const receipt = parseGuiProjectionReceipt(readString(row, 'receipt_json'), row, document)
    guiReceiptByRevision.set(revision, receipt)
    for (const recordId of receipt.deletedRecordIds) {
      const deletionRevisions = guiDeletionRevisionsByRecordId.get(recordId) ?? []
      deletionRevisions.push(revision)
      guiDeletionRevisionsByRecordId.set(recordId, deletionRevisions)
    }
  }
  const agentReceiptByRevision = new Map<number, ProfileAgentCommandBatchReceipt>()
  const agentChangesByRevision = new Map<number, readonly DurableRecordTransition[]>()
  const agentDeletionRevisionsByRecordId = new Map<string, number[]>()
  for (const [revision, row] of agentByRevision) {
    agentReceiptByRevision.set(revision, parseAgentCommandReceipt(row, document))
    const changes = parseAgentRecordChanges(agentRecordChangesByRevision.get(revision) ?? [])
    const changesJson = canonicalProfileJson(changes)
    if (sha256Hex(changesJson) !== readString(row, 'changes_digest')) {
      throw new ProfileRevisionCorruptionError('Profile Agent record-change digest is invalid')
    }
    agentChangesByRevision.set(revision, changes)
    for (const change of changes) {
      if (change.changeKind !== 'delete') continue
      const recordId = change.recordId
      const deletionRevisions = agentDeletionRevisionsByRecordId.get(recordId) ?? []
      deletionRevisions.push(revision)
      agentDeletionRevisionsByRecordId.set(recordId, deletionRevisions)
    }
  }
  const recordWasDeletedAfter = (recordId: string, revision: number): boolean => (
    guiDeletionRevisionsByRecordId.get(recordId)?.some(
      (deletionRevision) => deletionRevision > revision,
    ) === true
    || agentDeletionRevisionsByRecordId.get(recordId)?.some(
      (deletionRevision) => deletionRevision > revision,
    ) === true
  )
  const revisions = runtime.prepare(`
SELECT revision, previous_revision, commit_id, committed_at,
       actor_id, actor_kind, actor_transport, client_txn_id, idempotency_key,
       batch_digest, batch_json, receipt_json
FROM profile_revisions
WHERE profile_id = ?
ORDER BY revision
`).all(document.head.profileId)
  const totalRevisions = readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_revisions').get(),
    'count',
  )
  const totalRecords = readInteger(
    runtime.prepare('SELECT COUNT(*) AS count FROM profile_records').get(),
    'count',
  )
  if (totalRevisions !== revisions.length || totalRecords !== document.records.length) {
    throw new ProfileRevisionCorruptionError('SQLite Profile contains records outside its authority head')
  }
  if (revisions.length === 0) {
    throw new ProfileRevisionCorruptionError('SQLite Profile revision history is missing')
  }
  const seed = revisions[0]!
  const seedRevision = readInteger(seed, 'revision')
  if (
    readColumn(seed, 'previous_revision') !== null
    || readString(seed, 'commit_id') !== `seed:${document.head.profileId}:${seedRevision}`
    || readString(seed, 'committed_at').length === 0
    || recoveryByRevision.has(seedRevision)
    || lifecycleByRevision.has(seedRevision)
    || guiByRevision.has(seedRevision)
    || agentByRevision.has(seedRevision)
    || !revisionPayloadColumnsAreNull(seed)
  ) throw new ProfileRevisionCorruptionError('SQLite Profile seed revision is invalid')

  let nextProfileAgentEventOrdinal = 0
  let maximumProfileAgentEventSequence = 0
  const seedProfileAgentEvents = document.records.filter((record) => (
    record.kind === 'profile-agent-event' && record.createdRevision === seedRevision
  )).sort((left, right) => left.ordinal - right.ordinal)
  const logicalSeedRecordsById = new Map(toLogicalDocument(document).records.map((record) => (
    [record.recordId, record] as const
  )))
  const observedSeedProfileAgentEventManifest = seedProfileAgentEvents.map((event) => Object.freeze({
    recordId: event.recordId,
    logicalRecordDigest: logicalRecordDigest(logicalSeedRecordsById.get(event.recordId)!),
  }))
  if (canonicalProfileJson(observedSeedProfileAgentEventManifest)
    !== canonicalProfileJson(anchoredSeedProfileAgentEventManifest)) {
    throw new ProfileRevisionCorruptionError('SQLite Profile seed Agent event identity anchor is invalid')
  }
  for (const event of seedProfileAgentEvents) {
    const decoded = decodeProfileAgentEventRecord({
      recordId: event.recordId,
      kind: event.kind,
      ownerId: event.ownerId,
      parentId: event.parentId,
      recordVersion: PROFILE_AGENT_EVENT_RECORD_VERSION,
      payload: event.payload,
    })
    if (!decoded.ok
      || decoded.value.ownerId !== document.head.profileId
      || event.ordinal !== nextProfileAgentEventOrdinal
      || event.updatedRevision !== seedRevision
      || decoded.value.payload.seq <= maximumProfileAgentEventSequence) {
      throw new ProfileRevisionCorruptionError('SQLite Profile seed Agent event order is invalid')
    }
    nextProfileAgentEventOrdinal += 1
    maximumProfileAgentEventSequence = decoded.value.payload.seq
  }

  let previousRevision = seedRevision
  const claimedIntentEventIds = new Set<string>()
  const claimedProfileAgentEventIds = new Set<string>()
  const claimedAuthorizationIds = new Set<string>()
  const claimedIdempotencyKeys = new Set<string>()
  const agentModStampProvenanceClaims: AgentModStampProvenanceClaim[] = []
  const opaqueTransitionRevisionsByRecordId = new Map<string, number[]>()
  const unprovenReinsertionRevisions = new Map<string, number>()
  const proveReinsertion = (recordId: string, revision: number): void => {
    if (unprovenReinsertionRevisions.get(recordId) === revision) {
      unprovenReinsertionRevisions.delete(recordId)
    }
  }
  const rememberOpaqueTransition = (recordId: string, revision: number): void => {
    proveReinsertion(recordId, revision)
    const revisions = opaqueTransitionRevisionsByRecordId.get(recordId) ?? []
    revisions.push(revision)
    opaqueTransitionRevisionsByRecordId.set(recordId, revisions)
  }
  const claimIdempotencyKey = (key: string): void => {
    if (key.length === 0 || claimedIdempotencyKeys.has(key)) {
      throw new ProfileRevisionCorruptionError('SQLite Profile idempotency evidence is ambiguous')
    }
    claimedIdempotencyKeys.add(key)
  }
  const recordsById = new Map<string, ProfileRevisionRecord>()
  const recordsStampedAtRevisionMap = new Map<number, string[]>()
  for (const record of document.records) {
    recordsById.set(record.recordId, record)
    const createdBucket = recordsStampedAtRevisionMap.get(record.createdRevision)
    if (createdBucket) createdBucket.push(record.recordId)
    else recordsStampedAtRevisionMap.set(record.createdRevision, [record.recordId])
    if (record.updatedRevision !== record.createdRevision) {
      const updatedBucket = recordsStampedAtRevisionMap.get(record.updatedRevision)
      if (updatedBucket) updatedBucket.push(record.recordId)
      else recordsStampedAtRevisionMap.set(record.updatedRevision, [record.recordId])
    }
  }

  for (const row of revisions.slice(1)) {
    const revision = readInteger(row, 'revision')
    const persistedPrevious = readInteger(row, 'previous_revision')
    const recovery = recoveryByRevision.get(revision)
    const lifecycle = lifecycleByRevision.get(revision)
    const gui = guiByRevision.get(revision)
    const agent = agentByRevision.get(revision)
    if (recovery) {
      const sourceRevision = readInteger(recovery, 'source_revision')
      const highWater = readInteger(recovery, 'observed_high_water')
      const operationId = readString(recovery, 'operation_id')
      const recoveredAt = readString(recovery, 'recovered_at')
      if (
        persistedPrevious !== previousRevision
        || sourceRevision !== previousRevision
        || highWater < sourceRevision
        || revision !== highWater + 1
        || readString(recovery, 'candidate_id').length === 0
        || readString(row, 'commit_id') !== `recovery:${operationId}`
        || readString(row, 'committed_at') !== recoveredAt
        || readString(row, 'actor_id') !== 'profile-recovery'
        || readString(row, 'actor_kind') !== 'system'
        || readString(row, 'client_txn_id') !== operationId
        || readColumn(row, 'actor_transport') !== null
        || readColumn(row, 'idempotency_key') !== null
        || readColumn(row, 'batch_digest') !== null
        || readColumn(row, 'batch_json') !== null
        || readColumn(row, 'receipt_json') !== null
      ) throw new ProfileRevisionCorruptionError('SQLite Profile recovery revision is invalid')
    } else if (lifecycle) {
      claimIdempotencyKey(readString(lifecycle, 'idempotency_key'))
      const operationId = readString(lifecycle, 'operation_id')
      const committedAt = readString(lifecycle, 'committed_at')
      const kind = readString(lifecycle, 'kind')
      const requestJson = readString(lifecycle, 'request_json')
      const insertedJson = readString(lifecycle, 'inserted_record_ids_json')
      const insertedIds = parseJson(insertedJson, 'Profile lifecycle inserted IDs')
      if (
        revision !== previousRevision + 1
        || persistedPrevious !== previousRevision
        || (kind !== 'duplicate-idea' && kind !== 'import-idea')
        || readString(row, 'commit_id') !== `lifecycle:${operationId}`
        || readString(row, 'committed_at') !== committedAt
        || readString(row, 'actor_id') !== 'profile-lifecycle'
        || readString(row, 'actor_kind') !== 'system'
        || readString(row, 'client_txn_id') !== operationId
        || readColumn(row, 'actor_transport') !== null
        || readColumn(row, 'idempotency_key') !== null
        || readColumn(row, 'batch_digest') !== null
        || readColumn(row, 'batch_json') !== null
        || readColumn(row, 'receipt_json') !== null
        || sha256Hex(requestJson) !== readString(lifecycle, 'request_digest')
        || canonicalProfileJson(parseJson(requestJson, 'Profile lifecycle request')) !== requestJson
        || !isNonEmptyStringArray(insertedIds)
        || canonicalProfileJson([...insertedIds].sort()) !== insertedJson
      ) throw new ProfileRevisionCorruptionError('SQLite Profile lifecycle revision is invalid')
      const receipt = parseLifecycleReceipt(readString(lifecycle, 'receipt_json'), lifecycle, document)
      for (const recordId of receipt.insertedRecordIds) rememberOpaqueTransition(recordId, revision)
      if (receipt.kind !== kind || canonicalProfileJson(receipt.insertedRecordIds) !== insertedJson) {
        throw new ProfileRevisionCorruptionError('SQLite Profile lifecycle receipt evidence is invalid')
      }
      const insertedRecords: ProfileLogicalRecordSpec[] = []
      let insertionHasMissingRecords = false
      let insertionHasUpdatedRecords = false
      for (const recordId of receipt.insertedRecordIds) {
        const record = recordsById.get(recordId)
        const logicalRecord = logicalRecordsById?.get(recordId)
        if (!record || !logicalRecord) {
          if (!recordWasDeletedAfter(recordId, revision)) {
            throw new ProfileRevisionCorruptionError('SQLite Profile lifecycle record evidence is invalid')
          }
          insertionHasMissingRecords = true
          continue
        }
        if (record.createdRevision > revision && recordWasDeletedAfter(recordId, revision)) {
          unprovenReinsertionRevisions.set(recordId, record.createdRevision)
          insertionHasMissingRecords = true
          continue
        }
        if (record.createdRevision !== revision || record.updatedRevision < revision) {
          throw new ProfileRevisionCorruptionError('SQLite Profile lifecycle record evidence is invalid')
        }
        if (record.updatedRevision !== revision) insertionHasUpdatedRecords = true
        if (record.kind === 'intent-event') claimedIntentEventIds.add(record.recordId)
        insertedRecords.push(logicalRecord)
      }
      if (
        !receipt.insertedRecordIds.includes(receipt.targetIdeaId)
        || !receipt.insertedRecordIds.includes(`board:${receipt.targetIdeaId}`)
        || (insertionHasMissingRecords
          ? !insertedRecords.every((record) => validLifecycleSurvivingRecord(
            receipt.targetIdeaId,
            record,
          ))
          : !validLifecycleInsertion(receipt.targetIdeaId, insertedRecords))
        || (!insertionHasMissingRecords && !insertionHasUpdatedRecords
          && canonicalProfileJson(receipt.importedAssetIds)
            !== canonicalProfileJson(enumerateProfileLogicalAssetIds(insertedRecords)))
      ) throw new ProfileRevisionCorruptionError('SQLite Profile lifecycle receipt closure is invalid')
    } else if (gui) {
      const requestJson = readString(gui, 'request_json')
      const evidence = readStoredGuiProjectionRequestEvidence(
        parseJson(requestJson, 'Profile GUI projection request'),
      )
      const requestDigest = readString(gui, 'request_digest')
      const changedJson = readString(gui, 'changed_record_ids_json')
      const appendedJson = readString(gui, 'appended_intent_event_ids_json')
      const authorizationJson = readString(gui, 'authorization_ids_json')
      const changedIds = parseJson(changedJson, 'Profile GUI projection changed record IDs')
      const appendedIds = parseJson(appendedJson, 'Profile GUI projection Intent event IDs')
      const authorizationIds = parseJson(authorizationJson, 'Profile GUI projection authorization IDs')
      const clientTxnId = readString(gui, 'client_txn_id')
      const idempotencyKey = readString(gui, 'idempotency_key')
      claimIdempotencyKey(idempotencyKey)
      const committedAt = readString(gui, 'committed_at')
      const trustedActorId = readString(gui, 'trusted_actor_id')
      const receipt = guiReceiptByRevision.get(revision)
      const recordChanges = guiRecordChangesByRevision.get(revision) ?? []
      const durableChangedRecordIds = recordChanges
        .map((recordChange) => readString(recordChange, 'record_id'))
        .sort()
      const durableDeletedRecordIds = recordChanges
        .filter((recordChange) => readString(recordChange, 'change_kind') === 'delete')
        .map((recordChange) => readString(recordChange, 'record_id'))
        .sort()
      const durableInsertedRecordIds = new Set(recordChanges
        .filter((recordChange) => readString(recordChange, 'change_kind') === 'insert')
        .map((recordChange) => readString(recordChange, 'record_id')))
      if (
        revision !== previousRevision + 1
        || persistedPrevious !== previousRevision
        || !evidence
        || !receipt
        || canonicalProfileJson(evidence) !== requestJson
        || !/^[a-f0-9]{64}$/.test(requestDigest)
        || evidence.requestDigest !== requestDigest
        || evidence.expectedRevision !== previousRevision
        || evidence.profileId !== document.head.profileId
        || evidence.generation !== readInteger(gui, 'generation')
        || evidence.clientTxnId !== clientTxnId
        || evidence.idempotencyKey !== idempotencyKey
        || evidence.committedAt !== committedAt
        || evidence.trustedActorId !== trustedActorId
        || readString(row, 'commit_id') !== `gui:${clientTxnId}`
        || readString(row, 'committed_at') !== committedAt
        || readString(row, 'actor_id') !== trustedActorId
        || readString(row, 'actor_kind') !== 'user'
        || readString(row, 'client_txn_id') !== clientTxnId
        || readColumn(row, 'actor_transport') !== null
        || readColumn(row, 'idempotency_key') !== null
        || readColumn(row, 'batch_digest') !== null
        || readColumn(row, 'batch_json') !== null
        || readColumn(row, 'receipt_json') !== null
        || !isUniqueStringArray(changedIds)
        || !isUniqueStringArray(appendedIds)
        || !isUniqueStringArray(authorizationIds)
        || canonicalProfileJson([...changedIds].sort()) !== changedJson
        || canonicalProfileJson([...appendedIds].sort()) !== appendedJson
        || canonicalProfileJson([...authorizationIds].sort()) !== authorizationJson
        || canonicalProfileJson(durableChangedRecordIds) !== changedJson
        || canonicalProfileJson(durableDeletedRecordIds)
          !== canonicalProfileJson(receipt.deletedRecordIds)
        || appendedIds.some((recordId) => !changedIds.includes(recordId))
        || appendedIds.some((recordId) => !durableInsertedRecordIds.has(recordId))
        || receipt.deletedRecordIds.some((recordId) => !changedIds.includes(recordId))
        || appendedIds.some((recordId) => receipt.deletedRecordIds.includes(recordId))
      ) throw new ProfileRevisionCorruptionError('SQLite Profile GUI projection revision is invalid')
      if (canonicalProfileJson(receipt.changedRecordIds) !== changedJson
        || canonicalProfileJson(receipt.appendedIntentEventIds) !== appendedJson
        || canonicalProfileJson(receipt.authorizationIds) !== authorizationJson) {
        throw new ProfileRevisionCorruptionError('SQLite Profile GUI receipt closure is invalid')
      }
      const changedIdSet = new Set(changedIds as string[])
      const deletedIdSet = new Set(receipt.deletedRecordIds)
      const recordsStampedAtRevision = recordsStampedAtRevisionMap.get(revision) ?? []
      if (recordsStampedAtRevision.some((recordId) => !changedIdSet.has(recordId))
        || receipt.deletedRecordIds.some((recordId) => {
          const currentRecord = recordsById.get(recordId)
          return currentRecord !== undefined && currentRecord.createdRevision <= revision
        })
        || (changedIds as string[]).some((recordId) => {
          if (deletedIdSet.has(recordId)) return false
          const currentRecord = recordsById.get(recordId)
          return (!currentRecord
            || currentRecord.createdRevision > revision
            || currentRecord.updatedRevision < revision)
            && !recordWasDeletedAfter(recordId, revision)
        })
        || (revision === document.head.revision
          && canonicalProfileJson([
            ...new Set([...recordsStampedAtRevision, ...receipt.deletedRecordIds]),
          ].sort()) !== changedJson)) {
        throw new ProfileRevisionCorruptionError('SQLite Profile GUI changed-record evidence is invalid')
      }
      for (const recordId of durableInsertedRecordIds) proveReinsertion(recordId, revision)
      for (const eventId of appendedIds) {
        const event = recordsById.get(eventId)
        if (claimedIntentEventIds.has(eventId)
          || (!event && !recordWasDeletedAfter(eventId, revision))
          || (event && (event.kind !== 'intent-event'
            || event.createdRevision !== revision
            || event.updatedRevision !== revision
            || !isObjectRecord(event.payload)
            || event.payload.actorId !== trustedActorId))) {
          throw new ProfileRevisionCorruptionError('SQLite Profile GUI Intent event evidence is invalid')
        }
        claimedIntentEventIds.add(eventId)
      }
      for (const authorizationId of authorizationIds) {
        const authorizationRow = authorizationById.get(authorizationId)
        if (!authorizationRow
          || claimedAuthorizationIds.has(authorizationId)
          || readString(authorizationRow, 'profile_id') !== document.head.profileId
          || readInteger(authorizationRow, 'base_revision') !== previousRevision
          || !changedIds.includes(readString(authorizationRow, 'idea_id'))
          || !changedIds.includes(readString(authorizationRow, 'board_id'))
          || Date.parse(readString(authorizationRow, 'created_at')) > Date.parse(committedAt)
          || Date.parse(committedAt) >= Date.parse(readString(authorizationRow, 'expires_at'))
          || readInteger(authorizationRow, 'consumed_revision') !== revision
          || readString(authorizationRow, 'consumed_idempotency_key') !== idempotencyKey) {
          throw new ProfileRevisionCorruptionError('SQLite Profile GUI authorization evidence is invalid')
        }
        claimedAuthorizationIds.add(authorizationId)
      }
    } else if (agent) {
      const evidence = readStoredAgentRequestEvidence(agent)
      const receipt = agentReceiptByRevision.get(revision)
      const changes = agentChangesByRevision.get(revision) ?? []
      const clientTxnId = readString(agent, 'client_txn_id')
      const idempotencyKey = readString(agent, 'idempotency_key')
      claimIdempotencyKey(idempotencyKey)
      const transport = readString(agent, 'actor_transport')
      const committedAt = readString(agent, 'committed_at')
      const requestJson = readString(agent, 'request_json')
      const storedCommandBindings = parseJson(
        readString(agent, 'command_bindings_json'),
        'Profile Agent command bindings',
      )
      if (revision !== previousRevision + 1
        || persistedPrevious !== previousRevision
        || readLiteralOne(agent, 'version') !== 1
        || !evidence
        || !receipt
        || evidence.request.dryRun
        || evidence.request.expectedRevision !== previousRevision
        || evidence.request.idempotencyKey !== idempotencyKey
        || evidence.profileId !== document.head.profileId
        || evidence.transport !== transport
        || evidence.clientTxnId !== clientTxnId
        || readString(agent, 'trusted_actor_id') !== PROFILE_AGENT_INSTALLED_ACTOR_ID
        || sha256Hex(requestJson) !== readString(agent, 'request_digest')
        || readString(row, 'commit_id') !== `agent:${clientTxnId}`
        || readString(row, 'committed_at') !== committedAt
        || readString(row, 'actor_id') !== PROFILE_AGENT_INSTALLED_ACTOR_ID
        || readString(row, 'actor_kind') !== 'agent'
        || readString(row, 'actor_transport') !== transport
        || readString(row, 'client_txn_id') !== clientTxnId
        || readColumn(row, 'idempotency_key') !== null
        || readColumn(row, 'batch_digest') !== null
        || readColumn(row, 'batch_json') !== null
        || readColumn(row, 'receipt_json') !== null
        || receipt.commandResults.length !== evidence.request.commands.length
        || receipt.commandResults.some((result, index) => (
          result.commandId !== evidence.request.commands[index]?.id
          || result.name !== evidence.request.commands[index]?.name
        ))
        || receipt.effects.intentEvents !== receipt.intentEventIds.length
        || (receipt.version !== 1
          && receipt.effects.profileAgentEvents !== receipt.profileAgentEventIds.length)) {
        throw new ProfileRevisionCorruptionError('SQLite Profile Agent command revision is invalid')
      }
      const commandBindings = auditAgentCommandRevision(
        evidence.request,
        receipt,
        changes,
        {
          installedSurfaceVersion: evidence.installedSurfaceVersion,
          profileId: document.head.profileId,
          clientTxnId,
          committedAt,
          transport: transport as ProfileAgentInstalledTransport,
          ...(evidence.actor === undefined ? {} : { actor: evidence.actor }),
          storedCommandBindings,
          ...(revision === document.head.revision
            ? {
                baseDocument: rewindAgentLogicalDocument(
                  toLogicalDocument(document),
                  changes,
                  previousRevision,
                  receipt,
                ),
              }
            : {}),
        },
        {
          deriveId: deriveProfileAgentRecordId,
          contentSha256: sha256Hex,
          recordDigest: logicalRecordDigest,
        },
      )
      if (!commandBindings
        || canonicalProfileJson(commandBindings) !== readString(agent, 'command_bindings_json')) {
        throw new ProfileRevisionCorruptionError('SQLite Profile Agent result bindings are invalid')
      }
      for (const binding of commandBindings) {
        const provenance = 'stampProvenance' in binding ? binding.stampProvenance : undefined
        if (provenance === undefined) continue
        agentModStampProvenanceClaims.push(Object.freeze({ revision, provenance }))
      }

      const changedIds = changes.map((change) => change.recordId)
      const changedIdSet = new Set(changedIds)
      const deletedIds = changes
        .filter((change) => change.changeKind === 'delete')
        .map((change) => change.recordId)
      const recordsStampedAtRevision = recordsStampedAtRevisionMap.get(revision) ?? []
      if (recordsStampedAtRevision.some((recordId) => !changedIdSet.has(recordId))
        || (revision === document.head.revision
          && canonicalProfileJson([...new Set([...recordsStampedAtRevision, ...deletedIds])].sort())
            !== canonicalProfileJson([...changedIds].sort()))) {
        throw new ProfileRevisionCorruptionError('SQLite Profile Agent changed-record closure is invalid')
      }
      for (const change of changes) {
        const persistedRecord = recordsById.get(change.recordId)
        const logicalPersisted = logicalRecordsById?.get(change.recordId)
        if (change.changeKind === 'delete') {
          if (persistedRecord && persistedRecord.createdRevision <= revision) {
            throw new ProfileRevisionCorruptionError('SQLite Profile Agent tombstone closure is invalid')
          }
          continue
        }
        if (!persistedRecord || !logicalPersisted) {
          if (!recordWasDeletedAfter(change.recordId, revision)) {
            throw new ProfileRevisionCorruptionError('SQLite Profile Agent after-record evidence is missing')
          }
          continue
        }
        if (persistedRecord.createdRevision > revision) {
          if (!recordWasDeletedAfter(change.recordId, revision)) {
            throw new ProfileRevisionCorruptionError('SQLite Profile Agent record was replaced without a tombstone')
          }
          continue
        }
        if (persistedRecord.updatedRevision < revision) {
          throw new ProfileRevisionCorruptionError('SQLite Profile Agent record revision regressed')
        }
        if (persistedRecord.updatedRevision === revision
          && canonicalProfileJson(logicalPersisted) !== canonicalProfileJson(change.after)) {
          throw new ProfileRevisionCorruptionError('SQLite Profile Agent after-record evidence changed')
        }
      }
      const insertedIntentChanges = changes.filter((change) => (
        change.changeKind === 'insert' && change.after?.kind === 'intent-event'
      ))
      if (insertedIntentChanges.length !== receipt.intentEventIds.length
        || insertedIntentChanges.some((change) => !receipt.intentEventIds.includes(change.recordId))) {
        throw new ProfileRevisionCorruptionError('SQLite Profile Agent Intent change closure is invalid')
      }
      for (const eventId of receipt.intentEventIds) {
        const change = insertedIntentChanges.find((candidate) => candidate.recordId === eventId)
        const event = change?.after
        if (!event
          || claimedIntentEventIds.has(eventId)
          || !isObjectRecord(event.payload)
          || event.payload.id !== eventId
          || event.payload.actorId !== PROFILE_AGENT_INSTALLED_ACTOR_ID
          || event.payload.clientTxnId !== clientTxnId
          || event.payload.commitId !== receipt.commitId
          || event.payload.at !== committedAt
          || !Number.isSafeInteger(event.payload.seq)
          || Number(event.payload.seq) <= 0) {
          throw new ProfileRevisionCorruptionError('SQLite Profile Agent Intent event evidence is invalid')
        }
        claimedIntentEventIds.add(eventId)
      }
      const profileAgentEventIds: readonly string[] = receipt.version === 1
        ? []
        : receipt.profileAgentEventIds
      const insertedProfileAgentChanges = changes.filter((change) => (
        change.changeKind === 'insert' && change.after?.kind === 'profile-agent-event'
      ))
      if (insertedProfileAgentChanges.length !== profileAgentEventIds.length
        || insertedProfileAgentChanges.some((change) => (
          !profileAgentEventIds.includes(change.recordId)
        ))) {
        throw new ProfileRevisionCorruptionError('SQLite Profile Agent event change closure is invalid')
      }
      for (const eventId of profileAgentEventIds) {
        const change = insertedProfileAgentChanges.find((candidate) => candidate.recordId === eventId)
        const event = change?.after
        const decoded = event == null ? undefined : decodeProfileAgentEventRecord({
          recordId: event.recordId,
          kind: event.kind,
          ownerId: event.ownerId,
          parentId: event.parentId,
          recordVersion: PROFILE_AGENT_EVENT_RECORD_VERSION,
          payload: event.payload,
        })
        if (!decoded?.ok
          || claimedProfileAgentEventIds.has(eventId)
          || decoded.value.payload.actorId !== PROFILE_AGENT_INSTALLED_ACTOR_ID
          || decoded.value.payload.clientTxnId !== clientTxnId
          || decoded.value.payload.commitId !== receipt.commitId
          || decoded.value.payload.at !== committedAt
          || event?.ordinal !== nextProfileAgentEventOrdinal
          || decoded.value.payload.seq !== maximumProfileAgentEventSequence + 1) {
          throw new ProfileRevisionCorruptionError('SQLite Profile Agent event evidence is invalid')
        }
        claimedProfileAgentEventIds.add(eventId)
        nextProfileAgentEventOrdinal += 1
        maximumProfileAgentEventSequence = decoded.value.payload.seq
      }
    } else {
      if (revision !== previousRevision + 1 || persistedPrevious !== previousRevision) {
        throw new ProfileRevisionCorruptionError('SQLite Profile revision chain is invalid')
      }
      const batchJson = readString(row, 'batch_json')
      const parsed = parseJson(batchJson, 'Profile command batch')
      const publicBatch = validateProfileCommandBatch(parsed)
      const batch = publicBatch.ok ? publicBatch : validateInternalProfileAssetCommandBatch(parsed)
      if (!batch.ok || canonicalProfileJson(batch.value) !== batchJson) {
        throw new ProfileRevisionCorruptionError('SQLite Profile command batch is invalid')
      }
      claimIdempotencyKey(batch.value.idempotencyKey)
      const digest = sha256Hex(batchJson)
      if (
        readString(row, 'batch_digest') !== digest
        || readString(row, 'actor_id') !== batch.value.actor.id
        || readString(row, 'actor_kind') !== batch.value.actor.kind
        || readString(row, 'actor_transport') !== batch.value.actor.transport
        || readString(row, 'client_txn_id') !== batch.value.clientTxnId
        || readString(row, 'idempotency_key') !== batch.value.idempotencyKey
      ) throw new ProfileRevisionCorruptionError('SQLite Profile command revision attribution is invalid')
      const receipt = parseReceipt(
        readString(row, 'receipt_json'),
        {
          revision,
          previousRevision: persistedPrevious,
          commitId: readString(row, 'commit_id'),
          committedAt: readString(row, 'committed_at'),
          actorId: readString(row, 'actor_id'),
          clientTxnId: readString(row, 'client_txn_id'),
        },
        batch.value,
        document,
      )
      for (const recordId of receipt.affectedIds) rememberOpaqueTransition(recordId, revision)
      const legacyIntentEvent = receipt.intentEvents[0]!
      rememberOpaqueTransition(`board:${legacyIntentEvent.ideaId}`, revision)
      rememberOpaqueTransition(legacyIntentEvent.id, revision)
      const eventId = receipt.intentEvents[0]!.id
      const persistedEvent = document.records.some((record) => (
        record.kind === 'intent-event' && record.recordId === eventId
      ))
      if (claimedIntentEventIds.has(eventId)
        || (!persistedEvent && !recordWasDeletedAfter(eventId, revision))) {
        throw new ProfileRevisionCorruptionError('SQLite Profile Intent event is claimed by multiple receipts')
      }
      claimedIntentEventIds.add(eventId)
    }
    previousRevision = revision
  }
  if (unprovenReinsertionRevisions.size > 0) {
    throw new ProfileRevisionCorruptionError('SQLite Profile lifecycle record evidence is invalid')
  }
  validateAgentModStampProvenanceClaims({
    claims: agentModStampProvenanceClaims,
    logicalRecordsById: logicalRecordsById ?? new Map(),
    agentChangesByRevision,
    guiRecordChangesByRevision,
  })
  validateAgentRecordTransitionChains({
    document,
    immutableSeedProfileAgentEventIds: new Set(
      anchoredSeedProfileAgentEventManifest.map((entry) => entry.recordId),
    ),
    logicalRecordsById: logicalRecordsById ?? new Map(),
    agentChangesByRevision,
    agentByRevision,
    guiRecordChangesByRevision,
    guiByRevision,
    opaqueTransitionRevisionsByRecordId,
  })
  if (document.records.some((record) => (
    record.kind === 'intent-event'
    && (record.createdRevision !== seedRevision || record.updatedRevision !== seedRevision)
    && !claimedIntentEventIds.has(record.recordId)
  ))) throw new ProfileRevisionCorruptionError('SQLite Profile contains an unclaimed Intent event')
  if (document.records.some((record) => (
    record.kind === 'profile-agent-event'
    && (record.createdRevision !== seedRevision || record.updatedRevision !== seedRevision)
    && !claimedProfileAgentEventIds.has(record.recordId)
  ))) throw new ProfileRevisionCorruptionError('SQLite Profile contains an unclaimed Agent event')
  for (const row of authorizationRows) {
    const authorizationId = readString(row, 'authorization_id')
    const consumedRevision = readColumn(row, 'consumed_revision')
    if (consumedRevision === null) {
      if (claimedAuthorizationIds.has(authorizationId)) {
        throw new ProfileRevisionCorruptionError('SQLite Profile GUI authorization claim is ambiguous')
      }
      continue
    }
    if (!claimedAuthorizationIds.has(authorizationId)) {
      throw new ProfileRevisionCorruptionError('SQLite Profile contains an unclaimed GUI authorization')
    }
  }
  if (
    previousRevision !== document.head.revision
    || recoveryByRevision.size !== recoveryRows.length
    || lifecycleByRevision.size !== lifecycleRows.length
    || guiByRevision.size !== guiRows.length
    || agentByRevision.size !== agentRows.length
    || agentChangesByRevision.size !== agentByRevision.size
    || [...recoveryByRevision].some(([revision]) => !revisions.some(
      (row) => readInteger(row, 'revision') === revision,
    ))
    || [...lifecycleByRevision].some(([revision]) => !revisions.some(
      (row) => readInteger(row, 'revision') === revision,
    ))
    || [...guiByRevision].some(([revision]) => !revisions.some(
      (row) => readInteger(row, 'revision') === revision,
    ))
    || [...agentByRevision].some(([revision]) => !revisions.some(
      (row) => readInteger(row, 'revision') === revision,
    ))
  ) throw new ProfileRevisionCorruptionError('SQLite Profile head is not closed over its revision history')
}

function revisionPayloadColumnsAreNull(row: SqliteRow): boolean {
  return [
    'actor_id',
    'actor_kind',
    'actor_transport',
    'client_txn_id',
    'idempotency_key',
    'batch_digest',
    'batch_json',
    'receipt_json',
  ].every((key) => readColumn(row, key) === null)
}

type SeedProfileAgentEventManifestEntry = Readonly<{
  recordId: string
  logicalRecordDigest: string
}>

function readSeedProfileAgentEventManifest(
  runtime: SqliteRuntime,
  maximumEntryCount: number,
): readonly SeedProfileAgentEventManifestEntry[] {
  const byteLength = readInteger(runtime.prepare(`
SELECT length(CAST(seed_profile_agent_event_manifest_json AS BLOB)) AS manifest_bytes
FROM profile_meta
`).get(), 'manifest_bytes')
  if (byteLength > PROFILE_PORTABLE_ARCHIVE_V1_BOUNDS.maxProfileBytes) {
    throw new ProfileRevisionCorruptionError('SQLite Profile seed Agent event manifest exceeds its bound')
  }
  const row = runtime.prepare(`
SELECT seed_profile_agent_event_manifest_json
FROM profile_meta
`).get()
  const manifestColumn = readColumn(row, 'seed_profile_agent_event_manifest_json')
  if (typeof manifestColumn !== 'string') {
    throw new ProfileRevisionCorruptionError('SQLite Profile seed Agent event manifest is invalid')
  }
  const json = manifestColumn
  const value = parseJson(json, 'SQLite Profile seed Agent event manifest')
  if (!Array.isArray(value) || value.length > maximumEntryCount) {
    throw new ProfileRevisionCorruptionError('SQLite Profile seed Agent event manifest is invalid')
  }
  if (!value.every(isSeedProfileAgentEventManifestEntry)
    || new Set(value.map((entry) => entry.recordId)).size !== value.length
    || canonicalProfileJson(value) !== json) {
    throw new ProfileRevisionCorruptionError('SQLite Profile seed Agent event manifest is invalid')
  }
  return Object.freeze(value.map((entry) => Object.freeze({
    recordId: entry.recordId,
    logicalRecordDigest: entry.logicalRecordDigest,
  })))
}

function isSeedProfileAgentEventManifestEntry(
  value: unknown,
): value is SeedProfileAgentEventManifestEntry {
  return hasExactKeys(value, ['recordId', 'logicalRecordDigest'])
    && typeof value.recordId === 'string'
    && value.recordId.length > 0
    && Buffer.byteLength(value.recordId, 'utf8') <= PROFILE_AGENT_COMMAND_LIMITS.maxIdBytes
    && validSha256(value.logicalRecordDigest)
}
