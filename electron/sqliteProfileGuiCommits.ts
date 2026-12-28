import { Data } from 'effect'
import type {
  GuiOrdinaryNewIdeaAuthorization,
  GuiProfileProjectionRequest,
} from '../src/persistence/profileGuiProjection'
import {
  stampProfileCardAuthorship,
  validateProfileLogicalDocument,
  type ProfileLogicalDocument,
} from '../src/persistence/profileLogicalProjection'
import {
  canonicalProfileJson,
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
  type ProfileRevisionRecord,
} from '../src/persistence/profileRevisionKernel'
import {
  profileServiceFailure,
  type ProfileServiceResult,
} from '../src/persistence/profileServiceContract'
import type { DurableRecordTransition } from './sqliteProfileAgentCommandAudit'
import { readAgentRevisionByIdempotency } from './sqliteProfileAgentEvidence'
import { readIdempotentRevision } from './sqliteProfileCommandEvidence'
import {
  parseGuiProjectionReceipt,
  readGuiProjectionRequestEvidence,
  readGuiProjectionRevisionByClientTxn,
  readGuiProjectionRevisionByIdempotency,
  validGuiOrdinaryIdeaAuthorization,
  type GuiProjectionRequestEvidence,
  type SqliteProfileGuiProjectionCommitReceipt,
} from './sqliteProfileGuiEvidence'
import { validateRevisionHistory } from './sqliteProfileHistoryCheck'
import { readLifecycleRevisionByIdempotency } from './sqliteProfileLifecycleEvidence'
import {
  logicalRecordDigest,
  moveProfileHead,
  ProfileHeadMoved,
  readDocument,
  readRecordRow,
  validatedLogicalDocument,
  validatedLogicalDocuments,
  writePlanRecords,
} from './sqliteProfileRecords'
import { profileOpenedBytes } from './sqliteProfileRoom'
import {
  codeUnitCompare,
  deepEqualJson,
  isObjectRecord,
  readColumn,
  readInteger,
  readString,
} from './sqliteProfileRowValues'
import type { SqliteProfileSession } from './sqliteProfileSession'
import { commitFailure, profileStoreReadFailure } from './sqliteProfileStoreFailures'
import type { SqliteRow, SqliteRuntime } from './sqliteRuntime'

export type SqliteProfileGuiProjectionRevisionInput = Readonly<{
  request: GuiProfileProjectionRequest
  candidate: ProfileLogicalDocument
}>

class GuiCommitRefused extends Data.TaggedError('GuiCommitRefused')<{
  message: string
}> {}

export type SqliteProfileGuiCommits = Readonly<{
  issueGuiOrdinaryIdeaAuthorization(
    authorization: GuiOrdinaryNewIdeaAuthorization,
  ): Promise<ProfileServiceResult<GuiOrdinaryNewIdeaAuthorization>>
  replayGuiProjectionRevision(
    request: unknown,
  ): Promise<ProfileServiceResult<SqliteProfileGuiProjectionCommitReceipt | null>>
  commitGuiProjectionRevision(
    input: SqliteProfileGuiProjectionRevisionInput,
  ): Promise<ProfileServiceResult<SqliteProfileGuiProjectionCommitReceipt>>
}>

export function createGuiCommits(session: SqliteProfileSession): SqliteProfileGuiCommits {
  const { options } = session
  return Object.freeze({
    async issueGuiOrdinaryIdeaAuthorization(authorization) {
      if (!validGuiOrdinaryIdeaAuthorization(authorization)) {
        return profileServiceFailure('invalid')
      }
      let currentRevision: number | undefined
      try {
        let issued: ReturnType<typeof session.stampDocument> | undefined
        const result = session.transaction('write', (connection) => {
          const reread = session.mustRereadFromDisk(connection)
          const document = reread ? readDocument(connection) : session.currentDocument(connection)
          if (reread) validateRevisionHistory(connection, document)
          else session.checkHistory(connection, document)
          currentRevision = document.head.revision
          if (authorization.profileId !== document.head.profileId
            || authorization.baseRevision !== document.head.revision
            || authorization.boardId !== `board:${authorization.ideaId}`
            || document.records.some((record) => (
              record.recordId === authorization.ideaId
              || record.recordId === authorization.boardId
            ))
          ) {
            return profileServiceFailure('invalid', { currentRevision })
          }
          const byAuthorizationId = readGuiAuthorizationById(
            connection,
            authorization.authorizationId,
          )
          const byTarget = readGuiAuthorizationByTarget(
            connection,
            authorization.ideaId,
            authorization.boardId,
          )
          if (byAuthorizationId && (!byTarget
            || readString(byAuthorizationId, 'authorization_id')
              !== readString(byTarget, 'authorization_id'))) {
            return profileServiceFailure('invalid', { currentRevision })
          }
          if (byTarget) {
            const existing = guiAuthorizationFromRow(byTarget)
            const consumed = readColumn(byTarget, 'consumed_revision') !== null
            if (consumed) return profileServiceFailure('invalid', { currentRevision })
            const candidateCreatedAt = Date.parse(authorization.createdAt)
            const existingCreatedAt = Date.parse(existing.createdAt)
            if (candidateCreatedAt < existingCreatedAt) {
              return profileServiceFailure('invalid', { currentRevision })
            }
            if (existing.baseRevision === document.head.revision
              && candidateCreatedAt < Date.parse(existing.expiresAt)) {
              return { ok: true as const, value: existing }
            }
            if (byAuthorizationId) {
              return profileServiceFailure('invalid', { currentRevision })
            }
            const removed = connection.prepare(`
DELETE FROM profile_gui_idea_authorizations
WHERE authorization_id = ?
  AND consumed_revision IS NULL AND consumed_idempotency_key IS NULL
`).run(existing.authorizationId)
            if (Number(removed.changes) !== 1) {
              throw new GuiCommitRefused({
                message: 'Unused GUI Idea authorization replacement raced',
              })
            }
            if (candidateCreatedAt < Date.parse(existing.expiresAt)) {
              authorization = {
                ...authorization,
                createdAt: existing.createdAt,
                expiresAt: existing.expiresAt,
              }
            }
          }
          connection.prepare(`
INSERT INTO profile_gui_idea_authorizations (
  authorization_id, profile_id, base_revision, idea_id, board_id,
  created_at, expires_at, consumed_revision, consumed_idempotency_key
) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)
`).run(
            authorization.authorizationId,
            authorization.profileId,
            authorization.baseRevision,
            authorization.ideaId,
            authorization.boardId,
            authorization.createdAt,
            authorization.expiresAt,
          )
          if (reread) session.forgetDocument()
          else issued = session.stampDocument(connection, document)
          return { ok: true as const, value: Object.freeze({ ...authorization }) }
        })
        if (issued) session.adoptCommitted(issued)
        return result
      } catch (error) {
        return guiCommitFailure(error, currentRevision)
      }
    },

    async replayGuiProjectionRevision(candidate) {
      const evidence = readGuiProjectionRequestEvidence(candidate)
      if (!evidence) return profileServiceFailure('invalid')
      try {
        return session.transaction('read', (connection) => {
          if (evidence.request.context.ordinaryNewIdeas.length > 0
            && session.mustRereadFromDisk(connection)) session.forgetDocument()
          const document = session.currentDocument(connection)
          session.checkHistory(connection, document)
          const collision = guiProjectionReplayCollision(
            connection,
            evidence,
            document,
          )
          if (collision.kind === 'invalid') {
            return profileServiceFailure('invalid', { currentRevision: document.head.revision })
          }
          if (collision.kind === 'replay') {
            return {
              ok: true,
              value: Object.freeze({ ...collision.receipt, replayed: true }),
            }
          }
          return { ok: true, value: null }
        })
      } catch (error) {
        return profileStoreReadFailure(error)
      }
    },

    async commitGuiProjectionRevision(input) {
      const evidence = readGuiProjectionRequestEvidence(input.request)
      if (!evidence) return profileServiceFailure('invalid')
      const candidate = readableGuiCandidate(input.candidate)
      if (!candidate) return profileServiceFailure('invalid')
      let currentRevision: number | undefined
      try {
        let committed: ReturnType<typeof session.stampDocument> | undefined
        const result = session.transaction('write', (connection) => {
          const current = session.currentDocument(connection)
          session.checkHistory(connection, current)
          const replay = guiProjectionReplayCollision(connection, evidence, current)
          if (replay.kind === 'invalid') {
            return profileServiceFailure('invalid', { currentRevision: current.head.revision })
          }
          if (replay.kind === 'replay') {
            return {
              ok: true as const,
              value: Object.freeze({ ...replay.receipt, replayed: true as const }),
            }
          }

          currentRevision = current.head.revision
          if (evidence.request.expectedRevision !== currentRevision) {
            return profileServiceFailure('conflict', { currentRevision })
          }
          if (candidate.head.profileId !== current.head.profileId
            || candidate.head.revision !== currentRevision + 1
            || canonicalProfileJson(candidate.head.versions)
              !== canonicalProfileJson(current.head.versions)) {
            return profileServiceFailure('invalid', { currentRevision })
          }

          const trustedCandidate = stampProfileCardAuthorship(
            validatedLogicalDocument(current),
            candidate,
            {
              kind: 'user',
              client: 'eido-desktop',
              sessionId: `${evidence.request.context.trustedActorId}:${evidence.request.generation}`,
            },
          )
          const plan = planGuiProjectionRecordDiff(
            current,
            trustedCandidate,
            evidence.request.context.trustedActorId,
          )
          const authorizationIds = evidence.request.context.ordinaryNewIdeas
            .map((authorization) => authorization.authorizationId)
            .sort()
          if (!validateGuiAuthorizationsForCommit(
            connection,
            evidence.request,
            authorizationIds,
          )) return profileServiceFailure('invalid', { currentRevision })

          const revision = currentRevision + 1
          const commitId = `gui:${evidence.request.clientTxnId}`
          const receipt: SqliteProfileGuiProjectionCommitReceipt = Object.freeze({
            previousRevision: currentRevision,
            revision,
            commitId,
            generation: evidence.request.generation,
            clientTxnId: evidence.request.clientTxnId,
            idempotencyKey: evidence.request.idempotencyKey,
            deletedRecordIds: Object.freeze([...plan.deletedRecordIds]),
            changedRecordIds: Object.freeze([...plan.changedRecordIds]),
            appendedIntentEventIds: Object.freeze([...plan.appendedIntentEventIds]),
            authorizationIds: Object.freeze([...authorizationIds]),
            replayed: false,
          })
          insertGuiProjectionRevision(
            connection,
            evidence,
            receipt,
            plan,
          )
          consumeGuiAuthorizations(
            connection,
            evidence.request,
            authorizationIds,
            revision,
          )
          writePlanRecords(connection, current.head.profileId, plan)
          if (!moveProfileHead(connection, {
            profileId: trustedCandidate.head.profileId,
            fromRevision: evidence.request.expectedRevision,
            revision: trustedCandidate.head.revision,
            activeIdeaId: trustedCandidate.head.activeIdeaId,
            updatedAt: evidence.request.committedAt,
            openedBytes: (missing) => profileOpenedBytes(trustedCandidate, missing),
          })) {
            throw new ProfileHeadMoved({
              message: 'SQLite GUI Profile revision compare-and-swap failed',
            })
          }
          options.testHooks?.beforeCommit?.()

          const persisted = verifyGuiProjectionTargetedReadback(
            connection,
            current,
            trustedCandidate,
            plan,
            revision,
          )
          verifyAppendedGuiRevisionInTx(
            connection,
            evidence,
            receipt,
            authorizationIds,
          )
          committed = session.stampDocument(connection, persisted)
          validatedLogicalDocuments.set(persisted, trustedCandidate)
          return { ok: true as const, value: receipt }
        })
        if (committed) session.adoptCommitted(committed)
        return result
      } catch (error) {
        return guiCommitFailure(error, currentRevision)
      }
    },
  })
}

function readableGuiCandidate(candidate: ProfileLogicalDocument): ProfileLogicalDocument | undefined {
  try {
    return validateProfileLogicalDocument(candidate)
  } catch {
    return undefined
  }
}

function guiCommitFailure(
  error: unknown,
  currentRevision: number | undefined,
): ProfileServiceResult<never> {
  return error instanceof GuiCommitRefused
    ? commitFailure(error, currentRevision, 'invalid')
    : commitFailure(error, currentRevision)
}

function verifyGuiProjectionTargetedReadback(
  connection: SqliteRuntime,
  current: ProfileRevisionDocument,
  intended: ProfileLogicalDocument,
  plan: GuiProjectionRecordPlan,
  revision: number,
): ProfileRevisionDocument {
  const headRow = connection.prepare(
    'SELECT profile_id, current_revision, active_idea_id FROM profile_meta',
  ).get()
  if (!headRow
    || readString(headRow, 'profile_id') !== intended.head.profileId
    || readInteger(headRow, 'current_revision') !== revision
    || readString(headRow, 'active_idea_id') !== intended.head.activeIdeaId) {
    throw new ProfileRevisionCorruptionError('GUI commit read-back does not match its planned head')
  }
  const totalCount = readInteger(
    connection.prepare('SELECT COUNT(*) AS count FROM profile_records WHERE profile_id = ?').get(
      intended.head.profileId,
    ),
    'count',
  )
  if (totalCount !== intended.records.length) {
    throw new ProfileRevisionCorruptionError('GUI commit read-back does not match its plan')
  }

  const written = new Map<string, ProfileRevisionRecord>()
  for (const record of [...plan.upsertedRecords, ...plan.insertedRecords]) {
    written.set(record.recordId, record)
  }
  const touchedRows = connection.prepare(`
SELECT record_id, kind, owner_id, parent_id, ordinal, record_version,
       created_revision, updated_revision, payload_json
FROM profile_records
WHERE profile_id = ? AND updated_revision = ?
`).all(intended.head.profileId, revision).map((row) => readRecordRow(row))

  if (touchedRows.length !== written.size) {
    throw new ProfileRevisionCorruptionError('GUI commit read-back touched an unexpected record count')
  }
  const touchedById = new Map<string, ProfileRevisionRecord>()
  for (const record of touchedRows) {
    const planned = written.get(record.recordId)
    if (!planned
      || record.kind !== planned.kind
      || record.ownerId !== planned.ownerId
      || record.parentId !== planned.parentId
      || record.ordinal !== planned.ordinal
      || record.recordVersion !== planned.recordVersion
      || record.createdRevision !== planned.createdRevision
      || record.updatedRevision !== planned.updatedRevision
      || !deepEqualJson(record.payload, planned.payload)) {
      throw new ProfileRevisionCorruptionError('GUI commit read-back differs from its planned record')
    }
    touchedById.set(record.recordId, record)
  }

  const deleted = new Set(plan.deletedRecordIds)
  if (deleted.size > 0) {
    const checkDeleted = connection.prepare(
      'SELECT 1 AS present FROM profile_records WHERE profile_id = ? AND record_id = ? LIMIT 1',
    )
    for (const recordId of deleted) {
      if (checkDeleted.get(intended.head.profileId, recordId)) {
        throw new ProfileRevisionCorruptionError('GUI commit read-back retains a deleted record')
      }
    }
  }

  const nextRecords: ProfileRevisionRecord[] = []
  for (const existing of current.records) {
    if (deleted.has(existing.recordId)) continue
    const updated = touchedById.get(existing.recordId)
    nextRecords.push(updated ?? existing)
  }
  for (const inserted of plan.insertedRecords) {
    const verified = touchedById.get(inserted.recordId)
    if (!verified) {
      throw new ProfileRevisionCorruptionError('GUI commit read-back is missing an inserted record')
    }
    nextRecords.push(verified)
  }
  nextRecords.sort((left, right) => (
    codeUnitCompare(left.kind, right.kind)
    || codeUnitCompare(left.ownerId, right.ownerId)
    || left.ordinal - right.ordinal
    || codeUnitCompare(left.recordId, right.recordId)
  ))
  return {
    head: {
      profileId: intended.head.profileId,
      revision,
      versions: current.head.versions,
      activeIdeaId: intended.head.activeIdeaId,
    },
    records: nextRecords,
  }
}

function verifyAppendedGuiRevisionInTx(
  connection: SqliteRuntime,
  evidence: GuiProjectionRequestEvidence,
  receipt: SqliteProfileGuiProjectionCommitReceipt,
  authorizationIds: readonly string[],
): void {
  const revRow = connection.prepare(`
SELECT revision, previous_revision, commit_id, client_txn_id
FROM profile_revisions
WHERE revision = ?
`).get(receipt.revision)
  if (!revRow
    || readInteger(revRow, 'revision') !== receipt.revision
    || readInteger(revRow, 'previous_revision') !== receipt.previousRevision
    || readString(revRow, 'commit_id') !== receipt.commitId
    || readString(revRow, 'client_txn_id') !== receipt.clientTxnId) {
    throw new ProfileRevisionCorruptionError('Appended profile_revisions row does not match its commit receipt')
  }
  const eventRow = connection.prepare(`
SELECT revision, generation, client_txn_id, idempotency_key, request_digest, receipt_json
FROM profile_gui_projection_events
WHERE revision = ?
`).get(receipt.revision)
  if (!eventRow
    || readInteger(eventRow, 'revision') !== receipt.revision
    || readInteger(eventRow, 'generation') !== receipt.generation
    || readString(eventRow, 'client_txn_id') !== receipt.clientTxnId
    || readString(eventRow, 'idempotency_key') !== receipt.idempotencyKey
    || readString(eventRow, 'request_digest') !== evidence.requestDigest
    || readString(eventRow, 'receipt_json') !== canonicalProfileJson(receipt)) {
    throw new ProfileRevisionCorruptionError('Appended GUI projection event row does not match its commit receipt')
  }
  const consumed = connection.prepare(`
SELECT authorization_id
FROM profile_gui_idea_authorizations
WHERE consumed_revision = ?
ORDER BY authorization_id ASC
`).all(receipt.revision).map((entry) => readString(entry, 'authorization_id'))
  if (consumed.length !== authorizationIds.length
    || consumed.some((id, index) => id !== authorizationIds[index])) {
    throw new ProfileRevisionCorruptionError('Consumed ordinary-Idea authorizations do not match commit receipt')
  }
}

type GuiProjectionRecordPlan = Readonly<{
  upsertedRecords: readonly ProfileRevisionRecord[]
  insertedRecords: readonly ProfileRevisionRecord[]
  deletedRecordIds: readonly string[]
  changedRecordIds: readonly string[]
  appendedIntentEventIds: readonly string[]
  durableTransitions: readonly DurableRecordTransition[]
}>

function readGuiAuthorizationById(
  runtime: SqliteRuntime,
  authorizationId: string,
): SqliteRow | undefined {
  return runtime.prepare(`
SELECT authorization_id, profile_id, base_revision, idea_id, board_id,
       created_at, expires_at, consumed_revision, consumed_idempotency_key
FROM profile_gui_idea_authorizations
WHERE authorization_id = ?
LIMIT 1
`).get(authorizationId)
}

function readGuiAuthorizationByTarget(
  runtime: SqliteRuntime,
  ideaId: string,
  boardId: string,
): SqliteRow | undefined {
  return runtime.prepare(`
SELECT authorization_id, profile_id, base_revision, idea_id, board_id,
       created_at, expires_at, consumed_revision, consumed_idempotency_key
FROM profile_gui_idea_authorizations
WHERE idea_id = ? OR board_id = ?
LIMIT 1
`).get(ideaId, boardId)
}

function guiAuthorizationFromRow(row: SqliteRow): GuiOrdinaryNewIdeaAuthorization {
  return Object.freeze({
    authorizationId: readString(row, 'authorization_id'),
    profileId: readString(row, 'profile_id'),
    baseRevision: readInteger(row, 'base_revision'),
    ideaId: readString(row, 'idea_id'),
    boardId: readString(row, 'board_id'),
    createdAt: readString(row, 'created_at'),
    expiresAt: readString(row, 'expires_at'),
  })
}

function guiProjectionReplayCollision(
  runtime: SqliteRuntime,
  evidence: GuiProjectionRequestEvidence,
  document: ProfileRevisionDocument,
): Readonly<{
  kind: 'none'
} | {
  kind: 'invalid'
} | {
  kind: 'replay'
  receipt: SqliteProfileGuiProjectionCommitReceipt
}> {
  if (readIdempotentRevision(runtime, evidence.request.idempotencyKey)
    || readLifecycleRevisionByIdempotency(runtime, evidence.request.idempotencyKey)
    || readAgentRevisionByIdempotency(runtime, evidence.request.idempotencyKey)) {
    return Object.freeze({ kind: 'invalid' })
  }
  const byKey = readGuiProjectionRevisionByIdempotency(
    runtime,
    evidence.request.idempotencyKey,
  )
  const byClient = readGuiProjectionRevisionByClientTxn(
    runtime,
    evidence.request.clientTxnId,
  )
  if (!byKey && !byClient) return Object.freeze({ kind: 'none' })
  if (!byKey || !byClient || readInteger(byKey, 'revision') !== readInteger(byClient, 'revision')
    || readString(byKey, 'idempotency_key') !== evidence.request.idempotencyKey
    || readString(byKey, 'client_txn_id') !== evidence.request.clientTxnId
    || readString(byKey, 'request_digest') !== evidence.requestDigest
    || readString(byKey, 'request_json') !== evidence.requestEvidenceJson
    || readInteger(byKey, 'generation') !== evidence.request.generation
    || readString(byKey, 'committed_at') !== evidence.request.committedAt
    || readString(byKey, 'trusted_actor_id') !== evidence.request.context.trustedActorId) {
    return Object.freeze({ kind: 'invalid' })
  }
  return Object.freeze({
    kind: 'replay',
    receipt: parseGuiProjectionReceipt(readString(byKey, 'receipt_json'), byKey, document),
  })
}

function validateGuiAuthorizationsForCommit(
  runtime: SqliteRuntime,
  request: GuiProfileProjectionRequest,
  authorizationIds: readonly string[],
): boolean {
  if (new Set(authorizationIds).size !== authorizationIds.length
    || authorizationIds.length !== request.context.ordinaryNewIdeas.length) return false
  for (const authorization of request.context.ordinaryNewIdeas) {
    if (!validGuiOrdinaryIdeaAuthorization(authorization)
      || authorization.profileId !== request.projection.profileId
      || authorization.baseRevision !== request.expectedRevision
      || Date.parse(authorization.createdAt) > Date.parse(request.committedAt)
      || Date.parse(request.committedAt) >= Date.parse(authorization.expiresAt)) return false
    const row = runtime.prepare(`
SELECT authorization_id, profile_id, base_revision, idea_id, board_id,
       created_at, expires_at, consumed_revision, consumed_idempotency_key
FROM profile_gui_idea_authorizations
WHERE authorization_id = ?
`).get(authorization.authorizationId)
    if (!row
      || readString(row, 'profile_id') !== authorization.profileId
      || readInteger(row, 'base_revision') !== authorization.baseRevision
      || readString(row, 'idea_id') !== authorization.ideaId
      || readString(row, 'board_id') !== authorization.boardId
      || readString(row, 'created_at') !== authorization.createdAt
      || readString(row, 'expires_at') !== authorization.expiresAt
      || readColumn(row, 'consumed_revision') !== null
      || readColumn(row, 'consumed_idempotency_key') !== null) return false
  }
  return true
}

function consumeGuiAuthorizations(
  runtime: SqliteRuntime,
  request: GuiProfileProjectionRequest,
  authorizationIds: readonly string[],
  revision: number,
): void {
  const consume = runtime.prepare(`
UPDATE profile_gui_idea_authorizations
SET consumed_revision = ?, consumed_idempotency_key = ?
WHERE authorization_id = ? AND profile_id = ? AND base_revision = ?
  AND idea_id = ? AND board_id = ? AND created_at = ? AND expires_at = ?
  AND consumed_revision IS NULL AND consumed_idempotency_key IS NULL
`)
  for (const authorizationId of authorizationIds) {
    const authorization = request.context.ordinaryNewIdeas.find(
      (candidate) => candidate.authorizationId === authorizationId,
    )
    if (!authorization) throw new GuiCommitRefused({ message: 'GUI authorization closure changed' })
    const result = consume.run(
      revision,
      request.idempotencyKey,
      authorization.authorizationId,
      authorization.profileId,
      authorization.baseRevision,
      authorization.ideaId,
      authorization.boardId,
      authorization.createdAt,
      authorization.expiresAt,
    )
    if (Number(result.changes) !== 1) {
      throw new GuiCommitRefused({ message: 'GUI ordinary-Idea authorization was not consumed exactly once' })
    }
  }
}

function planGuiProjectionRecordDiff(
  current: ProfileRevisionDocument,
  candidate: ProfileLogicalDocument,
  trustedActorId: string,
): GuiProjectionRecordPlan {
  const currentLogical = validatedLogicalDocument(current)
  const aligned = currentLogical.records.length === candidate.records.length
    && currentLogical.records.every((record, i) => record.recordId === candidate.records[i]!.recordId)
  const nextById = aligned ? undefined : recordsById(candidate.records)
  const currentById = recordsById(current.records)
  const upsertedRecords: ProfileRevisionRecord[] = []
  const insertedRecords: ProfileRevisionRecord[] = []
  const deletedRecordIds: string[] = []
  const appendedIntentEventIds: string[] = []
  const durableTransitions: DurableRecordTransition[] = []
  const revision = candidate.head.revision

  for (let i = 0; i < currentLogical.records.length; i += 1) {
    const logicalRecord = currentLogical.records[i]!
    const previous = currentById.get(logicalRecord.recordId)
    if (!previous) throw new ProfileRevisionCorruptionError('Current logical Profile record is missing')
    const next = nextById ? nextById.get(logicalRecord.recordId) : candidate.records[i]
    if (!next) {
      if (logicalRecord.kind === 'profile-agent-event') {
        throw new GuiCommitRefused({ message: 'GUI projection cannot delete a Profile Agent event' })
      }
      if (logicalRecord.kind === 'intent-event' && nextById?.has(logicalRecord.ownerId)) {
        throw new GuiCommitRefused({
          message: 'GUI projection cannot delete an Intent event while retaining its owning Board',
        })
      }
      deletedRecordIds.push(logicalRecord.recordId)
      durableTransitions.push(Object.freeze({
        recordId: logicalRecord.recordId,
        changeKind: 'delete',
        before: logicalRecord,
        after: null,
      }))
      continue
    }
    if (next.kind !== logicalRecord.kind) {
      throw new GuiCommitRefused({ message: 'GUI projection cannot change a record kind' })
    }
    if (next === logicalRecord || deepEqualJson(next, logicalRecord)) continue
    if (logicalRecord.kind === 'intent-event' || logicalRecord.kind === 'profile-agent-event') {
      throw new GuiCommitRefused({
        message: `GUI projection cannot rewrite a ${logicalRecord.kind === 'intent-event'
          ? 'Board Intent'
          : 'Profile Agent'} event`,
      })
    }
    upsertedRecords.push(Object.freeze({
      ...next,
      createdRevision: previous.createdRevision,
      updatedRevision: revision,
    }))
    durableTransitions.push(Object.freeze({
      recordId: logicalRecord.recordId,
      changeKind: 'update',
      before: logicalRecord,
      after: next,
    }))
  }

  for (const next of nextById?.values() ?? []) {
    if (currentById.has(next.recordId)) continue
    if (next.kind === 'profile-agent-event') {
      throw new GuiCommitRefused({ message: 'GUI projection cannot insert a Profile Agent event' })
    }
    if (next.kind === 'intent-event') {
      if (!isObjectRecord(next.payload) || next.payload.actorId !== trustedActorId) {
        throw new GuiCommitRefused({ message: 'GUI Intent suffix actor attribution changed' })
      }
      appendedIntentEventIds.push(next.recordId)
    }
    insertedRecords.push(Object.freeze({
      ...next,
      createdRevision: revision,
      updatedRevision: revision,
    }))
    durableTransitions.push(Object.freeze({
      recordId: next.recordId,
      changeKind: 'insert',
      before: null,
      after: next,
    }))
  }

  const changedRecordIds = [
    ...deletedRecordIds,
    ...upsertedRecords.map((record) => record.recordId),
    ...insertedRecords.map((record) => record.recordId),
  ].sort()
  return Object.freeze({
    upsertedRecords: Object.freeze(upsertedRecords),
    insertedRecords: Object.freeze(insertedRecords),
    deletedRecordIds: Object.freeze(deletedRecordIds.sort()),
    changedRecordIds: Object.freeze(changedRecordIds),
    appendedIntentEventIds: Object.freeze(appendedIntentEventIds.sort()),
    durableTransitions: Object.freeze(durableTransitions.sort((left, right) => (
      codeUnitCompare(left.recordId, right.recordId)
    ))),
  })
}

function recordsById<T extends { recordId: string }>(records: readonly T[]): Map<string, T> {
  const index = new Map<string, T>()
  for (const record of records) index.set(record.recordId, record)
  return index
}

function insertGuiProjectionRevision(
  runtime: SqliteRuntime,
  evidence: GuiProjectionRequestEvidence,
  receipt: SqliteProfileGuiProjectionCommitReceipt,
  plan: GuiProjectionRecordPlan,
): void {
  runtime.prepare(`
INSERT INTO profile_revisions (
  profile_id, revision, previous_revision, commit_id, committed_at,
  actor_id, actor_kind, actor_transport, client_txn_id, idempotency_key,
  batch_digest, batch_json, receipt_json
) SELECT profile_id, ?, ?, ?, ?, ?, 'user', NULL, ?, NULL, NULL, NULL, NULL
FROM profile_meta
`).run(
    receipt.revision,
    receipt.previousRevision,
    receipt.commitId,
    evidence.request.committedAt,
    evidence.request.context.trustedActorId,
    evidence.request.clientTxnId,
  )
  runtime.prepare(`
INSERT INTO profile_gui_projection_events (
  profile_id, revision, generation, client_txn_id, idempotency_key,
  request_digest, request_json, receipt_json, changed_record_ids_json,
  appended_intent_event_ids_json, authorization_ids_json, committed_at,
  trusted_actor_id
) SELECT profile_id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM profile_meta
`).run(
    receipt.revision,
    evidence.request.generation,
    evidence.request.clientTxnId,
    evidence.request.idempotencyKey,
    evidence.requestDigest,
    evidence.requestEvidenceJson,
    canonicalProfileJson(receipt),
    canonicalProfileJson(receipt.changedRecordIds),
    canonicalProfileJson(receipt.appendedIntentEventIds),
    canonicalProfileJson(receipt.authorizationIds),
    evidence.request.committedAt,
    evidence.request.context.trustedActorId,
  )
  const insertChange = runtime.prepare(`
INSERT INTO profile_gui_projection_record_changes (
  profile_id, revision, record_id, change_kind, before_digest, after_digest
) SELECT profile_id, ?, ?, ?, ?, ? FROM profile_meta
`)
  for (const change of plan.durableTransitions) {
    insertChange.run(
      receipt.revision,
      change.recordId,
      change.changeKind,
      change.before === null ? null : logicalRecordDigest(change.before),
      change.after === null ? null : logicalRecordDigest(change.after),
    )
  }
}
