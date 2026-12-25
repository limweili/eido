import {
  PROFILE_AGENT_COMMAND_RESULT_LIMITS,
  type ProfileAgentCommandBatchReceipt,
} from '../src/persistence/profileAgentCommandInstallation'
import { PROFILE_AGENT_COMMAND_LIMITS } from '../src/persistence/profileAgentCommandPlan'
import {
  ProfileLogicalProjectionError,
  validateProfileLogicalDocument,
  type ProfileLogicalDocument,
  type ProfileLogicalRecordSpec,
} from '../src/persistence/profileLogicalProjection'
import {
  canonicalProfileJson,
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
} from '../src/persistence/profileRevisionKernel'
import type {
  DurableRecordTransition,
  ProfileAgentModStampProvenanceV1,
} from './sqliteProfileAgentCommandAudit'
import { logicalRecordDigest } from './sqliteProfileRecords'
import { readColumn, readInteger, readString, requireString } from './sqliteProfileRowValues'
import type { SqliteRow } from './sqliteRuntime'

export const PROFILE_AGENT_STORED_REQUEST_MAX_BYTES =
  PROFILE_AGENT_COMMAND_LIMITS.maxRequestBytes + (PROFILE_AGENT_COMMAND_LIMITS.maxIdBytes * 4) + 1024

export function rewindAgentLogicalDocument(
  current: ProfileLogicalDocument,
  changes: readonly DurableRecordTransition[],
  previousRevision: number,
  receipt: ProfileAgentCommandBatchReceipt,
): ProfileLogicalDocument {
  const records = new Map(current.records.map((record) => [record.recordId, record] as const))
  for (const change of changes) {
    if (change.before === null) records.delete(change.recordId)
    else records.set(change.recordId, change.before)
  }
  const activation = receipt.commandResults.find((result) => result.name === 'idea.activate')
  let activeIdeaId = current.head.activeIdeaId
  if (activation !== undefined) {
    if (current.head.activeIdeaId !== activation.activeIdeaId) {
      throw new ProfileRevisionCorruptionError('Agent activation head evidence is invalid')
    }
    activeIdeaId = activation.previousActiveIdeaId
  }
  try {
    return validateProfileLogicalDocument({
      head: Object.freeze({ ...current.head, revision: previousRevision, activeIdeaId }),
      records: [...records.values()],
    })
  } catch (error) {
    if (error instanceof ProfileLogicalProjectionError) {
      throw new ProfileRevisionCorruptionError('Agent evidence cannot reconstruct its base revision')
    }
    throw error
  }
}

export function validateAgentDurableChangeEvidenceBounds(
  rows: readonly SqliteRow[],
  agentByRevision: ReadonlyMap<number, SqliteRow>,
): void {
  const totals = new Map<number, { bytes: number; count: number }>()
  for (const row of rows) {
    const revision = readInteger(row, 'revision')
    if (!agentByRevision.has(revision)) {
      throw new ProfileRevisionCorruptionError('SQLite Profile Agent change evidence is orphaned')
    }
    const recordId = readString(row, 'record_id')
    const changeKind = readString(row, 'change_kind')
    const beforeBytes = readInteger(row, 'before_bytes')
    const afterBytes = readInteger(row, 'after_bytes')
    const previous = totals.get(revision) ?? { bytes: 2, count: 0 }
    const objectBytes = Buffer.byteLength('{"after":', 'utf8')
      + afterBytes
      + Buffer.byteLength(',"before":', 'utf8')
      + beforeBytes
      + Buffer.byteLength(',"changeKind":', 'utf8')
      + Buffer.byteLength(canonicalProfileJson(changeKind), 'utf8')
      + Buffer.byteLength(',"recordId":', 'utf8')
      + Buffer.byteLength(canonicalProfileJson(recordId), 'utf8')
      + Buffer.byteLength('}', 'utf8')
    const bytes = previous.bytes + (previous.count === 0 ? 0 : 1) + objectBytes
    if (bytes > PROFILE_AGENT_COMMAND_RESULT_LIMITS.maxDurableChangeBytes) {
      throw new ProfileRevisionCorruptionError('Profile Agent durable change evidence exceeds its bound')
    }
    totals.set(revision, { bytes, count: previous.count + 1 })
  }
}

export function validateAgentEventEvidenceBounds(rows: readonly SqliteRow[]): void {
  const revisions = new Set<number>()
  for (const row of rows) {
    const revision = readInteger(row, 'revision')
    const requestBytes = readInteger(row, 'request_bytes')
    const receiptBytes = readInteger(row, 'receipt_bytes')
    const intentIdsBytes = readInteger(row, 'intent_ids_bytes')
    const profileEventIdsBytes = readInteger(row, 'profile_event_ids_bytes')
    const bindingsBytes = readInteger(row, 'bindings_bytes')
    if (revisions.has(revision)
      || requestBytes === 0
      || requestBytes > PROFILE_AGENT_STORED_REQUEST_MAX_BYTES
      || receiptBytes === 0
      || receiptBytes > PROFILE_AGENT_COMMAND_RESULT_LIMITS.maxReceiptBytes
      || intentIdsBytes === 0
      || intentIdsBytes > PROFILE_AGENT_COMMAND_RESULT_LIMITS.maxReceiptBytes
      || profileEventIdsBytes === 0
      || profileEventIdsBytes > PROFILE_AGENT_COMMAND_RESULT_LIMITS.maxReceiptBytes
      || bindingsBytes === 0
      || bindingsBytes > PROFILE_AGENT_COMMAND_RESULT_LIMITS.maxReceiptBytes) {
      throw new ProfileRevisionCorruptionError('Profile Agent event evidence exceeds its bound')
    }
    revisions.add(revision)
  }
}

export type AgentModStampProvenanceClaim = Readonly<{
  revision: number
  provenance: ProfileAgentModStampProvenanceV1
}>

export function validateAgentModStampProvenanceClaims(input: Readonly<{
  claims: readonly AgentModStampProvenanceClaim[]
  logicalRecordsById: ReadonlyMap<string, ProfileLogicalRecordSpec>
  agentChangesByRevision: ReadonlyMap<number, readonly DurableRecordTransition[]>
  guiRecordChangesByRevision: ReadonlyMap<number, readonly SqliteRow[]>
}>): void {
  for (const claim of input.claims) {
    const templateId = claim.provenance.templateFrame.recordId
    const templateDigest = claim.provenance.templateDigest
    const sameRevisionDigests = (input.agentChangesByRevision.get(claim.revision) ?? [])
      .filter((change) => change.recordId === templateId)
      .flatMap((change) => [change.before, change.after])
      .filter((record): record is ProfileLogicalRecordSpec => record?.kind === 'mod-template')
      .map(logicalRecordDigest)
    if (sameRevisionDigests.includes(templateDigest)) continue

    const laterAnchors: Array<Readonly<{
      revision: number
      beforeDigest: string | null
    }>> = []
    for (const [revision, changes] of input.agentChangesByRevision) {
      if (revision <= claim.revision) continue
      for (const change of changes) {
        if (change.recordId !== templateId) continue
        laterAnchors.push(Object.freeze({
          revision,
          beforeDigest: change.before === null ? null : logicalRecordDigest(change.before),
        }))
      }
    }
    for (const [revision, rows] of input.guiRecordChangesByRevision) {
      if (revision <= claim.revision) continue
      for (const row of rows) {
        if (readString(row, 'record_id') !== templateId) continue
        const beforeDigest = readColumn(row, 'before_digest')
        laterAnchors.push(Object.freeze({
          revision,
          beforeDigest: beforeDigest === null
            ? null
            : requireString(beforeDigest, 'before_digest'),
        }))
      }
    }
    laterAnchors.sort((left, right) => left.revision - right.revision)
    const earliestLaterAnchor = laterAnchors[0]
    if (earliestLaterAnchor !== undefined) {
      if (earliestLaterAnchor.beforeDigest === templateDigest) continue
      throw new ProfileRevisionCorruptionError(
        'SQLite Profile Agent Mod stamp source differs from later template history',
      )
    }

    const currentTemplate = input.logicalRecordsById.get(templateId)
    if (currentTemplate?.kind === 'mod-template'
      && logicalRecordDigest(currentTemplate) === templateDigest) continue
    throw new ProfileRevisionCorruptionError(
      'SQLite Profile Agent Mod stamp source lacks an independent template anchor',
    )
  }
}

type RecordDigestTransition = Readonly<{
  revision: number
  recordId: string
  changeKind: DurableRecordTransition['changeKind']
  beforeDigest: string | null
  afterDigest: string | null
  source: 'agent' | 'gui'
  legacyBarrier: boolean
}>

export function validateAgentRecordTransitionChains(input: Readonly<{
  document: ProfileRevisionDocument
  immutableSeedProfileAgentEventIds: ReadonlySet<string>
  logicalRecordsById: ReadonlyMap<string, ProfileLogicalRecordSpec>
  agentChangesByRevision: ReadonlyMap<number, readonly DurableRecordTransition[]>
  agentByRevision: ReadonlyMap<number, SqliteRow>
  guiRecordChangesByRevision: ReadonlyMap<number, readonly SqliteRow[]>
  guiByRevision: ReadonlyMap<number, SqliteRow>
  opaqueTransitionRevisionsByRecordId: ReadonlyMap<string, readonly number[]>
}>): void {
  const agentIntentBirthRevisionByRecordId = new Map<string, number>()
  const profileAgentEventBirthRevisionByRecordId = new Map<string, number>()
  const transitionsByRecordId = new Map<string, RecordDigestTransition[]>()
  const append = (transition: RecordDigestTransition) => {
    const transitions = transitionsByRecordId.get(transition.recordId) ?? []
    transitions.push(transition)
    transitionsByRecordId.set(transition.recordId, transitions)
  }
  for (const [revision, changes] of input.agentChangesByRevision) {
    for (const change of changes) {
      if (change.changeKind === 'insert' && change.after?.kind === 'intent-event') {
        if (agentIntentBirthRevisionByRecordId.has(change.recordId)) {
          throw new ProfileRevisionCorruptionError('SQLite Profile Agent Intent event birth is ambiguous')
        }
        agentIntentBirthRevisionByRecordId.set(change.recordId, revision)
      }
      if (change.changeKind === 'insert' && change.after?.kind === 'profile-agent-event') {
        if (profileAgentEventBirthRevisionByRecordId.has(change.recordId)) {
          throw new ProfileRevisionCorruptionError('SQLite Profile Agent event birth is ambiguous')
        }
        profileAgentEventBirthRevisionByRecordId.set(change.recordId, revision)
      }
      append(Object.freeze({
        revision,
        recordId: change.recordId,
        changeKind: change.changeKind,
        beforeDigest: change.before === null ? null : logicalRecordDigest(change.before),
        afterDigest: change.after === null ? null : logicalRecordDigest(change.after),
        source: 'agent',
        legacyBarrier: false,
      }))
    }
  }
  for (const [revision, rows] of input.guiRecordChangesByRevision) {
    for (const row of rows) {
      const beforeColumn = readColumn(row, 'before_digest')
      const afterColumn = readColumn(row, 'after_digest')
      append(Object.freeze({
        revision,
        recordId: readString(row, 'record_id'),
        changeKind: readString(row, 'change_kind') as DurableRecordTransition['changeKind'],
        beforeDigest: beforeColumn === null ? null : requireString(beforeColumn, 'before_digest'),
        afterDigest: afterColumn === null ? null : requireString(afterColumn, 'after_digest'),
        source: 'gui',
        legacyBarrier: beforeColumn === null && afterColumn === null,
      }))
    }
  }

  for (const recordId of input.immutableSeedProfileAgentEventIds) {
    if (transitionsByRecordId.has(recordId)
      || (input.opaqueTransitionRevisionsByRecordId.get(recordId)?.length ?? 0) > 0) {
      throw new ProfileRevisionCorruptionError(
        'SQLite Profile imported seed Agent event was mutated after import',
      )
    }
  }

  for (const [recordId, transitions] of transitionsByRecordId) {
    transitions.sort((left, right) => left.revision - right.revision)
    const agentIntentBirthRevision = agentIntentBirthRevisionByRecordId.get(recordId)
    if (agentIntentBirthRevision !== undefined) {
      const birthIndex = transitions.findIndex((transition) => (
        transition.revision === agentIntentBirthRevision
        && transition.source === 'agent'
        && transition.changeKind === 'insert'
      ))
      if (birthIndex < 0
        || transitions.slice(birthIndex + 1).some((transition) => (
          transition.changeKind !== 'delete'
        ))
        || input.opaqueTransitionRevisionsByRecordId.get(recordId)?.some((revision) => (
          revision > agentIntentBirthRevision
        )) === true) {
        throw new ProfileRevisionCorruptionError(
          'SQLite Profile Agent Intent event was mutated after insertion',
        )
      }
    }
    const profileAgentEventBirthRevision = profileAgentEventBirthRevisionByRecordId.get(recordId)
    if (profileAgentEventBirthRevision !== undefined) {
      const birthIndex = transitions.findIndex((transition) => (
        transition.revision === profileAgentEventBirthRevision
        && transition.source === 'agent'
        && transition.changeKind === 'insert'
      ))
      if (birthIndex < 0
        || transitions.length !== birthIndex + 1
        || input.opaqueTransitionRevisionsByRecordId.get(recordId)?.some((revision) => (
          revision > profileAgentEventBirthRevision
        )) === true) {
        throw new ProfileRevisionCorruptionError(
          'SQLite Profile Agent event was mutated after insertion',
        )
      }
    }
    const firstAgentIndex = transitions.findIndex((transition) => transition.source === 'agent')
    if (firstAgentIndex < 0) continue
    let expectedBefore: string | null | undefined
    const prior = transitions[firstAgentIndex - 1]
    if (prior && !prior.legacyBarrier) expectedBefore = prior.afterDigest
    let previousTransitionRevision = prior?.revision
    let generationStartRevision: number | undefined
    for (const transition of transitions.slice(firstAgentIndex)) {
      if (transition.legacyBarrier) {
        throw new ProfileRevisionCorruptionError(
          'SQLite Profile GUI transition after Agent history lacks canonical digests',
        )
      }
      if ((transition.changeKind === 'insert'
          && (transition.beforeDigest !== null || transition.afterDigest === null))
        || (transition.changeKind === 'update'
          && (transition.beforeDigest === null || transition.afterDigest === null))
        || (transition.changeKind === 'delete'
          && (transition.beforeDigest === null || transition.afterDigest !== null))) {
        throw new ProfileRevisionCorruptionError(
          `SQLite Profile record transition shape is invalid for ${recordId} at ${transition.revision}`,
        )
      }
      if (expectedBefore !== undefined && transition.beforeDigest !== expectedBefore) {
        const opaqueBarrier = previousTransitionRevision !== undefined
          && input.opaqueTransitionRevisionsByRecordId.get(recordId)?.some((revision) => (
            revision > previousTransitionRevision! && revision < transition.revision
          )) === true
        if (!opaqueBarrier) {
          throw new ProfileRevisionCorruptionError(
            `SQLite Profile record transition chain is broken for ${recordId} at ${transition.revision}`,
          )
        }
        generationStartRevision = undefined
      }
      if (transition.changeKind === 'insert') generationStartRevision = transition.revision
      else if (transition.changeKind === 'delete') generationStartRevision = undefined
      expectedBefore = transition.afterDigest
      previousTransitionRevision = transition.revision
    }
    const latest = transitions[transitions.length - 1]!
    const currentRecord = input.logicalRecordsById.get(recordId)
    const persistedRecord = input.document.records.find((record) => record.recordId === recordId)
    if (latest.afterDigest === null) {
      if (persistedRecord) {
        const opaqueRevisions = input.opaqueTransitionRevisionsByRecordId.get(recordId) ?? []
        if (persistedRecord.createdRevision <= latest.revision
          || !opaqueRevisions.includes(persistedRecord.createdRevision)
          || (persistedRecord.updatedRevision !== persistedRecord.createdRevision
            && !opaqueRevisions.includes(persistedRecord.updatedRevision))) {
          throw new ProfileRevisionCorruptionError('SQLite Profile deleted record transition is still live')
        }
      }
      continue
    }
    if (!currentRecord || !persistedRecord) {
      const deletedByLaterOpaqueRevision = !currentRecord && !persistedRecord
        && input.opaqueTransitionRevisionsByRecordId.get(recordId)?.some((revision) => (
          revision > latest.revision
        )) === true
      if (deletedByLaterOpaqueRevision) continue
      throw new ProfileRevisionCorruptionError('SQLite Profile live record transition has no current record')
    }
    if (persistedRecord.updatedRevision < latest.revision) {
      throw new ProfileRevisionCorruptionError('SQLite Profile record transition revision regressed')
    }
    if (persistedRecord.updatedRevision === latest.revision) {
      if (logicalRecordDigest(currentRecord) !== latest.afterDigest) {
        throw new ProfileRevisionCorruptionError('SQLite Profile record transition head digest changed')
      }
      if (generationStartRevision !== undefined
        && persistedRecord.createdRevision !== generationStartRevision) {
        throw new ProfileRevisionCorruptionError('SQLite Profile record generation start is invalid')
      }
      continue
    }
    if (input.agentByRevision.has(persistedRecord.updatedRevision)
      || input.guiByRevision.has(persistedRecord.updatedRevision)
      || input.opaqueTransitionRevisionsByRecordId.get(recordId)?.includes(
        persistedRecord.updatedRevision,
      ) !== true) {
      throw new ProfileRevisionCorruptionError('SQLite Profile record transition history is incomplete')
    }
  }
}
