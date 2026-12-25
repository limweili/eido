import {
  GUI_PROFILE_PROJECTION_VERSION,
  type GuiOrdinaryNewIdeaAuthorization,
  type GuiProfileProjectionRequest,
} from '../src/persistence/profileGuiProjection'
import {
  canonicalProfileJson,
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
} from '../src/persistence/profileRevisionKernel'
import {
  canonicalTimestamp,
  hasExactKeys,
  isObjectRecord,
  isUniqueStringArray,
  nonEmptyString,
  nonNegativeSafeInteger,
  parseJson,
  positiveSafeInteger,
  readInteger,
  readString,
  sha256Hex,
} from './sqliteProfileRowValues'
import type { SqliteRow, SqliteRuntime } from './sqliteRuntime'

export type SqliteProfileGuiProjectionCommitReceipt = Readonly<{
  previousRevision: number
  revision: number
  commitId: string
  generation: number
  clientTxnId: string
  idempotencyKey: string
  deletedRecordIds: readonly string[]
  changedRecordIds: readonly string[]
  appendedIntentEventIds: readonly string[]
  authorizationIds: readonly string[]
  replayed: boolean
}>

export type GuiProjectionRequestEvidence = Readonly<{
  request: GuiProfileProjectionRequest
  requestEvidenceJson: string
  requestDigest: string
}>

type StoredGuiProjectionRequestEvidence = Readonly<{
  projectionVersion: typeof GUI_PROFILE_PROJECTION_VERSION
  profileId: string
  requestDigest: string
  generation: number
  expectedRevision: number
  clientTxnId: string
  idempotencyKey: string
  committedAt: string
  trustedActorId: string
}>

export function readGuiProjectionRequestEvidence(candidate: unknown): GuiProjectionRequestEvidence | undefined {
  if (!hasExactKeys(candidate, [
    'generation',
    'expectedRevision',
    'clientTxnId',
    'idempotencyKey',
    'committedAt',
    'context',
    'projection',
  ])
    || !positiveSafeInteger(candidate.generation)
    || !nonNegativeSafeInteger(candidate.expectedRevision)
    || !nonEmptyString(candidate.clientTxnId)
    || !nonEmptyString(candidate.idempotencyKey)
    || !canonicalTimestamp(candidate.committedAt)
    || !hasExactKeys(candidate.context, ['trustedActorId', 'ordinaryNewIdeas'])
    || !nonEmptyString(candidate.context.trustedActorId)
    || !Array.isArray(candidate.context.ordinaryNewIdeas)
    || !candidate.context.ordinaryNewIdeas.every(validGuiOrdinaryIdeaAuthorization)
    || !hasGuiProjectionKeys(candidate.projection)
    || (candidate.projection as Record<string, unknown>).projectionVersion !== GUI_PROFILE_PROJECTION_VERSION
    || !nonEmptyString((candidate.projection as Record<string, unknown>).profileId)
    || !nonEmptyString((candidate.projection as Record<string, unknown>).activeIdeaId)
    || !Array.isArray((candidate.projection as Record<string, unknown>).ideas)
    || !isObjectRecord((candidate.projection as Record<string, unknown>).boardReplacements)
    || ((candidate.projection as Record<string, unknown>).boardDeltas !== undefined
      && !isObjectRecord((candidate.projection as Record<string, unknown>).boardDeltas))
    || !Array.isArray((candidate.projection as Record<string, unknown>).userModTemplates)
    || !Array.isArray((candidate.projection as Record<string, unknown>).profileSettings)
    || !isObjectRecord((candidate.projection as Record<string, unknown>).newModOrigins)) return undefined
  try {
    const request = candidate as unknown as GuiProfileProjectionRequest
    const requestJson = canonicalProfileJson(request)
    const requestDigest = sha256Hex(requestJson)
    const requestEvidenceJson = canonicalProfileJson({
      projectionVersion: request.projection.projectionVersion,
      profileId: request.projection.profileId,
      requestDigest,
      generation: request.generation,
      expectedRevision: request.expectedRevision,
      clientTxnId: request.clientTxnId,
      idempotencyKey: request.idempotencyKey,
      committedAt: request.committedAt,
      trustedActorId: request.context.trustedActorId,
    } satisfies StoredGuiProjectionRequestEvidence)
    return Object.freeze({
      request,
      requestEvidenceJson,
      requestDigest,
    })
  } catch {
    return undefined
  }
}

export function readStoredGuiProjectionRequestEvidence(
  candidate: unknown,
): StoredGuiProjectionRequestEvidence | undefined {
  if (!hasExactKeys(candidate, [
    'projectionVersion',
    'profileId',
    'requestDigest',
    'generation',
    'expectedRevision',
    'clientTxnId',
    'idempotencyKey',
    'committedAt',
    'trustedActorId',
  ])
    || candidate.projectionVersion !== GUI_PROFILE_PROJECTION_VERSION
    || !nonEmptyString(candidate.profileId)
    || typeof candidate.requestDigest !== 'string'
    || !/^[a-f0-9]{64}$/.test(candidate.requestDigest)
    || !positiveSafeInteger(candidate.generation)
    || !nonNegativeSafeInteger(candidate.expectedRevision)
    || !nonEmptyString(candidate.clientTxnId)
    || !nonEmptyString(candidate.idempotencyKey)
    || !canonicalTimestamp(candidate.committedAt)
    || !nonEmptyString(candidate.trustedActorId)) return undefined
  return candidate as unknown as StoredGuiProjectionRequestEvidence
}

export function validGuiOrdinaryIdeaAuthorization(
  value: unknown,
): value is GuiOrdinaryNewIdeaAuthorization {
  return hasExactKeys(value, [
    'authorizationId',
    'profileId',
    'baseRevision',
    'ideaId',
    'boardId',
    'createdAt',
    'expiresAt',
  ])
    && nonEmptyString(value.authorizationId)
    && nonEmptyString(value.profileId)
    && nonNegativeSafeInteger(value.baseRevision)
    && nonEmptyString(value.ideaId)
    && value.boardId === `board:${value.ideaId}`
    && canonicalTimestamp(value.createdAt)
    && canonicalTimestamp(value.expiresAt)
    && Date.parse(value.createdAt) < Date.parse(value.expiresAt)
}

export function readGuiProjectionRevisionByIdempotency(
  runtime: SqliteRuntime,
  idempotencyKey: string,
): SqliteRow | undefined {
  return runtime.prepare(`
SELECT revision, generation, client_txn_id, idempotency_key, request_digest,
       request_json, receipt_json, changed_record_ids_json,
       appended_intent_event_ids_json, authorization_ids_json,
       committed_at, trusted_actor_id
FROM profile_gui_projection_events
WHERE idempotency_key = ?
`).get(idempotencyKey)
}

export function readGuiProjectionRevisionByClientTxn(
  runtime: SqliteRuntime,
  clientTxnId: string,
): SqliteRow | undefined {
  return runtime.prepare(`
SELECT revision, generation, client_txn_id, idempotency_key, request_digest,
       request_json, receipt_json, changed_record_ids_json,
       appended_intent_event_ids_json, authorization_ids_json,
       committed_at, trusted_actor_id
FROM profile_gui_projection_events
WHERE client_txn_id = ?
`).get(clientTxnId)
}

export function parseGuiProjectionReceipt(
  json: string,
  row: SqliteRow,
  document: ProfileRevisionDocument,
): SqliteProfileGuiProjectionCommitReceipt {
  const value = parseJson(json, 'Profile GUI projection receipt')
  if (!hasExactKeys(value, [
    'previousRevision',
    'revision',
    'commitId',
    'generation',
    'clientTxnId',
    'idempotencyKey',
    'deletedRecordIds',
    'changedRecordIds',
    'appendedIntentEventIds',
    'authorizationIds',
    'replayed',
  ]) || !isUniqueStringArray(value.deletedRecordIds)) {
    throw new ProfileRevisionCorruptionError('Profile GUI projection receipt is invalid')
  }
  const previousRevision = readInteger(row, 'revision') - 1
  const receipt: SqliteProfileGuiProjectionCommitReceipt = Object.freeze({
    previousRevision,
    revision: readInteger(row, 'revision'),
    commitId: `gui:${readString(row, 'client_txn_id')}`,
    generation: readInteger(row, 'generation'),
    clientTxnId: readString(row, 'client_txn_id'),
    idempotencyKey: readString(row, 'idempotency_key'),
    deletedRecordIds: Object.freeze([...value.deletedRecordIds].sort()),
    changedRecordIds: readCanonicalStringArray(row, 'changed_record_ids_json'),
    appendedIntentEventIds: readCanonicalStringArray(row, 'appended_intent_event_ids_json'),
    authorizationIds: readCanonicalStringArray(row, 'authorization_ids_json'),
    replayed: false,
  })
  if (receipt.revision > document.head.revision
    || !nonNegativeSafeInteger(value.previousRevision)
    || !nonNegativeSafeInteger(value.revision)
    || !positiveSafeInteger(value.generation)
    || value.previousRevision !== receipt.previousRevision
    || value.revision !== receipt.revision
    || value.commitId !== receipt.commitId
    || value.generation !== receipt.generation
    || value.clientTxnId !== receipt.clientTxnId
    || value.idempotencyKey !== receipt.idempotencyKey
    || !isUniqueStringArray(value.deletedRecordIds)
    || !isUniqueStringArray(value.changedRecordIds)
    || !isUniqueStringArray(value.appendedIntentEventIds)
    || !isUniqueStringArray(value.authorizationIds)
    || canonicalProfileJson([...value.deletedRecordIds].sort())
      !== canonicalProfileJson(receipt.deletedRecordIds)
    || canonicalProfileJson([...value.changedRecordIds].sort())
      !== canonicalProfileJson(receipt.changedRecordIds)
    || canonicalProfileJson([...value.appendedIntentEventIds].sort())
      !== canonicalProfileJson(receipt.appendedIntentEventIds)
    || canonicalProfileJson([...value.authorizationIds].sort())
      !== canonicalProfileJson(receipt.authorizationIds)
    || value.replayed !== false
    || canonicalProfileJson(receipt) !== json) {
    throw new ProfileRevisionCorruptionError('Profile GUI projection receipt evidence is invalid')
  }
  return receipt
}

function readCanonicalStringArray(row: SqliteRow, key: string): readonly string[] {
  const json = readString(row, key)
  const value = parseJson(json, `Profile GUI projection ${key}`)
  if (!isUniqueStringArray(value) || canonicalProfileJson([...value].sort()) !== json) {
    throw new ProfileRevisionCorruptionError(`Profile GUI projection ${key} is invalid`)
  }
  return Object.freeze([...value])
}

const REQUIRED_GUI_PROJECTION_KEYS = [
  'projectionVersion',
  'profileId',
  'activeIdeaId',
  'ideas',
  'boardReplacements',
  'userModTemplates',
  'profileSettings',
  'newModOrigins',
] as const

function hasGuiProjectionKeys(value: unknown): value is Record<string, unknown> {
  if (!isObjectRecord(value)) return false
  const keys = Object.keys(value)
  const expectedLength = Object.prototype.hasOwnProperty.call(value, 'boardDeltas')
    ? REQUIRED_GUI_PROJECTION_KEYS.length + 1
    : REQUIRED_GUI_PROJECTION_KEYS.length
  return keys.length === expectedLength
    && REQUIRED_GUI_PROJECTION_KEYS.every((key) => Object.prototype.hasOwnProperty.call(value, key))
}
