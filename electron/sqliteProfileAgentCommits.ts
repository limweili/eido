import { Data } from 'effect'
import { isCardAuthorship } from '../src/graph/cardAuthorship'
import type { CardAuthorship, IntentLogEvent } from '../src/graph/types'
import {
  isProfileAgentCommandBatchReceiptForSurface,
  PROFILE_AGENT_COMMAND_RESULT_LIMITS,
  PROFILE_AGENT_INSTALLED_ACTOR_ID,
  summarizeProfileAgentCommandEffects,
  validateProfileAgentCommandRequestForSurface,
  type ProfileAgentCommandBatchReceipt,
  type ProfileAgentInstalledTransport,
} from '../src/persistence/profileAgentCommandInstallation'
import {
  PROFILE_AGENT_COMMAND_BATCH_CAPABILITY_VERSION,
  PROFILE_AGENT_MOD_COMMAND_NAMES,
  PROFILE_AGENT_RESEARCH_COMMAND_NAMES,
  type ProfileAgentCommandSurfaceVersion,
} from '../src/persistence/profileAgentCommandManifest'
import {
  planProfileAgentCommandBatch,
  type ProfileAgentCommandPlan,
  type ProfileAgentCommandRequest,
} from '../src/persistence/profileAgentCommandPlan'
import {
  decodeProfileAgentEventRecord,
  PROFILE_AGENT_EVENT_RECORD_VERSION,
  type ProfileAgentEventPayload,
} from '../src/persistence/profileAgentEvent'
import {
  enumerateProfileLogicalAssetIds,
  isReservedForBoardRecord,
  validateProfileLogicalDocument,
  type ProfileLogicalDocument,
  type ProfileLogicalRecordSpec,
} from '../src/persistence/profileLogicalProjection'
import {
  canonicalProfileJson,
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
  type ProfileRevisionRecord,
} from '../src/persistence/profileRevisionKernel'
import {
  PROFILE_CONTRACT_VERSIONS,
  profileServiceFailure,
  type ProfileServiceResult,
} from '../src/persistence/profileServiceContract'
import {
  attachAgentClaimedTransitionEvidence,
  auditAgentCommandRevision,
  type DurableRecordTransition,
  type ProfileAgentCommandBinding,
} from './sqliteProfileAgentCommandAudit'
import {
  agentRequestEvidenceJson,
  deriveProfileAgentRecordId,
  parseAgentCommandReceipt,
  readAgentRevisionByIdempotency,
  readAgentSurfaceVersion,
  readStoredAgentRequestEvidence,
} from './sqliteProfileAgentEvidence'
import { PROFILE_AGENT_STORED_REQUEST_MAX_BYTES } from './sqliteProfileAgentHistoryCheck'
import { readIdempotentRevision } from './sqliteProfileCommandEvidence'
import { readGuiProjectionRevisionByIdempotency } from './sqliteProfileGuiEvidence'
import { validateRevisionHistory } from './sqliteProfileHistoryCheck'
import { readLifecycleRevisionByIdempotency } from './sqliteProfileLifecycleEvidence'
import {
  hydrateRevisionDocument,
  insertRecord,
  logicalRecordDigest,
  moveProfileHead,
  readDocument,
  readRecordRow,
  toLogicalDocument,
  validatedLogicalDocument,
} from './sqliteProfileRecords'
import { isObjectRecord, readString, sha256Hex } from './sqliteProfileRowValues'
import {
  ensureAgentHistorySurfaceV4Schema,
  ensureAgentHistorySurfaceV5Schema,
} from './sqliteProfileSchema'
import { randomId, type SqliteProfileSession } from './sqliteProfileSession'
import { commitFailure } from './sqliteProfileStoreFailures'
import type { SqliteRuntime } from './sqliteRuntime'

class AgentEvidenceTooLarge extends Data.TaggedError('AgentEvidenceTooLarge')<{
  message: string
}> {}

class AgentCommandRefused extends Data.TaggedError('AgentCommandRefused')<{
  cause: unknown
}> {}

export type SqliteProfileAgentCommandCommit = (
  request: ProfileAgentCommandRequest,
  transport: ProfileAgentInstalledTransport,
  actor?: Readonly<Pick<CardAuthorship, 'client' | 'sessionId'>>,
) => Promise<ProfileServiceResult<ProfileAgentCommandBatchReceipt>>

export function createAgentCommandCommit(
  session: SqliteProfileSession,
): SqliteProfileAgentCommandCommit {
  const { options, now, fallbackAgentSessionId } = session
  const createIntentEventId = options.createIntentEventId ?? randomId('event')
  const createProfileAgentEventId = options.createProfileAgentEventId
    ?? randomId('profile-agent-event')
  const createAgentClientTxnId = options.createAgentClientTxnId ?? randomId('agent-txn')
  const agentCommandSurfaceVersion = options.agentCommandSurfaceVersion ?? 1

  const attempt = (
    candidate: ProfileAgentCommandRequest,
    candidateRequest: ProfileAgentCommandRequest,
    transport: ProfileAgentInstalledTransport,
    trustedActor: Readonly<Pick<CardAuthorship, 'client' | 'sessionId'>> | undefined,
    mayStartFromKept: boolean,
  ): AgentCommitAttempt => {
    let currentRevision: number | undefined
    let startedFromKept = false
    let committed: ReturnType<typeof session.stampDocument> | undefined
    try {
      const result = session.transaction<
        ProfileServiceResult<ProfileAgentCommandBatchReceipt>
      >(candidateRequest.dryRun ? 'read' : 'write', (connection) => {
        if (!mayStartFromKept) session.forgetDocument()
        const kept = session.keptDocument()
        const current = session.currentDocument(connection)
        startedFromKept = current === kept
        const currentLogical = logicalDocumentInStoredOrder(current)
        if (enumerateProfileLogicalAssetIds(currentLogical.records).length > 0) {
          hydrateRevisionDocument(current, options.hydrateAsset)
        }
        session.checkHistory(connection, current)
        currentRevision = current.head.revision

        if (readIdempotentRevision(connection, candidateRequest.idempotencyKey)
          || readLifecycleRevisionByIdempotency(connection, candidateRequest.idempotencyKey)
          || readGuiProjectionRevisionByIdempotency(connection, candidateRequest.idempotencyKey)) {
          return profileServiceFailure('invalid', { currentRevision })
        }
        const replayRow = readAgentRevisionByIdempotency(
          connection,
          candidateRequest.idempotencyKey,
        )
        if (replayRow) {
          const replayValidation = validateProfileAgentCommandRequestForSurface(
            candidate,
            readAgentSurfaceVersion(replayRow),
          )
          if (!replayValidation.ok) return profileServiceFailure('invalid', { currentRevision })
          const replayRequest = replayValidation.value
          const persistedTransport = readString(replayRow, 'actor_transport')
          const storedEvidence = readStoredAgentRequestEvidence(replayRow)
          if (persistedTransport !== transport
            || !storedEvidence
            || canonicalProfileJson(storedEvidence.request) !== canonicalProfileJson(replayRequest)
            || readString(replayRow, 'trusted_actor_id') !== PROFILE_AGENT_INSTALLED_ACTOR_ID
            || readString(replayRow, 'request_digest')
              !== sha256Hex(readString(replayRow, 'request_json'))) {
            return profileServiceFailure('invalid', { currentRevision })
          }
          const receipt = parseAgentCommandReceipt(replayRow, current)
          return { ok: true, value: Object.freeze({ ...receipt, replayed: true }) }
        }
        const validation = validateProfileAgentCommandRequestForSurface(
          candidate,
          agentCommandSurfaceVersion,
        )
        if (!validation.ok) return validation
        const request = validation.value
        if (!hasStorableIdentities(request)) return profileServiceFailure('invalid', { currentRevision })
        if (request.expectedRevision !== current.head.revision) {
          return profileServiceFailure('conflict', { currentRevision })
        }

        const shouldMintOwnerContext = !request.dryRun || request.commands.some((command) => (
          command.name === 'idea.create'
          || command.name === 'idea.activate'
          || PROFILE_AGENT_MOD_COMMAND_NAMES.some((name) => name === command.name)
          || PROFILE_AGENT_RESEARCH_COMMAND_NAMES.some((name) => name === command.name)
        ))
        const clientTxnId = shouldMintOwnerContext
          ? createAgentClientTxnId()
          : 'agent-dry-run'
        if (typeof clientTxnId !== 'string' || clientTxnId.length === 0) {
          throw new ProfileRevisionCorruptionError('Agent client transaction identity is invalid')
        }
        const committedAt = shouldMintOwnerContext ? now() : undefined
        const commitId = shouldMintOwnerContext ? `agent:${clientTxnId}` : undefined
        const agentActor = {
          kind: 'agent' as const,
          client: trustedActor?.client ?? options.agentActor?.client ?? `eido-${transport}`,
          sessionId: trustedActor?.sessionId ?? options.agentActor?.sessionId ?? fallbackAgentSessionId,
        }
        const planned = planningAgentCommand(() => planProfileAgentCommandBatch(
          currentLogical,
          request,
          {
            profileId: current.head.profileId,
            actor: { id: PROFILE_AGENT_INSTALLED_ACTOR_ID, transport, ...agentActor },
            clientTxnId,
            deriveId: deriveProfileAgentRecordId,
            contentSha256: sha256Hex,
            ...(committedAt === undefined ? {} : { committedAt }),
            ...(commitId === undefined ? {} : { commitId }),
            ...(committedAt === undefined ? {} : { stampedAt: committedAt }),
          },
          agentCommandSurfaceVersion,
        ))
        if (!planned.ok) {
          if (planned.code === 'internal' || planned.code === 'corrupt-or-recovery-required') {
            throw new AgentCommandRefused({ cause: planned })
          }
          return planned
        }
        if (request.dryRun) {
          return {
            ok: true,
            value: planningAgentCommand(() => (
              createAgentDryRunReceipt(planned.value, agentCommandSurfaceVersion)
            )),
          }
        }

        const { revisionPlan, receipt, commandBindings, requestJson, changesJson } = planningAgentCommand(() => {
          const nativePlan = attachAgentClaimedTransitionEvidence(
            request,
            planned.value,
            {
              installedSurfaceVersion: agentCommandSurfaceVersion,
              profileId: current.head.profileId,
              actorId: PROFILE_AGENT_INSTALLED_ACTOR_ID,
              transport,
              actor: agentActor,
              clientTxnId,
              commitId: commitId!,
              committedAt: committedAt!,
            },
            logicalRecordDigest,
          )
          if (!nativePlan) {
            throw new ProfileRevisionCorruptionError('Agent native transition claims are invalid')
          }
          const revisionPlan = materializeAgentRevisionPlan(
            current,
            nativePlan,
            committedAt!,
            commitId!,
            clientTxnId,
            createIntentEventId,
            createProfileAgentEventId,
          )
          const receipt = createAgentAppliedReceipt(
            nativePlan,
            revisionPlan,
            commitId!,
            agentCommandSurfaceVersion,
          )
          const commandBindings = auditAgentCommandRevision(
            request,
            receipt,
            revisionPlan.recordChanges,
            {
              installedSurfaceVersion: agentCommandSurfaceVersion,
              profileId: current.head.profileId,
              clientTxnId,
              committedAt: committedAt!,
              transport,
              actor: agentActor,
              baseDocument: currentLogical,
            },
            {
              deriveId: deriveProfileAgentRecordId,
              contentSha256: sha256Hex,
              recordDigest: logicalRecordDigest,
            },
          )
          if (!commandBindings) {
            throw new Error('Agent result bindings do not close over the native plan')
          }
          const requestJson = agentRequestEvidenceJson(
            request,
            current.head.profileId,
            transport,
            clientTxnId,
            agentActor,
          )
          const changesJson = canonicalProfileJson(revisionPlan.recordChanges)
          if (Buffer.byteLength(changesJson, 'utf8')
            > PROFILE_AGENT_COMMAND_RESULT_LIMITS.maxDurableChangeBytes) {
            throw new AgentEvidenceTooLarge({
              message: 'Agent durable change evidence exceeds its bound',
            })
          }
          return { revisionPlan, receipt, commandBindings, requestJson, changesJson }
        })
        if (agentCommandSurfaceVersion === 5) {
          ensureAgentHistorySurfaceV5Schema(connection)
        } else if (agentCommandSurfaceVersion === 4) {
          ensureAgentHistorySurfaceV4Schema(connection)
        }
        insertAgentCommandRevision(connection, {
          request,
          transport,
          clientTxnId,
          committedAt: committedAt!,
          requestJson,
          requestDigest: sha256Hex(requestJson),
          changesJson,
          changesDigest: sha256Hex(changesJson),
          installedSurfaceVersion: agentCommandSurfaceVersion,
          receipt,
          commandBindings,
          revisionPlan,
        })
        writeAgentPlanRecordsExact(connection, current.head.profileId, revisionPlan)
        if (!moveProfileHead(connection, {
          profileId: revisionPlan.candidate.head.profileId,
          fromRevision: planned.value.baseRevision,
          revision: revisionPlan.candidate.head.revision,
          activeIdeaId: revisionPlan.candidate.head.activeIdeaId,
          updatedAt: committedAt!,
        })) throw new ProfileRevisionCorruptionError('Agent head compare-and-swap failed')
        options.testHooks?.beforeCommit?.()

        const persisted = readDocument(connection)
        validatedLogicalDocument(persisted)
        validateRevisionHistory(connection, persisted)
        if (canonicalProfileJson(agentLogicalDocumentEvidence(toLogicalDocument(persisted)))
          !== canonicalProfileJson(agentLogicalDocumentEvidence(revisionPlan.candidate))) {
          throw new ProfileRevisionCorruptionError('Agent mutation readback differs from its plan')
        }
        committed = session.stampDocument(connection, persisted)
        return { ok: true, value: receipt }
      })
      if (committed) session.adoptCommitted(committed)
      return { result, needsDisk: startedFromKept && !committed }
    } catch (error) {
      session.stopIfRollbackUncertain(error)
      return {
        result: agentCommitFailure(error, currentRevision),
        needsDisk: startedFromKept && !committed && !(error instanceof AggregateError),
      }
    }
  }

  return async (candidate, transport, trustedActor) => {
    const supersetValidation = validateProfileAgentCommandRequestForSurface(
      candidate,
      PROFILE_AGENT_COMMAND_BATCH_CAPABILITY_VERSION,
    )
    if (!supersetValidation.ok) return supersetValidation
    if (transport !== 'cli' && transport !== 'mcp') return profileServiceFailure('capability-denied')
    if (trustedActor !== undefined
      && !isCardAuthorship({ kind: 'agent', ...trustedActor })) {
      return profileServiceFailure('invalid')
    }
    const candidateRequest = supersetValidation.value
    const attemptFrom = (mayStartFromKept: boolean) => (
      attempt(candidate, candidateRequest, transport, trustedActor, mayStartFromKept)
    )
    const first = attemptFrom(!candidateRequest.dryRun)
    return first.needsDisk ? attemptFrom(false).result : first.result
  }
}

function planningAgentCommand<Planned>(plan: () => Planned): Planned {
  try {
    return plan()
  } catch (error) {
    if (error instanceof AgentEvidenceTooLarge) throw error
    throw new AgentCommandRefused({ cause: error })
  }
}

function hasStorableIdentities(request: ProfileAgentCommandRequest): boolean {
  const newTemplateIds = request.commands.flatMap((command) => (
    command.name === 'mod-template.create' ? [command.payload.templateId] : []
  ))
  return newTemplateIds.every((id) => id.trim().length > 0 && !isReservedForBoardRecord(id))
    && [request.idempotencyKey, ...newTemplateIds].every((id) => (
      !id.includes('\0') && Buffer.from(id, 'utf8').toString('utf8') === id
    ))
}

type AgentCommitAttempt = Readonly<{
  result: ProfileServiceResult<ProfileAgentCommandBatchReceipt>
  needsDisk: boolean
}>

function logicalDocumentInStoredOrder(document: ProfileRevisionDocument): ProfileLogicalDocument {
  const logical = validatedLogicalDocument(document)
  return logical.records.every((record, index) => (
    record.recordId === document.records[index]?.recordId
  )) ? logical : validateProfileLogicalDocument(toLogicalDocument(document))
}

function agentCommitFailure(
  error: unknown,
  currentRevision: number | undefined,
): ProfileServiceResult<never> {
  if (error instanceof AggregateError) {
    return commitFailure(error, currentRevision, 'corrupt-or-recovery-required')
  }
  if (error instanceof AgentCommandRefused) return commitFailure(error, currentRevision, 'invalid')
  return error instanceof AgentEvidenceTooLarge
    ? commitFailure(error, currentRevision, 'capability-denied')
    : commitFailure(error, currentRevision)
}

type AgentRevisionPlan = Readonly<{
  candidate: ProfileLogicalDocument
  recordChanges: readonly DurableRecordTransition[]
  upsertedRecords: readonly ProfileRevisionRecord[]
  insertedRecords: readonly ProfileRevisionRecord[]
  deletedRecordIds: readonly string[]
  intentEventIds: readonly string[]
  profileAgentEventIds: readonly string[]
}>

function agentLogicalDocumentEvidence(document: ProfileLogicalDocument): ProfileLogicalDocument {
  return {
    head: document.head,
    records: [...document.records].sort((left, right) => (
      left.recordId < right.recordId ? -1 : left.recordId > right.recordId ? 1 : 0
    )),
  }
}

function createAgentDryRunReceipt(
  plan: ProfileAgentCommandPlan,
  surfaceVersion: ProfileAgentCommandSurfaceVersion,
): ProfileAgentCommandBatchReceipt {
  const base = {
    kind: 'agent-command-batch',
    previousRevision: plan.baseRevision,
    revision: plan.baseRevision,
    proposedRevision: plan.proposedRevision,
    commitId: null,
    commandResults: plan.commandResults,
    intentEventIds: Object.freeze([]),
    dryRun: true,
    replayed: false,
  } as const
  const receipt: ProfileAgentCommandBatchReceipt = surfaceVersion === 1
    ? Object.freeze({
        ...base,
        version: 1 as const,
        effects: summarizeProfileAgentCommandEffects(
          plan.recordChanges,
          plan.intentEventDrafts.length,
          0,
          1,
        ),
      })
    : surfaceVersion === 2
      ? Object.freeze({
        ...base,
        version: 2 as const,
        effects: summarizeProfileAgentCommandEffects(
          plan.recordChanges,
          plan.intentEventDrafts.length,
          plan.profileAgentEventDrafts.length,
          2,
        ),
        profileAgentEventIds: Object.freeze([]),
      })
      : surfaceVersion === 3
        ? Object.freeze({
            ...base,
            version: 3 as const,
            effects: summarizeProfileAgentCommandEffects(
              plan.recordChanges,
              plan.intentEventDrafts.length,
              plan.profileAgentEventDrafts.length,
              3,
            ),
            profileAgentEventIds: Object.freeze([]),
          })
        : surfaceVersion === 4
          ? Object.freeze({
              ...base,
              version: 4 as const,
              effects: summarizeProfileAgentCommandEffects(
                plan.recordChanges,
                plan.intentEventDrafts.length,
                plan.profileAgentEventDrafts.length,
                4,
              ),
              profileAgentEventIds: Object.freeze([]),
            })
          : Object.freeze({
              ...base,
              version: 5 as const,
              effects: summarizeProfileAgentCommandEffects(
                plan.recordChanges,
                plan.intentEventDrafts.length,
                plan.profileAgentEventDrafts.length,
                5,
              ),
              profileAgentEventIds: Object.freeze([]),
            })
  if (!isProfileAgentCommandBatchReceiptForSurface(receipt, surfaceVersion)) {
    throw new ProfileRevisionCorruptionError('Agent dry-run receipt exceeds its public boundary')
  }
  return receipt
}

function materializeAgentRevisionPlan(
  current: ProfileRevisionDocument,
  plan: ProfileAgentCommandPlan,
  committedAt: string,
  commitId: string,
  clientTxnId: string,
  createIntentEventId: () => string,
  createProfileAgentEventId: () => string,
): AgentRevisionPlan {
  const currentLogical = validatedLogicalDocument(current)
  const currentById = new Map(currentLogical.records.map((record) => [record.recordId, record] as const))
  const revisionRecordById = new Map(current.records.map((record) => [record.recordId, record] as const))
  const changes = new Map<string, DurableRecordTransition>()
  for (const change of plan.recordChanges) {
    const before = change.operation === 'insert' ? null : change.before
    const after = change.operation === 'delete' ? null : change.after
    if ((after ?? before)?.kind === 'profile-agent-event') {
      throw new ProfileRevisionCorruptionError('Agent plan cannot mutate a Profile Agent event')
    }
    const recordId = (after ?? before)!.recordId
    changes.set(recordId, Object.freeze({
      recordId,
      changeKind: change.operation === 'replace' ? 'update' : change.operation,
      before,
      after,
    }))
  }

  const boardId = plan.ideaId === undefined ? undefined : `board:${plan.ideaId}`
  let retainedIntentRecords: readonly ProfileLogicalRecordSpec[] = []
  if (boardId !== undefined) {
    const boardBefore = currentById.get(boardId)
    if (!boardBefore || boardBefore.kind !== 'board' || !isObjectRecord(boardBefore.payload)) {
      throw new ProfileRevisionCorruptionError('Agent Board timestamp record is missing')
    }
    const plannedBoardChange = changes.get(boardId)
    const boardBase = plannedBoardChange?.after ?? boardBefore
    if (boardBase.kind !== 'board' || !isObjectRecord(boardBase.payload)) {
      throw new ProfileRevisionCorruptionError('Agent planned Board timestamp record is invalid')
    }
    const boardAfter: ProfileLogicalRecordSpec = Object.freeze({
      ...boardBase,
      payload: Object.freeze({ ...boardBase.payload, updatedAt: committedAt }),
    })
    changes.set(boardId, Object.freeze({
      recordId: boardId,
      changeKind: 'update',
      before: boardBefore,
      after: boardAfter,
    }))
    retainedIntentRecords = currentLogical.records.filter((record) => (
      record.kind === 'intent-event' && record.ownerId === boardId
    ))
  } else if (plan.intentEventDrafts.length !== 0) {
    throw new ProfileRevisionCorruptionError('Profile-scoped Agent plan cannot own Board Intent events')
  }
  const baseSequence = retainedIntentRecords.reduce((maximum, record) => (
    isObjectRecord(record.payload)
      && Number.isSafeInteger(record.payload.seq)
      && Number(record.payload.seq) > maximum
      ? Number(record.payload.seq)
      : maximum
  ), 0)
  const usedIds = new Set([
    ...currentLogical.records.map((record) => record.recordId),
    ...changes.keys(),
  ])
  const intentEventIds: string[] = []
  plan.intentEventDrafts.forEach((draft, index) => {
    if (boardId === undefined || draft.ideaId !== plan.ideaId || !isObjectRecord(draft.event)) {
      throw new ProfileRevisionCorruptionError('Agent Intent draft scope is invalid')
    }
    const eventId = createIntentEventId()
    if (typeof eventId !== 'string' || eventId.length === 0 || usedIds.has(eventId)) {
      throw new ProfileRevisionCorruptionError('Agent Intent event identity is invalid')
    }
    usedIds.add(eventId)
    intentEventIds.push(eventId)
    const event: IntentLogEvent = {
      ...draft.event,
      id: eventId,
      at: committedAt,
      ideaId: plan.ideaId,
      commitId,
      actorId: PROFILE_AGENT_INSTALLED_ACTOR_ID,
      clientTxnId,
      seq: baseSequence + index + 1,
    } as IntentLogEvent
    const after: ProfileLogicalRecordSpec = Object.freeze({
      recordId: eventId,
      kind: 'intent-event',
      ownerId: boardId,
      parentId: boardId,
      ordinal: retainedIntentRecords.length + index,
      recordVersion: PROFILE_CONTRACT_VERSIONS.record,
      payload: Object.freeze(event) as ProfileLogicalRecordSpec['payload'],
    })
    changes.set(eventId, Object.freeze({
      recordId: eventId,
      changeKind: 'insert',
      before: null,
      after,
    }))
  })

  const retainedProfileAgentEventRecords = currentLogical.records.filter((record) => (
    record.kind === 'profile-agent-event' && record.ownerId === plan.profileId
  ))
  const baseProfileSequence = retainedProfileAgentEventRecords.reduce((maximum, record) => (
    isObjectRecord(record.payload)
      && Number.isSafeInteger(record.payload.seq)
      && Number(record.payload.seq) > maximum
      ? Number(record.payload.seq)
      : maximum
  ), 0)
  const profileAgentEventIds: string[] = []
  plan.profileAgentEventDrafts.forEach((draft, index) => {
    const eventId = createProfileAgentEventId()
    if (typeof eventId !== 'string' || eventId.length === 0 || usedIds.has(eventId)) {
      throw new ProfileRevisionCorruptionError('Profile Agent event identity is invalid')
    }
    usedIds.add(eventId)
    profileAgentEventIds.push(eventId)
    const payload: ProfileAgentEventPayload = Object.freeze({
      ...draft,
      id: eventId,
      seq: baseProfileSequence + index + 1,
      at: committedAt,
      profileId: plan.profileId,
      commitId,
      actorId: PROFILE_AGENT_INSTALLED_ACTOR_ID,
      clientTxnId,
    }) as ProfileAgentEventPayload
    const decoded = decodeProfileAgentEventRecord({
      recordId: eventId,
      kind: 'profile-agent-event',
      ownerId: plan.profileId,
      parentId: plan.profileId,
      recordVersion: PROFILE_AGENT_EVENT_RECORD_VERSION,
      payload,
    })
    if (!decoded.ok) {
      throw new ProfileRevisionCorruptionError('Profile Agent event draft is invalid')
    }
    const after: ProfileLogicalRecordSpec = Object.freeze({
      ...decoded.value,
      ordinal: retainedProfileAgentEventRecords.length + index,
      recordVersion: PROFILE_CONTRACT_VERSIONS.record,
    })
    changes.set(eventId, Object.freeze({
      recordId: eventId,
      changeKind: 'insert',
      before: null,
      after,
    }))
  })

  const recordChanges = [...changes.values()].sort((left, right) => (
    left.recordId < right.recordId ? -1 : left.recordId > right.recordId ? 1 : 0
  ))
  const nextById = new Map(currentLogical.records.map((record) => [record.recordId, record] as const))
  for (const change of recordChanges) {
    const currentRecord = nextById.get(change.recordId)
    if (canonicalProfileJson(currentRecord ?? null) !== canonicalProfileJson(change.before)) {
      throw new ProfileRevisionCorruptionError('Agent record plan lost its exact-before state')
    }
    if (change.after === null) nextById.delete(change.recordId)
    else nextById.set(change.recordId, change.after)
  }
  const headTransition = plan.headTransition
  if (headTransition !== undefined) {
    const activationResult = plan.commandResults.find((result) => (
      result.commandId === headTransition.commandId && result.name === 'idea.activate'
    ))
    if (activationResult?.name !== 'idea.activate') {
      throw new ProfileRevisionCorruptionError('Agent head transition result is invalid')
    }
    if (currentLogical.head.activeIdeaId !== headTransition.previousActiveIdeaId
      || activationResult.previousActiveIdeaId !== headTransition.previousActiveIdeaId
      || activationResult.activeIdeaId !== headTransition.activeIdeaId
      || !nextById.has(headTransition.activeIdeaId)
      || !nextById.has(`board:${headTransition.activeIdeaId}`)) {
      throw new ProfileRevisionCorruptionError('Agent head transition is invalid')
    }
  }
  const candidate = validateProfileLogicalDocument({
    head: {
      ...currentLogical.head,
      revision: plan.proposedRevision,
      ...(headTransition === undefined ? {} : { activeIdeaId: headTransition.activeIdeaId }),
    },
    records: [...nextById.values()],
  })
  const upsertedRecords: ProfileRevisionRecord[] = []
  const insertedRecords: ProfileRevisionRecord[] = []
  const deletedRecordIds: string[] = []
  for (const change of recordChanges) {
    if (change.changeKind === 'delete') {
      deletedRecordIds.push(change.recordId)
      continue
    }
    const after = change.after!
    if (change.changeKind === 'insert') {
      insertedRecords.push(Object.freeze({
        ...after,
        createdRevision: plan.proposedRevision,
        updatedRevision: plan.proposedRevision,
      }))
      continue
    }
    const persisted = revisionRecordById.get(change.recordId)
    if (!persisted) throw new ProfileRevisionCorruptionError('Agent update target is missing')
    upsertedRecords.push(Object.freeze({
      ...after,
      createdRevision: persisted.createdRevision,
      updatedRevision: plan.proposedRevision,
    }))
  }
  return Object.freeze({
    candidate,
    recordChanges: Object.freeze(recordChanges),
    upsertedRecords: Object.freeze(upsertedRecords),
    insertedRecords: Object.freeze(insertedRecords),
    deletedRecordIds: Object.freeze(deletedRecordIds),
    intentEventIds: Object.freeze(intentEventIds),
    profileAgentEventIds: Object.freeze(profileAgentEventIds),
  })
}

function createAgentAppliedReceipt(
  plan: ProfileAgentCommandPlan,
  revisionPlan: AgentRevisionPlan,
  commitId: string,
  surfaceVersion: ProfileAgentCommandSurfaceVersion,
): ProfileAgentCommandBatchReceipt {
  const base = {
    kind: 'agent-command-batch',
    previousRevision: plan.baseRevision,
    revision: plan.proposedRevision,
    proposedRevision: plan.proposedRevision,
    commitId,
    commandResults: plan.commandResults,
    intentEventIds: revisionPlan.intentEventIds,
    dryRun: false,
    replayed: false,
  } as const
  const receipt: ProfileAgentCommandBatchReceipt = surfaceVersion === 1
    ? Object.freeze({
        ...base,
        version: 1 as const,
        effects: summarizeProfileAgentCommandEffects(
          plan.recordChanges,
          plan.intentEventDrafts.length,
          0,
          1,
        ),
      })
    : surfaceVersion === 2
      ? Object.freeze({
        ...base,
        version: 2 as const,
        effects: summarizeProfileAgentCommandEffects(
          plan.recordChanges,
          plan.intentEventDrafts.length,
          plan.profileAgentEventDrafts.length,
          2,
        ),
        profileAgentEventIds: revisionPlan.profileAgentEventIds,
      })
      : surfaceVersion === 3
        ? Object.freeze({
            ...base,
            version: 3 as const,
            effects: summarizeProfileAgentCommandEffects(
              plan.recordChanges,
              plan.intentEventDrafts.length,
              plan.profileAgentEventDrafts.length,
              3,
            ),
            profileAgentEventIds: revisionPlan.profileAgentEventIds,
          })
        : surfaceVersion === 4
          ? Object.freeze({
              ...base,
              version: 4 as const,
              effects: summarizeProfileAgentCommandEffects(
                plan.recordChanges,
                plan.intentEventDrafts.length,
                plan.profileAgentEventDrafts.length,
                4,
              ),
              profileAgentEventIds: revisionPlan.profileAgentEventIds,
            })
          : Object.freeze({
              ...base,
              version: 5 as const,
              effects: summarizeProfileAgentCommandEffects(
                plan.recordChanges,
                plan.intentEventDrafts.length,
                plan.profileAgentEventDrafts.length,
                5,
              ),
              profileAgentEventIds: revisionPlan.profileAgentEventIds,
            })
  if (!isProfileAgentCommandBatchReceiptForSurface(receipt, surfaceVersion)) {
    throw new ProfileRevisionCorruptionError('Agent mutation receipt exceeds its public boundary')
  }
  return receipt
}

function insertAgentCommandRevision(
  runtime: SqliteRuntime,
  input: Readonly<{
    request: ProfileAgentCommandRequest
    transport: ProfileAgentInstalledTransport
    clientTxnId: string
    committedAt: string
    requestJson: string
    requestDigest: string
    changesJson: string
    changesDigest: string
    installedSurfaceVersion: ProfileAgentCommandSurfaceVersion
    receipt: ProfileAgentCommandBatchReceipt
    commandBindings: readonly ProfileAgentCommandBinding[]
    revisionPlan: AgentRevisionPlan
  }>,
): void {
  const receiptJson = canonicalProfileJson(input.receipt)
  const intentEventIdsJson = canonicalProfileJson(input.receipt.intentEventIds)
  const profileAgentEventIdsJson = canonicalProfileJson(
    input.receipt.version === 1 ? [] : input.receipt.profileAgentEventIds,
  )
  const commandBindingsJson = canonicalProfileJson(input.commandBindings)
  if (Buffer.byteLength(input.requestJson, 'utf8') > PROFILE_AGENT_STORED_REQUEST_MAX_BYTES
    || Buffer.byteLength(receiptJson, 'utf8') > PROFILE_AGENT_COMMAND_RESULT_LIMITS.maxReceiptBytes
    || Buffer.byteLength(intentEventIdsJson, 'utf8') > PROFILE_AGENT_COMMAND_RESULT_LIMITS.maxReceiptBytes
    || Buffer.byteLength(profileAgentEventIdsJson, 'utf8') > PROFILE_AGENT_COMMAND_RESULT_LIMITS.maxReceiptBytes
    || Buffer.byteLength(commandBindingsJson, 'utf8') > PROFILE_AGENT_COMMAND_RESULT_LIMITS.maxReceiptBytes) {
    throw new AgentEvidenceTooLarge({ message: 'Agent event evidence exceeds its bound' })
  }
  runtime.prepare(`
INSERT INTO profile_revisions (
  profile_id, revision, previous_revision, commit_id, committed_at,
  actor_id, actor_kind, actor_transport, client_txn_id, idempotency_key,
  batch_digest, batch_json, receipt_json
) SELECT profile_id, ?, ?, ?, ?, ?, 'agent', ?, ?, NULL, NULL, NULL, NULL
FROM profile_meta
`).run(
    input.receipt.revision,
    input.receipt.previousRevision,
    input.receipt.commitId,
    input.committedAt,
    PROFILE_AGENT_INSTALLED_ACTOR_ID,
    input.transport,
    input.clientTxnId,
  )
  runtime.prepare(`
INSERT INTO profile_agent_command_events (
  profile_id, revision, version, installed_surface_version, idempotency_key, client_txn_id,
  trusted_actor_id, actor_transport, request_digest, request_json,
  receipt_digest, receipt_json, changes_digest, intent_event_ids_json,
  profile_agent_event_ids_json, command_bindings_json, committed_at
) SELECT profile_id, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM profile_meta
`).run(
    input.receipt.revision,
    input.installedSurfaceVersion,
    input.request.idempotencyKey,
    input.clientTxnId,
    PROFILE_AGENT_INSTALLED_ACTOR_ID,
    input.transport,
    input.requestDigest,
    input.requestJson,
    sha256Hex(receiptJson),
    receiptJson,
    input.changesDigest,
    intentEventIdsJson,
    profileAgentEventIdsJson,
    commandBindingsJson,
    input.committedAt,
  )
  const insertChange = runtime.prepare(`
INSERT INTO profile_agent_command_record_changes (
  profile_id, revision, record_id, change_kind, before_json, after_json
) SELECT profile_id, ?, ?, ?, ?, ? FROM profile_meta
`)
  for (const change of input.revisionPlan.recordChanges) {
    insertChange.run(
      input.receipt.revision,
      change.recordId,
      change.changeKind,
      change.before === null ? null : canonicalProfileJson(change.before),
      change.after === null ? null : canonicalProfileJson(change.after),
    )
  }
}

function writeAgentPlanRecordsExact(
  runtime: SqliteRuntime,
  profileId: string,
  plan: AgentRevisionPlan,
): void {
  const nextById = new Map([
    ...plan.upsertedRecords,
    ...plan.insertedRecords,
  ].map((record) => [record.recordId, record] as const))
  const remove = runtime.prepare(`
DELETE FROM profile_records
WHERE profile_id = ? AND record_id = ? AND kind = ? AND owner_id = ?
  AND parent_id IS ? AND ordinal = ? AND record_version = ?
  AND created_revision = ? AND updated_revision = ? AND payload_json = ?
`)
  const update = runtime.prepare(`
UPDATE profile_records
SET owner_id = ?, parent_id = ?, ordinal = ?, record_version = ?,
    updated_revision = ?, payload_json = ?
WHERE profile_id = ? AND record_id = ? AND kind = ? AND owner_id = ?
  AND parent_id IS ? AND ordinal = ? AND record_version = ?
  AND created_revision = ? AND updated_revision = ? AND payload_json = ?
`)
  for (const change of plan.recordChanges) {
    if (change.changeKind === 'insert') continue
    const row = runtime.prepare(`
SELECT record_id, kind, owner_id, parent_id, ordinal, record_version,
       created_revision, updated_revision, payload_json
FROM profile_records
WHERE profile_id = ? AND record_id = ?
`).get(profileId, change.recordId)
    if (!row) throw new ProfileRevisionCorruptionError('Agent exact-before record is missing')
    const persisted = readRecordRow(row)
    const logicalPersisted: ProfileLogicalRecordSpec = {
      recordId: persisted.recordId,
      kind: persisted.kind,
      ownerId: persisted.ownerId,
      parentId: persisted.parentId,
      ordinal: persisted.ordinal,
      recordVersion: persisted.recordVersion,
      payload: persisted.payload as ProfileLogicalRecordSpec['payload'],
    }
    if (canonicalProfileJson(logicalPersisted) !== canonicalProfileJson(change.before)) {
      throw new ProfileRevisionCorruptionError('Agent exact-before record changed during planning')
    }
    const beforeArgs = [
      profileId,
      persisted.recordId,
      persisted.kind,
      persisted.ownerId,
      persisted.parentId,
      persisted.ordinal,
      persisted.recordVersion,
      persisted.createdRevision,
      persisted.updatedRevision,
      canonicalProfileJson(persisted.payload),
    ] as const
    if (change.changeKind === 'delete') {
      if (Number(remove.run(...beforeArgs).changes) !== 1) {
        throw new ProfileRevisionCorruptionError('Agent delete compare-and-swap failed')
      }
      continue
    }
    const next = nextById.get(change.recordId)
    if (!next) throw new ProfileRevisionCorruptionError('Agent update record is missing')
    const result = update.run(
      next.ownerId,
      next.parentId,
      next.ordinal,
      next.recordVersion,
      next.updatedRevision,
      canonicalProfileJson(next.payload),
      ...beforeArgs,
    )
    if (Number(result.changes) !== 1) {
      throw new ProfileRevisionCorruptionError('Agent update compare-and-swap failed')
    }
  }
  for (const record of plan.insertedRecords) insertRecord(runtime, profileId, record)
}
