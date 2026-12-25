import { describe, expect, it } from 'vitest'
import { createProfileGuiSaveScheduler } from './profileGuiSaveScheduler'
import { profileServiceFailure } from './profileServiceContract'

describe('flush while a newer change waits', () => {
  it('sends the waiting change before it confirms a revision', async () => {
    const calls: string[] = []
    let sequence = 0
    const scheduler = createProfileGuiSaveScheduler<{ text: string }, null>({
      initialRevision: 1,
      createIdentity: () => ({
        clientTxnId: `txn-${sequence += 1}`,
        idempotencyKey: `key-${sequence}`,
        committedAt: '2026-01-01T00:00:00.000Z',
      }),
      submit: async (request) => {
        calls.push(`submit ${request.generation}`)
        return request.generation === 1
          ? profileServiceFailure('invalid')
          : { ok: true, revision: request.expectedRevision + 1 }
      },
      confirmRevision: async (revision) => {
        calls.push(`confirm ${revision}`)
        return { revision, durable: true, dirty: false }
      },
      onStatus: (status) => {
        if (status.kind === 'rejected') void scheduler.flush()
      },
    })
    scheduler.schedule({ text: 'first' }, null)
    scheduler.schedule({ text: 'second' }, null)
    await scheduler.flush()
    expect(calls).toEqual(['submit 1', 'submit 2', 'confirm 2'])
  })
})
