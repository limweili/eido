import { Deferred, Effect } from 'effect'

export type TaskGate<Refused> = Readonly<{
  run<A, E>(task: Effect.Effect<A, E>, onAdmitted?: () => void): Effect.Effect<A, E | Refused>
  close(refused: Refused): void
}>

export function createTaskGate<Refused>(
  limit: number,
  maxQueued: number,
  whenFull: () => Refused,
): TaskGate<Refused> {
  let active = 0
  let closed: { refused: Refused } | undefined
  const waiting: Deferred.Deferred<void, Refused>[] = []

  const admit = (onAdmitted?: () => void) => Effect.suspend((): Effect.Effect<void, Refused> => {
    if (closed) return Effect.fail(closed.refused)
    if (active >= limit && waiting.length >= maxQueued) return Effect.fail(whenFull())
    onAdmitted?.()
    if (active < limit) {
      active += 1
      return Effect.void
    }
    const turn = Deferred.makeUnsafe<void, Refused>()
    waiting.push(turn)
    return Deferred.await(turn)
  })
  const release = Effect.sync(() => {
    const next = waiting.shift()
    if (next) Deferred.doneUnsafe(next, Effect.void)
    else active -= 1
  })

  return Object.freeze({
    run: <A, E>(task: Effect.Effect<A, E>, onAdmitted?: () => void) => (
      Effect.acquireUseRelease(admit(onAdmitted), () => task, () => release)
    ),
    close(refused: Refused) {
      closed = { refused }
      for (const turn of waiting.splice(0)) Deferred.doneUnsafe(turn, Effect.fail(refused))
    },
  })
}
