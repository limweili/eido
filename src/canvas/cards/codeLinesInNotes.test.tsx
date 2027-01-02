// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react'
import { $isCodeBlockNode } from '@mdxeditor/editor'
import { $createParagraphNode, $createTextNode, $getRoot, $isElementNode, type LexicalEditor, type LexicalNode } from 'lexical'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './RichMarkdownEditor'
import { MarkdownCardEditor } from './MarkdownCardEditor'

vi.mock('prismjs', () => ({ default: {} }))

type Field = HTMLElement & { __lexicalEditor: LexicalEditor }

let saved: string
let page: ReturnType<typeof render>
const onChange = vi.fn((next: string) => { saved = next })

async function open(markdown: string) {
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
  await vi.waitFor(() => expect(page.container.querySelector('[data-editor-ready="true"]')).toBeTruthy(), { timeout: 10_000 })
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20) }) })
}

const editor = () => page.container.querySelector<Field>('.markdown-card-editor-content')!.__lexicalEditor

const codeIn = (node: LexicalNode): string[] => (
  $isCodeBlockNode(node) ? [node.getCode()] : $isElementNode(node) ? node.getChildren().flatMap(codeIn) : []
)

const shownCode = () => editor().getEditorState().read(() => codeIn($getRoot()))

async function editAndOpenAgain(words: string) {
  act(() => editor().update(() => {
    $getRoot().append($createParagraphNode().append($createTextNode(words)))
  }, { discrete: true }))
  expect(saved).toContain(words)
  cleanup()
  await open(saved)
}

const body = [
  'x: 1', '  y: 2', '', 'z', '', '', '', '\u200b', '- a', '1. b', '> c', '# d', '---', '| p | q |', '| - | - |', 'r | s', 'a\\', '\\- e', '<App />',
]

const note = (sign: string, fence: string, lines: readonly string[]) => {
  const indent = sign.replace(/[^>]/g, ' ')
  return [
    `${sign}${fence}js`,
    ...[...lines, fence].map((line) => `${indent}${line}`.trimEnd()),
    '',
    'after',
  ].join('\n')
}

beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  onChange.mockClear()
})

afterEach(cleanup)

describe('code in a Note keeps its lines when the user edits another line', () => {
  it.each(['', '- ', '* ', '+ ', '1. ', '10. ', '1) ', '-   ', '- - ', '1. - ', '- 1. ', '> ', '> - ', '> 1. '].flatMap((sign) => [
    [sign, '```', body],
    [sign, '~~~', body],
    [sign, '````', [...body, '```', 'f']],
    [sign, '~~~~', [...body, '~~~', '```']],
  ] as const))('after "%s" and %s', async (sign, fence, lines) => {
    const code = [lines.join('\n')]
    await open(note(sign, fence, lines))
    expect(shownCode()).toEqual(code)
    expect(onChange).not.toHaveBeenCalled()
    await editAndOpenAgain('one')
    expect(shownCode()).toEqual(code)
    await editAndOpenAgain('two')
    expect(shownCode()).toEqual(code)
  })

  it('opens a Note as plain text when its code would lose lines', async () => {
    const markdown = '> 1.\ta\n>     > ```\n>     > b\n>     > c\n>     > ```'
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
    await vi.waitFor(() => expect(page.container.querySelector('textarea')?.value).toBe(markdown), { timeout: 10_000 })
    expect(onChange).not.toHaveBeenCalled()
  })

  it.each([
    ['in the item of a nested list', '- a\n  - b\n    ```js\n    x: 1\n    y: 2\n    ```\n  - c', ['x: 1\ny: 2']],
    ['between items', '1. ```js\n   x: 1\n   y: 2\n   ```\n2. c\n\n**bold <b>x</b>**', ['x: 1\ny: 2']],
    ['without an end, before other text', '- ```js\n  x: 1\n  y: 2\nafter\nit', ['x: 1\ny: 2']],
    ['in a quote in an item, before text in the quote', '- > ```\n  > x: 1\n  > y: 2\n  > ```\n  > after', ['x: 1\ny: 2']],
    ['in an item, before a web address', '* ~~~\n  x: 1\n  y: 2\n  ~~~\n\nsee https://example.com/?a=1&b=2 now', ['x: 1\ny: 2']],
    ['in two items', '- ```\n  a\n  b\n  ```\n- ```\n  c\n  d\n  ```', ['a\nb', 'c\nd']],
  ])('%s', async (_name, markdown, code) => {
    await open(markdown)
    expect(shownCode()).toEqual(code)
    expect(onChange).not.toHaveBeenCalled()
    await editAndOpenAgain('one')
    expect(shownCode()).toEqual(code)
    await editAndOpenAgain('two')
    expect(shownCode()).toEqual(code)
  })
})
