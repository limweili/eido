import { ProfileLogicalProjectionError } from '../src/persistence/profileLogicalProjection'
import {
  applyProfileRevisionPlan,
  canonicalProfileJson,
  planProfileCommand,
  type ProfileRevisionDocument,
} from '../src/persistence/profileRevisionKernel'
import {
  profileServiceFailure,
  type ProfileCommandBatch,
  type ProfileCommandBatchReceipt,
  type ProfileServiceResult,
} from '../src/persistence/profileServiceContract'
import { readAgentRevisionByIdempotency } from './sqliteProfileAgentEvidence'
import { parseReceipt, readIdempotentRevision } from './sqliteProfileCommandEvidence'
import { readGuiProjectionRevisionByIdempotency } from './sqliteProfileGuiEvidence'
import { readLifecycleRevisionByIdempotency } from './sqliteProfileLifecycleEvidence'
import {
  hydrateRevisionDocument,
  moveProfileHead,
  ProfileHeadMoved,
  writePlanRecords,
} from './sqliteProfileRecords'
import { ProfileTooLarge } from './sqliteProfileRoom'
import { parseJson, sha256Hex } from './sqliteProfileRowValues'
import { randomId, type SqliteProfileSession } from './sqliteProfileSession'
import { commitFailure } from './sqliteProfileStoreFailures'
import type { SqliteRuntime } from './sqliteRuntime'

export function createCommandCommits(session: SqliteProfileSession) {
  const { options, now } = session
  const createCommitId = options.createCommitId ?? randomId('commit')
  const createIntentEventId = options.createIntentEventId ?? randomId('event')
  const pending = new Map<string, ProfileCommandBatch>()

  const apply = async (
    batch: ProfileCommandBatch,
  ): Promise<ProfileServiceResult<ProfileCommandBatchReceipt>> => {
    session.assertUsable()
    const batchJson = canonicalProfileJson(batch)
    const batchDigest = sha256Hex(batchJson)
    let currentRevision: number | undefined
    try {
      const result = session.ownedTransaction('write', (connection) => {
        const document = session.currentDocument(connection)
        hydrateRevisionDocument(document, options.hydrateAsset)
        session.checkHistory(connection, document)
        currentRevision = document.head.revision
        if (readLifecycleRevisionByIdempotency(connection, batch.idempotencyKey)
          || readGuiProjectionRevisionByIdempotency(connection, batch.idempotencyKey)
          || readAgentRevisionByIdempotency(connection, batch.idempotencyKey)) {
          return profileServiceFailure('invalid', { currentRevision })
        }
        const replay = readIdempotentRevision(connection, batch.idempotencyKey)
        if (replay) {
          if (replay.batchDigest !== batchDigest || replay.batchJson !== batchJson) {
            return profileServiceFailure('invalid', { currentRevision })
          }
          const receipt = parseReceipt(replay.receiptJson, replay.identity, batch, document)
          pending.delete(batch.idempotencyKey)
          return {
            ok: true,
            value: { ...receipt, replayed: true },
          } satisfies ProfileServiceResult<ProfileCommandBatchReceipt>
        }

        const planned = planProfileCommand(document, batch, {
          committedAt: now(),
          commitId: createCommitId(),
          intentEventId: createIntentEventId(),
        })
        if (!planned.ok) return planned
        if (planned.value.receipt.dryRun) {
          return {
            ok: true,
            value: planned.value.receipt,
          } satisfies ProfileServiceResult<ProfileCommandBatchReceipt>
        }
        const committedDocument = applyProfileRevisionPlan(document, planned.value)
        hydrateRevisionDocument(committedDocument, options.hydrateAsset)
        insertRevision(connection, batch, batchDigest, batchJson, planned.value.receipt)
        writePlanRecords(connection, document.head.profileId, planned.value)
        updateHead(connection, committedDocument, planned.value.receipt)
        options.testHooks?.beforeCommit?.()
        return {
          ok: true,
          value: planned.value.receipt,
        } satisfies ProfileServiceResult<ProfileCommandBatchReceipt>
      })
      if (result.ok && !result.value.dryRun) {
        pending.delete(batch.idempotencyKey)
        session.forgetDocument()
      }
      return result
    } catch (error) {
      if (!(error instanceof ProfileTooLarge)) pending.set(batch.idempotencyKey, batch)
      session.stopIfRollbackUncertain(error)
      return error instanceof ProfileLogicalProjectionError
        ? commitFailure(error, currentRevision, 'internal')
        : commitFailure(error, currentRevision)
    }
  }

  return Object.freeze({
    apply,
    isPending: () => pending.size !== 0,
    retryableWork: () => [...pending.values()].map(cloneBatch),
  })
}

function insertRevision(
  runtime: SqliteRuntime,
  batch: ProfileCommandBatch,
  batchDigest: string,
  batchJson: string,
  receipt: ProfileCommandBatchReceipt,
): void {
  runtime.prepare(`
INSERT INTO profile_revisions (
  profile_id, revision, previous_revision, commit_id, committed_at,
  actor_id, actor_kind, actor_transport, client_txn_id, idempotency_key,
  batch_digest, batch_json, receipt_json
) SELECT profile_id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM profile_meta
`).run(
    receipt.revision,
    receipt.previousRevision,
    receipt.commitId,
    receipt.intentEvents[0]?.at ?? '',
    batch.actor.id,
    batch.actor.kind,
    batch.actor.transport,
    batch.clientTxnId,
    batch.idempotencyKey,
    batchDigest,
    batchJson,
    canonicalProfileJson(receipt),
  )
}

function updateHead(
  runtime: SqliteRuntime,
  document: ProfileRevisionDocument,
  receipt: ProfileCommandBatchReceipt,
): void {
  const updatedAt = receipt.intentEvents[0]?.at
  if (!updatedAt) throw new Error('SQLite Profile commit is missing its attributed event time')
  if (!moveProfileHead(runtime, {
    profileId: document.head.profileId,
    fromRevision: receipt.previousRevision,
    revision: document.head.revision,
    activeIdeaId: document.head.activeIdeaId,
    updatedAt,
  })) {
    throw new ProfileHeadMoved({
      message: 'SQLite Profile revision compare-and-swap failed',
    })
  }
}

function cloneBatch(batch: ProfileCommandBatch): ProfileCommandBatch {
  return parseJson(canonicalProfileJson(batch), 'Profile retry batch') as ProfileCommandBatch
}
