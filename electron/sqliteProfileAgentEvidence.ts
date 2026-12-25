import { isCardAuthorship } from '../src/graph/cardAuthorship'
import type { CardAuthorship } from '../src/graph/types'
import {
  isProfileAgentCommandBatchReceiptForSurface,
  PROFILE_AGENT_INSTALLED_ACTOR_ID,
  validateProfileAgentCommandRequestForSurface,
  type ProfileAgentCommandBatchReceipt,
  type ProfileAgentInstalledTransport,
} from '../src/persistence/profileAgentCommandInstallation'
import type {
  ProfileAgentCommandSurfaceVersion,
} from '../src/persistence/profileAgentCommandManifest'
import type { ProfileAgentCommandRequest } from '../src/persistence/profileAgentCommandPlan'
import type { ProfileLogicalRecordSpec } from '../src/persistence/profileLogicalProjection'
import {
  canonicalProfileJson,
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
} from '../src/persistence/profileRevisionKernel'
import {
  PROFILE_CONTRACT_VERSIONS,
  PROFILE_QUERYABLE_RECORD_KINDS,
} from '../src/persistence/profileServiceContract'
import type { DurableRecordTransition } from './sqliteProfileAgentCommandAudit'
import {
  hasExactKeys,
  isObjectRecord,
  nonNegativeSafeInteger,
  parseJson,
  readColumn,
  readInteger,
  readString,
  requireString,
  sha256Hex,
} from './sqliteProfileRowValues'
import type { SqliteRow, SqliteRuntime } from './sqliteRuntime'

export function deriveProfileAgentRecordId(scope: unknown): string {
  const digest = sha256Hex(canonicalProfileJson(scope))
  const purpose = isObjectRecord(scope) && typeof scope.purpose === 'string'
    ? scope.purpose
    : 'record'
  return `agent-${purpose}-${digest.slice(0, 40)}`
}

export function agentRequestEvidenceJson(
  request: ProfileAgentCommandRequest,
  profileId: string,
  transport: ProfileAgentInstalledTransport,
  clientTxnId: string,
  actor: CardAuthorship,
): string {
  return canonicalProfileJson({
    version: 1,
    request,
    context: {
      profileId,
      actor: { id: PROFILE_AGENT_INSTALLED_ACTOR_ID, transport, ...actor },
      clientTxnId,
    },
  })
}

function legacyAgentRequestEvidenceJson(
  request: ProfileAgentCommandRequest,
  profileId: string,
  transport: ProfileAgentInstalledTransport,
  clientTxnId: string,
): string {
  return canonicalProfileJson({
    version: 1,
    request,
    context: {
      profileId,
      actor: { id: PROFILE_AGENT_INSTALLED_ACTOR_ID, kind: 'agent', transport },
      clientTxnId,
    },
  })
}

function parseAgentLogicalRecordEvidence(
  json: string,
  label: string,
): ProfileLogicalRecordSpec {
  const value = parseJson(json, label)
  if (!hasExactKeys(value, [
    'kind',
    'ordinal',
    'ownerId',
    'parentId',
    'payload',
    'recordId',
    'recordVersion',
  ])
    || typeof value.recordId !== 'string'
    || value.recordId.length === 0
    || !PROFILE_QUERYABLE_RECORD_KINDS.includes(value.kind as ProfileLogicalRecordSpec['kind'])
    || typeof value.ownerId !== 'string'
    || value.ownerId.length === 0
    || (value.parentId !== null && typeof value.parentId !== 'string')
    || !nonNegativeSafeInteger(value.ordinal)
    || value.recordVersion !== PROFILE_CONTRACT_VERSIONS.record
    || canonicalProfileJson(value) !== json) {
    throw new ProfileRevisionCorruptionError(`${label} is invalid`)
  }
  return Object.freeze(value as unknown as ProfileLogicalRecordSpec)
}

export function parseAgentRecordChanges(
  rows: readonly SqliteRow[],
): readonly DurableRecordTransition[] {
  const changes = rows.map((row) => {
    const recordId = readString(row, 'record_id')
    const changeKind = readString(row, 'change_kind') as DurableRecordTransition['changeKind']
    const beforeColumn = readColumn(row, 'before_json')
    const afterColumn = readColumn(row, 'after_json')
    const before = beforeColumn === null
      ? null
      : parseAgentLogicalRecordEvidence(
          requireString(beforeColumn, 'before_json'),
          'Profile Agent before record',
        )
    const after = afterColumn === null
      ? null
      : parseAgentLogicalRecordEvidence(
          requireString(afterColumn, 'after_json'),
          'Profile Agent after record',
        )
    if ((changeKind === 'insert' && (before !== null || after === null))
      || (changeKind === 'update' && (before === null || after === null))
      || (changeKind === 'delete' && (before === null || after !== null))
      || (changeKind !== 'insert' && changeKind !== 'update' && changeKind !== 'delete')
      || (before !== null && before.recordId !== recordId)
      || (after !== null && after.recordId !== recordId)
      || (before !== null && after !== null && before.kind !== after.kind)) {
      throw new ProfileRevisionCorruptionError('Profile Agent record-change evidence is invalid')
    }
    return Object.freeze({ recordId, changeKind, before, after })
  })
  changes.sort((left, right) => (
    left.recordId < right.recordId ? -1 : left.recordId > right.recordId ? 1 : 0
  ))
  return Object.freeze(changes)
}

export function readStoredAgentRequestEvidence(
  row: SqliteRow,
): Readonly<{
  installedSurfaceVersion: ProfileAgentCommandSurfaceVersion
  request: ProfileAgentCommandRequest
  profileId: string
  transport: ProfileAgentInstalledTransport
  clientTxnId: string
  actor?: CardAuthorship
}> | undefined {
  const requestJson = readString(row, 'request_json')
  const installedSurfaceVersion = readAgentSurfaceVersion(row)
  const value = parseJson(requestJson, 'Profile Agent command request')
  if (!hasExactKeys(value, ['context', 'request', 'version'])
    || value.version !== 1
    || !hasExactKeys(value.context, ['actor', 'clientTxnId', 'profileId'])
    || (!hasExactKeys(value.context.actor, ['client', 'id', 'kind', 'sessionId', 'transport'])
      && !hasExactKeys(value.context.actor, ['id', 'kind', 'transport']))
    || value.context.actor.id !== PROFILE_AGENT_INSTALLED_ACTOR_ID
    || value.context.actor.kind !== 'agent'
    || (value.context.actor.transport !== 'cli' && value.context.actor.transport !== 'mcp')
    || typeof value.context.profileId !== 'string'
    || typeof value.context.clientTxnId !== 'string') return undefined
  const actor = hasExactKeys(value.context.actor, [
    'client', 'id', 'kind', 'sessionId', 'transport',
  ]) && isCardAuthorship({
    kind: value.context.actor.kind,
    client: value.context.actor.client,
    sessionId: value.context.actor.sessionId,
  })
    ? Object.freeze({
        kind: 'agent' as const,
        client: value.context.actor.client as string,
        sessionId: value.context.actor.sessionId as string,
      })
    : undefined
  const validation = validateProfileAgentCommandRequestForSurface(
    value.request,
    installedSurfaceVersion,
  )
  if (!validation.ok) return undefined
  const normalizedJson = actor === undefined
    ? legacyAgentRequestEvidenceJson(
        validation.value,
        value.context.profileId,
        value.context.actor.transport,
        value.context.clientTxnId,
      )
    : agentRequestEvidenceJson(
        validation.value,
        value.context.profileId,
        value.context.actor.transport,
        value.context.clientTxnId,
        actor,
      )
  if (normalizedJson !== requestJson) return undefined
  return Object.freeze({
    installedSurfaceVersion,
    request: validation.value,
    profileId: value.context.profileId,
    transport: value.context.actor.transport,
    clientTxnId: value.context.clientTxnId,
    ...(actor === undefined ? {} : { actor }),
  })
}

export function readAgentRevisionByIdempotency(
  runtime: SqliteRuntime,
  idempotencyKey: string,
): SqliteRow | undefined {
  return runtime.prepare(`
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
       agent.version, agent.installed_surface_version, agent.idempotency_key, agent.client_txn_id,
       agent.trusted_actor_id, agent.actor_transport, agent.request_digest,
       agent.request_json, agent.receipt_digest, agent.receipt_json,
       agent.changes_digest, agent.intent_event_ids_json, agent.profile_agent_event_ids_json,
       agent.command_bindings_json, agent.committed_at
FROM profile_agent_command_events AS agent
JOIN profile_revisions AS revisions
  ON revisions.profile_id = agent.profile_id AND revisions.revision = agent.revision
WHERE agent.idempotency_key = ?
`).get(idempotencyKey)
}

export function parseAgentCommandReceipt(
  row: SqliteRow,
  document: ProfileRevisionDocument,
): ProfileAgentCommandBatchReceipt {
  const receiptJson = readString(row, 'receipt_json')
  const value = parseJson(receiptJson, 'Profile Agent command receipt')
  const surfaceVersion = readAgentSurfaceVersion(row)
  if (!isProfileAgentCommandBatchReceiptForSurface(value, surfaceVersion)
    || value.dryRun
    || value.replayed
    || value.previousRevision !== readInteger(row, 'previous_revision')
    || value.revision !== readInteger(row, 'revision')
    || value.revision > document.head.revision
    || value.commitId !== readString(row, 'commit_id')
    || canonicalProfileJson(value) !== receiptJson
    || sha256Hex(receiptJson) !== readString(row, 'receipt_digest')
    || canonicalProfileJson(value.intentEventIds) !== readString(row, 'intent_event_ids_json')
    || canonicalProfileJson(value.version === 1 ? [] : value.profileAgentEventIds)
      !== readString(row, 'profile_agent_event_ids_json')) {
    throw new ProfileRevisionCorruptionError('Profile Agent command receipt evidence is invalid')
  }
  const commandResults = value.commandResults.map((result) => Object.freeze(
    result.name === 'connection.create'
      ? { ...result, connectionIds: Object.freeze([...result.connectionIds]) }
      : { ...result },
  )) as ProfileAgentCommandBatchReceipt['commandResults']
  if (value.version === 1) {
    return Object.freeze({
      ...value,
      commandResults: Object.freeze(commandResults),
      effects: Object.freeze({ ...value.effects }),
      intentEventIds: Object.freeze([...value.intentEventIds]),
    })
  }
  return Object.freeze({
    ...value,
    commandResults: Object.freeze(commandResults),
    effects: Object.freeze({ ...value.effects }),
    intentEventIds: Object.freeze([...value.intentEventIds]),
    profileAgentEventIds: Object.freeze([...value.profileAgentEventIds]),
  })
}

export function readAgentSurfaceVersion(row: SqliteRow): ProfileAgentCommandSurfaceVersion {
  const value = readInteger(row, 'installed_surface_version')
  if (value !== 1 && value !== 2 && value !== 3 && value !== 4 && value !== 5) {
    throw new ProfileRevisionCorruptionError('Profile Agent installed surface version is invalid')
  }
  return value
}
