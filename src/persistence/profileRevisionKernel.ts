import type { CardAsset, IntentLogEvent } from '../graph/types'
import {
  readCardAssetIds,
  readProfileAssetAddReference,
  readProfileAssetRemoveInput,
  readProfileLogicalAssetPayload,
  withCardAssetIds,
  type ProfileLogicalAssetPayload,
} from './profileAssetKernel'
import { decodeProfileModRecord } from './profileModRecords'
import {
  PROFILE_CONTRACT_VERSIONS,
  profileServiceFailure,
  validateInternalProfileAssetCommandBatch,
  validateProfileCommandBatch,
  type ProfileCommandBatch,
  type ProfileCommandBatchReceipt,
  type ProfileContractVersions,
  type ProfileLogicalRecordKind,
  type ProfileServiceResult,
} from './profileServiceContract'

export type ProfileRevisionHead = Readonly<{
  profileId: string
  revision: number
  versions: ProfileContractVersions
  activeIdeaId: string
}>

export type ProfileRevisionRecord = Readonly<{
  recordId: string
  kind: Exclude<ProfileLogicalRecordKind, 'recovery-point'>
  ownerId: string
  parentId: string | null
  ordinal: number
  recordVersion: typeof PROFILE_CONTRACT_VERSIONS.record
  createdRevision: number
  updatedRevision: number
  payload: unknown
}>

export type ProfileRevisionDocument = Readonly<{
  head: ProfileRevisionHead
  records: readonly ProfileRevisionRecord[]
}>

export type ProfileCommitIdentity = Readonly<{
  committedAt: string
  commitId: string
  intentEventId: string
}>

export type ProfileRevisionPlan = Readonly<{
  nextHead: ProfileRevisionHead
  upsertedRecords: readonly ProfileRevisionRecord[]
  insertedRecords: readonly ProfileRevisionRecord[]
  deletedRecordIds: readonly string[]
  receipt: ProfileCommandBatchReceipt
}>

export type ProfileAssetHydrator = (payload: ProfileLogicalAssetPayload) => CardAsset

export class ProfileRevisionCorruptionError extends Error {}

type JsonPrimitive = null | boolean | number | string
type CanonicalJson = JsonPrimitive | CanonicalJson[] | { [key: string]: CanonicalJson }

const PROFILE_RECORD_KINDS = new Set<ProfileRevisionRecord['kind']>([
  'profile',
  'compatibility-state',
  'idea',
  'board',
  'card',
  'block',
  'logical-asset',
  'mod-instance',
  'connection',
  'output',
  'output-version',
  'transcript-message',
  'follow-up-message',
  'run',
  'intent-event',
  'board-settings',
  'highlight',
  'highlight-tag',
  'compaction-summary',
  'mod-template',
  'profile-agent-event',
  'profile-setting',
  'migration-ledger-entry',
])

export function canonicalProfileJson(value: unknown): string {
  return JSON.stringify(toCanonicalJson(value, '$'))
}

export function planProfileCommand(
  document: ProfileRevisionDocument,
  candidateBatch: unknown,
  identity: ProfileCommitIdentity,
): ProfileServiceResult<ProfileRevisionPlan> {
  validateDocument(document)
  const publicValidation = validateProfileCommandBatch(candidateBatch)
  const validation = publicValidation.ok
    ? publicValidation
    : validateInternalProfileAssetCommandBatch(candidateBatch)
  if (!validation.ok) return validation
  const batch = validation.value
  const command = batch.commands[0]
  if (batch.commands.length !== 1 || !command) {
    return profileServiceFailure('capability-denied')
  }
  if (command.name === 'card.asset.add') {
    return planProfileAssetAdd(document, batch, identity)
  }
  if (command.name === 'card.asset.remove') {
    return planProfileAssetRemove(document, batch, identity)
  }
  if (command.name !== 'card.update-content') return profileServiceFailure('capability-denied')
  const payload = readCardUpdatePayload(command.payload)
  if (!payload) return profileServiceFailure('invalid')
  if (batch.expectedRevision !== document.head.revision) {
    return profileServiceFailure('conflict', { currentRevision: document.head.revision })
  }
  if (!validIdentity(identity)) return profileServiceFailure('internal', { currentRevision: document.head.revision })
  const boardId = boardRecordId(payload.ideaId)
  const board = document.records.find((record) => record.kind === 'board' && record.recordId === boardId)
  const card = document.records.find((record) => (
    record.kind === 'card'
    && record.recordId === payload.cardId
    && record.ownerId === boardId
  ))
  const block = document.records.find((record) => (
    record.kind === 'block'
    && record.recordId === payload.blockId
    && record.ownerId === boardId
    && record.parentId === payload.cardId
  ))
  if (!board || !card || !block) return profileServiceFailure('not-found')

  const affectedIds = [payload.cardId, payload.blockId]
  if (batch.dryRun) {
    return {
      ok: true,
      value: Object.freeze({
        nextHead: document.head,
        upsertedRecords: Object.freeze([]),
        insertedRecords: Object.freeze([]),
        deletedRecordIds: Object.freeze([]),
        receipt: Object.freeze({
          previousRevision: document.head.revision,
          revision: document.head.revision,
          commitId: `dry-run-${identity.commitId}`,
          commandIds: [command.id],
          affectedIds,
          intentEvents: [],
          dryRun: true,
          replayed: false,
        }),
      }),
    }
  }

  const revision = document.head.revision + 1
  if (!Number.isSafeInteger(revision)) return profileServiceFailure('internal', { currentRevision: document.head.revision })
  const existingEvents = document.records
    .filter((record) => record.kind === 'intent-event' && record.ownerId === boardId)
  const eventOrdinal = existingEvents.reduce((maximum, record) => Math.max(maximum, record.ordinal + 1), 0)
  const eventSeq = existingEvents.reduce((maximum, record) => {
    const seq = readOptionalNonNegativeInteger(record.payload, 'seq')
    return Math.max(maximum, seq ?? 0)
  }, 0) + 1
  const event: IntentLogEvent = {
    id: identity.intentEventId,
    at: identity.committedAt,
    ideaId: payload.ideaId,
    type: 'card.content.edited',
    cardId: payload.cardId,
    data: { field: 'body', textLength: payload.text.length },
    commitId: identity.commitId,
    actorId: batch.actor.id,
    clientTxnId: batch.clientTxnId,
    seq: eventSeq,
  }
  const blockPayload = cloneJson(block.payload) as Record<string, unknown>
  blockPayload.text = payload.text
  const boardPayload = cloneJson(board.payload) as Record<string, unknown>
  boardPayload.updatedAt = identity.committedAt
  const compatibility = findOne(
    document.records,
    'compatibility-state',
    compatibilityRecordId(document.head.profileId),
  )
  const upsertedRecords = [
    replaceRecord(block, blockPayload, revision),
    replaceRecord(board, boardPayload, revision),
    replaceRecord(compatibility, compatibility.payload, revision),
  ]
  const insertedRecords = [createRecord({
    recordId: event.id,
    kind: 'intent-event',
    ownerId: boardId,
    parentId: boardId,
    ordinal: eventOrdinal,
    revision,
    payload: event,
  })]
  const receipt: ProfileCommandBatchReceipt = Object.freeze({
    previousRevision: document.head.revision,
    revision,
    commitId: identity.commitId,
    commandIds: [command.id],
    affectedIds,
    intentEvents: [cloneJson(event)],
    dryRun: false,
    replayed: false,
  })
  return {
    ok: true,
    value: Object.freeze({
      nextHead: Object.freeze({ ...document.head, revision }),
      upsertedRecords: Object.freeze(upsertedRecords),
      insertedRecords: Object.freeze(insertedRecords),
      deletedRecordIds: Object.freeze([]),
      receipt,
    }),
  }
}

function planProfileAssetAdd(
  document: ProfileRevisionDocument,
  batch: ProfileCommandBatch,
  identity: ProfileCommitIdentity,
): ProfileServiceResult<ProfileRevisionPlan> {
  const command = batch.commands[0]
  const payload = readProfileAssetAddReference(command?.payload)
  if (!command || !payload) return profileServiceFailure('invalid')
  if (batch.expectedRevision !== document.head.revision) {
    return profileServiceFailure('conflict', { currentRevision: document.head.revision })
  }
  if (!validIdentity(identity)) return profileServiceFailure('internal', { currentRevision: document.head.revision })
  const boardId = boardRecordId(payload.ideaId)
  const board = document.records.find((record) => record.kind === 'board' && record.recordId === boardId)
  const card = document.records.find((record) => (
    record.kind === 'card'
    && record.recordId === payload.cardId
    && record.ownerId === boardId
  ))
  if (!board || !card) return profileServiceFailure('not-found')
  const assetIds = readCardAssetIds(card.payload)
  if (
    assetIds.includes(payload.asset.id)
    || document.records.some((record) => record.recordId === payload.asset.id)
  ) return profileServiceFailure('invalid')
  const affectedIds = [payload.cardId, payload.asset.id]
  if (batch.dryRun) return dryRunAssetPlan(document, command.id, affectedIds, identity)

  const revision = nextRevision(document)
  if (!revision) return profileServiceFailure('internal', { currentRevision: document.head.revision })
  const eventPosition = nextIntentPosition(document, boardId)
  const event = createAssetIntentEvent(
    batch,
    identity,
    payload.ideaId,
    payload.cardId,
    payload.asset.id,
    'add',
    eventPosition.seq,
  )
  const boardPayload = cloneJson(board.payload) as Record<string, unknown>
  boardPayload.updatedAt = identity.committedAt
  const compatibility = findOne(
    document.records,
    'compatibility-state',
    compatibilityRecordId(document.head.profileId),
  )
  const upsertedRecords = [
    replaceRecord(card, withCardAssetIds(card.payload, [...assetIds, payload.asset.id]), revision),
    replaceRecord(board, boardPayload, revision),
    replaceRecord(compatibility, compatibility.payload, revision),
  ]
  const insertedRecords = [
    createRecord({
      recordId: payload.asset.id,
      kind: 'logical-asset',
      ownerId: boardId,
      parentId: payload.cardId,
      ordinal: assetIds.length,
      revision,
      payload: payload.asset,
    }),
    createRecord({
      recordId: event.id,
      kind: 'intent-event',
      ownerId: boardId,
      parentId: boardId,
      ordinal: eventPosition.ordinal,
      revision,
      payload: event,
    }),
  ]
  const receipt = assetReceipt(document, batch, identity, affectedIds, event, revision)
  return {
    ok: true,
    value: Object.freeze({
      nextHead: Object.freeze({ ...document.head, revision }),
      upsertedRecords: Object.freeze(upsertedRecords),
      insertedRecords: Object.freeze(insertedRecords),
      deletedRecordIds: Object.freeze([]),
      receipt,
    }),
  }
}

function planProfileAssetRemove(
  document: ProfileRevisionDocument,
  batch: ProfileCommandBatch,
  identity: ProfileCommitIdentity,
): ProfileServiceResult<ProfileRevisionPlan> {
  const command = batch.commands[0]
  const payload = readProfileAssetRemoveInput(command?.payload)
  if (!command || !payload) return profileServiceFailure('invalid')
  if (batch.expectedRevision !== document.head.revision) {
    return profileServiceFailure('conflict', { currentRevision: document.head.revision })
  }
  if (!validIdentity(identity)) return profileServiceFailure('internal', { currentRevision: document.head.revision })
  const boardId = boardRecordId(payload.ideaId)
  const board = document.records.find((record) => record.kind === 'board' && record.recordId === boardId)
  const card = document.records.find((record) => (
    record.kind === 'card'
    && record.recordId === payload.cardId
    && record.ownerId === boardId
  ))
  const asset = document.records.find((record) => (
    record.kind === 'logical-asset'
    && record.recordId === payload.assetId
    && record.ownerId === boardId
    && record.parentId === payload.cardId
  ))
  if (!board || !card || !asset || !readProfileLogicalAssetPayload(asset.payload)) {
    return profileServiceFailure('not-found')
  }
  const assetIds = readCardAssetIds(card.payload)
  if (!assetIds.includes(payload.assetId)) return profileServiceFailure('not-found')
  const affectedIds = [payload.cardId, payload.assetId]
  if (batch.dryRun) return dryRunAssetPlan(document, command.id, affectedIds, identity)

  const revision = nextRevision(document)
  if (!revision) return profileServiceFailure('internal', { currentRevision: document.head.revision })
  const remainingAssetIds = assetIds.filter((assetId) => assetId !== payload.assetId)
  const eventPosition = nextIntentPosition(document, boardId)
  const event = createAssetIntentEvent(
    batch,
    identity,
    payload.ideaId,
    payload.cardId,
    payload.assetId,
    'remove',
    eventPosition.seq,
  )
  const boardPayload = cloneJson(board.payload) as Record<string, unknown>
  boardPayload.updatedAt = identity.committedAt
  const compatibility = findOne(
    document.records,
    'compatibility-state',
    compatibilityRecordId(document.head.profileId),
  )
  const reorderedAssets = remainingAssetIds.flatMap((assetId, ordinal) => {
    const record = document.records.find((candidate) => (
      candidate.kind === 'logical-asset'
      && candidate.recordId === assetId
      && candidate.ownerId === boardId
      && candidate.parentId === payload.cardId
    ))
    if (!record) throw new Error(`Profile logical asset ${assetId} is missing`)
    return record.ordinal === ordinal ? [] : [replaceRecordOrdinal(record, ordinal, revision)]
  })
  const upsertedRecords = [
    replaceRecord(card, withCardAssetIds(card.payload, remainingAssetIds), revision),
    ...reorderedAssets,
    replaceRecord(board, boardPayload, revision),
    replaceRecord(compatibility, compatibility.payload, revision),
  ]
  const insertedRecords = [createRecord({
    recordId: event.id,
    kind: 'intent-event',
    ownerId: boardId,
    parentId: boardId,
    ordinal: eventPosition.ordinal,
    revision,
    payload: event,
  })]
  const receipt = assetReceipt(document, batch, identity, affectedIds, event, revision)
  return {
    ok: true,
    value: Object.freeze({
      nextHead: Object.freeze({ ...document.head, revision }),
      upsertedRecords: Object.freeze(upsertedRecords),
      insertedRecords: Object.freeze(insertedRecords),
      deletedRecordIds: Object.freeze([payload.assetId]),
      receipt,
    }),
  }
}

function dryRunAssetPlan(
  document: ProfileRevisionDocument,
  commandId: string,
  affectedIds: string[],
  identity: ProfileCommitIdentity,
): ProfileServiceResult<ProfileRevisionPlan> {
  return {
    ok: true,
    value: Object.freeze({
      nextHead: document.head,
      upsertedRecords: Object.freeze([]),
      insertedRecords: Object.freeze([]),
      deletedRecordIds: Object.freeze([]),
      receipt: Object.freeze({
        previousRevision: document.head.revision,
        revision: document.head.revision,
        commitId: `dry-run-${identity.commitId}`,
        commandIds: [commandId],
        affectedIds,
        intentEvents: [],
        dryRun: true,
        replayed: false,
      }),
    }),
  }
}

function createAssetIntentEvent(
  batch: ProfileCommandBatch,
  identity: ProfileCommitIdentity,
  ideaId: string,
  cardId: string,
  assetId: string,
  action: 'add' | 'remove',
  seq: number,
): IntentLogEvent {
  return {
    id: identity.intentEventId,
    at: identity.committedAt,
    ideaId,
    type: 'card.content.edited',
    cardId,
    data: { field: 'assets', action, assetId },
    commitId: identity.commitId,
    actorId: batch.actor.id,
    clientTxnId: batch.clientTxnId,
    seq,
  }
}

function assetReceipt(
  document: ProfileRevisionDocument,
  batch: ProfileCommandBatch,
  identity: ProfileCommitIdentity,
  affectedIds: string[],
  event: IntentLogEvent,
  revision: number,
): ProfileCommandBatchReceipt {
  return Object.freeze({
    previousRevision: document.head.revision,
    revision,
    commitId: identity.commitId,
    commandIds: [batch.commands[0]!.id],
    affectedIds,
    intentEvents: [cloneJson(event)],
    dryRun: false,
    replayed: false,
  })
}

function nextRevision(document: ProfileRevisionDocument): number | undefined {
  const revision = document.head.revision + 1
  return Number.isSafeInteger(revision) ? revision : undefined
}

function nextIntentPosition(
  document: ProfileRevisionDocument,
  boardId: string,
): { ordinal: number; seq: number } {
  const events = document.records.filter((record) => (
    record.kind === 'intent-event' && record.ownerId === boardId
  ))
  return {
    ordinal: events.reduce((maximum, record) => Math.max(maximum, record.ordinal + 1), 0),
    seq: events.reduce((maximum, record) => {
      const seq = readOptionalNonNegativeInteger(record.payload, 'seq')
      return Math.max(maximum, seq ?? 0)
    }, 0) + 1,
  }
}

export function applyProfileRevisionPlan(
  document: ProfileRevisionDocument,
  plan: ProfileRevisionPlan,
): ProfileRevisionDocument {
  if (plan.receipt.dryRun) return document
  if (
    plan.receipt.previousRevision !== document.head.revision
    || plan.nextHead.revision !== document.head.revision + 1
  ) {
    throw new Error('Profile revision plan does not advance the supplied document')
  }
  const replacements = new Map(plan.upsertedRecords.map((record) => [record.recordId, record] as const))
  const existingIds = new Set(document.records.map((record) => record.recordId))
  const deletions = new Set(plan.deletedRecordIds)
  if (deletions.size !== plan.deletedRecordIds.length) {
    throw new Error('Profile revision plan deletes a record more than once')
  }
  for (const recordId of deletions) {
    if (!existingIds.has(recordId) || replacements.has(recordId)) {
      throw new Error(`Profile revision plan deletes invalid record ${recordId}`)
    }
  }
  for (const record of plan.insertedRecords) {
    if (existingIds.has(record.recordId) || replacements.has(record.recordId) || deletions.has(record.recordId)) {
      throw new Error(`Profile revision plan inserts duplicate record ${record.recordId}`)
    }
  }
  let matchedReplacements = 0
  const records = document.records.flatMap((record) => {
    if (deletions.has(record.recordId)) return []
    const replacement = replacements.get(record.recordId)
    if (replacement) matchedReplacements += 1
    return [replacement ?? record]
  })
  if (matchedReplacements !== replacements.size) {
    throw new Error('Profile revision plan upserts an unknown record')
  }
  return freezeDocument({
    head: plan.nextHead,
    records: [...records, ...plan.insertedRecords],
  })
}

function validateDocument(document: ProfileRevisionDocument): void {
  requireRevision(document.head.revision, 'Profile revision')
  if (!document.head.profileId || !document.head.activeIdeaId) throw new Error('Profile revision head is invalid')
  if (canonicalProfileJson(document.head.versions) !== canonicalProfileJson(PROFILE_CONTRACT_VERSIONS)) {
    throw new Error('Profile revision head versions are unsupported')
  }
  const recordIds = new Set<string>()
  for (const record of document.records) {
    if (!PROFILE_RECORD_KINDS.has(record.kind)) throw new Error(`Unsupported Profile record kind ${record.kind}`)
    if (!record.recordId || recordIds.has(record.recordId)) throw new Error('Profile record IDs are invalid')
    recordIds.add(record.recordId)
    requireRevision(record.createdRevision, 'Profile record created revision')
    requireRevision(record.updatedRevision, 'Profile record updated revision')
    if (record.updatedRevision < record.createdRevision || record.updatedRevision > document.head.revision) {
      throw new Error(`Profile record ${record.recordId} has an invalid revision range`)
    }
    if (!Number.isSafeInteger(record.ordinal) || record.ordinal < 0) {
      throw new Error(`Profile record ${record.recordId} has an invalid ordinal`)
    }
    if (record.kind === 'mod-template' || record.kind === 'mod-instance') {
      const decoded = decodeProfileModRecord(record)
      if (!decoded.ok) {
        throw new ProfileRevisionCorruptionError(
          `Profile Mod record ${record.recordId} is invalid: ${decoded.message}`,
        )
      }
    }
    canonicalProfileJson(record.payload)
  }
}

function createRecord(input: {
  recordId: string
  kind: ProfileRevisionRecord['kind']
  ownerId: string
  parentId: string | null
  ordinal: number
  revision: number
  payload: unknown
}): ProfileRevisionRecord {
  return Object.freeze({
    recordId: input.recordId,
    kind: input.kind,
    ownerId: input.ownerId,
    parentId: input.parentId,
    ordinal: input.ordinal,
    recordVersion: PROFILE_CONTRACT_VERSIONS.record,
    createdRevision: input.revision,
    updatedRevision: input.revision,
    payload: cloneJson(input.payload),
  })
}

function replaceRecord(
  record: ProfileRevisionRecord,
  payload: unknown,
  updatedRevision: number,
): ProfileRevisionRecord {
  return Object.freeze({
    ...record,
    updatedRevision,
    payload: cloneJson(payload),
  })
}

function replaceRecordOrdinal(
  record: ProfileRevisionRecord,
  ordinal: number,
  updatedRevision: number,
): ProfileRevisionRecord {
  return Object.freeze({ ...record, ordinal, updatedRevision })
}

function freezeDocument(document: {
  head: ProfileRevisionHead
  records: readonly ProfileRevisionRecord[]
}): ProfileRevisionDocument {
  return Object.freeze({
    head: Object.freeze({ ...document.head, versions: cloneJson(document.head.versions) }),
    records: Object.freeze(document.records.map((record) => Object.freeze({
      ...record,
      payload: cloneJson(record.payload),
    }))),
  })
}

function readCardUpdatePayload(value: unknown): {
  ideaId: string
  cardId: string
  blockId: string
  text: string
} | undefined {
  if (!isRecord(value)) return undefined
  const keys = Object.keys(value).sort()
  if (keys.join(',') !== 'blockId,cardId,ideaId,text') return undefined
  const { ideaId, cardId, blockId, text } = value
  if (
    typeof ideaId !== 'string' || ideaId.length === 0
    || typeof cardId !== 'string' || cardId.length === 0
    || typeof blockId !== 'string' || blockId.length === 0
    || typeof text !== 'string'
  ) return undefined
  return { ideaId, cardId, blockId, text }
}

function validIdentity(identity: ProfileCommitIdentity): boolean {
  return identity.committedAt.length > 0 && identity.commitId.length > 0 && identity.intentEventId.length > 0
}

function boardRecordId(ideaId: string): string {
  return `board:${ideaId}`
}

function compatibilityRecordId(profileId: string): string {
  return `compatibility:${profileId}`
}

function findOne(
  records: readonly ProfileRevisionRecord[],
  kind: ProfileRevisionRecord['kind'],
  recordId: string,
): ProfileRevisionRecord {
  const record = records.find((candidate) => candidate.kind === kind && candidate.recordId === recordId)
  if (!record) throw new Error(`Profile ${kind} record ${recordId} is missing`)
  return record
}

function requireRevision(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} is invalid`)
  return value
}

function readOptionalNonNegativeInteger(value: unknown, key: string): number | undefined {
  if (!isRecord(value)) return undefined
  const candidate = value[key]
  return Number.isSafeInteger(candidate) && Number(candidate) >= 0 ? Number(candidate) : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function cloneJson<Value>(value: Value): Value {
  return JSON.parse(canonicalProfileJson(value)) as Value
}

function toCanonicalJson(value: unknown, path: string): CanonicalJson {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error(`Profile JSON number is invalid at ${path}`)
    return Object.is(value, -0) ? 0 : value
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) => {
      if (entry === undefined) throw new Error(`Profile JSON array contains undefined at ${path}[${index}]`)
      return toCanonicalJson(entry, `${path}[${index}]`)
    })
  }
  if (isRecord(value)) {
    const normalized = Object.create(null) as Record<string, CanonicalJson>
    for (const key of Object.keys(value).sort()) {
      const entry = value[key]
      if (entry !== undefined) normalized[key] = toCanonicalJson(entry, `${path}.${key}`)
    }
    return normalized
  }
  throw new Error(`Profile JSON value is invalid at ${path}`)
}
