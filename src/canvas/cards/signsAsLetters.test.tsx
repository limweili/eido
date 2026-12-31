// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react'
import { $createLineBreakNode, $createParagraphNode, $createTextNode, $getRoot, type LexicalEditor } from 'lexical'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './RichMarkdownEditor'
import { MarkdownCardEditor } from './MarkdownCardEditor'
import { migrateLegacyHighlights } from '../../graph/highlights'
import type { Card, SavedBoard } from '../../graph/types'
import { renderMarkdown } from '../../shared/markdown'

vi.mock('prismjs', () => ({ default: {} }))

type Field = HTMLElement & { __lexicalEditor: LexicalEditor }

let saved: string
let page: ReturnType<typeof render>
const onChange = vi.fn((next: string) => { saved = next })

async function open(markdown: string) {
  saved = markdown
  page = render(
    <MarkdownCardEditor
      markdown={markdown}
      placeholder="Write"
      ariaLabel="Note body"
      focusPoint={null}
      onChange={onChange}
      onBlur={vi.fn()}
    />,
  )
  await vi.waitFor(() => expect(page.container.querySelector('[data-editor-ready="true"]')).toBeTruthy())
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20) }) })
}

const field = () => page.container.querySelector<Field>('.markdown-card-editor-content')!

function addLine(words: string) {
  act(() => field().__lexicalEditor.update(() => {
    $getRoot().append($createParagraphNode().append($createTextNode(words)))
  }, { discrete: true }))
}

beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  onChange.mockClear()
})

afterEach(cleanup)

describe('an angle bracket in a Note', () => {
  it.each([
    '<b>a</b>',
    'a <u>b</u> c<br>',
    '<a href="data:x">a</a>',
    '<iframe src="https://example.com"></iframe>',
    '<iframe src="https://example.com" />',
    'a < b and c > d',
    'a <!-- b --> c',
    '<!-- b -->',
    '<https://example.com/a>',
    '<javascript:run>',
    '<Card>a</Card>',
    '**a <b>c</b>**',
  ])('is a letter, and stays when the user edits: %s', async (markdown) => {
    await open(markdown)
    const signs = markdown.replace(/\*\*/g, '')
    expect(field().textContent).toBe(signs)
    expect(field().querySelector('b, u, br:not(:only-child), iframe')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
    addLine('end')
    expect(saved).toBe(`${markdown}\n\nend`)
  })

  it('keeps the backslashes that the user typed before it', async () => {
    await open('One')
    addLine(String.raw`\<b> and \\<c>`)
    const text = saved
    cleanup()
    await open(text)
    expect(field().textContent).toBe(String.raw`One\<b> and \\<c>`)
  })

  it.each([
    ['a table', '| A |\n| - |\n| a <b> c |', 'a <b> c'],
    ['a list', '* a <b> c', 'a <b> c'],
  ])('is a letter in %s', async (_name, markdown, line) => {
    await open(markdown)
    expect(field().textContent).toContain(line)
    addLine('end')
    expect(saved).toContain(line)
  })

  it.each([
    ['in a list', '1. ```tsx\n   <App a={1} />\n   ```'],
    ['below it in a list', '1. ```tsx\n   <App a={1} />\n   ```\n\na <kbd>b</kbd>'],
    ['with a code in its language', '```\\&amp; \\&copy; & a==b\na == b\n```'],
    ['with backslashes', '* a\n\n  ```sh\n  grep "\\<word\\>" x\n  ```'],
  ])('does not change code or the text beside code: %s', async (_name, markdown) => {
    await open(markdown)
    expect(field().textContent).not.toContain('\\<App')
    addLine('end')
    for (const line of markdown.split('\n')) expect(saved).toContain(line)
  })

  it('keeps links and code unchanged beside it', async () => {
    const markdown = '`a <b>` and [c <d>](https://example.com/?a=1#b "e <f>") g'
    await open(markdown)
    expect(field().textContent).toBe('a <b> and c <d> g')
    addLine('end')
    expect(saved).toBe(`${markdown}\n\nend`)
  })

  it.each([
    String.raw`[a](\<b)`,
    '[a](https://example.com/?a<b)',
  ])('does not break an address: %s', async (markdown) => {
    await open(markdown)
    expect(field().querySelector('a')?.textContent).toBe('a')
    addLine('end')
    expect(saved).toBe(`${markdown}\n\nend`)
  })

  it('keeps an address with a space in the open Note', async () => {
    await open('[a](<my file.md>)')
    expect(field().textContent).toBe('[a](<my file.md>)')
  })
})

describe('an equals or & sign in a Note', () => {
  it.each([
    'x <= 3 and y = 4',
    '= 5',
    'a = b  \n= c',
    '**a** = **b**',
    '`a` = `b`',
    '# a = b',
    '* a = b',
    String.raw`==a \= b&c== = d`,
    String.raw`==a \= b== [==c \= d==](https://example.com/?a=1) = e`,
    '[https://example.com/?a=1&b=2](https://example.com/?a=1&b=2)',
    '[a&b](https://example.com/?a=1&b=2 "c&d")',
    'AT&T, a & b, c&',
    '[a&](https://example.com)amp; b',
    String.raw`\&amp; \&copy; \&#42; \&#x2A;`,
    String.raw`[a](https://example.com/?a=1\&copy;)`,
  ])('stays without a backslash when the user edits: %s', async (markdown) => {
    await open(markdown)
    expect(onChange).not.toHaveBeenCalled()
    addLine('end')
    expect(saved.replace(/\n+end$/, '')).toBe(markdown)
  })

  it('stays without a backslash in a table cell', async () => {
    await open('| A |\n| - |\n| a = b&c |')
    addLine('end')
    expect(saved).toContain('| a = b&c |')
  })

  it('loses the backslash that Eido saved before', async () => {
    await open(String.raw`x <\= 3 [a\&b](https://example.com/?a\=1\&b\=2)`)
    expect(field().textContent).toBe('x <= 3 a&b')
    addLine('end')
    expect(saved).toBe('x <= 3 [a&b](https://example.com/?a=1&b=2)\n\nend')
  })

  it.each([
    ['two signs', [['a ==b== c']]],
    ['three signs', [['a ===b=== c']]],
    ['four signs', [['a ====b==== c']]],
    ['signs only', [['====']]],
    ['a sign beside a highlight', [['a=='], ['b', 'highlight'], ['==c']]],
    ['signs at the edges of a highlight', [['a '], ['=b=', 'highlight'], [' c']]],
    ['a line of one sign', [['a\n=\nb']]],
    ['a line of signs', [['a\n===\nb']]],
    ['a line that starts with two signs', [['a\n== b']]],
    ['a highlight that starts with a sign', [['a '], ['=b', 'highlight'], [' c']]],
    ['two signs in two pieces', [['a='], ['=', 'highlight'], ['=b']]],
    ['codes', [['&amp; &copy; &#42; &#x2A; &x;']]],
    ['a code in two pieces', [['a&'], ['amp;', 'bold'], [' &'], ['#42', 'italic'], ['; &lt']]],
    ['signs beside bold signs', [['a='], ['=b=', 'bold'], ['=c']]],
  ] as const)('keeps typed letters and formatting in a Note that opens again: %s', async (_name, parts) => {
    await open('One')
    field().dispatchEvent(new KeyboardEvent('keydown', { key: '=', bubbles: true }))
    act(() => field().__lexicalEditor.update(() => {
      const paragraph = $createParagraphNode()
      for (const [words, format] of parts) {
        words.split('\n').forEach((line, index) => {
          if (index) paragraph.append($createLineBreakNode())
          const node = $createTextNode(line)
          if (format) node.toggleFormat(format)
          paragraph.append(node)
        })
      }
      $getRoot().append(paragraph)
    }, { discrete: true }))
    const shown = () => ({
      text: field().textContent,
      blocks: [...field().children].map(({ tagName }) => tagName),
      marks: [...field().querySelectorAll('mark')].map(({ textContent }) => textContent),
    })
    const before = shown()
    const text = saved
    cleanup()
    await open(text)
    expect(shown()).toEqual(before)
    addLine('end')
    expect(saved).toBe(`${text}\n\nend`)
  })

  it('keeps the color of a highlight with an equals sign on the closed Card', async () => {
    await open('a ==x = 3== b')
    addLine('end')
    expect(renderMarkdown(saved)).toBe('<p>a <mark>x = 3</mark> b</p>\n<p>end</p>')
  })

  it.each([
    ['x [a](https://example.com/?q=YWJj==) y', String.raw`x [a](https://example.com/?q=YWJj\=\=) y`],
    ['x [a](https://example.com/?q===b==&c=1) y', String.raw`x [a](https://example.com/?q\=\=\=b\=\=&c=1) y`],
    ['x [a](https://example.com "b == c ==d== = e") y', String.raw`x [a](https://example.com "b \=\= c \=\=d\=\= = e") y`],
    [String.raw`x [a](https://example.com/?a=1\&amp;b=2) y`, String.raw`x [a](https://example.com/?a=1\&amp;b=2) y`],
    [String.raw`x [a](https://example.com/?a=1\&copy;=2 "\&copy; & ==") y`, String.raw`x [a](https://example.com/?a=1\&copy;=2 "\&copy; & \=\=") y`],
  ])('keeps an address and a title as they are, also when the Board opens: %s', async (markdown, text) => {
    const link = () => {
      const { attributes } = field().querySelector('a')!
      return [attributes.getNamedItem('href')!.value, attributes.getNamedItem('title')?.value]
    }
    await open(markdown)
    const before = link()
    addLine('end ==b==')
    expect(saved).toBe(`${text}\n\nend \\=\\=b\\=\\=`)
    for (const round of ['second', 'third', 'fourth']) {
      const note: Card = { id: 'n1', kind: 'note', blocks: [{ id: 'b1', text: saved }], position: { x: 0, y: 0 } }
      const board = { cards: [note] } as SavedBoard
      expect(migrateLegacyHighlights(board).cards).toBe(board.cards)
      cleanup()
      await open(saved)
      expect(link()).toEqual(before)
      addLine(round)
      expect(saved.startsWith(`${text}\n\n`)).toBe(true)
      expect(saved.endsWith(`\n\n${round}`)).toBe(true)
    }
  })

  it('keeps the address when an agent writes the saved text back while the Note is open', async () => {
    const address = 'https://example.com/?q=YWJj=='
    const text = String.raw`[a](https://example.com/?q=YWJj\=\=)`
    await open(`[a](${address})`)
    addLine('one')
    for (const line of ['two', 'three']) {
      const written = `${line}\n\n${saved}`
      page.rerender(
        <MarkdownCardEditor markdown={written} placeholder="Write" ariaLabel="Note body" focusPoint={null} onChange={onChange} onBlur={vi.fn()} />,
      )
      await vi.waitFor(() => expect(field().textContent).toContain(line))
      expect(field().querySelector('a')!.getAttribute('href')).toBe(address)
      addLine('end')
      expect(saved).toBe(`${written}\n\nend`)
      expect(saved.split(text)).toHaveLength(2)
      expect(renderMarkdown(saved)).toContain(`href="${address}"`)
    }
  })

  it.each([
    [[['===b '], ['c', 'highlight']], String.raw`\=\=\=b ==c==`],
    [[['==*b '], ['c', 'highlight']], String.raw`\=\=\*b ==c==`],
    [[['*='], ['=b=', 'highlight']], String.raw`\*\===\=b\===`],
    [[['a = b ==c == '], ['d', 'highlight'], [' = e']], String.raw`a = b \=\=c \=\= ==d== = e`],
  ] as const)('does not mix letters with the signs of a highlight: %j', async (parts, text) => {
    await open('One')
    act(() => field().__lexicalEditor.update(() => {
      $getRoot().append($createParagraphNode().append(...parts.map(([words, format]) => (
        format ? $createTextNode(words).toggleFormat(format) : $createTextNode(words)
      ))))
    }, { discrete: true }))
    expect(saved).toBe(`One\n\n${text}`)
    cleanup()
    await open(saved)
    expect([...field().querySelectorAll('mark')].map(({ textContent }) => textContent))
      .toEqual(parts.flatMap(([words, format]) => (format ? [words] : [])))
  })

  it.each(([
    ['a Note', 'One', () => field()],
    ['a list', '* One', () => field()],
    ['a quote', '> One', () => field()],
    ['a list in a quote', '> * One', () => field()],
    ['a table cell', '| A |\n| - |\n| One |', () => field().querySelector<Field>('td [contenteditable="true"]')!],
  ] as const).flatMap(([place, markdown, target]) => [
    'a\n=\n=',
    'a\n=\n=\n=',
    'a\n=\n=\nb',
    'a\n=\n=\n=\nb',
    'a\n==\n=\nb',
    'a\n=\n==\n===\nb',
    'a\n=  \n= \n=',
    '=\n=\n=',
    'a\n=\nb\n=\n=',
    'a &&amp;&amp;&#42;&#x2A;&copy; && &&',
    'a =\n= b\n= c =',
  ].map((typed) => [place, typed, markdown, target] as const)))('keeps lines that the user types into %s: %j', async (_place, typed, markdown, target) => {
    await open(markdown)
    const lines = () => target().__lexicalEditor.getEditorState().read(() => $getRoot().getTextContent())
      .replace(/[^\S\n]+$/gm, '').trim()
    act(() => target().focus())
    target().dispatchEvent(new KeyboardEvent('keydown', { key: '=', bubbles: true }))
    act(() => target().__lexicalEditor.update(() => {
      const last = $getRoot().getAllTextNodes()[0].getParentOrThrow()
      typed.split('\n').forEach((line, index) => {
        if (index) last.append($createLineBreakNode())
        last.append($createTextNode(line))
      })
    }, { discrete: true }))
    const shown = `One${typed}`.replace(/ +$/gm, '')
    expect(lines()).toBe(shown)
    const kept = markdown.startsWith('|') ? `One${typed}`.replace(/\n/g, ' ') : shown
    const text = saved
    cleanup()
    await open(text)
    expect(field().querySelector('h1, h2, mark')).toBeNull()
    expect(lines()).toBe(kept)
    addLine('end')
    cleanup()
    await open(saved)
    expect(lines().replace(/\n+end$/, '')).toBe(kept)
  })
})
