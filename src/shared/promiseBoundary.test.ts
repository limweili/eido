import { Data } from 'effect'
import { expect, it } from 'vitest'
import { callsFailingAs, runRejectingUntagged } from './promiseBoundary'

class CallFailed extends Data.TaggedError('CallFailed')<{ cause: unknown }> {}

const outsideCall = callsFailingAs(CallFailed)

it('rejects with the original error, or with a plain error for a named failure', async () => {
  class Named extends Data.TaggedError('Named')<{ message: string }> {}
  const original = new TypeError('original')

  await expect(runRejectingUntagged(outsideCall(() => Promise.reject(original)))).rejects.toBe(original)
  const named = await runRejectingUntagged(new Named({ message: 'named' })).catch((error) => error)
  expect(named).toStrictEqual(new Error('named'))
  expect(Object.getPrototypeOf(named)).toBe(Error.prototype)
})
