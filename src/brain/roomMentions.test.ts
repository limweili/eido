import { describe, expect, it } from 'vitest'
import { addressedTranscript, renameMentions, roomAddresses, roomAliases, roomGuidance, roomMentions } from './roomMentions'

const team = roomAddresses([
  { id: 'a', provider: 'codex', model: 'default' },
  { id: 'b', provider: 'claude-code', model: 'opus' },
  { id: 'c', model: 'mistralai/mistral-small' },
], [], 'openrouter')

describe('what a mentioned AI reads', () => {
  it('names the AI once and ties the current message to the conversation', () => {
    const rules = roomGuidance(team, 'a')
    expect(rules).toContain('You are @Codex in a group chat with the user and @Claude, @mistral-small.')
    expect(rules.match(/@Codex/g)).toHaveLength(1)
    expect(rules).toContain('The current message continues it, so read words like “that”, “it” or “the news” as what was being discussed.')
    expect(rules).toContain('Act only on the current message addressed to you')
    expect(rules).toContain('without introducing yourself or bringing up the group')
    expect(rules).not.toMatch(/passive|Eido|default|opus/)
  })

  it('presents earlier messages as the conversation the request belongs to', () => {
    const parts = addressedTranscript([
      { id: '1', role: 'user', text: 'What about the 5.6 launch?', createdAt: '' },
      { id: '2', role: 'speaker', participantId: 'b', text: 'It looks strong.', createdAt: '' },
      { id: '3', role: 'user', text: '@Codex can you look up the news?', createdAt: '' },
    ], team, ['3'])
    expect(parts).toEqual({
      conversation: 'User: What about the 5.6 launch?\n\n@Claude: It looks strong.',
      task: 'Addressed to you now\nUser: @Codex can you look up the news?',
    })
  })
})

describe('flat mentions', () => {
  it('uses exact public handles anywhere in the message, with no implied order', () => {
    const { targets } = roomMentions('Can @CoDeX, @Claude and **@mistral-small** check? @Codex.', team)
    expect([...targets]).toEqual(['a', 'b', 'c'])
    expect(roomMentions('Hey @all @Claude', team).targets).toEqual(targets)
    expect([...roomMentions('Hey @All @Claude', team, 'b').targets]).toEqual(['a', 'c'])
    expect([...roomMentions('@CodexPlus and @all-hands', team).unknown]).toEqual(['CodexPlus', 'all-hands'])
  })

  it('uses the current Card provider for the default participant after switching AIs', () => {
    const addresses = roomAddresses([{ id: 'default', provider: 'codex', model: 'opus' }], [], 'claude-code')
    expect(addresses[0].name).toBe('Claude')
    expect([...roomMentions("It's new. @Claude let's go", addresses).targets]).toEqual(['default'])
  })

  it('gives an untitled Card its own name for the person, and never to the others', () => {
    const seats = ['a', 'b', 'c', 'd'].map(id => ({ id, noteId: id, provider: 'codex' as const, model: 'x' }))
    const addresses = roomAddresses(seats, [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd', title: 'Artist' }], 'codex')
    const names = addresses.map(a => a.name)
    const aliases = roomAliases(addresses, ['Youre a horse', 'Youre a horse', 'Ship the desktop app on Friday morning…', undefined])
    expect(aliases).toEqual(['Youre-a-horse', 'Youre-a-horse-2', 'Ship-the-desktop-app-on', 'Artist'])
    const kept = renameMentions('@youre-a-horse ask @Youre-a-horse-2, not me@youre-a-horse', aliases, names)
    expect(kept).toBe('@Codex ask @Codex-2, not me@youre-a-horse')
    expect([...roomMentions(kept, addresses).targets]).toEqual(['a', 'b'])
    expect(renameMentions('Thanks @Codex and @Artist.', names, aliases)).toBe('Thanks @Youre-a-horse and @Artist.')
  })

  it('never gives two participants the same name', () => {
    const addresses = roomAddresses([{ id: 'a', noteId: 'a', provider: 'codex', model: 'x' }, { id: 'b', provider: 'claude-code', model: 'y' }], [{ id: 'a' }], 'codex')
    expect(roomAliases(addresses, ['Claude', undefined])).toEqual(['Claude-Card', 'Claude'])
    expect(roomAliases(addresses, ['all', undefined])).toEqual(['all-2', 'Claude'])
    expect(roomAliases(addresses, ['🐴', undefined])).toEqual(['Codex', 'Claude'])
  })

  it('keeps the all token reserved, same-model seats distinct and private text out of names', () => {
    const addresses = roomAddresses([
      { id: 'a', noteId: 'note', model: 'a' },
      { id: 'b', model: 'b' },
      { id: 'c', noteId: 'all', model: 'c' },
    ], [{ id: 'note' }, { id: 'all', title: 'ALL' }], 'codex')
    expect(addresses.map(p => p.name)).toEqual(['Codex-2', 'Codex', 'ALL-2'])
    expect([...roomMentions('@codex-2', addresses).targets]).toEqual(['a'])
    expect(roomMentions('@all', addresses).targets.size).toBe(3)
    expect([...roomMentions('@Codex', addresses).targets]).toEqual(['b'])
  })

  it.each([
    "Someone said 'please tell @all now'.",
    '<blockquote>try @Codex now</blockquote> <pre>and @all go</pre>',
    'alex@codex.com @claude.example https://site.test/@all',
    '`@Codex` says “please ask @all”',
    '> @all answer this\n> @Claude now',
    '~~~js\n@Claude go\n~~~',
    '```\n@all\n```',
    '[see @Claude](https://example.test) <!-- @all -->',
    '\\\\@all and \"@codex hello\"',
  ])('does not turn examples and quotations into requests (%s)', text => {
    expect(roomMentions(text, team).targets.size).toBe(0)
  })

  it.each([
    ['“one” “two @Codex', 'a'],
    ['‘one’ ‘two @Codex', 'a'],
    ['“ask @Codex now” @Claude “', 'b'],
    ['‘ask @Codex now’ @Claude ‘', 'b'],
    ['<b @Codex> @Claude <', 'b'],
    ['<b\n@Codex > @Claude', 'ab'],
    ['@Codex<> @Claude', 'b'],
    ['x > <!-- @Codex', ''],
    ['x <pre @Codex', 'a'],
    ['x <pre>@Codex', ''],
    ['[one] [two @Codex](three) @Claude', 'b'],
    ['[one\n@Codex](two) @Claude', 'ab'],
    ['[one @Codex] (two)', 'a'],
    ['[one](two @Codex', 'a'],
    ['[one](two\n@Codex)', 'a'],
    ['x ``one @Codex `` @Claude', 'b'],
    ['x ``one @Codex ` @Claude', 'ab'],
    ['x ```one @Codex ` @Claude', 'b'],
    ['“one” “ask @Codex now”', ''],
    ['‘one’ ‘ask @Codex now’', ''],
    ['“@Codex', ''],
    ['<@Codex', ''],
    ['x > y <pre>ask @Codex </pre>', ''],
    ['“</pre>@Codex', 'a'],
    ['“‘’@Codex', 'a'],
    ['</pre>@Codex', 'a'],
    ['[]()@Codex', 'a'],
    ['[one <!-- @Codex -->] x', ''],
    ['<a <!-- @Codex\n--> x', ''],
    ['[a](b <!-- @Codex\n)', ''],
    ['[<!--](x) @Codex', 'a'],
    ['<x @Codex\ny>', 'a'],
    ['[] @Codex](x)', 'a'],
    ['] [one](@Codex)', ''],
    ['[a) b](c @Codex)', ''],
    ['http://a.test/x,@Codex', ''],
    ['HTTPS://a.test/x,@Codex', ''],
    ['`one\n@Codex ` x', ''],
  ])('reads marks that close and marks that do not (%s)', (text, targets) => {
    expect([...roomMentions(text, team).targets].join('')).toBe(targets)
  })

  it.each([
    ['“', 30_000],
    ['‘', 30_000],
    ['[', 300_000],
    ['<', 80_000],
    ['<pre ', 120_000],
    ['[a](', 120_000],
    ['`', 240_000],
  ])('reads a long run of %s without stalling', (mark, length) => {
    const start = performance.now()
    expect([...roomMentions(`@Codex ${mark.repeat(length / mark.length)}${'x'.repeat(length)}`, team).targets]).toEqual(['a'])
    expect(performance.now() - start).toBeLessThan(1_000)
  })

  it.each(['“', '‘', '<'])('reads no name that runs into an unclosed %s', mark => {
    expect([...roomMentions(`@Nobody${mark}`, team).unknown]).toEqual([])
  })

  const accents = '\u0301'.repeat(40)

  it.each([
    [`a${'\u0301'.repeat(31)} @Codex`, 'a'],
    ['\uff20Codex hi', ''],
    [`<${accents} @Codex>`, ''],
    [`<${accents}\u0338 @Codex >`, 'a'],
    [`<${accents}${accents}\u0338 @Codex >`, 'a'],
    [`<${accents}\u0591\u0338 @Codex >`, 'a'],
    [`<${accents}\u302e\u0338 @Codex >`, 'a'],
    [`<${accents}\u{1d185}\u{1d186}\u0338 @Codex >`, 'a'],
    [`<\u0338\u0334${accents}\u0338 @Codex >`, 'a'],
    [`<\u0334\u0338${accents} @Codex >`, ''],
    [`<\u20d2\u0338${accents} @Codex >`, ''],
  ])('reads a mark with a long run of accents as before (%j)', (text, targets) => {
    expect([...roomMentions(text, team).targets].join('')).toBe(targets)
  })

  it('reads names with accents, but not a name with accents left over', () => {
    expect([...roomMentions('@Rene\u0301 hi', [{ id: 'r', name: 'Ren\u00e9' }]).targets]).toEqual(['r'])
    expect([...roomMentions('@a\u0323\u0302 hi', team).unknown]).toEqual(['\u1ead'])
    expect(roomMentions(`@Nobody${accents} @a${'\u0302'.repeat(40)} hi`, team).unknown.size).toBe(0)
  })

  it.each(['\u0301\u0316', '\u0591\u05b0'])('reads a long run of the accents %j without stalling', pair => {
    const start = performance.now()
    expect([...roomMentions(`a${accents} a${pair.repeat(50_000)} @Codex`, team).targets]).toEqual(['a'])
    expect(performance.now() - start).toBeLessThan(1_000)
  })

  it('reads millions of accents in one run without an error', () => {
    expect([...roomMentions(`@Codex a${'\u0301'.repeat(6_000_000)}`, team).targets]).toEqual(['a'])
  })

  it('reads many opening quotes of one kind before a closing quote of the other', () => {
    const start = performance.now()
    expect([...roomMentions(`@Codex ${'“'.repeat(30_000)}’ ${'‘'.repeat(30_000)}`, team).targets]).toEqual(['a'])
    expect([...roomMentions(`@Codex ${'‘'.repeat(30_000)}” ${'“'.repeat(30_000)}`, team).targets]).toEqual(['a'])
    expect(performance.now() - start).toBeLessThan(1_000)
  })
})
