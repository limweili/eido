import { expect, it } from 'vitest'
import { renderMarkdown } from '../../shared/markdown'
import { markMentions, mentionTags, splitMentions } from './mentionTags'

const from = ['News-Reporter', 'Claude', 'Reporter', 'Codex']
const to = ['News-Reporter', 'Claude', 'News-Reporter', 'Codex']
const here = ['News-Reporter', 'Claude']
const tags = (text: string, sender?: string) => mentionTags(text, from, to, here, sender)
const marked = (text: string, sender?: string) =>
  [...markMentions(renderMarkdown(text), tags(text, sender)).matchAll(/<span class="ask-mention"([^>]*)>(.*?)<\/span>/g)].map(m => [m[2], m[1].trim()])

it('marks each tag that reaches someone, in that AI’s colour', () => {
  expect(marked('**Done.** @News-Reporter the findings are ready. Thanks, @Claude!')).toEqual([
    ['@News-Reporter', 'style="--e-ai:var(--e-ai-0)"'], ['@Claude', 'style="--e-ai:var(--e-ai-1)"'],
  ])
  expect(marked('Over to **@Claude**.')).toHaveLength(1)
  expect(marked('@all please check')).toEqual([['@all', '']])
  expect(marked('@Codex left us a note')).toEqual([['@Codex', '']])
})

it('leaves alone anything that asks nobody', () => {
  for (const text of ['Email me@Claude', 'Run `@Claude` first', '```\n@Claude\n```', '> @Claude said so',
    'See [@Claude](https://example.com)', 'She wrote "@Claude go"', 'Install @types/node', 'Ask @Someone']) {
    expect(marked(text), text).toEqual([])
  }
  for (const text of ['Run `@Claude`', '> @Claude said so', 'See [@Claude](https://example.com)', 'She wrote "@Claude go"',
    'Read @Claude.md', '“@Claude go”']) {
    expect(marked('@Claude hello.\n\n' + text), text).toHaveLength(1)
    expect(splitMentions('@Claude hello. ' + text.replace(/^> .*|\[.*/, ''), tags('@Claude hello.')).colors, text).toHaveLength(1)
  }
  expect(marked('I am @Claude and I ask @News-Reporter', 'Claude').map(m => m[0])).toEqual(['@News-Reporter'])
})

it('keeps every character of the message', () => {
  const text = '@Claude, a <b> & "c" @News-Reporter'
  expect(splitMentions(text, tags(text)).parts.join('')).toBe(text)
  const html = renderMarkdown(text)
  expect(markMentions(html, tags(text)).replace(/<\/?span[^>]*>/g, '')).toBe(html.replace(/<\/?span[^>]*>/g, ''))
})

it.each(['“', '‘'])('marks tags beside a long run of %s without stalling', quote => {
  const start = performance.now()
  const text = `${quote}@Claude${quote === '“' ? '”' : '’'} ${quote.repeat(30_000)} @Claude`
  const { parts } = splitMentions(text, 'Claude=0')
  expect([parts.length, parts[1], parts.join('') === text]).toEqual([3, '@Claude', true])
  expect(performance.now() - start).toBeLessThan(1_000)
})
