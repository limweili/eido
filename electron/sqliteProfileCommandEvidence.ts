import { Data } from 'effect'
import type { IntentLogEvent } from '../src/graph/types'
import {
  readProfileAssetAddReference,
  readProfileAssetRemoveInput,
} from '../src/persistence/profileAssetKernel'
import {
  canonicalProfileJson,
  type ProfileRevisionDocument,
} from '../src/persistence/profileRevisionKernel'
import type {
  ProfileCommandBatch,
  ProfileCommandBatchReceipt,
} from '../src/persistence/profileServiceContract'
import {
  hasExactKeys,
  isNonEmptyStringArray,
  isObjectRecord,
  parseJson,
  readInteger,
  readString,
} from './sqliteProfileRowValues'
import type { SqliteRuntime } from './sqliteRuntime'

class ProfileRevisionOutOfOrder extends Data.TaggedError('ProfileRevisionOutOfOrder')<{
  message: string
}> {}

class ProfileCommandReceiptInvalid extends Data.TaggedError('ProfileCommandReceiptInvalid')<{
  message: string
}> {}

export function readIdempotentRevision(
  runtime: SqliteRuntime,
  idempotencyKey: string,
): {
  batchDigest: string
  batchJson: string
  receiptJson: string
  identity: {
    revision: number
    previousRevision: number
    commitId: string
    committedAt: string
    actorId: string
    clientTxnId: string
  }
} | undefined {
  const row = runtime.prepare(`
SELECT revision, previous_revision, commit_id, committed_at, actor_id, client_txn_id,
       batch_digest, batch_json, receipt_json
FROM profile_revisions
WHERE idempotency_key = ?
`).get(idempotencyKey)
  if (!row) return undefined
  const identity = {
    revision: readInteger(row, 'revision'),
    previousRevision: readInteger(row, 'previous_revision'),
    commitId: readString(row, 'commit_id'),
    committedAt: readString(row, 'committed_at'),
    actorId: readString(row, 'actor_id'),
    clientTxnId: readString(row, 'client_txn_id'),
  }
  if (identity.revision !== identity.previousRevision + 1) {
    throw new ProfileRevisionOutOfOrder({
      message: 'SQLite Profile persisted revision does not advance its predecessor',
    })
  }
  return {
    batchDigest: readString(row, 'batch_digest'),
    batchJson: readString(row, 'batch_json'),
    receiptJson: readString(row, 'receipt_json'),
    identity,
  }
}

export function parseReceipt(
  json: string,
  identity: {
    revision: number
    previousRevision: number
    commitId: string
    committedAt: string
    actorId: string
    clientTxnId: string
  },
  batch: ProfileCommandBatch,
  document: ProfileRevisionDocument,
): ProfileCommandBatchReceipt {
  const value = parseJson(json, 'Profile command receipt')
  if (!hasExactKeys(value, [
    'affectedIds',
    'commandIds',
    'commitId',
    'dryRun',
    'intentEvents',
    'previousRevision',
    'replayed',
    'revision',
  ])) throw new ProfileCommandReceiptInvalid({ message: 'Profile command receipt is invalid' })
  const receipt = value
  const command = batch.commands[0]
  const semantics = command ? readReceiptSemantics(command.name, command.payload) : undefined
  if (
    identity.revision > document.head.revision
    || batch.dryRun
    || batch.expectedRevision !== identity.previousRevision
    || batch.actor.id !== identity.actorId
    || batch.clientTxnId !== identity.clientTxnId
    || batch.commands.length !== 1
    || !command
    || !semantics
    || !Number.isSafeInteger(receipt.previousRevision)
    || Number(receipt.previousRevision) !== identity.previousRevision
    || !Number.isSafeInteger(receipt.revision)
    || Number(receipt.revision) !== identity.revision
    || receipt.commitId !== identity.commitId
    || !isNonEmptyStringArray(receipt.commandIds)
    || receipt.commandIds.length !== 1
    || !isNonEmptyStringArray(receipt.affectedIds)
    || canonicalProfileJson(receipt.affectedIds) !== canonicalProfileJson(semantics.affectedIds)
    || !Array.isArray(receipt.intentEvents)
    || receipt.intentEvents.length !== 1
    || receipt.dryRun !== false
    || receipt.replayed !== false
    || receipt.commandIds[0] !== command.id
  ) throw new ProfileCommandReceiptInvalid({ message: 'Profile command receipt is invalid' })

  const event = receipt.intentEvents[0]
  if (
    !hasExactKeys(event, [
      'actorId',
      'at',
      'cardId',
      'clientTxnId',
      'commitId',
      'data',
      'id',
      'ideaId',
      'seq',
      'type',
    ])
    || typeof event.id !== 'string'
    || event.id.length === 0
    || event.at !== identity.committedAt
    || event.ideaId !== semantics.ideaId
    || event.type !== 'card.content.edited'
    || event.cardId !== semantics.cardId
    || event.commitId !== identity.commitId
    || event.actorId !== identity.actorId
    || event.clientTxnId !== identity.clientTxnId
    || !Number.isSafeInteger(event.seq)
    || Number(event.seq) <= 0
    || canonicalProfileJson(event.data) !== canonicalProfileJson(semantics.eventData)
  ) throw new ProfileCommandReceiptInvalid({ message: 'Profile command receipt event is invalid' })

  const normalizedEvent: ProfileCommandBatchReceipt['intentEvents'][number] = {
    id: event.id,
    at: identity.committedAt,
    ideaId: semantics.ideaId,
    type: 'card.content.edited',
    cardId: semantics.cardId,
    data: semantics.eventData,
    commitId: identity.commitId,
    actorId: identity.actorId,
    clientTxnId: identity.clientTxnId,
    seq: Number(event.seq),
  }
  const expectedBoardId = `board:${semantics.ideaId}`
  const persistedEvent = document.records.find((record) => (
    record.kind === 'intent-event' && record.recordId === normalizedEvent.id
  ))
  if ((!persistedEvent && identity.revision === document.head.revision)
    || (persistedEvent && (
      persistedEvent.ownerId !== expectedBoardId
      || persistedEvent.parentId !== expectedBoardId
      || persistedEvent.createdRevision !== identity.revision
      || persistedEvent.updatedRevision !== identity.revision
      || canonicalProfileJson(persistedEvent.payload) !== canonicalProfileJson(normalizedEvent)
    ))) {
    throw new ProfileCommandReceiptInvalid({
      message: 'Profile command receipt is not bound to its persisted Intent event',
    })
  }

  const normalizedReceipt: ProfileCommandBatchReceipt = {
    previousRevision: identity.previousRevision,
    revision: identity.revision,
    commitId: identity.commitId,
    commandIds: [...receipt.commandIds],
    affectedIds: [...semantics.affectedIds],
    intentEvents: [normalizedEvent],
    dryRun: false,
    replayed: false,
  }
  if (canonicalProfileJson(normalizedReceipt) !== json) {
    throw new ProfileCommandReceiptInvalid({ message: 'Profile command receipt is not canonical' })
  }
  return normalizedReceipt
}

function readReceiptSemantics(
  commandName: ProfileCommandBatch['commands'][number]['name'],
  value: unknown,
): {
  ideaId: string
  cardId: string
  affectedIds: string[]
  eventData: Extract<IntentLogEvent, { type: 'card.content.edited' }>['data']
} | undefined {
  if (commandName === 'card.update-content') {
    if (
      !isObjectRecord(value)
      || typeof value.ideaId !== 'string'
      || typeof value.cardId !== 'string'
      || typeof value.blockId !== 'string'
      || typeof value.text !== 'string'
    ) return undefined
    return {
      ideaId: value.ideaId,
      cardId: value.cardId,
      affectedIds: [value.cardId, value.blockId],
      eventData: { field: 'body', textLength: value.text.length },
    }
  }
  if (commandName === 'card.asset.add') {
    const payload = readProfileAssetAddReference(value)
    if (!payload) return undefined
    return {
      ideaId: payload.ideaId,
      cardId: payload.cardId,
      affectedIds: [payload.cardId, payload.asset.id],
      eventData: { field: 'assets', action: 'add', assetId: payload.asset.id },
    }
  }
  if (commandName === 'card.asset.remove') {
    const payload = readProfileAssetRemoveInput(value)
    if (!payload) return undefined
    return {
      ideaId: payload.ideaId,
      cardId: payload.cardId,
      affectedIds: [payload.cardId, payload.assetId],
      eventData: { field: 'assets', action: 'remove', assetId: payload.assetId },
    }
  }
  return undefined
}
