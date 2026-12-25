import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { waitForProfileProofDriver } from './profileProofDriver'

describe('packaged stamp driver lifetime', () => {
  it('keeps the GUI owner alive through delayed MCP startup until the driver ends its input', async () => {
    const input = new PassThrough()
    const close = vi.fn()
    const waiting = waitForProfileProofDriver(input).then(close)
    await new Promise(resolve => setImmediate(resolve))
    expect(close).not.toHaveBeenCalled()
    input.end()
    await waiting
    expect(close).toHaveBeenCalledOnce()
  })

  it('accepts EOF already buffered before the stamp finishes', async () => {
    const input = new PassThrough()
    input.end()
    await expect(waitForProfileProofDriver(input)).resolves.toBeUndefined()
  })

  it('fails closed on unexpected input or a broken driver pipe', async () => {
    const input = new PassThrough()
    const waiting = waitForProfileProofDriver(input)
    input.end('not an EOF release')
    await expect(waiting).rejects.toThrow('unexpected input')

    const broken = new PassThrough()
    const closed = waitForProfileProofDriver(broken)
    broken.destroy(new Error('synthetic pipe failure'))
    await expect(closed).rejects.toThrow('synthetic pipe failure')
  })

  it('bounds a driver that never releases the proof', async () => {
    const input = new PassThrough()
    await expect(waitForProfileProofDriver(input, 5)).rejects.toThrow('timed out')
    input.end()
  })
})
