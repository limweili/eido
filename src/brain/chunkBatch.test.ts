import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHUNK_BATCH_MS, createChunkBatch } from './chunkBatch'

describe('createChunkBatch', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('writes text once when a write asks for another flush', () => {
    const written: string[] = []
    const batch = createChunkBatch((text) => {
      written.push(text)
      batch.flush()
      return true
    })
    batch.push('a')
    batch.push('b')
    vi.advanceTimersByTime(CHUNK_BATCH_MS)
    expect(written).toEqual(['a', 'b'])
  })

  it('keeps refused text ahead of text that arrives during the refused write', () => {
    const written: string[] = []
    let open = false
    const batch = createChunkBatch((text) => {
      if (!open) {
        open = true
        batch.push('second')
        return false
      }
      written.push(text)
      return true
    })
    batch.push('first ')
    vi.advanceTimersByTime(CHUNK_BATCH_MS * 2)
    expect(written.join('')).toBe('first second')
  })

  it('leaves no timer behind once it is closed or idle', () => {
    const write = vi.fn(() => true)
    const idle = createChunkBatch(write)
    idle.push('a')
    vi.advanceTimersByTime(CHUNK_BATCH_MS)
    expect(vi.getTimerCount()).toBe(0)
    const closed = createChunkBatch(write)
    closed.push('b')
    closed.push('c')
    closed.close()
    expect(vi.getTimerCount()).toBe(0)
    expect(write).toHaveBeenCalledTimes(2)
  })
})
