import { expect, it } from 'vitest'
import { duringFileOperation, restartHold } from './unsentWork'

it('ends a file operation in the turn its work ends', async () => {
  const work = Promise.resolve(true)
  const operation = duringFileOperation(() => work)
  expect(operation).toBe(work)
  expect(restartHold()).toBe('file')
  await operation
  expect(restartHold()).toBeUndefined()

  const failed = duringFileOperation(async () => { throw new Error('disk full') })
  await expect(failed).rejects.toThrow('disk full')
  expect(restartHold()).toBeUndefined()
})
