// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import {
  $createRangeSelection,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  type LexicalEditor,
} from 'lexical'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkdownCardEditor } from './MarkdownCardEditor'
import './RichMarkdownEditor'

vi.mock('prismjs', () => ({ default: {} }))

type Field = HTMLElement & { __lexicalEditor: LexicalEditor }

let saved: string
let page: ReturnType<typeof render>
const onChange = vi.fn()
const onBlur = vi.fn()
const image = '![alt](https://example.com/a.png)'
const table = '| A | B |\n| - | - |\n| one | two |\n| three | four |'
const note = `Top\n\n${table}\n\nEnd`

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
const noteField = () => page.container.querySelector<Field>('.markdown-card-editor-content')!
const plainField = () => page.container.querySelector<HTMLTextAreaElement>('textarea')
const cells = () => [...page.container.querySelectorAll<Field>(':is(td, th):not([data-tool-cell]) [contenteditable="true"]')]
const openCell = () => cells().find((cell) => cell === document.activeElement)
const savedRows = () => saved.split('\n')
  .filter((line) => line.startsWith('|') && !/^[| :-]+$/.test(line))
  .map((line) => line.split(/(?<!\\)\|/).slice(1, -1).map((text) => text.trim()).join(' | '))

async function open(markdown = note) {
  saved = markdown
  page = render(noteEditor(markdown))
  await vi.waitFor(() => expect(page.container.querySelector('[data-editor-ready="true"]')).toBeTruthy())
  await settle()
}

async function enterCell(words: string, anchor = words.length, focus = anchor) {
  const cell = cells().find(({ textContent }) => textContent === words)!
  act(() => {
    cell.focus()
    cell.__lexicalEditor.update(() => {
      const text = $getRoot().getFirstDescendant()!
      const selection = $createRangeSelection()
      selection.anchor.set(text.getKey(), anchor, 'text')
      selection.focus.set(text.getKey(), focus, 'text')
      $setSelection(selection)
    }, { discrete: true })
  })
  await settle()
}

function type(letters: string) {
  act(() => {
    for (const letter of letters) {
      openCell()!.__lexicalEditor.update(() => { $getSelection()!.insertText(letter) }, { discrete: true })
    }
  })
}

async function changeByAgentAtOnce(from: string, to: string) {
  saved = saved.replace(from, to)
  await act(async () => { page.rerender(noteEditor(saved)) })
}

async function changeByAgent(from: string, to: string) {
  await changeByAgentAtOnce(from, to)
  await settle()
}

const cursor = () => openCell()?.__lexicalEditor.getEditorState().read(() => {
  const selection = $getSelection()
  if (!$isRangeSelection(selection)) return undefined
  const text = $getRoot().getTextContent()
  const [start, end] = [selection.anchor.offset, selection.focus.offset].sort((a, b) => a - b)
  return start === end
    ? `${text.slice(0, start)}|${text.slice(start)}`
    : `${text.slice(0, start)}[${text.slice(start, end)}]${text.slice(end)}`
})

function loseFocusOnRemovalAsInChrome() {
  const { removeChild } = Node.prototype
  const setText = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')!.set!
  const loseFocusIn = (removed: Node) => {
    const active = document.activeElement
    if (active instanceof HTMLElement && removed.contains(active)) active.blur()
  }
  vi.spyOn(Node.prototype, 'removeChild').mockImplementation(function (this: Node, child) {
    loseFocusIn(child)
    return removeChild.call(this, child) as never
  })
  vi.spyOn(Node.prototype, 'textContent', 'set').mockImplementation(function (this: Node, text) {
    this.childNodes.forEach(loseFocusIn)
    setText.call(this, text)
  })
}

function joinSelectionEventsAsInChrome() {
  let waiting = false
  let joined: Event | undefined
  const join = (event: Event) => {
    if (event === joined) return
    event.stopImmediatePropagation()
    if (waiting) return
    waiting = true
    setTimeout(() => {
      waiting = false
      joined = new Event('selectionchange')
      document.dispatchEvent(joined)
    }, 0)
  }
  window.addEventListener('selectionchange', join, true)
  return () => window.removeEventListener('selectionchange', join, true)
}

let stopJoiningSelectionEvents: () => void

beforeEach(() => {
  loseFocusOnRemovalAsInChrome()
  stopJoiningSelectionEvents = joinSelectionEventsAsInChrome()
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  onChange.mockClear()
  onBlur.mockClear()
})

afterEach(() => {
  cleanup()
  stopJoiningSelectionEvents()
  vi.restoreAllMocks()
})

describe('a table cell while the user types in it', () => {
  it('is saved with every letter', async () => {
    await open()
    await enterCell('one')
    type('X')
    expect(savedRows()).toEqual(['A | B', 'oneX | two', 'three | four'])
    type('Y')
    expect(savedRows()).toEqual(['A | B', 'oneXY | two', 'three | four'])
    expect(cursor()).toBe('oneXY|')
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['A', ['AX | B', 'one | two', 'three | four']],
    ['B', ['A | BX', 'one | two', 'three | four']],
    ['two', ['A | B', 'one | twoX', 'three | four']],
    ['three', ['A | B', 'one | two', 'threeX | four']],
  ])('is saved at its own place: %s', async (words, rows) => {
    await open()
    await enterCell(words)
    type('X')
    expect(savedRows()).toEqual(rows)
  })

  it('is saved in the right one of two tables', async () => {
    await open(`${table}\n\nMiddle\n\n${table}`)
    act(() => cells()[6].focus())
    await settle()
    act(() => cells()[6].__lexicalEditor.update(() => {
      $getRoot().selectEnd().insertText('X')
    }, { discrete: true }))
    expect(savedRows()).toEqual(['A | B', 'one | two', 'three | four', 'AX | B', 'one | two', 'three | four'])
  })

  it('is saved in a table in a list', async () => {
    await open('1. x\n\n   | A | B |\n   | - | - |\n   | one | two |')
    await enterCell('one')
    type('X')
    expect(saved).toContain('| oneX | two |')
  })

  it('keeps its signs and links', async () => {
    await open()
    await enterCell('one')
    type('|a')
    expect(saved).toContain('one\\|a')
    type(' https://example.com/x')
    await settle()
    expect(saved).toContain('one\\|a [https://example.com/x](https://example.com/x)')
  })

  it('is empty in the Note when the user removes its text', async () => {
    await open()
    await enterCell('one', 0, 3)
    act(() => openCell()!.__lexicalEditor.update(() => {
      const selection = $getSelection()
      if ($isRangeSelection(selection)) selection.removeText()
    }, { discrete: true }))
    expect(savedRows()[1].replace('\u200B', '')).toBe(' | two')
  })

  it('is empty in the Note when it holds no line of text', async () => {
    await open()
    await enterCell('one')
    act(() => openCell()!.__lexicalEditor.update(() => { $getRoot().clear() }, { discrete: true }))
    expect(savedRows()).toEqual(['A | B', ' | two', 'three | four'])
  })

  it('makes no work for the Note when no letter of the open cell changes', async () => {
    await open()
    await enterCell('one')
    const onNoteUpdate = vi.fn()
    noteField().__lexicalEditor.registerUpdateListener(onNoteUpdate)
    act(() => openCell()!.__lexicalEditor.update(() => { $getRoot().selectStart() }, { discrete: true }))
    expect(cursor()).toBe('|one')
    expect(onNoteUpdate).not.toHaveBeenCalled()
    act(() => {
      noteField().focus()
      onNoteUpdate.mockClear()
      cells()[3].__lexicalEditor.update(() => { $getRoot().selectEnd().insertText('X') }, { discrete: true })
    })
    expect(onNoteUpdate).not.toHaveBeenCalled()
  })

  it('stays as it is while another part of the table has the focus', async () => {
    await open()
    act(() => page.container.querySelector<HTMLElement>('table button')!.focus())
    expect(document.activeElement?.tagName).toBe('BUTTON')
    act(() => noteField().__lexicalEditor.update(() => {
      $getRoot().getFirstChildOrThrow().selectEnd().insertText('X')
    }, { discrete: true }))
    expect(saved.startsWith('TopX\n')).toBe(true)
    expect(savedRows()).toEqual(['A | B', 'one | two', 'three | four'])
  })

  it('saves nothing when the user only looks at it', async () => {
    await open()
    await enterCell('one')
    act(() => openCell()!.blur())
    await settle()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('goes back in one step after the user has left it', async () => {
    await open()
    await enterCell('one')
    type('XYZ')
    act(() => noteField().focus())
    await settle()
    expect(savedRows()[1]).toBe('oneXYZ | two')
    fireEvent.keyDown(noteField(), { key: 'z', code: 'KeyZ', ctrlKey: true })
    await settle()
    expect(savedRows()[1]).toBe('one | two')
  })
})

describe('an agent edit while the user is in a table cell', () => {
  it.each([
    ['the text below', 'End', 'End more', 'o|ne'],
    ['the text above', 'Top', 'Top\n\none', 'o|ne'],
    ['another cell', 'four', 'five', 'o|ne'],
    ['a row above', '| one', '| zero | none |\n| one', 'o|ne'],
    ['a row below', '\n| three | four |', '', 'o|ne'],
    ['the same cell', '| one', '| more one', 'more o|ne'],
  ])('keeps the cursor: %s', async (_, from, to, expected) => {
    await open()
    await enterCell('one', 1)
    await changeByAgent(from, to)
    expect(cursor()).toBe(expected)
    type('X')
    expect(saved).toContain('oXne')
    expect(onBlur).not.toHaveBeenCalled()
  })

  it('keeps the letters and the cursor when it comes after them', async () => {
    await open()
    await enterCell('one')
    type('XY')
    await changeByAgent('four', 'five')
    expect(cursor()).toBe('oneXY|')
    type('Z')
    expect(savedRows()).toEqual(['A | B', 'oneXYZ | two', 'three | five'])
  })

  it('keeps the cursor in a table in a list', async () => {
    await open('1. x\n\n   | A | B |\n   | - | - |\n   | one | two |\n\nEnd')
    await enterCell('one', 1)
    await changeByAgent('End', 'End more')
    expect(cursor()).toBe('o|ne')
  })

  it('leaves the cursor of the page in the cell while the user types on', async () => {
    await open()
    await enterCell('one')
    await changeByAgent('End', 'End more')
    type('X')
    expect(openCell()!.contains(document.getSelection()!.anchorNode)).toBe(true)
  })

  it('keeps the format that the user chose for the next letters', async () => {
    await open()
    await enterCell('one')
    act(() => openCell()!.__lexicalEditor.update(() => {
      const selection = $getSelection()
      if ($isRangeSelection(selection)) selection.toggleFormat('bold')
    }, { discrete: true }))
    const ignoreLateEvent = (event: Event) => event.stopImmediatePropagation()
    window.addEventListener('selectionchange', ignoreLateEvent, true)
    await changeByAgentAtOnce('End', 'End more')
    type('X')
    window.removeEventListener('selectionchange', ignoreLateEvent, true)
    expect(savedRows()[1]).toBe('one**X** | two')
  })

  it('is shown when the cell has no cursor', async () => {
    await open()
    await enterCell('one')
    act(() => openCell()!.__lexicalEditor.update(() => { $setSelection(null) }, { discrete: true }))
    await changeByAgent('four', 'five')
    expect(cells().map(({ textContent }) => textContent)).toContain('five')
    expect(saved).toBe(note.replace('four', 'five'))
  })

  it.each([[1, 3], [3, 1]])('keeps the selected letters: %i to %i', async (anchor, focus) => {
    await open()
    await enterCell('one', anchor, focus)
    await changeByAgent('End', 'End more')
    expect(cursor()).toBe('o[ne]')
  })

  it('has the cursor back at once', async () => {
    await open()
    await enterCell('one', 1)
    await changeByAgentAtOnce('End', 'End more')
    expect(cursor()).toBe('o|ne')
    type('X')
    expect(savedRows()[1]).toBe('oXne | two')
  })

  it('is saved and left as before after two edits in a row', async () => {
    await open()
    await enterCell('one', 1)
    await changeByAgentAtOnce('End', 'End more')
    await changeByAgentAtOnce('End more', 'End')
    await settle()
    expect(cursor()).toBe('o|ne')
    type('X')
    expect(savedRows()[1]).toBe('oXne | two')
    act(() => openCell()!.blur())
    expect(onBlur).toHaveBeenCalledOnce()
  })

  it.each([
    ['adds an image', 'End', `End ${image}`],
    ['adds an image to the table', 'four', `four ${image}`],
    ['writes text that the editor would change', 'End', '- - red\n  \n  - blue\n  1. green\n  2. brown'],
  ])('keeps the letters and the cursor when it %s', async (_, from, to) => {
    await open()
    await enterCell('one', 1)
    type('X')
    await changeByAgent(from, to)
    const { value, selectionStart } = plainField()!
    expect(value).toBe(saved)
    expect(value.slice(0, selectionStart).endsWith('oX')).toBe(true)
    expect(value).toContain('oXne')
    expect(value).toContain(to)
    expect(document.activeElement).toBe(plainField())
    expect(onBlur).not.toHaveBeenCalled()
  })

  it.each([
    ['at the start', 0, '|one'],
    ['inside a word', 1, 'o|ne'],
    ['at the end', 3, 'one|'],
  ])('lets the user leave the Note with the cursor %s', async (_, offset, expected) => {
    await open()
    await enterCell('one')
    await enterCell('one', offset)
    await changeByAgent('End', 'End more')
    expect(cursor()).toBe(expected)
    act(() => openCell()!.blur())
    expect(onBlur).toHaveBeenCalledExactlyOnceWith(note.replace('End', 'End more'))
  })

  it('does nothing more when the Note closes directly after it', async () => {
    await open()
    await enterCell('one')
    const failures: unknown[] = []
    const { queueMicrotask } = globalThis
    vi.spyOn(globalThis, 'queueMicrotask').mockImplementation((work) => queueMicrotask(() => {
      try {
        work()
      } catch (failure) {
        failures.push(failure)
      }
    }))
    act(() => page.rerender(noteEditor(note.replace('End', 'End more'))))
    page.unmount()
    await settle()

    expect(failures).toEqual([])
    expect(onChange).not.toHaveBeenCalled()
  })

  it('leaves the Note open and saves on when it removes the table', async () => {
    await open()
    await enterCell('one')
    await changeByAgent(table, 'Words')
    expect(onBlur).not.toHaveBeenCalled()
    act(() => noteField().__lexicalEditor.update(() => {
      $getRoot().getFirstChildOrThrow().selectEnd().insertText('X')
    }, { discrete: true }))
    expect(saved).toBe('TopX\n\nWords\n\nEnd')
  })
})
