// @vitest-environment jsdom
import { expect, it } from 'vitest'
import { markMentions } from '../canvas/cards/mentionTags'
import { linkLocalFiles, renderMarkdown } from './markdown'

const allowedAttributes: Record<string, Record<string, RegExp>> = {
  a: { href: /^(?!.*<\/(?:a|code)>)(?:(?:https?|mailto|tel|sms|eido):|(?![a-z][a-z\d+.-]*:))[^\0-\x20]+$/i, target: /^_blank$/ },
  th: { scope: /^col$/, 'data-align': /^(?:center|right)$/ },
  td: { 'data-align': /^(?:center|right)$/ },
  li: { class: /^task(?: done)?$/ },
  input: { type: /^checkbox$/, checked: /^$/, disabled: /^$/ },
  ol: { start: /^\d+$/ },
  span: { class: /^ask-mention$/, style: /^--e-ai:var\(--e-ai-1\)$/ },
}
const plainTags = new Set([
  'p', 'strong', 'em', 'del', 'mark', 'code', 'pre', 'hr', 'br', 'table', 'thead', 'tbody', 'tr',
  'ul', 'blockquote', 'label', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
])

function unexpectedHtml(html: string): string[] {
  const template = document.createElement('template')
  template.innerHTML = html
  return [...template.content.querySelectorAll('*')].flatMap((element) => {
    const tag = element.localName
    const allowed = allowedAttributes[tag]
    if (!allowed && !plainTags.has(tag)) return [tag]
    return [...element.attributes]
      .filter(({ name, value }) => !allowed?.[name]?.test(value))
      .map(({ name, value }) => `${tag} ${name}=${value}`)
      .concat(element.parentElement?.closest('a') && tag === 'a' ? ['a in a'] : [])
  })
}

const addressParts = ['<https://a.test/', 'https://b.test/', '[x](/b)', '[x](', ')', '`d`', '>', '/c', '"', '_', '\\', '|', '@ann']
const parts = [
  ...addressParts, '<', '[', '](', '`', '&quot;', '&#34;', '&#60;', '&', '\n', '**', '==', '~~', ' ', 'mailto:',
  '\0', '\u00000\u0000', '0', '# ', '- [x] ', '2. ', '> ', 'e.md', '\n| - | :-: |\n', '```\n',
]

function madeUpTexts(count: number, from: readonly string[]): string[] {
  let seed = 1
  const next = (limit: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % limit
  }
  return Array.from({ length: count }, () => (
    Array.from({ length: 2 + next(9) }, () => from[next(from.length)]).join('')
  ))
}

it('writes only the tags and attributes that it knows for any text', () => {
  const texts = [
    '<https://a.test/[x](/b)>',
    '<https://a.test/`c`>',
    '| <https://a.test/[x](/b)> | c |\n| - | -: |\n| d | <https://a.test/`c`> |',
    '- [x] <https://a.test/[x](/b)>',
    '[a `b`](/c"d) @ann',
    ...madeUpTexts(3_000, addressParts),
    ...madeUpTexts(3_000, parts),
  ]
  const unexpected = texts.flatMap((text) => [
    renderMarkdown(text),
    markMentions(renderMarkdown(linkLocalFiles(text)), 'ann=1'),
  ].flatMap(unexpectedHtml).map((found) => ({ text, found })))
  expect(unexpected).toEqual([])
})
