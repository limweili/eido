import type { AgentRunAttribution } from '../src/graph/types'
import type { ProfileAgentChangeTrailRecord } from '../src/persistence/profileAgentChangeTrail'
import type {
  ProfileAgentInstalledTransport,
} from '../src/persistence/profileAgentCommandInstallation'
import type { ProfileLogicalRecordSpec } from '../src/persistence/profileLogicalProjection'
import {
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
} from '../src/persistence/profileRevisionKernel'
import { deriveAgentRecordCommandOwners } from './sqliteProfileAgentCommandAudit'
import {
  parseAgentCommandReceipt,
  parseAgentRecordChanges,
  readStoredAgentRequestEvidence,
} from './sqliteProfileAgentEvidence'
import { logicalRecordDigest } from './sqliteProfileRecords'
import {
  hasExactKeys,
  isObjectRecord,
  nonEmptyString,
  readInteger,
  readString,
} from './sqliteProfileRowValues'
import type { SqliteRow, SqliteRuntime } from './sqliteRuntime'

export function readAgentChangeTrailSource(
  runtime: SqliteRuntime,
  document: ProfileRevisionDocument,
): Readonly<{
  profileId: string
  revision: number
  records: readonly ProfileAgentChangeTrailRecord[]
}> {
  const eventRows = runtime.prepare(`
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
       agent.version, agent.installed_surface_version, agent.idempotency_key,
       agent.client_txn_id, agent.trusted_actor_id, agent.actor_transport,
       agent.request_digest, agent.request_json, agent.receipt_digest,
       agent.receipt_json, agent.changes_digest, agent.intent_event_ids_json,
       agent.profile_agent_event_ids_json, agent.command_bindings_json,
       agent.committed_at
FROM profile_agent_command_events AS agent
JOIN profile_revisions AS revisions
  ON revisions.profile_id = agent.profile_id AND revisions.revision = agent.revision
WHERE agent.profile_id = ?
ORDER BY agent.revision DESC
`).all(document.head.profileId)
  const changeRows = runtime.prepare(`
SELECT revision, record_id, change_kind, before_json, after_json
FROM profile_agent_command_record_changes
WHERE profile_id = ?
ORDER BY revision DESC, record_id ASC
`).all(document.head.profileId)
  const rowsByRevision = new Map<number, SqliteRow[]>()
  for (const row of changeRows) {
    const revision = readInteger(row, 'revision')
    const rows = rowsByRevision.get(revision) ?? []
    rows.push(row)
    rowsByRevision.set(revision, rows)
  }

  const committedAtByRevision = new Map<number, string>()
  const revisionRows = runtime.prepare(`
SELECT revision, committed_at
FROM profile_revisions
WHERE profile_id = ?
ORDER BY revision DESC
`).all(document.head.profileId)
  for (const row of revisionRows) {
    committedAtByRevision.set(readInteger(row, 'revision'), readString(row, 'committed_at'))
  }

  const records: ProfileAgentChangeTrailRecord[] = []
  for (const row of eventRows) {
    const revision = readInteger(row, 'revision')
    const evidence = readStoredAgentRequestEvidence(row)
    const receipt = parseAgentCommandReceipt(row, document)
    const changes = parseAgentRecordChanges(rowsByRevision.get(revision) ?? [])
    const transport = readString(row, 'actor_transport') as ProfileAgentInstalledTransport
    const committedAt = readString(row, 'committed_at')
    const clientTxnId = readString(row, 'client_txn_id')
    if (!evidence) {
      throw new ProfileRevisionCorruptionError('Profile Agent change-trail request evidence is invalid')
    }
    const owners = deriveAgentRecordCommandOwners(
      evidence.request,
      receipt,
      changes,
      {
        installedSurfaceVersion: evidence.installedSurfaceVersion,
        profileId: document.head.profileId,
        clientTxnId,
        committedAt,
        transport,
        ...(evidence.actor === undefined ? {} : { actor: evidence.actor }),
      },
      logicalRecordDigest,
    )
    if (!owners) {
      throw new ProfileRevisionCorruptionError('Profile Agent change-trail ownership is invalid')
    }
    const changeById = new Map(changes.map(change => [change.recordId, change] as const))
    for (const owner of owners) {
      const change = changeById.get(owner.recordId)
      const command = evidence.request.commands[owner.commandIndex]
      const record = change?.after ?? change?.before
      if (!change || !command || !record) {
        throw new ProfileRevisionCorruptionError('Profile Agent change-trail record is invalid')
      }
      const commandPayload: unknown = command.payload
      const ideaId = isObjectRecord(commandPayload) && typeof commandPayload.ideaId === 'string'
        ? commandPayload.ideaId
        : null
      const position = agentChangeTrailCardPosition(record)
      records.push(Object.freeze({
        revision,
        committedAt,
        actor: Object.freeze({
          kind: 'agent' as const,
          client: evidence.actor?.client ?? null,
          sessionId: evidence.actor?.sessionId ?? null,
        }),
        command: Object.freeze({ id: command.id, name: command.name }),
        ideaId,
        recordId: change.recordId,
        recordKind: record.kind,
        changeKind: change.changeKind,
        ...(position === undefined ? {} : { position }),
      }))
    }
  }
  appendAttributedRunChanges(records, document, committedAtByRevision)
  return Object.freeze({
    profileId: document.head.profileId,
    revision: document.head.revision,
    records: Object.freeze(records),
  })
}

function appendAttributedRunChanges(
  records: ProfileAgentChangeTrailRecord[],
  document: ProfileRevisionDocument,
  committedAtByRevision: ReadonlyMap<number, string>,
): void {
  const ideaIdByBoardId = new Map(
    document.records
      .filter((record) => record.kind === 'board')
      .map((record) => [record.recordId, record.ownerId] as const),
  )
  const identities = new Set(records.map((record) => `${record.revision}\u0000${record.recordId}`))

  for (const record of document.records) {
    if (record.kind !== 'intent-event') continue
    const evidence = readAttributedRunStart(record.payload)
    if (evidence === undefined) continue
    const ownerIdeaId = ideaIdByBoardId.get(record.ownerId)
    const ideaId = evidence.ideaId ?? ownerIdeaId
    const committedAt = committedAtByRevision.get(record.createdRevision)
    if (!ideaId || !ownerIdeaId || ideaId !== ownerIdeaId || !committedAt) {
      throw new ProfileRevisionCorruptionError('Attributed Run change-trail evidence is incomplete')
    }
    const identity = `${record.createdRevision}\u0000${evidence.runId}`
    if (identities.has(identity)) continue
    identities.add(identity)
    records.push(Object.freeze({
      revision: record.createdRevision,
      committedAt,
      actor: Object.freeze({ ...evidence.triggeredBy }),
      command: Object.freeze({ id: record.recordId, name: 'run.submit' as const }),
      ideaId,
      recordId: evidence.runId,
      recordKind: 'run' as const,
      changeKind: 'insert' as const,
    }))
  }
}

function readAttributedRunStart(payload: unknown): Readonly<{
  runId: string
  ideaId?: string
  triggeredBy: AgentRunAttribution
}> | undefined {
  if (!isObjectRecord(payload)) {
    throw new ProfileRevisionCorruptionError('Profile Intent change-trail payload is invalid')
  }
  if (payload.type !== 'run.started') return undefined
  if (!nonEmptyString(payload.runId)
    || (payload.ideaId !== undefined && !nonEmptyString(payload.ideaId))
    || !isObjectRecord(payload.data)
    || !isObjectRecord(payload.data.run)
    || payload.data.run.id !== payload.runId) {
    throw new ProfileRevisionCorruptionError('Profile Run start change-trail evidence is invalid')
  }
  const triggeredBy = payload.data.run.triggeredBy
  if (triggeredBy === undefined) return undefined
  if (!hasExactKeys(triggeredBy, ['client', 'kind', 'sessionId'])
    || triggeredBy.kind !== 'agent'
    || !nonEmptyString(triggeredBy.client)
    || !nonEmptyString(triggeredBy.sessionId)) {
    throw new ProfileRevisionCorruptionError('Profile Run change-trail attribution is invalid')
  }
  return Object.freeze({
    runId: payload.runId,
    ...(payload.ideaId === undefined ? {} : { ideaId: payload.ideaId }),
    triggeredBy: Object.freeze({
      kind: 'agent',
      client: triggeredBy.client,
      sessionId: triggeredBy.sessionId,
    }),
  })
}

function agentChangeTrailCardPosition(
  record: ProfileLogicalRecordSpec,
): Readonly<{ x: number; y: number }> | undefined {
  if (record.kind !== 'card'
    || !isObjectRecord(record.payload)
    || !isObjectRecord(record.payload.position)
    || typeof record.payload.position.x !== 'number'
    || !Number.isFinite(record.payload.position.x)
    || typeof record.payload.position.y !== 'number'
    || !Number.isFinite(record.payload.position.y)) return undefined
  return Object.freeze({ x: record.payload.position.x, y: record.payload.position.y })
}
