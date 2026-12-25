import { Deferred, Effect } from 'effect'
import { describe, expect, it } from 'vitest'
import { createTaskGate } from './taskGate'

describe('task gate', () => {
  it('hands a freed slot to the first waiter and refuses work beyond the queue', async () => {
    const gate = createTaskGate(1, 1, () => 'full')
    const first = Deferred.makeUnsafe<string>()
    const started: string[] = []
    const run = (name: string, task: Effect.Effect<string>) => Effect.runPromise(
      gate.run(Effect.andThen(Effect.sync(() => { started.push(name) }), task)).pipe(
        Effect.catch((refused) => Effect.succeed(refused)),
      ),
    )

    const running = run('first', Deferred.await(first))
    const waiting = run('second', Effect.succeed('second done'))
    await expect(run('third', Effect.succeed('never'))).resolves.toBe('full')
    expect(started).toEqual(['first'])

    Effect.runSync(Deferred.succeed(first, 'first done'))
    await expect(Promise.all([running, waiting])).resolves.toEqual(['first done', 'second done'])
    await expect(run('fourth', Effect.succeed('fourth done'))).resolves.toBe('fourth done')
    expect(started).toEqual(['first', 'second', 'fourth'])
  })

  it('frees the slot when the running task is interrupted', async () => {
    const gate = createTaskGate(1, 0, () => 'full')
    const stopping = new AbortController()
    const running = Effect.runPromise(gate.run(Effect.never), { signal: stopping.signal })
    stopping.abort()
    await expect(running).rejects.toThrow()
    await expect(Effect.runPromise(gate.run(Effect.succeed('free')))).resolves.toBe('free')
  })

  it('refuses waiters at close and lets running work finish', async () => {
    const gate = createTaskGate<string>(1, 1, () => 'full')
    const first = Deferred.makeUnsafe<string>()
    const running = Effect.runPromise(gate.run(Deferred.await(first)))
    const waiting = Effect.runPromise(Effect.flip(gate.run(Effect.void)))
    gate.close('closed')
    await expect(waiting).resolves.toBe('closed')
    await expect(Effect.runPromise(Effect.flip(gate.run(Effect.void)))).resolves.toBe('closed')
    Effect.runSync(Deferred.succeed(first, 'finished'))
    await expect(running).resolves.toBe('finished')
  })
})
