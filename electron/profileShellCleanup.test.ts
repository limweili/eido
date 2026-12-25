import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createInstalledProfileLiveGatewayLifecycle } from './installedProfileLiveGatewayLifecycle'
import { waitForProfileProofDriver } from './profileProofDriver'

describe('packaged proof deadline', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('stops its timer once the driver ends its input', async () => {
    const input = new PassThrough()
    const waiting = waitForProfileProofDriver(input)
    expect(vi.getTimerCount()).toBe(1)
    input.end()
    await waiting
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives up after 45 seconds with an ordinary error', async () => {
    const waiting = waitForProfileProofDriver(new PassThrough()).catch(String)
    await vi.advanceTimersByTimeAsync(44_999)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    await expect(waiting).resolves.toBe('Error: Packaged Profile proof driver timed out')
  })
})

describe('live Gateway startup failure', () => {
  it('reports the original error once and allows another start', async () => {
    const failure = new Error('synthetic startup failure')
    const onFailure = vi.fn()
    const lifecycle = createInstalledProfileLiveGatewayLifecycle(onFailure)
    lifecycle.start(() => Promise.reject(failure))
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledOnce())
    expect(onFailure).toHaveBeenCalledWith(failure)
    const start = vi.fn(async () => ({ close: async () => undefined, terminate: async () => undefined }))
    lifecycle.start(start)
    expect(start).toHaveBeenCalledOnce()
    await lifecycle.stop(false)
  })

  it('stays quiet and still stops when shutdown already began', async () => {
    const onFailure = vi.fn()
    const lifecycle = createInstalledProfileLiveGatewayLifecycle(onFailure)
    let fail!: (error: Error) => void
    lifecycle.start(() => new Promise((_resolve, reject) => { fail = reject }))
    const stopping = lifecycle.stop(true)
    fail(new Error('synthetic startup failure'))
    await expect(stopping).resolves.toBeUndefined()
    expect(onFailure).not.toHaveBeenCalled()
  })

  it('retries a stop whose close threw before it returned a promise', async () => {
    const failure = new Error('synthetic close failure')
    const terminate = vi.fn(async () => undefined)
    const lifecycle = createInstalledProfileLiveGatewayLifecycle(vi.fn())
    lifecycle.start(async () => ({ close: () => { throw failure }, terminate }))
    await Promise.resolve()
    await expect(lifecycle.stop(false)).rejects.toBe(failure)
    await lifecycle.stop(true)
    expect(terminate).toHaveBeenCalledOnce()
  })
})
