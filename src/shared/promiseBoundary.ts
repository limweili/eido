import { Cause, Effect, Exit } from 'effect'

type FailureWithCause<Failure> = new (properties: { cause: unknown }) => Failure

export const callsFailingAs = <Failure>(CallFailed: FailureWithCause<Failure>) => (
  <A>(call: (signal: AbortSignal) => Promise<A>) => Effect.tryPromise({
    try: call,
    catch: (cause) => new CallFailed({ cause }),
  })
)

export function untaggedError(failure: unknown): unknown {
  if (!(failure instanceof Error) || !('_tag' in failure)) return failure
  return 'cause' in failure ? failure.cause : new Error(failure.message)
}

export const runRejectingUntagged = <A, E>(work: Effect.Effect<A, E>): Promise<A> => (
  Effect.runPromise(Effect.mapError(work, untaggedError))
)

export const settleAtOnce = <A, E>(work: Effect.Effect<A, E>): Promise<A> => (
  new Promise((resolve, reject) => {
    Effect.runCallback(work, {
      onExit: Exit.match({
        onSuccess: resolve,
        onFailure: (cause) => reject(Cause.squash(cause)),
      }),
    })
  })
)
