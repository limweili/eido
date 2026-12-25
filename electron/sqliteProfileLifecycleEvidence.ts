import type { ProfileLogicalRecordSpec } from '../src/persistence/profileLogicalProjection'
import {
  canonicalProfileJson,
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
} from '../src/persistence/profileRevisionKernel'
import type { ProfileIdeaLifecycleReceipt } from '../src/persistence/profileServiceContract'
import {
  hasExactKeys,
  isNonEmptyStringArray,
  parseJson,
  readInteger,
  readString,
} from './sqliteProfileRowValues'
import type { SqliteRow, SqliteRuntime } from './sqliteRuntime'

export function readLifecycleRevisionByIdempotency(
  runtime: SqliteRuntime,
  idempotencyKey: string,
): SqliteRow | undefined {
  return runtime.prepare(`
SELECT revision, kind, operation_id, idempotency_key, request_digest,
       request_json, receipt_json, inserted_record_ids_json, committed_at
FROM profile_lifecycle_events
WHERE idempotency_key = ?
`).get(idempotencyKey)
}

export function readLifecycleRevisionByOperation(
  runtime: SqliteRuntime,
  operationId: string,
): SqliteRow | undefined {
  return runtime.prepare(`
SELECT revision, kind, operation_id, idempotency_key, request_digest,
       request_json, receipt_json, inserted_record_ids_json, committed_at
FROM profile_lifecycle_events
WHERE operation_id = ?
`).get(operationId)
}

export function parseLifecycleReceipt(
  json: string,
  row: SqliteRow,
  document: ProfileRevisionDocument,
): ProfileIdeaLifecycleReceipt {
  const value = parseJson(json, 'Profile lifecycle receipt')
  if (!hasExactKeys(value, [
    'importedAssetIds',
    'insertedRecordIds',
    'kind',
    'operationId',
    'previousRevision',
    'replayed',
    'revision',
    'targetIdeaId',
  ]) || (value.kind !== 'duplicate-idea' && value.kind !== 'import-idea')
    || value.operationId !== readString(row, 'operation_id')
    || value.operationId === ''
    || !Number.isSafeInteger(value.previousRevision)
    || !Number.isSafeInteger(value.revision)
    || Number(value.revision) !== readInteger(row, 'revision')
    || Number(value.previousRevision) + 1 !== Number(value.revision)
    || Number(value.revision) > document.head.revision
    || !isNonEmptyStringArray(value.insertedRecordIds)
    || !Array.isArray(value.importedAssetIds)
    || value.importedAssetIds.some((id) => typeof id !== 'string' || id.length === 0)
    || new Set(value.importedAssetIds).size !== value.importedAssetIds.length
    || typeof value.targetIdeaId !== 'string'
    || value.targetIdeaId.length === 0
    || value.replayed !== false) {
    throw new ProfileRevisionCorruptionError('SQLite Profile lifecycle receipt is invalid')
  }
  const receipt: ProfileIdeaLifecycleReceipt = {
    kind: value.kind,
    operationId: value.operationId,
    previousRevision: Number(value.previousRevision),
    revision: Number(value.revision),
    targetIdeaId: value.targetIdeaId,
    insertedRecordIds: [...value.insertedRecordIds],
    importedAssetIds: [...value.importedAssetIds].sort(),
    replayed: false,
  }
  if (canonicalProfileJson(receipt) !== json) {
    throw new ProfileRevisionCorruptionError('SQLite Profile lifecycle receipt is not canonical')
  }
  return Object.freeze(receipt)
}

export function validLifecycleInsertion(
  targetIdeaId: string,
  records: readonly ProfileLogicalRecordSpec[],
): boolean {
  const boardId = `board:${targetIdeaId}`
  const idea = records.filter((record) => record.kind === 'idea' && record.recordId === targetIdeaId)
  const board = records.filter((record) => record.kind === 'board' && record.recordId === boardId)
  return idea.length === 1
    && board.length === 1
    && records.every((record) => (
      record.recordId === targetIdeaId
        ? record.ownerId === idea[0]!.ownerId && record.parentId === idea[0]!.parentId
        : record.recordId === boardId
          ? record.ownerId === targetIdeaId && record.parentId === targetIdeaId
          : record.ownerId === boardId
    ))
}

export function validLifecycleSurvivingRecord(
  targetIdeaId: string,
  record: ProfileLogicalRecordSpec,
): boolean {
  const boardId = `board:${targetIdeaId}`
  if (record.recordId === targetIdeaId) return record.kind === 'idea'
  if (record.recordId === boardId) {
    return record.kind === 'board'
      && record.ownerId === targetIdeaId
      && record.parentId === targetIdeaId
  }
  return record.ownerId === boardId
}
