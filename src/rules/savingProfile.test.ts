import { expect, it } from 'vitest'
import { stampIntentEvents } from '../graph/commitFunnel'
import type { IntentLogEventDraft } from '../graph/types'
import { UNREADABLE_KEY } from '../graph/unreadable'
import { createCompleteProfileFixture } from '../persistence/fixtures/profileLogicalProjectionFixture'
import { captureProfileGuiInertJson, createProfileGuiSaveScheduler } from '../persistence/profileGuiSaveScheduler'
import { projectProfileSnapshot, validateProfileLogicalDocument } from '../persistence/profileLogicalProjection'
import { restoreReadableRecords } from '../persistence/profileUnreadableRecords'

function projected() {
  const { snapshot, projectAsset } = createCompleteProfileFixture()
  return projectProfileSnapshot(snapshot, projectAsset)
}

it('never lets the content of a change say who made it or when', () => {
  const draft = {
    type: 'card.created', cardId: 'card', data: {},
    id: 'claimed', at: 'claimed', ideaId: 'claimed', commitId: 'claimed', actorId: 'claimed',
    clientTxnId: 'claimed', seq: 999,
  } as unknown as IntentLogEventDraft

  const [event] = stampIntentEvents([draft], {
    commitId: 'commit', actorId: 'person', clientTxnId: 'txn', at: '2026-07-19T00:00:00.000Z',
    ideaId: 'idea', retainedEvents: [],
  })

  expect(event).toMatchObject({
    commitId: 'commit', actorId: 'person', clientTxnId: 'txn', at: '2026-07-19T00:00:00.000Z', ideaId: 'idea', seq: 1,
  })
  expect(event!.id).not.toBe('claimed')
})

it('can still save a Board that has grown to more than a million small pieces', () => {
  const large = { rows: Array.from({ length: 1_100_000 }, () => 1) }

  expect(captureProfileGuiInertJson(large, '$projection').rows).toHaveLength(1_100_000)
})

it('finishes a save when the part that shows the save status fails', async () => {
  let identity = 0
  const scheduler = createProfileGuiSaveScheduler<{ label: string }, { actorId: string }>({
    initialRevision: 1,
    createIdentity: () => ({
      clientTxnId: `txn-${++identity}`, idempotencyKey: `key-${identity}`, committedAt: '2026-07-19T00:00:00.000Z',
    }),
    submit: async ({ expectedRevision }) => ({ ok: true, revision: expectedRevision + 1 }),
    confirmRevision: async (revision) => ({ revision, durable: true, dirty: false }),
    onStatus: () => { throw new Error('the status could not be shown') },
  })

  const generation = scheduler.schedule({ label: 'work' }, { actorId: 'person' })

  await expect(scheduler.flush()).resolves.toEqual({ ok: true, generation, revision: 2 })
})

it('still opens answers that came from a provider that Eido no longer offers', () => {
  const { snapshot, projectAsset } = createCompleteProfileFixture()
  const board = snapshot.boards[snapshot.activeIdeaId]!
  const old = {
    ...snapshot,
    boards: {
      ...snapshot.boards,
      [snapshot.activeIdeaId]: { ...board, runs: board.runs.map((run) => ({ ...run, provider: 'gemini' })) },
    },
  } as unknown as typeof snapshot

  const document = validateProfileLogicalDocument(projectProfileSnapshot(old, projectAsset))

  expect(document.records.filter(({ kind }) => kind === 'run').length).toBeGreaterThan(0)
})

it('checks a Profile that it just wrote again before it trusts it', () => {
  const written = projected()

  expect(validateProfileLogicalDocument(written)).not.toBe(written)
})

it('keeps the Board settings of today when an older unreadable copy of the Board can be read again', () => {
  const written = projected()
  const saved = written.records.find(({ kind }) => kind === 'board')!
  const payload = saved.payload as Record<string, unknown>
  const board = {
    ...saved,
    payload: {
      ...payload,
      settings: {
        choice: 'today',
        [UNREADABLE_KEY]: {
          reason: 'unsupported',
          records: [{ ...saved, payload: { ...payload, settings: { choice: 'before', onlyBefore: 'kept' } } }],
        },
      },
    },
  }
  const document = validateProfileLogicalDocument({
    head: written.head, records: written.records.map((record) => (record === saved ? board : record)),
  })

  const restored = restoreReadableRecords(document)!.records.find(({ recordId }) => recordId === saved.recordId)!

  expect((restored.payload as { settings: unknown }).settings).toEqual({ choice: 'today', onlyBefore: 'kept' })
})
