import { Data, Deferred, Effect } from 'effect'
import { AI_HARNESS_REQUEST_MAX_BYTES, type AiHarnessSteerRequest, type AiHarnessSteerResult } from './aiHarnessBridgeContract'

export type AcknowledgeInput = (status: AiHarnessSteerResult) => void
export type WriteInput = (text: string, acknowledge: AcknowledgeInput) => void

class SteeringNotSent extends Data.TaggedError('SteeringNotSent')<{ cause: unknown }> {}

export function createTurnSteering() {
  const receipts = new Map<string, { text: string; result: Promise<AiHarnessSteerResult> }>()
  const inputs: string[] = []
  let bytes = 0
  let pending: (() => void) | undefined
  let closed = false
  let uncertain = false
  let writer: WriteInput | undefined
  let scopeMatches: (() => Promise<boolean>) | undefined

  function steer({ messageId, text }: AiHarnessSteerRequest): Promise<AiHarnessSteerResult> {
    const previous = receipts.get(messageId)
    if (previous) return previous.text === text ? previous.result : Promise.resolve('uncertain')
    if (!writer || !scopeMatches || closed || pending || uncertain || receipts.size >= 256
      || bytes + Buffer.byteLength(text) > AI_HARNESS_REQUEST_MAX_BYTES) return Promise.resolve('next-turn')
    const write = writer
    const validateScope = scopeMatches
    bytes += Buffer.byteLength(text)
    const answer = Deferred.makeUnsafe<AiHarnessSteerResult>()
    let written = false
    const finish = (status: AiHarnessSteerResult) => {
      if (pending !== end) return
      pending = undefined
      if (status === 'accepted') inputs.push(text)
      if (status === 'uncertain') uncertain = true
      Deferred.doneUnsafe(answer, Effect.succeed(status))
    }
    const end = () => finish(written ? 'uncertain' : 'next-turn')
    pending = end
    const notSent = (cause: unknown) => new SteeringNotSent({ cause })
    const send = Effect.tryPromise({ try: validateScope, catch: notSent }).pipe(
      Effect.timeoutOrElse({ duration: 15_000, orElse: () => Effect.succeed(false) }),
      Effect.flatMap((matches) => Effect.try({
        try: () => {
          if (pending !== end) return
          if (!matches || closed) return finish('next-turn')
          written = true
          write(text, finish)
        },
        catch: notSent,
      })),
      Effect.catchTag('SteeringNotSent', () => Effect.sync(end)),
    )
    const result = Effect.runPromise(Effect.raceFirst(
      Deferred.await(answer),
      Effect.andThen(send, Deferred.await(answer)),
    ))
    receipts.set(messageId, { text, result })
    return result
  }

  return {
    steer,
    bind(write: WriteInput, validateScope: () => Promise<boolean>) {
      writer = write
      scopeMatches = validateScope
    },
    close() {
      closed = true
      pending?.()
    },
    get confirmedInputs() { return uncertain ? undefined : inputs },
  }
}
