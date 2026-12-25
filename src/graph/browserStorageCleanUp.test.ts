import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadIdea, resetStorageBackendForTests } from './save'

afterEach(() => {
  vi.unstubAllGlobals()
  resetStorageBackendForTests()
})

describe('browser storage clean-up', () => {
  it('closes the database and rejects with the original error when a read fails', async () => {
    const failure = new Error('The database connection is closing')
    const close = vi.fn()
    const database = { transaction: () => { throw failure }, close }
    vi.stubGlobal('fetch', async () => { throw new Error('offline') })
    vi.stubGlobal('indexedDB', {
      open: () => {
        const request = { result: database, onsuccess: () => undefined }
        queueMicrotask(() => request.onsuccess())
        return request
      },
    })

    await expect(loadIdea('idea-main')).rejects.toBe(failure)

    expect(close).toHaveBeenCalledTimes(1)
  })
})
