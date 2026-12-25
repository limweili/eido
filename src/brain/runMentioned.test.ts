import { describe, expect, it, vi } from 'vitest'
import { runMentioned, type ListenForMentions } from './roomMentions'

const people = [{ id: 'a', name: 'Ada' }, { id: 'b', name: 'Bo' }]
const everyone = new Set(['a', 'b'])
const mention = (
  reply: Parameters<typeof runMentioned>[4],
  signal = new AbortController().signal,
  listen?: ListenForMentions,
) => runMentioned(() => people, everyone, 'question', signal, reply, listen)

describe('named AIs that answer side by side', () => {
  it('starts every named AI even when the first one ends at once', async () => {
    const asked: string[] = []
    const outcome = await mention(async (id) => {
      asked.push(id)
      return { outcome: id === 'a' ? 'plan-changed' : 'done' }
    })
    expect(asked).toEqual(['a', 'b'])
    expect(outcome).toBe('plan-changed')
  })

  it('reports a broken answer as failed and lets the other one finish first', async () => {
    const finished: string[] = []
    const outcome = await mention(async (id) => {
      if (id === 'a') throw new Error('broken')
      await Promise.resolve()
      finished.push(id)
      return { outcome: 'done' }
    }, undefined, () => async () => { finished.push('closed') })
    expect(outcome).toBe('failed')
    expect(finished).toEqual(['b', 'closed'])
  })

  it.each([
    ['stopped', { outcome: 'canceled' }],
    ['replaced', { outcome: 'done', replaced: true }],
  ] as const)('does not start a %s AI again for a mention that was waiting for it', async (_, ending) => {
    const asked: string[] = []
    let end = () => {}
    await mention(async (id) => {
      asked.push(id)
      if (id === 'b') {
        setTimeout(() => end(), 0)
        return { outcome: 'done', final: { id: 'from-b', text: '@Ada please check this.', roster: people } }
      }
      if (asked.filter((name) => name === 'a').length === 1) {
        await new Promise<void>((resolve) => { end = resolve })
        return ending
      }
      return { outcome: 'done' }
    })
    expect(asked).toEqual(['a', 'b'])
  })

  it('waits for busy AIs after Stop, then closes the listener', async () => {
    const stop = new AbortController()
    let release = () => {}
    const close = vi.fn(async () => {})
    const run = mention(async (id) => {
      if (id === 'b') await new Promise<void>((resolve) => { release = resolve })
      return { outcome: 'canceled' }
    }, stop.signal, () => close)
    stop.abort()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(close).not.toHaveBeenCalled()
    release()
    expect(await run).toBe('canceled')
    expect(close).toHaveBeenCalledOnce()
  })
})
