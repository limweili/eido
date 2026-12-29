import { describe, expect, it } from 'vitest'
import type { RoomMessage } from './askMode'
import { firstMatch, plainWords, readingOrder, replyExcerpt, replySelection, roomThreads, shownExcerpt, withReplyContext } from './roomReplies'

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

  it('prefers whole words, and without stalling when a word repeats', () => {
    const near = { ...answer, text: 'A **good** timer, some good. A **good** time' }
    expect(replySelection(near, 'good time')).toEqual({ id: near.id, range: [33, 44] })
    expect(replySelection({ ...near, text: 'a **b** a **b**' }, 'a b')).toEqual({ id: near.id, range: [0, 5] })
    expect(replySelection(near, 'good times')).toBeUndefined()
    const repeated = { ...answer, text: '**a** '.repeat(60_000) }
    const start = performance.now()
    expect(replySelection(repeated, 'a '.repeat(30_000) + 'b')).toBeUndefined()
    const plain = { ...answer, text: 'a '.repeat(200_000) }
    expect(replySelection(plain, 'a '.repeat(50_000) + 'b ' + 'a '.repeat(50_000))).toBeUndefined()
    const table = { ...answer, text: '0\n'.repeat(120_000) + 'Total\n' + '0\n'.repeat(80_000) }
    expect(replySelection(table, '0 '.repeat(10) + 'Total ' + '0 '.repeat(80_000))?.range).toEqual([239_980, 400_005])
    expect(performance.now() - start).toBeLessThan(1_000)
  })

  it.each([
    ['`inline code` here', 'ode here', 'ode` here', 'ode here'],
    ['See [the site](https://a.test/b?c=d) now', 'See the site now', 'See [the site](https://a.test/b?c=d) now', 'See the site now'],
    ['See [the site](https://a.test/b_(c)) now', 'e site no', 'e site](https://a.test/b_(c)) no', 'e site no'],
    ['See **both** [the site](https://a.test) now', 'oth the si', 'oth** [the si', 'oth the si'],
    ['See **both** list[0] now', 'oth list[0', 'oth** list[0', 'oth list[0'],
    ['1. **One** a\n2. [Two](b) c', 'ne a\nTwo c', 'ne** a\n2. [Two](b) c', 'ne a\nTwo c'],
    ['- [x] **do**ne\n- [ ] next', 'done\nnext', 'do**ne\n- [ ] next', 'done\n[ ] next'],
    ['- [ ] **on**e\n- [x] next', 'e\nnext', 'e\n- [x] next', 'e\n[x] next'],
    ['**Ru**n:\n```js\nlet a\n```\n**th**en', 'n:\nlet a\nthe', 'n:\n```js\nlet a\n```\n**th**e', 'n:\njs\nlet a\n\nthe'],
    ['See **both** * now', 'oth * n', 'oth** * n', 'oth * n'],
    ['Use **the** `arr[0]` now', 'he arr[0]', 'he** `arr[0]', 'he arr[0]'],
    ['Use [0] **the** end', '[0] the e', '[0] **the** e', '[0] the e'],
    ['Use `x >= 5` **on**ce. Use `x > 5` **on**ce.', 'x > 5 onc', 'x > 5` **on**c', 'x > 5 onc'],
    ['Use `a === b` **on**ce. Use `a = b` **on**ce.', 'a = b onc', 'a = b` **on**c', 'a = b onc'],
    ['Use `a = b` **on**ce. Use `a === b` **on**ce.', 'a === b onc', 'a === b` **on**c', 'a === b onc'],
    ['See [x]() **b**c', '() bc', '() **b**c', '() bc'],
    ['==hi==gh ~~lo~~w \\*x', 'high low *x', 'hi==gh ~~lo~~w \\*x', 'hi==gh low \\*x'],
    ['a**bc**d\n\n## Two\n\n* e\n  + f', 'cd\n\nTwo\n\ne\nf', 'c**d\n\n## Two\n\n* e\n  + f', 'cd\nTwo\ne\nf'],
    ['> - a**bc**d\n> - e', 'cd\ne', 'c**d\n> - e', 'cd\n- e'],
    ['|a**bc**d|e|\n|---|:--|\n|f|g|', 'cd\te\nf\tg', 'c**d|e|\n|---|:--|\n|f|g', 'cd|e|\n|---|:--|\n|f|g'],
    ['a**bc**d | e', 'cd | e', 'c**d | e', 'cd | e'],
    ['See **both** list[0] and [the site](https://a.test)', 'oth list[0', 'oth** list[0', 'oth list[0'],
    ['See **both** *', 'oth *', 'oth** *', 'oth *'],
    ['See [0] **bo**th [the site](https://a.test) now', '[0] both the s', '[0] **bo**th [the s', '[0] both the s'],
    ['**Ru**n:\n```\n# first\n- two\n```', 'n:\n# first\n- two', 'n:\n```\n# first\n- two', 'n:\n\nfirst\ntwo'],
    ['one **two**\n\n---\n\n> three', 'wo\n\nthree', 'wo**\n\n---\n\n> three', 'wo\n\n---\nthree'],
    ['| **A** | B |\n|---|:---:|\n| c | d |', 'A\tB\nc', 'A** | B |\n|---|:---:|\n| c', 'A | B |\n|---|:---:|\n| c'],
    ['15 yz, 1.5 **y**z', '1.5 y', '1.5 **y', '1.5 y'],
    ['no table, no**tab**le', 'notab', 'no**tab', 'notab'],
    ['In 1987. We **sta**rted', '1987. We star', '1987. We **sta**r', 'We star'],
    ['a \ud83d\udc4d **b**c \ud83d\udc4e', '\ud83d\udc4d bc \ud83d\udc4e', '\ud83d\udc4d **b**c \ud83d\udc4e', '\ud83d\udc4d bc \ud83d\udc4e'],
  ])('quotes from %j the shown text %j', (text, selected, source, shown) => {
    const message = { ...answer, text }
    const link = replySelection(message, selected)!
    expect(replyExcerpt(message, link)).toBe(source)
    expect(shownExcerpt(message, link)).toBe(shown)
  })

  it.each([
    ['See [the site](https://a.test) now', 'e site https'],
    ['See **both** now', 'other'],
    ['x-1 **y**z', 'x1 y'],
    ['See **both** now', '](both, x)'],
    ['Call `run[0](1)` before. Call `run[0](2)` before.', 'run[0](2) befo'],
    ['Call `run[0](12)` before. Call `run[0](1)` before.', 'run[0](1) befo'],
    ['See **both** now', '*\n```zz'],
    ['See * **bo**th now', '* both'],
    ['x**y**z [c](d*) d, e', 'yz c d*'],
    ['See **both** now', 'oth _'],
    ['See ab **c**d. See a_b **c**d.', 'a_b cd'],
    ['**Ru**n:\n```\n# a\n```\nthen\n\n**Ru**n:\n```\n- a\n```', 'un:\n- a'],
    ['See **both** now', '**\n**'],
  ])('finds nothing in %j for %j', (text, selected) => {
    expect(replySelection({ ...answer, text }, selected)).toBeUndefined()
  })

  it.each([
    5, null, 'ab', [], [0], [0, 5, 6], [0, '5'], [0.5, 5], [-1, 5], [5, 5], [5, 0], [0, 999], [0, { toString: 1, valueOf: 1 }],
  ])('shows the start of the message for the broken range %j', range => {
    const message = { ...answer, text: 'See [the site](https://a.test) now' }
    const link = { id: message.id, range } as unknown as Parameters<typeof shownExcerpt>[1]
    expect(shownExcerpt(message, link)).toBe('See the site now')
  })

  it.each([' ', '\n', '](', '[a](', '](a(b)', '\n- ', '\n1. ', '\n```', '|', '*'])('searches a long run of %j without stalling', mark => {
    const text = 'a ' + mark.repeat(400_000 / mark.length) + '\n**wo**rd'
    const start = performance.now()
    expect(replySelection({ ...answer, text }, 'zord')).toBeUndefined()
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
