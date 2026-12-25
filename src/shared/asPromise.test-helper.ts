import { Effect } from 'effect'

const releasedError = (failure: unknown) => (
  failure instanceof Error && '_tag' in failure && 'cause' in failure ? failure.cause : failure
)

export const asPromise = <Input extends unknown[], A, E>(
  call: (...input: Input) => Effect.Effect<A, E>,
) => (...input: Input): Promise<A> => (
  Effect.runPromise(Effect.mapError(call(...input), releasedError))
)
