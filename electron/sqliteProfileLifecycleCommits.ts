import { Data } from 'effect'
import {
  enumerateProfileLogicalAssetIds,
  validateProfileLogicalDocument,
} from '../src/persistence/profileLogicalProjection'
import {
  canonicalProfileJson,
  type ProfileRevisionDocument,
  type ProfileRevisionRecord,
} from '../src/persistence/profileRevisionKernel'
import {
  profileServiceFailure,
  type ProfileIdeaLifecycleReceipt,
  type ProfileServiceResult,
} from '../src/persistence/profileServiceContract'
import { readAgentRevisionByIdempotency } from './sqliteProfileAgentEvidence'
import { readIdempotentRevision } from './sqliteProfileCommandEvidence'
import { readGuiProjectionRevisionByIdempotency } from './sqliteProfileGuiEvidence'
import { validateRevisionHistory } from './sqliteProfileHistoryCheck'
import {
  parseLifecycleReceipt,
  readLifecycleRevisionByIdempotency,
  readLifecycleRevisionByOperation,
  validLifecycleInsertion,
} from './sqliteProfileLifecycleEvidence'
import {
  insertRecord,
  moveProfileHead,
  ProfileHeadMoved,
  readDocument,
  toLogicalDocument,
  validatedLogicalDocument,
} from './sqliteProfileRecords'
import {
  canonicalTimestamp,
  codeUnitCompare,
  readString,
  sha256Hex,
} from './sqliteProfileRowValues'
import type { SqliteProfileSession } from './sqliteProfileSession'
import { commitFailure, profileStoreReadFailure } from './sqliteProfileStoreFailures'
import type { SqliteRow, SqliteRuntime } from './sqliteRuntime'

export type SqliteProfileIdeaLifecycleRevisionInput = Readonly<{
  kind: 'duplicate-idea' | 'import-idea'
  operationId: string
  idempotencyKey: string
  expectedRevision: number
  request: unknown
  candidate: unknown
  targetIdeaId: string
  importedAssetIds: readonly string[]
  committedAt: string
}>

type LifecycleReplayRequest = Readonly<{
  kind: 'duplicate-idea' | 'import-idea'
  operationId: string
  idempotencyKey: string
  request: unknown
}>

type LifecycleStep = Readonly<{
  input: SqliteProfileIdeaLifecycleRevisionInput
  requestJson: string
  requestDigest: string
}>

export type SqliteProfileIdeaLifecycleCommits = Readonly<{
  replayIdeaLifecycleRevision(
    input: LifecycleReplayRequest,
  ): Promise<ProfileServiceResult<ProfileIdeaLifecycleReceipt | null>>
  commitIdeaLifecycleRevision(
    input: SqliteProfileIdeaLifecycleRevisionInput,
  ): Promise<ProfileServiceResult<ProfileIdeaLifecycleReceipt>>
  commitIdeaLifecycleRevisionBatch(
    inputs: readonly SqliteProfileIdeaLifecycleRevisionInput[],
  ): Promise<ProfileServiceResult<readonly ProfileIdeaLifecycleReceipt[]>>
}>

class LifecycleBatchRefused extends Data.TaggedError('LifecycleBatchRefused')<{
  code: 'invalid' | 'conflict'
}> {}

export function createIdeaLifecycleCommits(
  session: SqliteProfileSession,
): SqliteProfileIdeaLifecycleCommits {
  const { options } = session
  return Object.freeze({
    async commitIdeaLifecycleRevision(input) {
      const step = prepareLifecycleStep(input)
      if (!step) return profileServiceFailure('invalid')
      let currentRevision: number | undefined
      try {
        return session.transaction('write', (connection) => {
          if (idempotencyKeyIsForeign(connection, input.idempotencyKey)) {
            const current = readDocument(connection)
            return profileServiceFailure('invalid', { currentRevision: current.head.revision })
          }
          const row = readLifecycleRevisionByIdempotency(connection, input.idempotencyKey)
            ?? readLifecycleRevisionByOperation(connection, input.operationId)
          const current = readDocument(connection)
          validateRevisionHistory(connection, current)
          currentRevision = current.head.revision
          if (row) {
            return replayLifecycleReceipt(row, step, current)
              ?? profileServiceFailure('invalid', { currentRevision })
          }
          const planned = planLifecycleStep(current, input)
          if (typeof planned === 'string') return profileServiceFailure(planned, { currentRevision })
          writeLifecycleStep(connection, current, step, planned)
          options.testHooks?.beforeCommit?.()

          const persisted = readDocument(connection)
          validatedLogicalDocument(persisted)
          validateRevisionHistory(connection, persisted)
          session.forgetDocument()
          return { ok: true as const, value: planned.receipt }
        })
      } catch (error) {
        return commitFailure(error, currentRevision)
      }
    },

    async commitIdeaLifecycleRevisionBatch(inputs) {
      if (!Array.isArray(inputs) || inputs.length === 0) {
        return profileServiceFailure('invalid')
      }
      const steps = prepareLifecycleBatch(inputs)
      if (!steps) return profileServiceFailure('invalid')
      let initialRevision: number | undefined
      try {
        return session.transaction('write', (connection) => {
          const receipts: ProfileIdeaLifecycleReceipt[] = []
          let current = readDocument(connection)
          validateRevisionHistory(connection, current)
          initialRevision = current.head.revision

          for (const step of steps) {
            if (idempotencyKeyIsForeign(connection, step.input.idempotencyKey)
              || readLifecycleRevisionByIdempotency(connection, step.input.idempotencyKey)
              || readLifecycleRevisionByOperation(connection, step.input.operationId)) {
              throw new LifecycleBatchRefused({ code: 'invalid' })
            }
            const planned = planLifecycleStep(current, step.input)
            if (typeof planned === 'string') throw new LifecycleBatchRefused({ code: planned })
            writeLifecycleStep(connection, current, step, planned)
            receipts.push(planned.receipt)
            current = readDocument(connection)
          }

          options.testHooks?.beforeCommit?.()
          validatedLogicalDocument(current)
          validateRevisionHistory(connection, current)
          session.forgetDocument()
          return { ok: true as const, value: Object.freeze(receipts) }
        })
      } catch (error) {
        return error instanceof LifecycleBatchRefused
          ? commitFailure(error, initialRevision, error.code)
          : commitFailure(error, initialRevision)
      }
    },

    async replayIdeaLifecycleRevision(input) {
      try {
        if ((input.kind !== 'duplicate-idea' && input.kind !== 'import-idea')
          || input.operationId.length === 0 || input.idempotencyKey.length === 0) {
          return profileServiceFailure('invalid')
        }
        const evidence = lifecycleRequestEvidence(input)
        return session.transaction('read', (connection) => {
          const document = readDocument(connection)
          validateRevisionHistory(connection, document)
          const currentRevision = document.head.revision
          if (idempotencyKeyIsForeign(connection, input.idempotencyKey)) {
            return profileServiceFailure('invalid', { currentRevision })
          }
          const row = readLifecycleRevisionByIdempotency(connection, input.idempotencyKey)
            ?? readLifecycleRevisionByOperation(connection, input.operationId)
          if (!row) return { ok: true, value: null }
          return replayLifecycleReceipt(row, { input, ...evidence }, document)
            ?? profileServiceFailure('invalid', { currentRevision })
        })
      } catch (error) {
        return profileStoreReadFailure(error)
      }
    },
  })
}

function lifecycleRequestEvidence(input: LifecycleReplayRequest): Readonly<{
  requestJson: string
  requestDigest: string
}> {
  const requestJson = canonicalProfileJson({
    kind: input.kind,
    operationId: input.operationId,
    request: input.request,
  })
  return { requestJson, requestDigest: sha256Hex(requestJson) }
}

function prepareLifecycleStep(
  input: SqliteProfileIdeaLifecycleRevisionInput,
): LifecycleStep | undefined {
  try {
    return validLifecycleInput(input) ? { input, ...lifecycleRequestEvidence(input) } : undefined
  } catch {
    return undefined
  }
}

function prepareLifecycleBatch(
  inputs: readonly SqliteProfileIdeaLifecycleRevisionInput[],
): readonly LifecycleStep[] | undefined {
  const steps: LifecycleStep[] = []
  const seenOperationIds = new Set<string>()
  const seenIdempotencyKeys = new Set<string>()
  for (const input of inputs) {
    const step = prepareLifecycleStep(input)
    if (!step
      || seenOperationIds.has(input.operationId)
      || seenIdempotencyKeys.has(input.idempotencyKey)) return undefined
    seenOperationIds.add(input.operationId)
    seenIdempotencyKeys.add(input.idempotencyKey)
    steps.push(step)
  }
  return steps
}

function idempotencyKeyIsForeign(connection: SqliteRuntime, idempotencyKey: string): boolean {
  return Boolean(readIdempotentRevision(connection, idempotencyKey)
    || readGuiProjectionRevisionByIdempotency(connection, idempotencyKey)
    || readAgentRevisionByIdempotency(connection, idempotencyKey))
}

function replayLifecycleReceipt(
  row: SqliteRow,
  step: Readonly<{ input: LifecycleReplayRequest; requestJson: string; requestDigest: string }>,
  document: ProfileRevisionDocument,
): ProfileServiceResult<ProfileIdeaLifecycleReceipt> | undefined {
  if (readString(row, 'idempotency_key') !== step.input.idempotencyKey
    || readString(row, 'operation_id') !== step.input.operationId
    || readString(row, 'kind') !== step.input.kind
    || readString(row, 'request_digest') !== step.requestDigest
    || readString(row, 'request_json') !== step.requestJson) return undefined
  const receipt = parseLifecycleReceipt(readString(row, 'receipt_json'), row, document)
  return { ok: true, value: Object.freeze({ ...receipt, replayed: true }) }
}

function planLifecycleStep(
  current: ProfileRevisionDocument,
  input: SqliteProfileIdeaLifecycleRevisionInput,
): 'invalid' | 'conflict' | Readonly<{
  insertedRecords: readonly ProfileRevisionRecord[]
  receipt: ProfileIdeaLifecycleReceipt
}> {
  const previousRevision = current.head.revision
  if (input.expectedRevision !== previousRevision) return 'conflict'
  const candidate = validateProfileLogicalDocument(input.candidate)
  if (candidate.head.profileId !== current.head.profileId
    || candidate.head.revision !== previousRevision
    || canonicalProfileJson(candidate.head.versions) !== canonicalProfileJson(current.head.versions)
    || candidate.head.activeIdeaId !== input.targetIdeaId) return 'invalid'

  const insertedById = new Map(candidate.records.map((record) => [record.recordId, record] as const))
  for (const record of toLogicalDocument(current).records) {
    const retained = insertedById.get(record.recordId)
    if (!retained || canonicalProfileJson(retained) !== canonicalProfileJson(record)) return 'invalid'
    insertedById.delete(record.recordId)
  }
  const insertedSpecs = [...insertedById.values()].sort((left, right) => (
    codeUnitCompare(left.recordId, right.recordId)
  ))
  if (!validLifecycleInsertion(input.targetIdeaId, insertedSpecs)
    || canonicalProfileJson([...input.importedAssetIds].sort())
      !== canonicalProfileJson(enumerateProfileLogicalAssetIds(insertedSpecs))) return 'invalid'

  const revision = previousRevision + 1
  const insertedRecords: ProfileRevisionRecord[] = insertedSpecs.map((record) => ({
    ...record,
    createdRevision: revision,
    updatedRevision: revision,
  }))
  return {
    insertedRecords,
    receipt: Object.freeze({
      kind: input.kind,
      operationId: input.operationId,
      previousRevision,
      revision,
      targetIdeaId: input.targetIdeaId,
      insertedRecordIds: Object.freeze(insertedRecords.map((record) => record.recordId)),
      importedAssetIds: Object.freeze([...input.importedAssetIds].sort()),
      replayed: false,
    }),
  }
}

function writeLifecycleStep(
  connection: SqliteRuntime,
  current: ProfileRevisionDocument,
  step: LifecycleStep,
  { insertedRecords, receipt }: Readonly<{
    insertedRecords: readonly ProfileRevisionRecord[]
    receipt: ProfileIdeaLifecycleReceipt
  }>,
): void {
  insertLifecycleRevision(connection, step, receipt)
  for (const record of insertedRecords) insertRecord(connection, current.head.profileId, record)
  if (!moveProfileHead(connection, {
    profileId: current.head.profileId,
    fromRevision: receipt.previousRevision,
    revision: receipt.revision,
    activeIdeaId: step.input.targetIdeaId,
    updatedAt: step.input.committedAt,
  })) {
    throw new ProfileHeadMoved({ message: 'SQLite Profile lifecycle compare-and-swap failed' })
  }
}

function insertLifecycleRevision(
  runtime: SqliteRuntime,
  { input, requestDigest, requestJson }: LifecycleStep,
  receipt: ProfileIdeaLifecycleReceipt,
): void {
  runtime.prepare(`
INSERT INTO profile_revisions (
  profile_id, revision, previous_revision, commit_id, committed_at,
  actor_id, actor_kind, actor_transport, client_txn_id, idempotency_key,
  batch_digest, batch_json, receipt_json
) SELECT profile_id, ?, ?, ?, ?, 'profile-lifecycle', 'system', NULL, ?, NULL, NULL, NULL, NULL
FROM profile_meta
`).run(
    receipt.revision,
    input.expectedRevision,
    `lifecycle:${input.operationId}`,
    input.committedAt,
    input.operationId,
  )
  runtime.prepare(`
INSERT INTO profile_lifecycle_events (
  profile_id, revision, kind, operation_id, idempotency_key, request_digest,
  request_json, receipt_json, inserted_record_ids_json, committed_at
) SELECT profile_id, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM profile_meta
`).run(
    receipt.revision,
    input.kind,
    input.operationId,
    input.idempotencyKey,
    requestDigest,
    requestJson,
    canonicalProfileJson(receipt),
    canonicalProfileJson(receipt.insertedRecordIds),
    input.committedAt,
  )
}

function validLifecycleInput(input: SqliteProfileIdeaLifecycleRevisionInput): boolean {
  return (input.kind === 'duplicate-idea' || input.kind === 'import-idea')
    && input.operationId.length !== 0
    && input.idempotencyKey.length !== 0
    && Number.isSafeInteger(input.expectedRevision)
    && input.expectedRevision >= 0
    && input.targetIdeaId.length !== 0
    && Array.isArray(input.importedAssetIds)
    && !input.importedAssetIds.some((id) => typeof id !== 'string' || id.length === 0)
    && new Set(input.importedAssetIds).size === input.importedAssetIds.length
    && canonicalTimestamp(input.committedAt)
}
