import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NetworkSilent, createNetworkQueue, networkComputer } from './networkFiles'

describe('asking other computers about files', () => {
  let queue: ReturnType<typeof createNetworkQueue>
  let asked: string[]
  let pending: Map<string, { answer(value?: string): void; fail(): void }>
  beforeEach(() => {
    vi.useFakeTimers()
    queue = createNetworkQueue(3_000, 3)
    asked = []
    pending = new Map()
  })
  afterEach(() => { vi.useRealTimers() })

  function ask(computer: string, file = computer) {
    const reply = queue(computer, () => new Promise<string>((resolve, reject) => {
      asked.push(file)
      pending.set(file, {
        answer: (value = file) => { pending.delete(file); resolve(value) },
        fail: () => { pending.delete(file); reject(new Error(`${file} failed`)) },
      })
    }))
    const seen = { state: 'waiting' }
    reply.then(value => { seen.state = value }, error => { seen.state = error instanceof NetworkSilent ? 'silent' : String(error.message) })
    return seen
  }
  const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

  it('keeps at most two calls running for computers that never answered, however many are offline', async () => {
    const replies = ['a', 'b', 'c', 'd'].map(name => ask(name))
    await pass(2_999)
    expect(replies.map(reply => reply.state)).toEqual(Array(4).fill('waiting'))
    await pass(1)
    expect(replies.map(reply => reply.state)).toEqual(Array(4).fill('silent'))
    expect(asked).toEqual(['a', 'b'])
    for (const name of ['a', 'b', 'c', 'd']) ask(name)
    await pass(60_000)
    expect(asked).toEqual(['a', 'b'])
  })

  it('uses one call for a silent computer, refuses it at once after that, and leaves room for others', async () => {
    const first = [ask('nas', 'one'), ask('nas', 'two')]
    await pass(3_000)
    expect(first.map(reply => reply.state)).toEqual(['silent', 'silent'])
    const later = ask('nas', 'three')
    const other = ask('other')
    await pass()
    expect(later.state).toBe('silent')
    pending.get('other')!.answer()
    await pass()
    expect(other.state).toBe('other')
    expect(asked).toEqual(['one', 'other'])
  })

  it('never passes on an answer that comes too late, but trusts the computer again', async () => {
    const late = ask('nas', 'late')
    await pass(3_000)
    pending.get('late')!.answer()
    await pass()
    expect(late.state).toBe('silent')
    const next = ask('nas', 'next')
    await pass()
    pending.get('next')!.answer()
    await pass()
    expect(next.state).toBe('next')
  })

  it('still trusts a computer that answered, long after its answer', async () => {
    ask('nas', 'one')
    await pass()
    pending.get('one')!.answer()
    await pass(60_000)
    const next = ask('nas', 'two')
    await pass()
    pending.get('two')!.answer()
    await pass()
    expect(next.state).toBe('two')
  })

  it('always has a place for a computer that worked before, and never uses more than three', async () => {
    for (const name of ['nas', 'office', 'home']) {
      ask(name)
      await pass()
      pending.get(name)!.answer()
      await pass()
    }
    for (const name of ['a', 'b', 'c', 'd']) ask(name)
    const working = ask('nas', 'nas again')
    await pass()
    pending.get('nas again')!.answer()
    await pass()
    expect(working.state).toBe('nas again')
    for (const name of ['nas', 'office', 'home']) ask(name, `${name} dropped`)
    await pass(3_000)
    expect([...pending.keys()]).toEqual(['a', 'b', 'nas dropped'])
  })

  it('does not trust a silent computer again just because it fails quickly', async () => {
    ask('a')
    await pass(3_000)
    pending.get('a')!.fail()
    await pass()
    ask('a', 'a quick')
    await pass()
    pending.get('a quick')!.fail()
    await pass()
    for (const name of ['b', 'c', 'a']) ask(name, `${name} last`)
    await pass()
    expect([...pending.keys()]).toEqual(['b last', 'c last'])
  })

  it('gives a working computer more time while it keeps answering', async () => {
    const replies = ['one', 'two', 'three'].map(file => ask('nas', file))
    for (const file of ['one', 'two', 'three']) {
      await pass(2_000)
      pending.get(file)!.answer()
      await pass()
    }
    expect(replies.map(reply => reply.state)).toEqual(['one', 'two', 'three'])
  })

  it('stops waiting for a computer that goes silent after its first answer', async () => {
    const [, next] = [ask('nas', 'one'), ask('nas', 'two')]
    await pass()
    pending.get('one')!.answer()
    await pass(3_000)
    expect(asked).toEqual(['one', 'two'])
    expect(next.state).toBe('silent')
  })

  it('makes two calls at once to a computer that works, and one to any other', async () => {
    for (const file of ['one', 'two', 'three', 'four']) ask('nas', file)
    await pass()
    expect(asked).toEqual(['one'])
    pending.get('one')!.answer()
    await pass()
    expect(asked).toEqual(['one', 'two', 'three'])
  })

  it('stops waiting for one of two calls when the other was the last answer', async () => {
    ask('nas')
    await pass()
    pending.get('nas')!.answer()
    await pass()
    const [answered, held] = [ask('nas', 'answered'), ask('nas', 'held')]
    await pass(1_000)
    pending.get('answered')!.answer()
    await pass(3_000)
    expect([answered.state, held.state]).toEqual(['answered', 'silent'])
  })

  it('keeps a place for a working computer when another one drops during two calls', async () => {
    for (const name of ['nas', 'office']) {
      ask(name)
      await pass()
      pending.get(name)!.answer()
      await pass()
    }
    for (const file of ['one', 'two']) ask('nas', file)
    await pass(3_000)
    for (const name of ['a', 'b']) ask(name)
    const working = ask('office', 'office again')
    await pass()
    expect([...pending.keys()]).toEqual(['one', 'two', 'office again'])
    pending.get('office again')!.answer()
    await pass()
    expect(working.state).toBe('office again')
    pending.get('one')!.fail()
    await pass()
    const early = ask('nas', 'early')
    await pass()
    expect(early.state).toBe('silent')
    pending.get('two')!.fail()
    await pass()
    ask('nas', 'later')
    await pass()
    expect([...pending.keys()]).toEqual(['a', 'b'])
  })

  it('does not repeat questions that nobody waits for', async () => {
    for (const file of ['one', 'two', 'three']) ask('a', file)
    ask('b')
    for (const file of ['c one', 'c two', 'c three']) ask('c', file)
    await pass(3_000)
    for (const file of ['one', 'b', 'c one']) {
      pending.get(file)!.fail()
      await pass(3_000)
    }
    expect(asked).toEqual(['one', 'b', 'c one'])
  })

  it('passes on a failure and asks the next question', async () => {
    const [missing, next] = [ask('nas', 'missing'), ask('nas', 'next')]
    await pass()
    pending.get('missing')!.fail()
    await pass()
    pending.get('next')!.answer()
    await pass()
    expect([missing.state, next.state]).toEqual(['missing failed', 'next'])
  })

  it('keeps one place free of computers that were silent before', async () => {
    for (const name of ['a', 'b']) ask(name)
    await pass(3_000)
    for (const name of ['a', 'b']) pending.get(name)!.fail()
    await pass()
    for (const name of ['a', 'b']) ask(name)
    const working = ask('nas')
    await pass()
    expect(asked).toEqual(['a', 'b', 'a', 'nas'])
    pending.get('nas')!.answer()
    await pass()
    expect(working.state).toBe('nas')
  })

  it('also keeps a place free of a computer that was silent before its turn came', async () => {
    for (const name of ['a', 'b', 'c']) ask(name)
    await pass(3_000)
    pending.get('a')!.fail()
    await pass()
    expect(asked).toEqual(['a', 'b', 'c'])
    await pass(3_000)
    pending.get('b')!.fail()
    await pass()
    ask('a', 'a again')
    ask('nas')
    await pass()
    expect(asked).toEqual(['a', 'b', 'c', 'nas'])
  })

  it('still finds a computer that came back while another stays offline', async () => {
    for (const name of ['a', 'b']) ask(name)
    await pass(3_000)
    for (const name of ['a', 'b']) pending.get(name)!.fail()
    await pass()
    for (const name of ['a', 'b']) ask(name)
    await pass(3_000)
    pending.get('a')!.fail()
    await pass()
    pending.get('b')!.answer()
    await pass()
    ask('a', 'a again')
    const back = ask('b', 'b again')
    await pass()
    pending.get('b again')!.answer()
    await pass()
    expect(back.state).toBe('b again')
  })

  it.each([
    ['\\\\NAS\\team\\work', 'win32', 'nas'],
    ['//nas/team', 'win32', 'nas'],
    ['\\\\?\\UNC\\nas\\team', 'win32', 'nas'],
    ['\\\\.\\UNC\\nas\\team', 'win32', 'nas'],
    ['C:\\work', 'win32', undefined],
    ['\\\\?\\C:\\work', 'win32', undefined],
    ['\\\\.\\C:\\work', 'win32', undefined],
    ['//?/C:/work', 'win32', undefined],
    ['//nas/team', 'darwin', undefined],
  ] as const)('knows which computer %s is on (%s)', (target, platform, computer) => {
    expect(networkComputer(target, platform)).toBe(computer)
  })
})
