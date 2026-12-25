import { describe, expect, it } from 'vitest'
import { createSeedMod } from '../mods'
import {
  createDirectProfileModInstance,
  createUserProfileModTemplate,
  type ProfileModRecord,
} from './profileModRecords'
import type { ProfileCommandBatch } from './profileServiceContract'
import {
  PROFILE_CONTRACT_VERSIONS,
  PUBLIC_GATEWAY_COMMAND_REGISTRY,
} from './profileServiceContract'
import {
  applyProfileRevisionPlan,
  canonicalProfileJson,
  planProfileCommand,
  ProfileRevisionCorruptionError,
  type ProfileRevisionDocument,
  type ProfileRevisionRecord,
} from './profileRevisionKernel'

const COMMIT_IDENTITY = {
  committedAt: '2026-01-03T00:00:01.000Z',
  commitId: 'commit-note-edited',
  intentEventId: 'event-note-edited',
} as const

describe('transactional Profile revision kernel', () => {
  it('plans one attributed card-content revision', () => {
    const document = assetFreeDocument()

    expect(PUBLIC_GATEWAY_COMMAND_REGISTRY['card.update-content'].affectedRecords).toEqual([
      'card',
      'block',
    ])
    expect(PUBLIC_GATEWAY_COMMAND_REGISTRY['card.set-identity'].affectedRecords).toEqual([
      'card',
      'mod-instance',
    ])

    const planned = planProfileCommand(document, revisionEightBatch(), COMMIT_IDENTITY)
    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    expect(planned.value.receipt).toEqual({
      previousRevision: 7,
      revision: 8,
      commitId: 'commit-note-edited',
      commandIds: ['command-note-edited'],
      affectedIds: ['card-note', 'block-note'],
      intentEvents: [{
        id: 'event-note-edited',
        at: '2026-01-03T00:00:01.000Z',
        ideaId: 'idea-main',
        type: 'card.content.edited',
        cardId: 'card-note',
        data: { field: 'body', textLength: 40 },
        commitId: 'commit-note-edited',
        actorId: 'actor-synthetic',
        clientTxnId: 'txn-synthetic-3',
        seq: 1,
      }],
      dryRun: false,
      replayed: false,
    })
    expect(planned.value.upsertedRecords.map((record) => record.recordId)).toEqual([
      'block-note',
      'board:idea-main',
      'compatibility:profile-synthetic',
    ])
    expect(planned.value.insertedRecords.map((record) => record.recordId)).toEqual([
      'event-note-edited',
    ])

    const committed = applyProfileRevisionPlan(document, planned.value)
    const payloadOf = (recordId: string) => (
      committed.records.find((record) => record.recordId === recordId)?.payload
    )
    expect(committed.head.revision).toBe(8)
    expect(payloadOf('board:idea-main')).toMatchObject({ updatedAt: '2026-01-03T00:00:01.000Z' })
    expect(payloadOf('block-note')).toMatchObject({
      text: 'Synthetic source note after pending edit',
    })
    expect(committed.records
      .filter((record) => record.kind === 'intent-event')
      .map((record) => record.payload)).toEqual(planned.value.receipt.intentEvents)
    expect(document).toEqual(assetFreeDocument())
  })

  it('admits strict native Mod records beside a planned edit', () => {
    const document = assetFreeDocument()
    const template = createUserProfileModTemplate({
      profileId: document.head.profileId,
      templateId: 'mod-template-focus',
      createdAt: '2026-07-19T01:00:00.000Z',
      mod: createSeedMod('switch', {
        title: 'FOCUS',
        createId: (role, ordinal) => `focus-${role}-${ordinal}`,
      }),
    })
    const direct = createDirectProfileModInstance({
      boardRecordId: 'board:idea-main',
      cardId: 'card-note',
      instanceId: 'mod-instance-direct',
      createdAt: '2026-07-19T01:00:00.000Z',
      mod: createSeedMod('switch', {
        title: 'DIRECT',
        createId: (role, ordinal) => `direct-${role}-${ordinal}`,
      }),
    })
    expect(template.ok).toBe(true)
    expect(direct.ok).toBe(true)
    if (!template.ok || !direct.ok) return

    const templateRecord = revisionModRecord(template.value, 0)
    const directRecord = revisionModRecord(direct.value, 0)
    const withMods = {
      ...document,
      records: [...document.records, templateRecord, directRecord],
    }
    const planned = planProfileCommand(withMods, revisionEightBatch(), COMMIT_IDENTITY)
    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    expect(applyProfileRevisionPlan(withMods, planned.value).records.filter((record) => (
      record.kind === 'mod-template' || record.kind === 'mod-instance'
    ))).toEqual([templateRecord, directRecord])

    const malformedTemplate = {
      ...templateRecord,
      payload: { ...template.value.payload, templateVersion: 0 },
    }
    expect(() => planProfileCommand({
      ...document,
      records: [...document.records, malformedTemplate, directRecord],
    }, revisionEightBatch(), COMMIT_IDENTITY)).toThrow(ProfileRevisionCorruptionError)

    let accessorRead = false
    const accessorPayload = { ...template.value.payload }
    Object.defineProperty(accessorPayload, 'templateVersion', {
      enumerable: true,
      get: () => {
        accessorRead = true
        return 1
      },
    })
    expect(() => planProfileCommand({
      ...document,
      records: [...document.records, { ...templateRecord, payload: accessorPayload }, directRecord],
    }, revisionEightBatch(), COMMIT_IDENTITY)).toThrow(ProfileRevisionCorruptionError)
    expect(accessorRead).toBe(false)
  })

  it('preserves Profile Agent events through legacy record command planning', () => {
    const document = assetFreeDocument()
    const profileAgentEvent = revisionProfileAgentEvent(document.head.profileId, document.head.revision)
    const withAgentHistory = {
      ...document,
      records: [...document.records, profileAgentEvent],
    }

    const planned = planProfileCommand(withAgentHistory, revisionEightBatch(), COMMIT_IDENTITY)

    expect(planned.ok).toBe(true)
    if (!planned.ok) return
    const committed = applyProfileRevisionPlan(withAgentHistory, planned.value)
    expect(committed.records.find((record) => record.recordId === profileAgentEvent.recordId)).toStrictEqual(
      profileAgentEvent,
    )
  })

  it('canonicalizes semantic JSON and rejects non-mutating invalid paths', () => {
    expect(canonicalProfileJson({ z: 1, nested: { b: 2, a: 1 } })).toBe(
      canonicalProfileJson({ nested: { a: 1, b: 2 }, z: 1 }),
    )
    const prototypePayload = JSON.parse('{"__proto__":{"polluted":true},"a":1}') as unknown
    expect(canonicalProfileJson(prototypePayload)).toBe('{"__proto__":{"polluted":true},"a":1}')
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
    const document = assetFreeDocument()

    const stale = planProfileCommand(
      document,
      { ...revisionEightBatch(), expectedRevision: 6 },
      COMMIT_IDENTITY,
    )
    expect(stale).toMatchObject({ ok: false, code: 'conflict', currentRevision: 7 })

    const invalidBatch = revisionEightBatch()
    const invalid = planProfileCommand(document, {
      ...invalidBatch,
      commands: [{
        ...invalidBatch.commands[0],
        payload: { ...invalidBatch.commands[0]?.payload, unexpected: true },
      }],
    }, COMMIT_IDENTITY)
    expect(invalid).toMatchObject({ ok: false, code: 'invalid' })

    const dryRun = planProfileCommand(
      document,
      { ...revisionEightBatch(), dryRun: true },
      COMMIT_IDENTITY,
    )
    expect(dryRun.ok).toBe(true)
    if (dryRun.ok) {
      expect(dryRun.value.receipt).toMatchObject({
        previousRevision: 7,
        revision: 7,
        dryRun: true,
        affectedIds: ['card-note', 'block-note'],
      })
      expect(applyProfileRevisionPlan(document, dryRun.value)).toBe(document)
    }
  })
})

function assetFreeDocument(): ProfileRevisionDocument {
  const record = (
    kind: ProfileRevisionRecord['kind'],
    recordId: string,
    ownerId: string,
    parentId: string | null,
    payload: unknown,
  ): ProfileRevisionRecord => ({
    recordId,
    kind,
    ownerId,
    parentId,
    ordinal: 0,
    recordVersion: PROFILE_CONTRACT_VERSIONS.record,
    createdRevision: 7,
    updatedRevision: 7,
    payload,
  })
  const at = '2026-01-01T00:00:00.000Z'
  return {
    head: {
      profileId: 'profile-synthetic',
      revision: 7,
      versions: PROFILE_CONTRACT_VERSIONS,
      activeIdeaId: 'idea-main',
    },
    records: [
      record('profile', 'profile-synthetic', 'profile-synthetic', null, {
        profileId: 'profile-synthetic',
      }),
      record(
        'compatibility-state',
        'compatibility:profile-synthetic',
        'profile-synthetic',
        'profile-synthetic',
        { read: 'supported', write: 'supported', source: 'friends-alpha' },
      ),
      record('idea', 'idea-main', 'profile-synthetic', 'profile-synthetic', {
        id: 'idea-main',
        name: 'Synthetic Main',
        createdAt: at,
        updatedAt: at,
        lastOpenedAt: at,
      }),
      record('board', 'board:idea-main', 'idea-main', 'idea-main', {
        version: 1,
        connections: [],
        outputs: [],
        runs: [],
        updatedAt: at,
      }),
      record('card', 'card-note', 'board:idea-main', 'board:idea-main', {
        id: 'card-note',
        kind: 'note',
        position: { x: 120, y: 80 },
      }),
      record('block', 'block-note', 'board:idea-main', 'card-note', {
        id: 'block-note',
        text: 'Synthetic source note',
        kind: 'line',
      }),
    ],
  }
}

function revisionModRecord(record: ProfileModRecord, ordinal: number): ProfileRevisionRecord {
  return {
    ...record,
    ordinal,
    createdRevision: 7,
    updatedRevision: 7,
  }
}

function profileAgentEventRecord(profileId: string) {
  return {
    kind: 'profile-agent-event' as const,
    recordId: 'profile-agent-event-legacy-kernel',
    ownerId: profileId,
    parentId: profileId,
    recordVersion: 1 as const,
    payload: {
      version: 1 as const,
      id: 'profile-agent-event-legacy-kernel',
      seq: 1,
      at: '2026-07-20T01:00:00.000Z',
      profileId,
      commitId: 'commit-agent-history',
      actorId: 'agent-history',
      clientTxnId: 'client-agent-history',
      type: 'mod-template.created' as const,
      templateId: 'template-agent-history',
      templateVersion: 1,
      claimedTransitionEvidence: {
        version: 1 as const,
        count: 1,
        sha256: 'a'.repeat(64),
      },
    },
  }
}

function revisionProfileAgentEvent(profileId: string, revision: number): ProfileRevisionRecord {
  return {
    ...profileAgentEventRecord(profileId),
    recordVersion: PROFILE_CONTRACT_VERSIONS.record,
    ordinal: 0,
    createdRevision: revision,
    updatedRevision: revision,
  }
}

function revisionEightBatch(): ProfileCommandBatch {
  return {
    version: PROFILE_CONTRACT_VERSIONS.command,
    schemaVersion: PROFILE_CONTRACT_VERSIONS.schema,
    expectedRevision: 7,
    actor: { id: 'actor-synthetic', kind: 'user', transport: 'test' },
    clientTxnId: 'txn-synthetic-3',
    idempotencyKey: 'idempotency-synthetic-3',
    dryRun: false,
    commands: [{
      version: PROFILE_CONTRACT_VERSIONS.command,
      id: 'command-note-edited',
      name: 'card.update-content',
      payload: {
        ideaId: 'idea-main',
        cardId: 'card-note',
        blockId: 'block-note',
        text: 'Synthetic source note after pending edit',
      },
    }],
  }
}
