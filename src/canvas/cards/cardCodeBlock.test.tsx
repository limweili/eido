// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { $getRoot, type ElementNode, type LexicalEditor } from 'lexical'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkdownCardEditor } from './MarkdownCardEditor'
import './RichMarkdownEditor'

vi.mock('prismjs', () => ({ default: {} }))

let saved: string
let page: ReturnType<typeof render>
const onBlur = vi.fn()
const code = '```js\none\ntwo\n```'
const note = `Top\n\n${code}\n\nEnd`

const noteEditor = (markdown: string) => (
  <MarkdownCardEditor
    markdown={markdown}
    placeholder="Write"
    ariaLabel="Note body"
    focusPoint={null}
    onChange={(next) => {
      saved = next
      page.rerender(noteEditor(next))
    }}
    onBlur={onBlur}
  />
)

const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20) }) })
const noteField = () => page.container.querySelector<HTMLElement & { __lexicalEditor: LexicalEditor }>('.markdown-card-editor-content')!
const codeFields = () => [...page.container.querySelectorAll<HTMLElement>('.markdown-card-code-block code')]
const openCode = () => codeFields().find((field) => field === document.activeElement)

async function open(markdown = note) {
  saved = markdown
  page = render(noteEditor(markdown))
  await vi.waitFor(() => expect(page.container.querySelector('[data-editor-ready="true"]')).toBeTruthy(), { timeout: 10_000 })
  await settle()
}

async function enterCode(anchor: number, focus = anchor, nth = 0) {
  const field = codeFields()[nth]
  act(() => {
    field.focus()
    getSelection()!.setBaseAndExtent(field.firstChild!, anchor, field.firstChild!, focus)
  })
  await settle()
}

async function type(letters: string) {
  for (const letter of letters) {
    const field = openCode()!
    const range = getSelection()!.getRangeAt(0)
    expect(field.contains(range.startContainer)).toBe(true)
    range.deleteContents()
    range.insertNode(document.createTextNode(letter))
    range.collapse(false)
    fireEvent.input(field)
    await settle()
  }
}

async function changeByAgent(from: string, to: string) {
  saved = saved.replace(from, to)
  await act(async () => { page.rerender(noteEditor(saved)) })
  await settle()
}

const cursor = () => {
  const field = openCode()
  if (!field) return undefined
  const { startContainer, startOffset, endContainer, endOffset } = getSelection()!.getRangeAt(0)
  const textUntil = (node: Node, offset: number) => {
    const range = document.createRange()
    range.setStart(field, 0)
    range.setEnd(node, offset)
    return range.toString().length
  }
  const text = field.textContent!
  const [start, end] = [textUntil(startContainer, startOffset), textUntil(endContainer, endOffset)]
  return start === end
    ? `${text.slice(0, start)}|${text.slice(start)}`
    : `${text.slice(0, start)}[${text.slice(start, end)}]${text.slice(end)}`
}

beforeEach(() => {
  vi.stubGlobal('DragEvent', class DragEvent extends Event {})
  vi.stubGlobal('ClipboardEvent', class ClipboardEvent extends Event {})
  Object.defineProperty(HTMLElement.prototype, 'contentEditable', {
    configurable: true,
    get(this: HTMLElement) { return this.getAttribute('contenteditable') ?? 'inherit' },
    set(this: HTMLElement, value: string) { this.setAttribute('contenteditable', value) },
  })
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  onBlur.mockClear()
})

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(HTMLElement.prototype, 'contentEditable')
  Reflect.deleteProperty(document, 'execCommand')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a code block of a Note', () => {
  it.each([
    ['at the end', 7, 'one\ntwoabc|'],
    ['in the middle', 2, 'onabc|e\ntwo'],
    ['at the start', 0, 'abc|one\ntwo'],
  ])('takes letters in the order in which the user types them: %s', async (_, offset, expected) => {
    await open()
    await enterCode(offset)
    await type('abc')
    expect(cursor()).toBe(expected)
    expect(saved).toBe(`Top\n\n\`\`\`js\n${expected.replace('|', '')}\n\`\`\`\n\nEnd`)
  })

  it('leaves the letters in the page as they are while the user types', async () => {
    await open()
    await enterCode(3)
    const text = codeFields()[0].firstChild!
    const written = vi.spyOn(Node.prototype, 'textContent', 'set')
    const nodeWritten = vi.spyOn(Node.prototype, 'nodeValue', 'set')
    await type('X')
    expect(codeFields()[0].firstChild).toBe(text)
    expect([...written.mock.contexts, ...nodeWritten.mock.contexts].filter((node) => codeFields()[0].contains(node as Node))).toEqual([])
  })

  it('takes Enter as a line break and not as a new paragraph', async () => {
    await open()
    await enterCode(3)
    const execCommand = vi.fn()
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
    const press = (inputType: string) => fireEvent(codeFields()[0], new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true }))
    expect(press('insertText')).toBe(true)
    expect(press('insertLineBreak')).toBe(true)
    expect(execCommand).not.toHaveBeenCalled()
    expect(press('insertParagraph')).toBe(false)
    expect(execCommand).toHaveBeenCalledExactlyOnceWith('insertLineBreak')
  })

  it('takes a paste as plain text with all its lines', async () => {
    await open()
    await enterCode(3)
    const execCommand = vi.fn()
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
    const clipboardData = {
      types: ['text/plain', 'text/html'],
      files: [],
      items: [],
      getData: (type: string) => (type === 'text/plain' ? 'if (a < b) {\r\n\t&amp;\r\n}' : '<div>if (a &lt; b) {</div><div>&amp;amp;</div><div>}</div>'),
    }
    expect(fireEvent.paste(codeFields()[0], { clipboardData })).toBe(false)
    expect(execCommand).toHaveBeenCalledExactlyOnceWith('insertHTML', false, 'if (a &lt; b) {\n\t&amp;amp;\n}')
  })

  it('leaves a paste without text to the Note', async () => {
    await open()
    await enterCode(3)
    expect(fireEvent.paste(codeFields()[0], { clipboardData: { getData: () => '', types: [], files: [], items: [] } })).toBe(true)
  })

  it('shows and saves the text before the letters after Undo', async () => {
    await open()
    await enterCode(3)
    await type('X')
    fireEvent.keyDown(page.container.querySelector('.markdown-card-editor-content')!, { key: 'z', ctrlKey: true })
    await settle()
    expect(codeFields()[0].textContent).toBe('one\ntwo')
    expect(saved).toBe(note)
  })
})

describe('an agent edit while a code block is open', () => {
  it.each([
    ['another line', 'End', 'End more', 'oX|ne\ntwo'],
    ['a line above', 'Top', 'Agent\n\nTop', 'oX|ne\ntwo'],
    ['the same code', 'two', 'two and', 'oX|ne\ntwo and'],
    ['the same line', 'oXne', 'zero oXne', 'zero oX|ne\ntwo'],
    ['a new code block above', 'Top', '```\nnew\n```\n\nTop', 'oX|ne\ntwo'],
  ])('keeps the letters and the cursor: %s', async (_, from, to, expected) => {
    await open()
    await enterCode(1)
    await type('X')
    await changeByAgent(from, to)
    expect(cursor()).toBe(expected)
    await type('YZ')
    expect(cursor()).toBe(expected.replace('|', 'YZ|'))
    expect(saved).toContain(expected.replace('|', 'YZ'))
    expect(saved).toContain(to.replace('oXne', 'oXYZne'))
    expect(onBlur).not.toHaveBeenCalled()
  })

  it.each([[1, 5], [5, 1]])('keeps the selected letters: %i to %i', async (anchor, focus) => {
    await open()
    await enterCode(anchor, focus)
    await changeByAgent('End', 'End more')
    expect(cursor()).toBe('o[ne\nt]wo')
    const selection = getSelection()!
    expect([selection.anchorOffset, selection.focusOffset]).toEqual([anchor, focus])
  })

  it('keeps the cursor in letters that the user has just typed', async () => {
    await open()
    await enterCode(1)
    await type('XY')
    getSelection()!.collapse(openCode()!.lastChild, 1)
    await changeByAgent('End', 'End more')
    expect(cursor()).toBe('oXYn|e\ntwo')
  })

  it('keeps the cursor at the end of the first one of two code blocks', async () => {
    await open(`${note}\n\n${code}`)
    await enterCode(7)
    await changeByAgent('End', 'End more')
    expect(openCode()).toBe(codeFields()[0])
    expect(cursor()).toBe('one\ntwo|')
  })

  it('keeps the cursor in a code block that it empties', async () => {
    await open()
    await enterCode(2)
    await changeByAgent('one\ntwo', '')
    expect(cursor()).toBe('|')
    await type('X')
    expect(saved).toBe(note.replace('one\ntwo', 'X'))
  })

  it.each([
    [1, 5, 1, '[t]wo'],
    [5, 1, 0, 'o[ne]'],
  ])('keeps the selected letters of the same code block when it splits the code: %i to %i', async (anchor, focus, nth, expected) => {
    await open()
    await enterCode(anchor, focus)
    await changeByAgent('one\ntwo', 'one\n```\n\n```js\ntwo')
    expect(openCode()).toBe(codeFields()[nth])
    expect(cursor()).toBe(expected)
  })

  it('stays in the right one of two code blocks when the first one goes', async () => {
    const first = '```\nfirst\n```\n\n'
    await open(`${first}${note}`)
    await enterCode(3, 3, 1)
    await changeByAgent(first, '')
    expect(cursor()).toBe('one|\ntwo')
    await type('X')
    expect(saved).toBe(note.replace('one', 'oneX'))
  })

  it('shows the new text when the code has no cursor', async () => {
    await open()
    await enterCode(1)
    getSelection()!.removeAllRanges()
    await changeByAgent('two', 'two and')
    expect(codeFields()[0].textContent).toBe('one\ntwo and')
    expect(onBlur).not.toHaveBeenCalled()
  })

  it('leaves the cursor in a normal line of the Note', async () => {
    await open()
    act(() => page.container.querySelector<HTMLElement>('.markdown-card-editor-content')!.focus())
    await changeByAgent('two', 'two and')
    expect(codeFields()[0].textContent).toBe('one\ntwo and')
    expect(openCode()).toBeUndefined()
  })

  it.each([
    ['the cursor was in a line', 1],
    ['a line was selected', 0],
  ])('leaves the rest of the Note as it is for Undo when %s before', async (_, start) => {
    await open()
    act(() => {
      noteField().focus()
      noteField().__lexicalEditor.update(() => {
        $getRoot().getFirstChildOrThrow<ElementNode>().select(start, 1)
      }, { discrete: true })
    })
    await enterCode(1)
    const texts: string[] = []
    noteField().__lexicalEditor.registerUpdateListener(({ editorState }) => {
      texts.push(editorState.read(() => $getRoot().getTextContent()))
    })
    await changeByAgent('End', 'End more')
    act(() => noteField().focus())
    fireEvent.keyDown(noteField(), { key: 'z', ctrlKey: true })
    await settle()
    expect(texts).not.toEqual([])
    expect(texts.filter((text) => !text.startsWith('Top\n'))).toEqual([])
    expect(saved).toMatch(/^Top\n\n```js\none\ntwo\n```\n\nEnd/)
  })

  it('keeps all text when it turns the Note into plain text', async () => {
    await open()
    await enterCode(1)
    await changeByAgent('End', '![alt](https://example.com/a.png)')
    expect(page.container.querySelector('textarea')!.value).toBe(`Top\n\n${code}\n\n![alt](https://example.com/a.png)`)
    expect(saved).toBe(`Top\n\n${code}\n\n![alt](https://example.com/a.png)`)
  })

  it('leaves the Note open when it removes the code block', async () => {
    await open()
    await enterCode(1)
    await changeByAgent(code, 'Words')
    expect(onBlur).not.toHaveBeenCalled()
    expect(codeFields()).toEqual([])
    expect(saved).toBe('Top\n\nWords\n\nEnd')
  })
})
