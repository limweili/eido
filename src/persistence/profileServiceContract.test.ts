import { describe, expect, it } from 'vitest'
import {
  SYNTHETIC_CARD_CREATED_EVENT,
  SYNTHETIC_GROUP_CARD,
} from './fixtures/profileFixtureCorpus'
import {
  PROFILE_CONTRACT_VERSIONS,
  PROFILE_GATEWAY_VERSIONS,
  PROFILE_INSPECTION_QUERY_NAMES,
  PROFILE_LOGICAL_RECORDS,
  PROFILE_SERVICE_ERROR_CODES,
  PROFILE_SERVICE_FAILURE_CONTRACTS,
  PROFILE_QUERY_LIMITS,
  PUBLIC_GATEWAY_COMMAND_NAMES,
  PUBLIC_GATEWAY_COMMAND_REGISTRY,
  PUBLIC_GATEWAY_QUERY_NAMES,
  PUBLIC_GATEWAY_QUERY_REGISTRY,
  createProfileCapabilities,
  validateProfileQuery,
  admitGatewayOperation,
  validateProfileCommandBatch,
} from './profileServiceContract'

describe('Local Profile Service executable contract', () => {
  it('lists every logical record kind', () => {
    expect(PROFILE_LOGICAL_RECORDS.map((record) => record.kind)).toEqual([
      'profile',
      'idea',
      'board',
      'card',
      'block',
      'connection',
      'output',
      'output-version',
      'run',
      'transcript-message',
      'follow-up-message',
      'intent-event',
      'profile-agent-event',
      'logical-asset',
      'board-settings',
      'highlight',
      'highlight-tag',
      'compaction-summary',
      'mod-template',
      'mod-instance',
      'compatibility-state',
      'migration-ledger-entry',
      'recovery-point',
      'profile-setting',
    ])
  })

  it('pins groups and causal intent metadata to Board-owned logical records', () => {
    const recordByKind = new Map(PROFILE_LOGICAL_RECORDS.map((record) => [record.kind, record] as const))

    expect(recordByKind.get('card')).toMatchObject({ owner: 'board', retention: 'authoritative' })
    expect(SYNTHETIC_GROUP_CARD).toMatchObject({ id: 'card-group', kind: 'group' })

    expect(recordByKind.get('intent-event')).toMatchObject({ owner: 'board', retention: 'append-only' })
    expect(SYNTHETIC_CARD_CREATED_EVENT).toMatchObject({
      id: 'event-note-created',
      type: 'card.created',
      cardId: 'card-note',
      commitId: 'commit-synthetic-1',
      actorId: 'actor-synthetic',
      clientTxnId: 'txn-synthetic-1',
      seq: 1,
    })
  })

  it('declares the capabilities of the installed adapter', () => {
    expect(createProfileCapabilities('sqlite')).toEqual({
      adapter: 'sqlite',
      versions: PROFILE_GATEWAY_VERSIONS,
      queries: PROFILE_INSPECTION_QUERY_NAMES,
      commands: [],
      queryLimits: PROFILE_QUERY_LIMITS,
    })
  })

  it('does not advertise the retired pre-Alpha eido-v3 migration service', () => {
    expect(PROFILE_LOGICAL_RECORDS).toContainEqual(expect.objectContaining({
      kind: 'migration-ledger-entry',
      owner: 'profile',
      retention: 'append-only',
    }))
  })

  it('bounds every graph inspection before an adapter reads Profile records', () => {
    expect(PROFILE_QUERY_LIMITS).toEqual({
      defaultItems: 50,
      maxItems: 200,
      defaultBytes: 65_536,
      maxBytes: 262_144,
      maxFilterValues: 16,
      maxFilterValueBytes: 512,
      maxProjectionFields: 16,
      maxProjectionFieldBytes: 128,
      maxCursorBytes: 262_144,
    })
    expect(validateProfileQuery({ recordKinds: ['card'], projection: ['id', 'kind'] })).toEqual({
      ok: true,
      value: {
        recordKinds: ['card'],
        projection: ['id', 'kind'],
        limit: 50,
        byteLimit: 65_536,
      },
    })
    expect(validateProfileQuery({ creator: 'agent' })).toEqual({
      ok: true,
      value: {
        creator: 'agent',
        limit: 50,
        byteLimit: 65_536,
      },
    })
    expect(validateProfileQuery({ recordKinds: ['card'], limit: 201 })).toMatchObject({
      ok: false,
      code: 'invalid',
      retryable: false,
    })
    expect(validateProfileQuery({
      recordKinds: ['card'],
      projection: Array.from({ length: 17 }, (_, index) => `field-${index}`),
    })).toMatchObject({ ok: false, code: 'invalid' })
  })

  it('rejects malformed Agent Gateway query envelopes without throwing', () => {
    const invalid = {
      ok: false,
      code: 'invalid',
      retryable: false,
      message: 'The request does not satisfy the Local Profile Service contract.',
    }
    const malformedQueries: unknown[] = [
      {},
      { recordKinds: 'card' },
      { recordKinds: ['card'], cursor: 42 },
      { recordKinds: ['card'], projection: ['id', 42] },
      { recordKinds: ['card'], limit: null },
      { recordKinds: ['card'], byteLimit: 1 },
      { recordKinds: ['card', 'card'] },
      { recordKinds: ['recovery-point'] },
      { creator: 'all' },
      { creator: 'system' },
      { recordKinds: ['card'], rawSql: 'SELECT 1' },
    ]

    for (const candidate of malformedQueries) {
      expect(validateProfileQuery(candidate as never)).toEqual(invalid)
    }
  })

  it('keeps the public Agent Gateway bounded and fail-closed', () => {
    expect(Object.keys(PUBLIC_GATEWAY_COMMAND_REGISTRY)).toEqual([...PUBLIC_GATEWAY_COMMAND_NAMES])
    expect(Object.keys(PUBLIC_GATEWAY_QUERY_REGISTRY)).toEqual([...PUBLIC_GATEWAY_QUERY_NAMES])
    expect(PUBLIC_GATEWAY_COMMAND_REGISTRY['idea.create']).toEqual({
      name: 'idea.create',
      version: 1,
      scope: 'profile',
      dryRun: true,
      expectedRevision: 'required',
      idempotency: 'required',
      atomicBatch: true,
      domainContract: 'idea.lifecycle',
      domainContractVersion: 1,
      affectedRecords: ['idea', 'board'],
      semanticAttribution: 'profile-revision',
    })
    expect(Object.values(PUBLIC_GATEWAY_COMMAND_REGISTRY).every((contract) =>
      contract.expectedRevision === 'required'
      && contract.idempotency === 'required'
      && contract.atomicBatch
      && contract.domainContractVersion === 1,
    )).toBe(true)
    expect(Object.values(PUBLIC_GATEWAY_QUERY_REGISTRY).every((contract) =>
      !contract.mutating && contract.bounded && contract.consistentSnapshot,
    )).toBe(true)
    for (const operation of [
      'raw-storage',
      'generic-patch',
      'raw-sql',
      'filesystem.read',
      'filesystem.write',
      'electron.raw-ipc',
      'credentials.read',
      'network.listen',
      'unknown.store.action',
    ]) {
      expect(admitGatewayOperation(operation)).toMatchObject({
        ok: false,
        code: 'capability-denied',
        retryable: false,
      })
    }
  })

  it('validates a complete command batch before any adapter can mutate the Profile', () => {
    const validBatch = {
      version: PROFILE_CONTRACT_VERSIONS.command,
      schemaVersion: PROFILE_CONTRACT_VERSIONS.schema,
      expectedRevision: 7,
      actor: { id: 'agent-contract', kind: 'agent', transport: 'test' },
      clientTxnId: 'txn-contract',
      idempotencyKey: 'idempotency-contract',
      dryRun: true,
      commands: [{
        version: PROFILE_CONTRACT_VERSIONS.command,
        id: 'command-contract',
        name: 'card.create',
        payload: { ideaId: 'idea-main' },
      }],
    }

    expect(validateProfileCommandBatch(validBatch)).toEqual({ ok: true, value: validBatch })
    expect(validateProfileCommandBatch({ ...validBatch, version: 99 })).toMatchObject({
      ok: false,
      code: 'unsupported-future-version',
    })
    expect(validateProfileCommandBatch({ ...validBatch, schemaVersion: 99 })).toMatchObject({
      ok: false,
      code: 'unsupported-future-version',
    })
    expect(validateProfileCommandBatch({
      ...validBatch,
      commands: [{ ...validBatch.commands[0], version: 99 }],
    })).toMatchObject({
      ok: false,
      code: 'unsupported-future-version',
    })
    expect(validateProfileCommandBatch({ ...validBatch, idempotencyKey: '' })).toMatchObject({
      ok: false,
      code: 'invalid',
    })
    expect(validateProfileCommandBatch({
      ...validBatch,
      commands: [{ ...validBatch.commands[0], name: 'generic-patch' }],
    })).toMatchObject({
      ok: false,
      code: 'capability-denied',
    })
    expect(validateProfileCommandBatch({
      ...validBatch,
      commands: [validBatch.commands[0], validBatch.commands[0]],
    })).toMatchObject({
      ok: false,
      code: 'invalid',
    })
  })

  it('returns a defensive deeply frozen command batch for asynchronous adapters', () => {
    const candidate = {
      version: PROFILE_CONTRACT_VERSIONS.command,
      schemaVersion: PROFILE_CONTRACT_VERSIONS.schema,
      expectedRevision: 7,
      actor: { id: 'agent-contract', kind: 'agent', transport: 'test' },
      clientTxnId: 'txn-contract',
      idempotencyKey: 'idempotency-contract',
      dryRun: false,
      commands: [{
        version: PROFILE_CONTRACT_VERSIONS.command,
        id: 'command-contract',
        name: 'card.create',
        payload: {
          ideaId: 'idea-main',
          metadata: { labels: ['synthetic'] },
        },
      }],
    }

    const result = validateProfileCommandBatch(candidate)
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected valid synthetic command batch')

    const validatedPayload = result.value.commands[0].payload as {
      ideaId: string
      metadata: { labels: string[] }
    }
    expect(result.value).not.toBe(candidate)
    expect(result.value.actor).not.toBe(candidate.actor)
    expect(result.value.commands).not.toBe(candidate.commands)
    expect(validatedPayload).not.toBe(candidate.commands[0].payload)
    expect(Object.isFrozen(result.value)).toBe(true)
    expect(Object.isFrozen(result.value.actor)).toBe(true)
    expect(Object.isFrozen(result.value.commands)).toBe(true)
    expect(Object.isFrozen(result.value.commands[0])).toBe(true)
    expect(Object.isFrozen(validatedPayload)).toBe(true)
    expect(Object.isFrozen(validatedPayload.metadata)).toBe(true)
    expect(Object.isFrozen(validatedPayload.metadata.labels)).toBe(true)

    candidate.actor.id = 'mutated-after-validation'
    candidate.commands[0].payload.ideaId = 'idea-mutated'
    candidate.commands[0].payload.metadata.labels.push('mutated')
    expect(result.value.actor.id).toBe('agent-contract')
    expect(validatedPayload).toEqual({
      ideaId: 'idea-main',
      metadata: { labels: ['synthetic'] },
    })
  })

  it('preserves __proto__ payload keys as inert frozen JSON data', () => {
    const payload = JSON.parse('{"ideaId":"idea-main","__proto__":{"polluted":"synthetic"}}') as Record<string, unknown>
    const result = validateProfileCommandBatch({
      version: PROFILE_CONTRACT_VERSIONS.command,
      schemaVersion: PROFILE_CONTRACT_VERSIONS.schema,
      expectedRevision: 7,
      actor: { id: 'agent-contract', kind: 'agent', transport: 'test' },
      clientTxnId: 'txn-prototype-key',
      idempotencyKey: 'idempotency-prototype-key',
      dryRun: false,
      commands: [{
        version: PROFILE_CONTRACT_VERSIONS.command,
        id: 'command-prototype-key',
        name: 'card.create',
        payload,
      }],
    })

    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('Expected valid synthetic command batch')
    const validatedPayload = result.value.commands[0].payload
    expect(Object.prototype.hasOwnProperty.call(validatedPayload, '__proto__')).toBe(true)
    expect(validatedPayload['__proto__']).toEqual({ polluted: 'synthetic' })
    expect(Object.getPrototypeOf(validatedPayload)).toBe(Object.prototype)
    expect((validatedPayload as { polluted?: unknown }).polluted).toBeUndefined()
    expect(Object.isFrozen(validatedPayload)).toBe(true)
  })

  it('returns a closed stable failure vocabulary without persistence internals', () => {
    expect(Object.keys(PROFILE_SERVICE_FAILURE_CONTRACTS)).toEqual([...PROFILE_SERVICE_ERROR_CODES])
    expect(PROFILE_SERVICE_FAILURE_CONTRACTS).toMatchObject({
      busy: { retryable: true },
      conflict: { retryable: true },
      'unsupported-future-version': { retryable: false },
      invalid: { retryable: false },
      'not-found': { retryable: false },
      'corrupt-or-recovery-required': { retryable: false },
      'capability-denied': { retryable: false },
      'idea-remap-too-large': { retryable: false },
      internal: { retryable: true },
    })
    expect(JSON.stringify(PROFILE_SERVICE_FAILURE_CONTRACTS)).not.toMatch(
      /(?:sql|filesystem|file path|electron ipc|\\Users\\|\/Users\/|\.eido|credential|api[_-]?key)/i,
    )
  })
})
