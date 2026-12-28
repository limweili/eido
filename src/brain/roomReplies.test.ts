import { describe, expect, it } from 'vitest'
import type { RoomMessage } from './askMode'
import { firstMatch, plainWords, readingOrder, replyExcerpt, replySelection, roomThreads, withReplyContext } from './roomReplies'

const root: RoomMessage = { id: 'a', role: 'user', text: '@all Plan a show', createdAt: '' }
const answer: RoomMessage = { id: 'b', role: 'speaker', text: 'A **good** time for the show.', createdAt: '', replyTo: { id: root.id } }
const other: RoomMessage = { id: 'else', role: 'user', text: 'Outside this thread', createdAt: '' }
const reply: RoomMessage = { id: 'c', role: 'user', text: '@Claude rewrite', createdAt: '', replyTo: { id: answer.id } }

describe('flat thread references', () => {
  it('links the actual trigger, even with interleaved work, across save and reopen', () => {
    const messages = JSON.parse(JSON.stringify([root, other, answer, reply]))
    const { threads, roots } = roomThreads(messages)
    expect(threads.get(root.id)).toEqual([root, answer, reply])
    expect(roots.get(reply.id)).toBe(root.id)
    expect(threads.has(other.id)).toBe(false)
    expect(messages.map((m: RoomMessage) => m.id)).toEqual(['a', 'else', 'b', 'c'])
  })

  it('selects a range across Markdown and can quote a previously seen parent in a resumed turn', () => {
    const link = replySelection(answer, 'A good time')!
    expect(replyExcerpt(answer, link)).toBe('A **good** time')
    const sent = { ...reply, replyTo: link }
    expect(withReplyContext([sent], [root, answer, sent])[0].text)
      .toBe('Replying to this excerpt (context only)\n> A **good** time\n\n@Claude rewrite')
    expect(replySelection(answer, 'unknown')).toBeUndefined()
    expect(sent.text).toBe('@Claude rewrite')
  })

  it('selects whole words only, and without stalling when a word repeats', () => {
    const near = { ...answer, text: 'A **good** timer, some good. A **good** time' }
    expect(replySelection(near, 'good time')).toEqual({ id: near.id, range: [33, 44] })
    expect(replySelection({ ...near, text: 'a **b** a **b**' }, 'a b')).toEqual({ id: near.id, range: [0, 5] })
    expect(replySelection(near, 'ood time')).toBeUndefined()
    expect(replySelection(near, 'good tim')).toBeUndefined()
    const repeated = { ...answer, text: '**a** '.repeat(60_000) }
    const start = performance.now()
    expect(replySelection(repeated, 'a '.repeat(30_000) + 'b')).toBeUndefined()
    const plain = { ...answer, text: 'a '.repeat(200_000) }
    expect(replySelection(plain, 'a '.repeat(50_000) + 'b ' + 'a '.repeat(50_000))).toBeUndefined()
    const table = { ...answer, text: '0\n'.repeat(120_000) + 'Total\n' + '0\n'.repeat(80_000) }
    expect(replySelection(table, '0 '.repeat(10) + 'Total ' + '0 '.repeat(80_000))?.range).toEqual([239_980, 400_005])
    expect(performance.now() - start).toBeLessThan(1_000)
  })

  it('finds the first match in every short text', () => {
    const texts = Array.from({ length: 2 ** 9 - 1 }, (_, i) => (i + 1).toString(2).slice(1))
    const wrong = texts.flatMap(text => texts.filter(wanted => wanted && firstMatch(text, wanted) !== text.indexOf(wanted)))
    expect(wrong).toEqual([])
    expect(firstMatch('00100010000', '0010000')).toBe(4)
  })

  it.each([
    ['one odd word near its start', 10, 5_990],
    ['one odd word in its middle', 3_000, 3_000],
    ['one odd word at its end', 6_000, 0],
  ])('finds repeated words with %s in few steps', (_, before, after) => {
    const row = (length: number) => Array<string>(length).fill('0')
    const wanted = [...row(before), 'Total', ...row(after)]
    for (const [source, found] of [[[...row(12_000), ...wanted], 12_000], [row(20_000), -1]] as const) {
      let steps = 0
      const counted = new Proxy(source, { get: (words, key) => { steps++; return Reflect.get(words, key) } })
      expect(firstMatch(counted, wanted)).toBe(found)
      expect(steps).toBeLessThan(6 * source.length)
    }
  })

  it('shortens a long parent without leaving half a link', () => {
    const long = { ...answer, text: 'Thanks, glad it was useful! If you share the page, open it in a browser first: ' +
      '[claude-5.6-reception-report.html](claude-5.6-reception-report.html), since nobody has checked it.' }
    expect(replyExcerpt(long)).toContain('first: claude-5.6-reception-report.html')
    expect(replyExcerpt(long)).not.toMatch(/[[\]()]/)
    expect(replyExcerpt(long).length).toBeLessThanOrEqual(120)
  })

  it.each([
    ['[a [b](c) ![d](e) [f] (g) [h](i', 'a [b d [f] (g) [h](i'],
    ['[a](b\n[c](d)', '[a](b\nc'],
    ['[a\n[b](c)', '[a\nb'],
    ['one\n\n # two\n\n  three\n1. **four**', 'one\ntwo\n\n  three\nfour'],
    ['[](a) [b]() ![c](d)', '[](a) b c'],
    ['1.5 million\n#tag\n-1\n>no', '1.5 million\n#tag\n-1\n>no'],
    ['> one\n- two\n* three\n+ four\n__five__ ~~six~~ `seven`', 'one\ntwo\nthree\nfour\nfive six seven'],
  ])('removes only complete Markdown from %j', (text, plain) => {
    expect(plainWords(text)).toBe(plain)
  })

  it.each(['[', '[a](', '\n', '\n '])('reads a long run of %j without stalling', mark => {
    const text = mark.repeat(120_000 / mark.length)
    const start = performance.now()
    expect(plainWords(text)).toBe(text)
    expect(performance.now() - start).toBeLessThan(1_000)
  })

  it('keeps broken, future, interrupted and private references out of the quote and thread', () => {
    for (const messages of [[reply], [reply, answer], [{ ...answer, streaming: true }, reply],
      [{ ...answer, provisional: true }, reply], [{ ...answer, error: 'failed' }, reply]]) {
      expect(roomThreads(messages).threads.size).toBe(0)
      expect(withReplyContext([reply], messages)[0].text).toBe(reply.text)
    }
  })
})

describe('messages sent to a busy AI', () => {
  const user = (id: string, to: string): RoomMessage => ({ id, role: 'user', text: to, createdAt: '' })
  const from = (id: string, participantId: string, replyTo: string, more?: Partial<RoomMessage>): RoomMessage =>
    ({ id, role: 'speaker', participantId, text: 'Answer', createdAt: '', replyTo: { id: replyTo }, ...more } as RoomMessage)
  const read = (messages: RoomMessage[]) => {
    const { messages: shown, held } = readingOrder(messages, m => new Set(m.text.split(' ')))
    return [shown.map(m => m.id).join(' '), Object.fromEntries([...held].map(([id, { on, over }]) => [id, over ? 'over' : on]))]
  }
  const live = { streaming: true }

  it('wait under the answer being written, then lead the answer that takes them up', () => {
    const [ask, q1, q2] = [user('ask', 'news'), user('q1', 'news'), user('q2', 'news')]
    expect(read([ask, q1, q2, from('a', 'news', 'ask', live)])).toEqual(['ask a q1 q2', { q1: ['news'], q2: ['news'] }])
    expect(read([ask, q1, q2, from('a', 'news', 'ask'), from('b', 'news', 'q2', live)])).toEqual(['ask a q1 q2 b', {}])
    expect(read([ask, q1, q2, from('a', 'news', 'ask'), from('b', 'news', 'q2')])).toEqual(['ask a q1 q2 b', {}])
  })

  it('stay where they were sent when someone free has started on them', () => {
    const start = [user('ask', 'news'), user('q', 'news claude')]
    expect(read([...start, from('c', 'claude', 'q'), from('a', 'news', 'ask', live)])).toEqual(['ask q c a', {}])
    expect(read([user('ask', 'news'), user('q', 'claude'), from('a', 'news', 'ask', live), from('c', 'claude', 'q', live)]))
      .toEqual(['ask q a c', {}])
  })

  it('wait for everyone they name, until the first of them is free', () => {
    const start = [user('ask', 'news claude'), user('q', 'news claude')]
    expect(read([...start, from('a', 'news', 'ask', live), from('c', 'claude', 'ask', live)]))
      .toEqual(['ask a c q', { q: ['news', 'claude'] }])
    expect(read([...start, from('a', 'news', 'ask'), from('c', 'claude', 'ask', live), from('b', 'news', 'q', live)]))
      .toEqual(['ask a c q b', {}])
  })

  it('say when the AI stopped before taking them up', () => {
    expect(read([user('ask', 'news'), user('q', 'news'), from('a', 'news', 'ask', { provisional: true })]))
      .toEqual(['ask a q', { q: [] }])
  })

  it('stay under the stopped answer when the person asks something new', () => {
    const start = [user('ask', 'news'), user('q', 'news'), from('a', 'news', 'ask', { provisional: true }), user('next', 'news')]
    expect(read([...start, from('b', 'news', 'next', live)])).toEqual(['ask a q next b', { q: 'over' }])
    expect(read([...start, from('b', 'news', 'next')])).toEqual(['ask a q next b', { q: 'over' }])
  })

  it('keep their place in a saved chat whoever joins or leaves later', () => {
    expect(read([user('ask', 'news claude'), user('q', 'news claude late'), from('a', 'news', 'ask'), from('c', 'claude', 'ask'),
      from('b', 'news', 'q'), from('d', 'claude', 'q')])).toEqual(['ask a c q b d', {}])
    expect(read([user('ask', 'news'), user('q', 'news'), from('c', 'claude', 'q'), from('a', 'news', 'ask'), from('b', 'news', 'q')]))
      .toEqual(['ask q c a b', {}])
    expect(read([user('ask', 'note'), user('q', 'note'), from('a', 'wire:1', 'ask', { noteId: 'note' }), from('b', 'wire:1', 'q', { noteId: 'note' })]))
      .toEqual(['ask a q b', {}])
  })
})
