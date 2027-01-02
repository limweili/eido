// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react'
import { $createNodeSelection, $getRoot, $getSelection, $isRangeSelection, $setSelection, type ElementNode, type LexicalEditor, type RangeSelection, type TextNode } from 'lexical'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RichMarkdownEditor } from './RichMarkdownEditor'

vi.mock('prismjs', () => ({ default: {} }))

type Field = HTMLElement & { __lexicalEditor: LexicalEditor }

const onChange = vi.fn()
const onReady = vi.fn()
const noteEditor = (markdown: string) => (
  <RichMarkdownEditor
    markdown={markdown}
    placeholder="Write"
    ariaLabel="Note body"
    focusPoint={null}
    onChange={onChange}
    onBlur={vi.fn()}
    onContentReady={onReady}
  />
)

const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20) }) })

async function openNote(markdown: string) {
  const page = render(noteEditor(markdown))
  await vi.waitFor(() => expect(onReady).toHaveBeenCalled(), { timeout: 10_000 })
  const field = page.container.querySelector<Field>('.markdown-card-editor-content')!
  act(() => field.focus())
  const replace = (next: string) => page.rerender(noteEditor(next))
  return { field, replace, change: async (next: string) => { replace(next); await settle() } }
}

function select(field: Field, words: string, collapsed: boolean) {
  act(() => {
    field.__lexicalEditor.update(() => {
      const node = $getRoot().getAllTextNodes().find((candidate) => candidate.getTextContent().includes(words))!
      const start = node.getTextContent().indexOf(words)
      node.select(collapsed ? start + words.length : start, start + words.length)
    }, { discrete: true })
  })
}

function typeAtCursor(field: Field, text: string) {
  act(() => {
    field.__lexicalEditor.update(() => {
      const selection = $getSelection()
      if ($isRangeSelection(selection)) selection.insertText(text)
    }, { discrete: true })
  })
}

const linesOf = (field: Field) => field.__lexicalEditor.getEditorState().read(() => $getRoot().getTextContent().trimEnd())

beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  onChange.mockClear()
  onReady.mockClear()
})

afterEach(cleanup)

it.each([
  ['before a new line', 'One two', 'One', 'One two\n\nAgent', 'One| two\n\nAgent'],
  ['at the end when a line is added', 'One two', 'two', 'One two\n\nAgent', 'One two|\n\nAgent'],
  ['after a new line above', 'One two', 'One', 'Agent\n\nOne two', 'Agent\n\nOne| two'],
  ['in the second paragraph', 'First\n\nSecond one', 'Second', 'First longer\n\nSecond one', 'First longer\n\nSecond| one'],
  ['after a word that grows before it', 'One two three', 'three', 'One and two three', 'One and two three|'],
  ['near its place when its own words are replaced', 'One two three', 'tw', 'One big three', 'One bi|g three'],
  ['beside whole emoji when they replace its words', 'ab cd', 'ab ', '\u{1F600}\u{1F600}\u{1F600}', '\u{1F600}|\u{1F600}\u{1F600}'],
  ['at the end when the whole text is replaced', 'Old text', 'text', 'New', 'New|'],
  ['in its own line when the agent copies the line to the top', 'One\n\nTwo', 'Tw', 'Two\n\nOne\n\nTwo', 'Two\n\nOne\n\nTw|o'],
  ['in bold text', 'One **two** three', 'tw', 'Agent\n\nOne **two** three', 'Agent\n\nOne tw|o three'],
  ['in a list', '* First\n* Second', 'Sec', '* First\n* New\n* Second', 'First\n\nNew\n\nSec|ond'],
  ['next to an emoji', 'A \u{1F600} B', 'A \u{1F600}', 'A \u{1F600} B C', 'A \u{1F600}| B C'],
  ['in a text that becomes empty', 'Old text', 'Old', '', '|'],
])('keeps the cursor %s', async (_name, before, cursorAfter, next, expected) => {
  const { field, change } = await openNote(before)
  select(field, cursorAfter, true)
  await change(next)
  expect(onChange).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(field)

  typeAtCursor(field, '|')
  expect(linesOf(field)).toBe(expected)
})

const chooseBold = (selection: RangeSelection) => selection.toggleFormat('bold')
const boldLetters = (field: Field) => field.__lexicalEditor.getEditorState().read(() => (
  $getRoot().getAllTextNodes().filter((node) => node.hasFormat('bold')).map((node) => node.getTextContent()).join()
))

it.each([
  ['in bold text', 'One **two** three', 'tw', chooseBold, 'Agent\n\nOne **two** three', 'tw|o'],
  ['in a word that the agent makes bold', 'One two three', 'tw', () => undefined, 'One **two** three', 'tw|o'],
  ['in bold that the user chose before typing', 'One two', 'One', chooseBold, 'Agent\n\nOne two', '|'],
])('keeps the right format of letters typed %s', async (_name, before, cursorAfter, choose, next, expected) => {
  const { field, replace } = await openNote(before)
  select(field, cursorAfter, true)
  act(() => field.__lexicalEditor.update(() => { choose($getSelection() as RangeSelection) }, { discrete: true }))
  replace(next)
  typeAtCursor(field, '|')

  expect(boldLetters(field)).toBe(expected)
})

it.each([
  ['adds a line above it', 'One\n\nTwo', 'Agent\n\nOne\n\nTwo', 'Agent\n\n|'],
  ['adds a line below it', 'One\n\nTwo', 'One\n\nTwo\n\nAgent', '|\n\nAgent'],
  ['adds a line inside it', 'One\n\nTwo', 'One\n\nAgent\n\nTwo', 'One\n\nAgent\n\nTwo|'],
  ['adds a word before it in the same line', 'One two', 'Agent One two', 'Agent One two|'],
  ['removes a line inside it', 'One\n\nOld\n\nTwo', 'One\n\nTwo', 'One\n\nTwo|'],
])('replaces only the text that the user selected when all is selected and the agent %s', async (_name, before, next, expected) => {
  const { field, change } = await openNote(before)
  act(() => field.__lexicalEditor.update(() => { $getRoot().select(0, $getRoot().getChildrenSize()) }, { discrete: true }))
  await change(next)

  typeAtCursor(field, '|')
  expect(linesOf(field)).toBe(expected)
})

it.each([
  ['an empty Note', '', 'Agent', '|Agent'],
  ['an empty line that is the only one', 'One\n\n\n\nTwo', 'One\n\n\n\nTwo\n\nAgent', 'One\n\n|\n\nTwo\n\nAgent'],
])('keeps the cursor on %s', async (_name, before, next, expected) => {
  const { field, change } = await openNote(before)
  act(() => field.__lexicalEditor.update(() => {
    const paragraphs = $getRoot().getChildren<ElementNode>()
    paragraphs.find((paragraph) => !paragraph.getTextContentSize())!.select()
  }, { discrete: true }))
  await change(next)

  typeAtCursor(field, '|')
  expect(linesOf(field)).toBe(expected)
})

it('shows the new text when a line across the Note is selected', async () => {
  const { field, change } = await openNote('One\n\n---\n\nTwo')
  act(() => field.__lexicalEditor.update(() => {
    const selection = $createNodeSelection()
    selection.add($getRoot().getChildAtIndex(1)!.getKey())
    $setSelection(selection)
  }, { discrete: true }))
  await change('One\n\n---\n\nTwo Agent')

  expect(linesOf(field)).toContain('Two Agent')
})

it.each([
  ['read', (field: Field) => vi.spyOn(field.__lexicalEditor, 'getEditorState')],
  ['put back', () => vi.spyOn(Intl.Segmenter.prototype, 'segment')],
])('shows the new text when the cursor cannot be %s', async (_name, spyOn) => {
  const { field, change } = await openNote('One two')
  select(field, 'One', true)
  const broken = spyOn(field).mockImplementationOnce(() => { throw new Error('Synthetic cursor failure') })
  await change('One big two')
  expect(broken).toHaveBeenCalled()
  broken.mockRestore()

  expect(linesOf(field)).toBe('One big two')
  expect(document.activeElement).toBe(field)
})

it('replaces no other letters when the agent removes the selected words', async () => {
  const { field, change } = await openNote('One two three')
  select(field, 'two', false)
  await change('One three')

  typeAtCursor(field, '|')
  expect(linesOf(field).replace('|', '')).toBe('One three')
})

it('keeps selected words selected', async () => {
  const { field, change } = await openNote('One two three')
  select(field, 'two', false)
  await change('Agent\n\nOne two three')

  typeAtCursor(field, '|')
  expect(linesOf(field)).toBe('Agent\n\nOne | three')
})

it.each([
  ['at the start of a paragraph', 'First\n\nSecond', () => $getRoot().getLastDescendant<TextNode>()!.select(0, 0), 'First longer\n\nSecond', 'First longer\n\n|Second'],
  ['in an empty line', 'One\n\n\n\nTwo', () => $getRoot().getChildAtIndex<ElementNode>(1)!.select(0, 0), 'One\n\n\n\nTwo Agent', 'One\n\n|\n\nTwo Agent'],
  ['before a line break', 'One  \nTwo', () => $getRoot().getFirstChild<ElementNode>()!.select(1, 1), 'One  \nTwo Agent', 'One|\nTwo Agent'],
  ['after a line break', 'One  \nTwo', () => $getRoot().getFirstChild<ElementNode>()!.select(2, 2), 'Agent One  \nTwo', 'Agent One\n|Two'],
  ['at the end of a paragraph', 'One **two**\n\nThree', () => $getRoot().getFirstChild<ElementNode>()!.select(2, 2), 'One **two**\n\nThree Agent', 'One two|\n\nThree Agent'],
  ['in an empty line between line breaks', 'One\\\n\\\nTwo', () => $getRoot().getFirstChild<ElementNode>()!.select(2, 2), 'One\\\n\\\nTwo Agent', 'One\n|\nTwo Agent'],
  ['in the last paragraph when it becomes a list', 'Zero\n\nOne', () => $getRoot().selectEnd(), 'Zero\n\n* One', 'Zero\n\nOne|'],
  ['when lines above and below change', 'First\n\nMine\n\nLast', () => $getRoot().getChildAtIndex<ElementNode>(1)!.selectEnd(), 'First and more\n\nMine\n\nLast and more', 'First and more\n\nMine|\n\nLast and more'],
  ['in the second of two equal lines when it grows', 'a\n\na', () => $getRoot().selectEnd(), 'a\n\na b', 'a\n\na| b'],
  ['at the end when the last of two equal lines goes', 'b\n\na\n\na', () => $getRoot().selectEnd(), 'b\n\na', 'b\n\na|'],
  ['when its place is now between two blocks', 'aaaa', () => $getRoot().getLastDescendant<TextNode>()!.select(2, 2), '* a\n\nbcd', 'a\n\n|bcd'],
])('keeps the cursor %s', async (_name, before, putCursor, next, expected) => {
  const { field, change } = await openNote(before)
  act(() => field.__lexicalEditor.update(putCursor, { discrete: true }))
  await change(next)
  field.__lexicalEditor.getEditorState().read(() => {
    const { anchor } = $getSelection() as RangeSelection
    expect(anchor.offset).toBeLessThanOrEqual(anchor.getNode().getTextContentSize())
  })

  typeAtCursor(field, '|')
  expect(linesOf(field)).toBe(expected)
})

it.each([
  ['a line', '---', 'hr'],
  ['a code block', '```\ncode\n```', '.markdown-card-code-block'],
  ['a table', '| A |\n| --- |\n| B |', 'table'],
])('shows the new text when it is only %s', async (_name, next, element) => {
  const { field, change } = await openNote('Old text')
  select(field, 'Old', true)
  await change(next)

  expect(field.querySelector(element)).not.toBeNull()
})

it('takes no cursor when the user is in another field', async () => {
  const { field, change } = await openNote('One two')
  select(field, 'One', true)
  const other = document.body.appendChild(document.createElement('input'))
  act(() => other.focus())
  await change('One two three')

  expect(document.activeElement).toBe(other)
  expect(field.__lexicalEditor.getEditorState().read($getSelection)).toBeNull()
  other.remove()
})
