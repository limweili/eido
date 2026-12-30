// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react'
import { $getRoot, $isElementNode, type LexicalEditor, type LexicalNode } from 'lexical'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import './RichMarkdownEditor'
import { MarkdownCardEditor } from './MarkdownCardEditor'

vi.mock('prismjs', () => ({ default: {} }))
vi.mock('../../shared/markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../shared/markdown')>()
  return {
    ...actual,
    neutralizeUnsafeMarkdownLinks: (markdown: string) => (
      isEscapedBefore ? actual.neutralizeUnsafeMarkdownLinks(markdown) : markdown
    ),
    neutralizeMarkdownAngles: (markdown: string) => (
      isEscapedBefore ? actual.neutralizeMarkdownAngles(markdown) : markdown
    ),
  }
})

type Field = HTMLElement & { __lexicalEditor: LexicalEditor }

let isEscapedBefore: boolean
let page: ReturnType<typeof render>
const onChange = vi.fn()

async function open(markdown: string) {
  page = render(
    <MarkdownCardEditor markdown={markdown} placeholder="Write" ariaLabel="Note body" focusPoint={null} onChange={onChange} onBlur={vi.fn()} />,
  )
  await vi.waitFor(() => expect(page.container.querySelector('[data-editor-ready="true"]')).toBeTruthy())
}

const field = () => page.container.querySelector<Field>('.markdown-card-editor-content')!

function kinds(node: LexicalNode): string[] {
  return [node.getType(), ...($isElementNode(node) ? node.getChildren().flatMap(kinds) : [])]
}

const kindsInNote = () => field().__lexicalEditor.getEditorState().read(() => kinds($getRoot()))

beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  isEscapedBefore = false
  onChange.mockClear()
})

afterEach(cleanup)

describe('a Note in the formatted editor', () => {
  it.each([
    ['[click](data:text/html,hello)', '[click](data:text/html,hello)'],
    ['[click](javascript:run)', '[click](javascript:run)'],
    ['[click](file:///c:/a.txt)', '[click](file:///c:/a.txt)'],
    ['[**click** now](data:x)', '[click now](data:x)'],
    ['[click](data:x "title")', '[click](data:x "title")'],
    ['- [click](data:x)', '[click](data:x)'],
    ['# [click](data:x)', '[click](data:x)'],
  ])('shows an unsafe link as letters when no earlier step stopped it: %s', async (markdown, letters) => {
    await open(markdown)
    expect(field().textContent).toBe(letters)
    expect(field().querySelector('a')).toBeNull()
    expect(kindsInNote()).not.toContain('link')
  })

  it.each([
    '<b>a</b>',
    '<a href="data:x">a</a>',
    '<iframe src="https://example.com"></iframe>',
    '<iframe src="https://example.com" />',
    'a < b and c > d',
    'a <!-- b --> c',
    '<!-- b -->',
    '<https://example.com/a>',
    '<Card>a</Card>',
  ])('shows angle brackets as letters when no earlier step stopped them: %s', async (markdown) => {
    await open(markdown)
    expect(field().textContent).toBe(markdown)
    expect(kindsInNote().filter((kind) => !['root', 'paragraph', 'text', 'autolink'].includes(kind))).toEqual([])
  })

  it('keeps the format around an unsafe link', async () => {
    await open('**a [b](data:x) c**')
    expect(field().querySelector('strong')?.textContent).toBe('a [b](data:x) c')
  })

  it('shows an unsafe link in a table as letters', async () => {
    await open('| A |\n| - |\n| [click](data:x) |')
    await vi.waitFor(() => expect(field().querySelector('td [contenteditable]')?.textContent).toBe('[click](data:x)'))
    expect(field().querySelector('a')).toBeNull()
  })

  it.each([
    'https://example.com/a', 'mailto:a@example.com', '/a', '#a', 'a.md', '',
  ])('keeps other links: %s', async (address) => {
    isEscapedBefore = true
    await open(`[a](${address})`)
    expect(field().textContent).toBe('a')
    expect(kindsInNote()).toContain('link')
  })
})
