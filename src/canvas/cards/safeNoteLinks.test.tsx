// @vitest-environment jsdom

import { $createAutoLinkNode, $createLinkNode, $isLinkNode } from '@lexical/link'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import {
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
  type TextNode,
} from 'lexical'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { words } from '../../shared/words'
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
  }
})

type Field = HTMLElement & { __lexicalEditor: LexicalEditor }

let isEscapedBefore: boolean
let saved: string
const onChange = vi.fn()
const onBlur = vi.fn()
let page: ReturnType<typeof render>

const noteEditor = (markdown: string) => (
  <MarkdownCardEditor
    markdown={markdown}
    placeholder="Write"
    ariaLabel="Note body"
    focusPoint={null}
    onChange={(next) => {
      saved = next
      onChange(next)
      page.rerender(noteEditor(next))
    }}
    onBlur={onBlur}
  />
)

const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20) }) })

async function open(markdown: string) {
  saved = markdown
  page = render(noteEditor(markdown))
  await vi.waitFor(() => expect(page.container.querySelector('[data-editor-ready="true"]')).toBeTruthy(), { timeout: 10_000 })
  await settle()
}

const field = () => page.container.querySelector<Field>('.markdown-card-editor-content')!
const cell = () => field().querySelector<Field>('td:not([data-tool-cell]) [contenteditable="true"]')!

function nodes(node: LexicalNode): LexicalNode[] {
  return [node, ...($isElementNode(node) ? node.getChildren().flatMap(nodes) : [])]
}

const read = <T,>(target: Field, get: () => T) => target.__lexicalEditor.getEditorState().read(get)
const addresses = (target = field()) => read(target, () => (
  nodes($getRoot()).filter($isLinkNode).map((link) => link.getURL())
))

function change(target: Field, edit: () => void) {
  act(() => target.__lexicalEditor.update(edit, { discrete: true }))
}

async function typeAtEnd(target: Field, letters: string) {
  act(() => target.focus())
  change(target, () => { $getRoot().selectEnd() })
  for (const letter of letters) {
    fireEvent.keyDown(target, { key: letter })
    change(target, () => { $getSelection()!.insertText(letter) })
    await settle()
  }
}

async function paste(copied: Record<string, string>) {
  act(() => field().focus())
  change(field(), () => { $getRoot().selectEnd() })
  fireEvent.paste(field(), {
    clipboardData: { getData: (kind: string) => copied[kind] ?? '', types: Object.keys(copied), files: [], items: [] },
  })
  await settle()
}

beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  vi.stubGlobal('DragEvent', class DragEvent extends Event {})
  vi.stubGlobal('ClipboardEvent', class ClipboardEvent extends Event {})
  isEscapedBefore = false
  onChange.mockClear()
  onBlur.mockClear()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('an unsafe link in a Note', () => {
  it.each([
    ['[click](data:text/html,hello)', '[click](data:text/html,hello)'],
    ['[click](javascript:run)', '[click](javascript:run)'],
    ['[click](JavaScript:run)', '[click](JavaScript:run)'],
    ['[click](file:///c:/a.txt)', '[click](file:///c:/a.txt)'],
    ['[click](java&#115;cript:run)', '[click](javascript:run)'],
    ['[**click** now](data:x)', '[click now](data:x)'],
    ['[click](data:x "title")', '[click](data:x "title")'],
    ['- [click](data:x)', '[click](data:x)'],
    ['# [click](data:x)', '[click](data:x)'],
  ])('is shown as letters when no earlier step stopped it: %s', async (markdown, letters) => {
    await open(markdown)
    expect(field().textContent).toBe(letters)
    expect(addresses()).toEqual([])
  })

  it.each([
    '[click](<java script:run>)',
    '[click](<java&#9;script:run>)',
    '[click][1]\n\n[1]: data:x',
    '[click]\n\n[click]: javascript:run',
    '![click](data:x)',
    '<javascript:run>',
    '[![click](https://example.com/a.png)](data:x)',
  ])('is no link in any other form: %s', async (markdown) => {
    await open(markdown)
    expect(page.container.querySelector('img, a:not([href^="https://example.com/"])')).toBeNull()
    if (field()) expect(addresses()).toEqual([])
    else expect(page.container.querySelector('textarea')!.value).toBe(markdown)
  })

  it('keeps the format around it', async () => {
    await open('**a [b](data:x) c**')
    expect([...field().querySelectorAll('strong')].map(({ textContent }) => textContent).join('')).toBe('a [b](data:x) c')
  })

  it('does not take the format of its words', async () => {
    await open('[**click** now](data:x)')
    expect([...field().querySelectorAll('strong')].map(({ textContent }) => textContent)).toEqual(['click'])
  })

  it('is shown as letters in a table', async () => {
    await open('| A |\n| - |\n| [click](data:x) |')
    expect(cell().textContent).toBe('[click](data:x)')
    expect(addresses(cell())).toEqual([])
  })

  it('is shown as letters when an agent writes it into the open Note', async () => {
    await open('One')
    page.rerender(noteEditor('One\n\n[click](data:x)'))
    await settle()
    expect(field().textContent).toBe('One[click](data:x)')
    expect(addresses()).toEqual([])
  })

  it('stays letters when the user pastes it', async () => {
    isEscapedBefore = true
    await open('One')
    await paste({ 'text/plain': ' [click](data:x) [ok](https://example.com)' })
    expect(field().textContent).toContain('[click](data:x) ok')
    expect(addresses()).toEqual(['https://example.com'])
  })

  it('stays letters when the user pastes a part of a web page', async () => {
    isEscapedBefore = true
    await open('One')
    await paste({ 'text/html': '<p><a href="javascript:run"><b>click</b> now</a> <a href="https://example.com">ok</a></p>' })
    expect(field().textContent).toContain('[click now](javascript:run) ok')
    expect([...field().querySelectorAll('strong')].map(({ textContent }) => textContent)).toEqual(['click'])
    expect(addresses()).toEqual(['https://example.com'])
  })

  it.each([
    ['a Note', 'One', () => field()],
    ['a table cell', '| A |\n| - |\n| One |', () => cell()],
  ])('stays letters while the user types it into %s', async (_name, markdown, target) => {
    isEscapedBefore = true
    await open(markdown)
    await typeAtEnd(target(), ' [click](data:x) [ok](https://example.com) end')
    expect(target().textContent).toBe('One [click](data:x) ok end')
    expect(addresses(target())).toEqual(['https://example.com'])
    expect(saved).toContain(String.raw`One \[click]\(data:x) [ok](https://example.com) end`)
  })

  it('keeps the format of the words before it while the user types it', async () => {
    isEscapedBefore = true
    await open('**One**')
    await typeAtEnd(field(), ' [click](data:x)')
    expect(saved).toBe(String.raw`**One \[click]\(data:x)**`)
  })

  it('stays letters when the user removes a sign directly behind it', async () => {
    isEscapedBefore = true
    await open('[click](data:x)')
    await typeAtEnd(field(), 'y')
    change(field(), () => { $getRoot().getLastDescendant<TextNode>()!.spliceText('[click](data:x)'.length, 1, '', true) })
    await settle()
    expect(addresses()).toEqual([])
    expect(saved).toBe(String.raw`\[click]\(data:x)`)
  })

  it('does not come back with Undo and Redo', async () => {
    await open('[click](data:x)')
    await typeAtEnd(field(), ' [b](data:y)')
    for (const key of ['z', 'z', 'z', 'z', 'z', 'y', 'y', 'y']) {
      fireEvent.keyDown(field(), { key, code: `Key${key.toUpperCase()}`, ctrlKey: true })
      await settle()
      expect(addresses()).toEqual([])
      expect(field().textContent).toContain('[click](data:x)')
    }
  })

  it.each([
    ['a Note', 'One [click](data:x) **[b](javascript:run)** end'],
    ['a table', '| A |\n| - |\n| [click](data:x) |'],
    ['a Note with an address in angle brackets', String.raw`- see [a](\<javascript:run>)`, true],
    ['a Note with a data address in angle brackets', String.raw`[a](\<data:x>) and [b](\<https://example.com>)`, true],
  ])('leaves the saved text of %s as it is when the user only opens and leaves it', async (_name, markdown, isEscaped = false) => {
    isEscapedBefore = isEscaped
    await open(markdown)
    act(() => {
      const entered = field().querySelector<Field>('td [contenteditable="true"]') ?? field()
      entered.focus()
      entered.blur()
    })
    await settle()
    expect(onChange).not.toHaveBeenCalled()
    expect(onBlur.mock.calls.every(([left]) => left === markdown)).toBe(true)
  })

  it.each([
    ['a Note', 'One', ' [click](data:x', () => field()],
    ['an empty Note', '', '[click](data:x', () => field()],
    ['a table cell', '| A |\n| - |\n| One |', ' [click](data:x', () => cell()],
    ['an empty table cell', '| A | B |\n| - | - |\n| | b |', '[click](data:x', () => cell()],
  ])('comes to rest directly after the user has typed it into %s', async (_name, markdown, letters, target) => {
    isEscapedBefore = true
    await open(markdown)
    await typeAtEnd(target(), letters)
    const onUpdate = vi.fn()
    target().__lexicalEditor.registerUpdateListener(onUpdate)
    await typeAtEnd(target(), ')')
    await settle()
    const updates = onUpdate.mock.calls.length
    expect(updates).toBeLessThan(10)
    await settle()
    await settle()
    expect(onUpdate).toHaveBeenCalledTimes(updates)
  })

  it('stays letters when an agent edits the Note directly after the user has typed it', async () => {
    isEscapedBefore = true
    await open('One\n\nTwo')
    await typeAtEnd(field(), ' [click](data:x)')
    page.rerender(noteEditor(saved.replace('One', 'Agent')))
    await settle()
    expect(field().textContent).toBe('AgentTwo [click](data:x)')
    expect(addresses()).toEqual([])
  })

  it.each([
    ['a link', $createLinkNode, 'data:x', 'One[click](data:x)'],
    ['a link with an address in angle brackets', $createLinkNode, '<a b>', 'One[click](<a b>)'],
    ['an automatic link', $createAutoLinkNode, 'data:x', 'Oneclick'],
  ])('does not stay when another program puts it into the editor as %s', async (_name, create, address, shown) => {
    await open('One')
    change(field(), () => {
      $getRoot().getFirstChildOrThrow<ElementNode>().append(create(address).append($createTextNode('click')))
    })
    expect(field().textContent).toBe(shown)
    expect(addresses()).toEqual([])
  })

  it('does not come back from an earlier state of the editor', async () => {
    await open('[one](https://example.com/a) and [two](https://example.com/b)')
    const { __lexicalEditor: editor } = field()
    const earlier = JSON.stringify(editor.getEditorState()).replace('https://example.com/a', 'data:x')
    act(() => editor.setEditorState(editor.parseEditorState(earlier)))
    expect(field().textContent).toBe('[one](data:x) and two')
    expect(addresses()).toEqual(['https://example.com/b'])
  })

  it('cannot be made in the link window', async () => {
    await open('[one](https://example.com/a)')
    fireEvent.click(field().querySelector('a')!)
    fireEvent.click(await vi.waitFor(() => page.getByRole('button', { name: words.editLink })))
    const address = page.getByLabelText(words.linkUrl)
    for (const unsafe of ['javascript:run', 'java&#115;cript:run', 'java\tscript:run']) {
      fireEvent.change(address, { target: { value: unsafe } })
      expect(page.getByRole('alert').textContent).toBe(words.unsupportedLink)
      expect(addresses()).toEqual(['https://example.com/a'])
    }
    fireEvent.change(address, { target: { value: 'https://example.com/b' } })
    expect(page.queryByRole('alert')).toBeNull()
    expect(addresses()).toEqual(['https://example.com/b'])
  })
})

describe('a link that Eido allows', () => {
  it.each([
    'https://example.com/a', 'HTTP://example.com', 'mailto:a@example.com', 'tel:123', 'eido://card/1', '/a', '#a', 'a.md', '',
  ])('stays a link in the open Note: %s', async (address) => {
    isEscapedBefore = true
    await open(`[a](${address})`)
    expect(field().textContent).toBe('a')
    expect(addresses()).toEqual([address])
  })

  it.each([
    ['a Note', 'One', () => field()],
    ['a table cell', '| A |\n| - |\n| One |', () => cell()],
  ])('has no angle brackets in its address when the user types them around it in %s', async (_name, markdown, target) => {
    isEscapedBefore = true
    await open(markdown)
    await typeAtEnd(target(), ' [a](<https://example.com/x>) [b](<javascript:run>) [c](<>)')
    expect(target().textContent).toBe('One a [b](<javascript:run>) c')
    expect(addresses(target())).toEqual(['https://example.com/x', '<>'])
    expect(saved).toContain('One [a](https://example.com/x) ')
  })

  it('gets its right address back at the next edit', async () => {
    isEscapedBefore = true
    await open(String.raw`[a](\<https://example.com/x>)`)
    expect(addresses()).toEqual(['https://example.com/x'])
    expect(onChange).not.toHaveBeenCalled()
    await typeAtEnd(field(), ' end')
    expect(saved).toBe('[a](https://example.com/x) end')
  })
})
