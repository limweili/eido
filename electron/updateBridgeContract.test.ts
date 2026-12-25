import { describe, expect, it, vi } from 'vitest'
import { createInstalledUpdateBridge, readUpdateSurfaceMessage, type UpdateSurface } from './updateBridgeContract'

const offer = (revision: number, version = '1.0.0') => ({ revision, surface: { kind: 'offer', version } })

describe('update bridge', () => {
  it('shows a surface that was sent before the window listened, and never an older one', async () => {
    let push!: (candidate: unknown) => void
    let answerRead!: (candidate: unknown) => void
    const bridge = createInstalledUpdateBridge({
      invoke: () => new Promise((resolve) => { answerRead = resolve }),
      subscribe: (listener) => { push = listener },
    })
    push(offer(1))
    const seen: UpdateSurface[] = []
    bridge.watch((surface) => seen.push(surface))
    push({ revision: 3, surface: { kind: 'none' } })
    answerRead(offer(2))
    await Promise.resolve()
    expect(seen).toEqual([{ kind: 'offer', version: '1.0.0' }, { kind: 'none' }])
  })

  it('keeps watching when main is not ready to answer', async () => {
    let push!: (candidate: unknown) => void
    const bridge = createInstalledUpdateBridge({
      invoke: vi.fn(async () => { throw new Error('No handler registered') }),
      subscribe: (listener) => { push = listener },
    })
    const seen: UpdateSurface[] = []
    bridge.watch((surface) => seen.push(surface))
    await Promise.resolve()
    push(offer(1))
    expect(seen).toHaveLength(1)
  })

  it.each([
    [undefined],
    [{ revision: -1, surface: { kind: 'none' } }],
    [offer(1, 'not a version')],
    [{ revision: 1, surface: { kind: 'working', version: '1.0.0', stage: 'invented' } }],
    [{ revision: 1, surface: { kind: 'halted', reason: 'recalled', hasNewerVersion: true } }],
  ])('drops a message it cannot read', (candidate) => {
    expect(readUpdateSurfaceMessage(candidate)).toBeUndefined()
  })
  it('reads that an update is ready only with a version', () => {
    const ready = { revision: 1, surface: { kind: 'ready', version: '1.0.0' } }
    expect(readUpdateSurfaceMessage(ready)).toEqual(ready)
    expect(readUpdateSurfaceMessage({ revision: 1, surface: { kind: 'ready' } })).toBeUndefined()
  })
})
