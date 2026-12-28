// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { modTooltipLabel } from './domTooltip'
import {
  createLivePromptEditor,
  domToFrame,
  frameToDom,
  liveEditorWords,
  type Caret,
  type LiveEditor,
  type LiveEditorView,
} from './livePromptEditor'

const EM_DASH = String.fromCharCode(0x2014)
const DRAG_MIME = 'application/x-eido-mod-token'

const warmth = (over: Partial<LiveEditorView> = {}): LiveEditorView => ({
  key: 'frame:warmth',
  automatic: 'Warmth: {value}.',
  frame: '',
  policy: 'append',
  value: '62%',
  muted: false,
  name: 'Warmth prompt',
  interactive: true,
  ...over,
})

const cite = (over: Partial<LiveEditorView> = {}): LiveEditorView => ({
  key: 'frame:cite',
  automatic: 'Cite sources.',
  frame: 'Cite sources for every claim.',
  policy: 'plain',
  value: '',
  muted: false,
  name: 'Cite sources prompt',
  interactive: true,
  ...over,
})

const publicOption = (over: Partial<LiveEditorView> = {}): LiveEditorView => ({
  key: 'frame:public',
  automatic: '',
  frame: '',
  policy: 'plain',
  value: '',
  muted: true,
  name: 'Public prompt',
  interactive: true,
  placeholder: 'Write prompt for Public…',
  ...over,
})

const depth = (over: Partial<LiveEditorView> = {}): LiveEditorView => ({
  key: 'frame:depth',
  automatic: '{value} depth',
  frame: '',
  policy: 'optional',
  value: '32%',
  muted: false,
  name: 'Depth phrase',
  interactive: true,
  ...over,
})

type Handlers = Partial<{
  onInput: (raw: string) => void
  onBlur: () => void
  onComposition: (active: boolean) => void
}>

const editors: LiveEditor[] = []
let ordinal = 0

function mount(initial: LiveEditorView, handlers: Handlers = {}) {
  const parent = document.createElement('div')
  document.body.append(parent)
  const onInput = vi.fn((raw: string) => handlers.onInput?.(raw))
  const onBlur = vi.fn(() => handlers.onBlur?.())
  const onComposition = vi.fn((active: boolean) => handlers.onComposition?.(active))
  const editor = createLivePromptEditor(parent, {
    id: `mod-settings-test-field-${++ordinal}`,
    initial,
    onInput,
    onBlur,
    onComposition,
  })
  editors.push(editor)
  return { editor, parent, prose: editor.element, onInput, onBlur, onComposition }
}

function projectFrame(raw: string, view: LiveEditorView): string {
  if (view.automatic === '') return raw.trim() ? raw : ''
  const trimmed = raw.trim()
  return !trimmed || trimmed === view.automatic.trim() ? '' : trimmed
}

function mountWithDrafts(initial: LiveEditorView) {
  let committed = initial.frame
  let draft: string | null = null
  let current = initial
  const commits: string[] = []
  const handle = mount(initial, {
    onInput(raw) {
      const next = projectFrame(raw, current)
      draft = next === committed ? null : next
      current = { ...current, frame: draft ?? committed }
      handle.editor.update(current, 'paint')
    },
    onBlur() {
      if (draft === null) return
      commits.push(draft)
      committed = draft
      draft = null
      current = { ...current, frame: committed }
      handle.editor.update(current, 'settle')
    },
  })
  return {
    ...handle,
    commits,
    dirty: () => draft !== null,
    view: () => current,
    repaint(over: Partial<LiveEditorView>, reason: 'paint' | 'settle' = 'paint') {
      current = { ...current, ...over }
      handle.editor.update(current, reason)
    },
  }
}

const selection = () => document.getSelection()!

function caretAt(node: Node, offset: number, focusNode: Node = node, focusOffset = offset) {
  selection().setBaseAndExtent(node, offset, focusNode, focusOffset)
}

const tokensOf = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('[data-token="value"]'))
const textAt = (root: HTMLElement, index: number) => root.childNodes[index] as Text
const statusOf = (parent: HTMLElement) => parent.querySelector<HTMLElement>('[role="status"]')!

function key(target: EventTarget, name: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function keyup(target: EventTarget, name: string) {
  target.dispatchEvent(new KeyboardEvent('keyup', { key: name, bubbles: true }))
}

function beforeInput(target: EventTarget, inputType: string, init: InputEventInit = {}) {
  const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function inputEvent(target: EventTarget, inputType: string, init: InputEventInit = {}) {
  const event = new InputEvent('input', { inputType, bubbles: true, ...init })
  target.dispatchEvent(event)
  return event
}

function typeNative(prose: HTMLElement, text: Text, offset: number, data: string): boolean {
  if (beforeInput(prose, 'insertText', { data }).defaultPrevented) return false
  text.insertData(offset, data)
  caretAt(text, offset + data.length)
  inputEvent(prose, 'insertText', { data })
  return true
}

function deleteNative(prose: HTMLElement, text: Text, offset: number, count: number): boolean {
  caretAt(text, offset, text, offset + count)
  if (beforeInput(prose, 'deleteContentBackward').defaultPrevented) return false
  text.deleteData(offset, count)
  caretAt(text, offset)
  inputEvent(prose, 'deleteContentBackward')
  return true
}

function clipboard(target: EventTarget, type: 'paste' | 'copy' | 'cut', data: Record<string, string> = {}) {
  const store: Record<string, string> = { ...data }
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: {
      getData: (format: string) => store[format] ?? '',
      setData: (format: string, value: string) => { store[format] = value },
    },
  })
  target.dispatchEvent(event)
  return { event, store }
}

function makeTransfer() {
  const data = new Map<string, string>()
  return {
    data,
    effectAllowed: 'uninitialized',
    dropEffect: 'none',
    get types() { return [...data.keys()] },
    setData(format: string, value: string) { data.set(format, value) },
    getData(format: string) { return data.get(format) ?? '' },
  }
}

type Transfer = ReturnType<typeof makeTransfer>

function dragEvent(target: EventTarget, type: string, transfer: Transfer | null, point = { clientX: 0, clientY: 0 }) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...point })
  Object.defineProperty(event, 'dataTransfer', { value: transfer })
  target.dispatchEvent(event)
  return event
}

function mockCaretPosition(node: Node, offset: number) {
  Object.defineProperty(document, 'caretPositionFromPoint', {
    configurable: true,
    value: vi.fn(() => ({ offsetNode: node, offset })),
  })
}

function mockCaretRange(node: Node, offset: number) {
  Object.defineProperty(document, 'caretRangeFromPoint', {
    configurable: true,
    value: vi.fn(() => {
      const range = document.createRange()
      range.setStart(node, offset)
      range.collapse(true)
      return range
    }),
  })
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left, top, width, height, right: left + width, bottom: top + height, x: left, y: top,
    toJSON: () => ({}),
  } as DOMRect
}

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  const pointDocument = document as unknown as Record<string, unknown>
  delete pointDocument.caretPositionFromPoint
  delete pointDocument.caretRangeFromPoint
  delete (Range.prototype as Partial<Range>).getBoundingClientRect
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.replaceChildren()
  selection().removeAllRanges()
})

describe('live prompt editor: round trip', () => {
  it('renders automatic Warmth as real words around one atomic pill named by its value', () => {
    const { prose, editor, parent } = mount(warmth())

    expect(Array.from(prose.childNodes).map((node) => node.nodeType)).toEqual([
      Node.TEXT_NODE,
      Node.ELEMENT_NODE,
      Node.TEXT_NODE,
    ])
    expect(textAt(prose, 0).data).toBe('Warmth: ')
    expect(textAt(prose, 2).data).toBe('.')
    const [token] = tokensOf(prose)
    expect(token.textContent).toBe('62%')
    expect(token.childNodes).toHaveLength(1)
    expect(token.getAttribute('contenteditable')).toBe('false')
    expect(token.draggable).toBe(true)
    expect(token.classList.contains('mod-token')).toBe(true)
    expect(token.tabIndex).toBe(-1)
    expect(prose.textContent).toBe('Warmth: 62%.')

    expect(prose.getAttribute('role')).toBe('textbox')
    expect(prose.getAttribute('contenteditable')).toBe('true')
    expect(prose.getAttribute('aria-multiline')).toBe('false')
    expect(prose.getAttribute('aria-label')).toBe('Warmth prompt')
    expect(prose.dataset.mode).toBe('automatic')
    expect(prose.spellcheck).toBe(true)
    expect(prose.tabIndex).toBe(0)
    expect(prose.classList.contains('mod-live-prose')).toBe(true)
    expect(prose.parentElement?.classList.contains('mod-live-line')).toBe(true)
    expect(prose.parentElement?.dataset.policy).toBe('append')

    expect(editor.restore.parentElement).toBe(prose.parentElement)
    expect(prose.contains(editor.restore)).toBe(false)
    expect(editor.restore.hidden).toBe(true)
    expect(domToFrame(prose, 'append')).toBe('Warmth: {value}.')

    for (const element of [parent, ...parent.querySelectorAll('*')]) {
      expect(element.textContent).not.toContain('{value}')
      for (const attribute of Array.from(element.attributes)) {
        expect(attribute.value).not.toContain('{value}')
      }
    }
  })

  it('goes custom on the first typed word, returns clean, and blurs with zero commits', () => {
    const field = mountWithDrafts(warmth())
    const { prose } = field
    prose.focus()
    const words = textAt(prose, 0)
    caretAt(words, 0)

    expect(typeNative(prose, words, 0, 'Keep ')).toBe(true)
    expect(field.onInput).toHaveBeenLastCalledWith('Keep Warmth: {value}.')
    expect(prose.dataset.mode).toBe('custom')
    expect(field.view().frame).toBe('Keep Warmth: {value}.')
    expect(prose.firstChild).toBe(words)
    expect(tokensOf(prose)).toHaveLength(1)

    expect(deleteNative(prose, words, 0, 5)).toBe(true)
    expect(field.onInput).toHaveBeenLastCalledWith('Warmth: {value}.')
    expect(prose.dataset.mode).toBe('automatic')
    expect(field.dirty()).toBe(false)

    prose.blur()
    expect(field.onBlur).toHaveBeenCalledOnce()
    expect(field.commits).toEqual([])
  })

  it('reverts a committed custom sentence to the template as one commit of an empty frame', () => {
    const field = mountWithDrafts(warmth({ frame: 'Keep Warmth: {value}.' }))
    const { prose } = field
    expect(prose.dataset.mode).toBe('custom')
    expect(prose.textContent).toBe('Keep Warmth: 62%.')
    prose.focus()

    deleteNative(prose, textAt(prose, 0), 0, 5)
    expect(prose.dataset.mode).toBe('automatic')
    prose.blur()

    expect(field.commits).toEqual([''])
    expect(domToFrame(prose, 'append')).toBe('Warmth: {value}.')
  })

  it('restores the automatic wording when cleared, selected for replacement after Select All', () => {
    const field = mountWithDrafts(warmth())
    const { prose } = field
    prose.focus()
    caretAt(prose, 0, prose, prose.childNodes.length)
    expect(field.editor.bookmark()).toEqual({ anchor: 0, focus: 10 })

    expect(beforeInput(prose, 'deleteContentBackward').defaultPrevented).toBe(false)
    prose.replaceChildren()
    caretAt(prose, 0)
    inputEvent(prose, 'deleteContentBackward')

    expect(prose.textContent).toBe('Warmth: 62%.')
    expect(tokensOf(prose)).toHaveLength(1)
    expect(field.editor.bookmark()).toEqual({ anchor: 0, focus: 10 })
    expect(field.onInput).toHaveBeenLastCalledWith('Warmth: {value}.')
    expect(field.dirty()).toBe(false)

    expect(beforeInput(prose, 'insertText', { data: 'H' }).defaultPrevented).toBe(false)
    prose.replaceChildren(document.createTextNode('H'))
    caretAt(prose.firstChild!, 1)
    inputEvent(prose, 'insertText', { data: 'H' })
    expect(field.onInput).toHaveBeenLastCalledWith('H')
    expect(prose.textContent).toBe('H')
  })

  it('restores the automatic wording with the caret at the start after deleting the last character', () => {
    const field = mountWithDrafts(warmth({ frame: 'K' }))
    const { prose } = field
    prose.focus()
    const only = textAt(prose, 0)
    caretAt(only, 1)
    beforeInput(prose, 'deleteContentBackward')
    only.remove()
    caretAt(prose, 0)
    inputEvent(prose, 'deleteContentBackward')

    expect(prose.textContent).toBe('Warmth: 62%.')
    expect(field.editor.bookmark()).toEqual({ anchor: 0, focus: 0 })
    expect(field.view().frame).toBe('')
  })

  it('keeps a blank Select empty with its placeholder, and keeps its raw spaces', () => {
    const blank = mountWithDrafts(publicOption())
    expect(blank.prose.childNodes).toHaveLength(0)
    expect(blank.prose.dataset.empty).toBe('true')
    expect(blank.prose.getAttribute('aria-placeholder')).toBe('Write prompt for Public…')
    expect(blank.editor.restore.hidden).toBe(true)
    expect(blank.editor.restore.disabled).toBe(true)

    blank.prose.focus()
    blank.prose.append(document.createTextNode('x'))
    caretAt(blank.prose.firstChild!, 1)
    inputEvent(blank.prose, 'insertText', { data: 'x' })
    expect(blank.prose.dataset.empty).toBeUndefined()
    blank.prose.replaceChildren()
    caretAt(blank.prose, 0)
    inputEvent(blank.prose, 'deleteContentBackward')
    expect(blank.prose.textContent).toBe('')
    expect(blank.prose.dataset.empty).toBe('true')
    expect(blank.onInput).toHaveBeenLastCalledWith('')
    blank.prose.blur()
    expect(blank.commits).toEqual([])

    const raw = mount(publicOption({ frame: '  raw <prompt>  ', muted: false }))
    expect(raw.prose.childNodes).toHaveLength(1)
    expect(textAt(raw.prose, 0).data).toBe('  raw <prompt>  ')
    expect(raw.prose.querySelector('prompt')).toBeNull()
    expect(raw.prose.dataset.empty).toBeUndefined()
    expect(domToFrame(raw.prose, 'plain')).toBe('  raw <prompt>  ')
  })

  it('keeps a typed literal value as words, never as a slot', () => {
    const field = mountWithDrafts(warmth({ frame: 'Keep {value} warm' }))
    const { prose } = field
    prose.focus()
    const tail = textAt(prose, 2)
    typeNative(prose, tail, tail.length, ' at 62%')
    expect(field.onInput).toHaveBeenLastCalledWith('Keep {value} warm at 62%')
    expect(tokensOf(prose)).toHaveLength(1)
    prose.blur()
    expect(field.commits).toEqual(['Keep {value} warm at 62%'])

    const root = document.createElement('div')
    frameToDom(root, { ...warmth(), frame: field.commits[0]! })
    expect(tokensOf(root)).toHaveLength(1)
    expect(root.textContent).toBe('Keep 62% warm at 62%')
    expect(domToFrame(root, 'append')).toBe('Keep {value} warm at 62%')
  })
})

describe('live prompt editor: slots, paste and serialization', () => {
  const layouts: Array<[string, string, Array<string | null>]> = [
    ['empty frame shows the automatic template', '', ['Warmth: ', null, '.']],
    ['token only', '{value}', [null]],
    ['token at the beginning', '{value} first', [null, ' first']],
    ['token at the end', 'last {value}', ['last ', null]],
    ['repeated tokens', '{value} and {value}', [null, ' and ', null]],
    ['adjacent tokens', '{value}{value}', [null, null]],
    ['separated tokens', 'a {value} b {value} c', ['a ', null, ' b ', null, ' c']],
    ['an omitted token stays omitted', 'Keep it warm', ['Keep it warm']],
    ['outer spaces are trimmed for display only', '  Keep {value}  ', ['Keep ', null]],
  ]

  it.each(layouts)('writes %s as text nodes and real spans', (_, frame, expected) => {
    const root = document.createElement('div')
    root.append(document.createElement('b'))
    frameToDom(root, { ...warmth(), frame })
    expect(Array.from(root.childNodes).map((node) => (
      node instanceof Text ? node.data : (node as HTMLElement).dataset.token === 'value' ? null : 'FOREIGN'
    ))).toEqual(expected)
    for (const token of tokensOf(root)) expect(token.textContent).toBe('62%')
    const settled = frame.trim() || 'Warmth: {value}.'
    expect(domToFrame(root, 'append')).toBe(settled)
  })

  it('treats braces literally in plain fields', () => {
    const root = document.createElement('div')
    frameToDom(root, { ...cite(), frame: '{value} is literal' })
    expect(tokensOf(root)).toHaveLength(0)
    expect(root.childNodes).toHaveLength(1)
    expect(domToFrame(root, 'plain')).toBe('{value} is literal')
  })

  it('flattens foreign markup and line breaks without parsing or reading innerText', () => {
    const root = document.createElement('div')
    const bold = document.createElement('b')
    bold.textContent = 'bold'
    const block = document.createElement('div')
    block.textContent = 'block'
    const script = document.createElement('script')
    script.textContent = 'evil()'
    const image = document.createElement('img')
    const nested = document.createElement('span')
    nested.dataset.token = 'value'
    nested.textContent = '62%'
    const wrapper = document.createElement('i')
    wrapper.append(nested)
    root.append('a', bold, block, script, image, 'x y\n\tz', '  two  spaces ', wrapper, 'p q r\r\ns')
    expect(domToFrame(root, 'append')).toBe('abold block x y z  two  spaces 62%p q r s')

    const filler = document.createElement('div')
    filler.append(document.createElement('br'))
    expect(domToFrame(filler, 'append')).toBe('')
  })

  it('pastes plain text only, converting complete slots and keeping earlier pills', () => {
    const { prose, onInput, editor } = mount(warmth())
    prose.focus()
    const [original] = tokensOf(prose)
    caretAt(prose, prose.childNodes.length)

    const { event } = clipboard(prose, 'paste', {
      'text/plain': 'A\n{value} and {value}',
      'text/html': '<img src=x onerror="alert(1)"><script>bad()</script><b>A</b>',
    })

    expect(event.defaultPrevented).toBe(true)
    expect(onInput).toHaveBeenCalledOnce()
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.A {value} and {value}')
    expect(prose.querySelector('img, script, b')).toBeNull()
    for (const child of prose.childNodes) {
      expect(child instanceof Text || (child as HTMLElement).dataset.token === 'value').toBe(true)
    }
    const tokens = tokensOf(prose)
    expect(tokens).toHaveLength(3)
    expect(tokens[0]).toBe(original)
    expect(editor.bookmark()).toEqual({ anchor: 19, focus: 19 })
  })

  it('ignores an empty or HTML-only paste and stops it from reaching the Board', () => {
    const { prose, onInput, parent } = mount(warmth())
    const outside = vi.fn()
    parent.addEventListener('paste', outside)
    prose.focus()
    caretAt(prose, 0)
    const { event } = clipboard(prose, 'paste', { 'text/html': '<b>rich</b>' })
    expect(event.defaultPrevented).toBe(true)
    expect(outside).not.toHaveBeenCalled()
    expect(onInput).not.toHaveBeenCalled()
    expect(prose.textContent).toBe('Warmth: 62%.')
  })

  it('pastes escaped-looking text as literal words', () => {
    const { prose, onInput } = mount(warmth({ frame: 'Keep {value}' }))
    prose.focus()
    caretAt(prose, prose.childNodes.length)
    clipboard(prose, 'paste', { 'text/plain': ' <b>&amp;</b> & <i>' })
    expect(prose.querySelector('b, i')).toBeNull()
    expect(onInput).toHaveBeenLastCalledWith('Keep {value} <b>&amp;</b> & <i>')
  })

  it('converts a typed slot completed across split text nodes once, with the caret after it', () => {
    const { prose, onInput, editor } = mount(warmth({ frame: 'Use  now' }))
    prose.focus()
    const text = textAt(prose, 0)
    typeNative(prose, text, 4, '{value')
    expect(tokensOf(prose)).toHaveLength(0)
    const tail = text.splitText(7)
    expect(text.data).toBe('Use {va')
    expect(tail.data).toBe('lue now')

    typeNative(prose, tail, 3, '}')
    expect(tokensOf(prose)).toHaveLength(1)
    expect(onInput).toHaveBeenLastCalledWith('Use {value} now')
    expect(editor.bookmark()).toEqual({ anchor: 5, focus: 5 })
    expect(prose.textContent).toBe('Use 62% now')

    inputEvent(prose, 'insertText', { data: '}' })
    expect(tokensOf(prose)).toHaveLength(1)
  })

  it('counts UTF-16 units and one unit per pill, next to a surrogate pair', () => {
    const { prose, editor } = mount(warmth({ frame: 'Hi \u{1F600} {value}.' }))
    prose.focus()
    const words = textAt(prose, 0)
    expect(words.data).toBe('Hi \u{1F600} ')
    expect(words.length).toBe(6)
    caretAt(words, 5)
    expect(editor.bookmark()).toEqual({ anchor: 5, focus: 5 })
    caretAt(textAt(prose, 2), 1)
    expect(editor.bookmark()).toEqual({ anchor: 8, focus: 8 })

    editor.focus({ anchor: 7, focus: 7 })
    expect(selection().anchorNode).toBe(textAt(prose, 2))
    expect(selection().anchorOffset).toBe(0)
    expect(key(prose, 'Backspace').defaultPrevented).toBe(true)
    expect(tokensOf(prose)[0]!.dataset.armed).toBe('true')
  })

  it('copies and cuts visible text, expanding a pill to its value and never a slot', () => {
    const { prose, onInput } = mount(warmth({ frame: '{value} and {value}.' }))
    prose.focus()
    const [first] = tokensOf(prose)
    caretAt(first!.firstChild!, 1, textAt(prose, 3), 0)

    const copied = clipboard(prose, 'copy')
    expect(copied.event.defaultPrevented).toBe(true)
    expect(copied.store['text/plain']).toBe('62% and 62%')
    expect(onInput).not.toHaveBeenCalled()

    caretAt(first!.firstChild!, 1, textAt(prose, 3), 0)
    const cut = clipboard(prose, 'cut')
    expect(cut.store['text/plain']).toBe('62% and 62%')
    expect(Object.values(cut.store).join('')).not.toContain('{value}')
    expect(onInput).toHaveBeenCalledOnce()
    expect(onInput).toHaveBeenLastCalledWith('.')
    expect(tokensOf(prose)).toHaveLength(0)
  })
})

describe('live prompt editor: two-step pill deletion', () => {
  const placements: Array<[string, 'Backspace' | 'Delete', (prose: HTMLElement) => [Node, number]]> = [
    ['Backspace at offset 0 of the next text', 'Backspace', (prose) => [prose.childNodes[2]!, 0]],
    ['Delete at the end of the previous text', 'Delete', (prose) => [prose.childNodes[0]!, 8]],
    ['Backspace at the element offset after the pill', 'Backspace', (prose) => [prose, 2]],
    ['Delete at the element offset before the pill', 'Delete', (prose) => [prose, 1]],
  ]

  it.each(placements)('arms then removes on %s', (_, name, place) => {
    const { prose, parent, onInput, editor } = mount(warmth())
    prose.focus()
    const [token] = tokensOf(prose)
    const [node, offset] = place(prose)
    caretAt(node, offset)

    const first = key(prose, name)
    expect(first.defaultPrevented).toBe(true)
    expect(token!.dataset.armed).toBe('true')
    expect(statusOf(parent).textContent).toBe(liveEditorWords.pressAgain)
    expect(onInput).not.toHaveBeenCalled()
    expect(domToFrame(prose, 'append')).toBe('Warmth: {value}.')

    expect(key(prose, name, { repeat: true }).defaultPrevented).toBe(true)
    expect(key(prose, name, { repeat: true }).defaultPrevented).toBe(true)
    expect(token!.isConnected).toBe(true)
    keyup(prose, name)

    expect(key(prose, name).defaultPrevented).toBe(true)
    expect(token!.isConnected).toBe(false)
    expect(onInput).toHaveBeenCalledOnce()
    expect(onInput).toHaveBeenLastCalledWith('Warmth: .')
    expect(editor.bookmark()).toEqual({ anchor: 8, focus: 8 })
    expect(prose.querySelector('[data-armed]')).toBeNull()
    expect(statusOf(parent).textContent).toBe('')
  })

  it('disarms on the opposite direction and re-evaluates it', () => {
    const { prose, onInput } = mount(warmth({ frame: '{value}{value}' }))
    prose.focus()
    const [left, right] = tokensOf(prose)
    caretAt(prose, 1)

    key(prose, 'Backspace')
    expect(left!.dataset.armed).toBe('true')
    expect(key(prose, 'Delete').defaultPrevented).toBe(true)
    expect(left!.dataset.armed).toBeUndefined()
    expect(right!.dataset.armed).toBe('true')
    key(prose, 'Delete')
    expect(right!.isConnected).toBe(false)
    expect(left!.isConnected).toBe(true)
    expect(onInput).toHaveBeenLastCalledWith('{value}')

    const single = mount(warmth())
    single.prose.focus()
    caretAt(single.prose.childNodes[2]!, 0)
    key(single.prose, 'Backspace')
    expect(key(single.prose, 'Delete').defaultPrevented).toBe(false)
    expect(single.prose.querySelector('[data-armed]')).toBeNull()
    expect(key(single.prose, 'Backspace').defaultPrevented).toBe(true)
    expect(tokensOf(single.prose)).toHaveLength(1)
  })

  it('lets ordinary deletion through when no pill is adjacent', () => {
    const { prose } = mount(warmth())
    prose.focus()
    caretAt(prose.childNodes[0]!, 3)
    expect(key(prose, 'Backspace').defaultPrevented).toBe(false)
    expect(key(prose, 'Delete').defaultPrevented).toBe(false)
    expect(beforeInput(prose, 'deleteContentBackward').defaultPrevented).toBe(false)
    expect(prose.querySelector('[data-armed]')).toBeNull()
  })

  it('handles edge pills: Delete before the first and Backspace after the last', () => {
    const first = mount(warmth({ frame: '{value} first' }))
    first.prose.focus()
    caretAt(first.prose, 0)
    expect(key(first.prose, 'Backspace').defaultPrevented).toBe(false)
    expect(key(first.prose, 'Delete').defaultPrevented).toBe(true)
    expect(tokensOf(first.prose)[0]!.dataset.armed).toBe('true')

    const last = mount(warmth({ frame: 'last {value}' }))
    last.prose.focus()
    caretAt(last.prose, last.prose.childNodes.length)
    expect(key(last.prose, 'Delete').defaultPrevented).toBe(false)
    key(last.prose, 'Backspace')
    expect(key(last.prose, 'Backspace').defaultPrevented).toBe(true)
    expect(tokensOf(last.prose)).toHaveLength(0)
    expect(last.onInput).toHaveBeenLastCalledWith('last ')
  })

  it('leaves a selection crossing several pills to remove them whole', () => {
    const { prose, onInput, editor } = mount(warmth({ frame: '{value} and {value}.' }))
    prose.focus()
    const [first] = tokensOf(prose)
    caretAt(first!.firstChild!, 1, textAt(prose, 3), 0)
    expect(editor.bookmark()).toEqual({ anchor: 0, focus: 7 })
    expect(key(prose, 'Backspace').defaultPrevented).toBe(false)
    expect(prose.querySelector('[data-armed]')).toBeNull()
    expect(beforeInput(prose, 'deleteContentBackward').defaultPrevented).toBe(false)

    prose.replaceChildren(document.createTextNode('.'))
    caretAt(prose.firstChild!, 0)
    inputEvent(prose, 'deleteContentBackward')
    expect(onInput).toHaveBeenLastCalledWith('.')
  })

  it('disarms on blur, pointerdown anywhere, movement, selection change and composition', async () => {
    const { prose, parent } = mount(warmth())
    const token = tokensOf(prose)[0]!
    const armAgain = () => {
      prose.focus()
      caretAt(prose.childNodes[2]!, 0)
      key(prose, 'Backspace')
      expect(token.dataset.armed).toBe('true')
    }

    armAgain()
    prose.blur()
    expect(token.dataset.armed).toBeUndefined()
    expect(statusOf(parent).textContent).toBe('')

    armAgain()
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(token.dataset.armed).toBeUndefined()

    armAgain()
    key(prose, 'ArrowLeft')
    expect(token.dataset.armed).toBeUndefined()

    armAgain()
    key(prose, 'Shift')
    expect(token.dataset.armed).toBe('true')
    caretAt(prose.childNodes[0]!, 2)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(token.dataset.armed).toBeUndefined()

    armAgain()
    prose.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(token.dataset.armed).toBeUndefined()
    prose.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))

    armAgain()
    expect(token.isConnected).toBe(true)
  })

  it('arms and removes through standalone beforeinput deletion', () => {
    const { prose, onInput } = mount(warmth())
    prose.focus()
    caretAt(prose.childNodes[2]!, 0)
    expect(beforeInput(prose, 'deleteContentBackward').defaultPrevented).toBe(true)
    expect(tokensOf(prose)[0]!.dataset.armed).toBe('true')
    expect(onInput).not.toHaveBeenCalled()
    expect(beforeInput(prose, 'deleteContentBackward').defaultPrevented).toBe(true)
    expect(tokensOf(prose)).toHaveLength(0)
    expect(onInput).toHaveBeenCalledOnce()
  })

  it('stops word deletion at a pill edge and needs the same protection to cross it', () => {
    const { prose, onInput, editor } = mount(warmth({ frame: 'Warmth: {value} more' }))
    prose.focus()
    const words = textAt(prose, 0)
    const tail = textAt(prose, 2)
    caretAt(tail, 5)
    const wordDelete = (endNode: Node, endOffset: number) => {
      const event = new InputEvent('beforeinput', {
        inputType: 'deleteWordBackward',
        bubbles: true,
        cancelable: true,
      })
      Object.defineProperty(event, 'getTargetRanges', {
        value: () => [{ startContainer: words, startOffset: 0, endContainer: endNode, endOffset }],
      })
      prose.dispatchEvent(event)
      return event
    }

    expect(wordDelete(tail, 5).defaultPrevented).toBe(true)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}')
    expect(editor.bookmark()).toEqual({ anchor: 9, focus: 9 })

    expect(wordDelete(prose, prose.childNodes.length).defaultPrevented).toBe(true)
    expect(tokensOf(prose)[0]!.dataset.armed).toBe('true')
    expect(onInput).toHaveBeenCalledOnce()
  })

  it('turns Enter and Shift+Enter into one blur, with no paragraph', () => {
    const { prose, parent, onBlur } = mount(warmth())
    const bubbled = vi.fn()
    parent.addEventListener('keydown', bubbled)
    prose.focus()
    caretAt(prose.childNodes[0]!, 3)
    const enter = key(prose, 'Enter')
    expect(enter.defaultPrevented).toBe(true)
    expect(bubbled).not.toHaveBeenCalled()
    expect(onBlur).toHaveBeenCalledOnce()
    expect(document.activeElement).not.toBe(prose)

    prose.focus()
    expect(key(prose, 'Enter', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(onBlur).toHaveBeenCalledTimes(2)

    prose.focus()
    expect(beforeInput(prose, 'insertParagraph').defaultPrevented).toBe(true)
    prose.focus()
    expect(beforeInput(prose, 'insertLineBreak').defaultPrevented).toBe(true)
    expect(onBlur).toHaveBeenCalledTimes(4)
    expect(prose.querySelector('div, p, br')).toBeNull()
    expect(prose.textContent).toBe('Warmth: 62%.')
  })

  it('commits a plain field once on Enter', () => {
    const field = mountWithDrafts(cite())
    const { prose } = field
    prose.focus()
    const text = textAt(prose, 0)
    typeNative(prose, text, text.length, ' Now')
    key(prose, 'Enter')
    prose.blur()
    expect(field.commits).toEqual(['Cite sources for every claim. Now'])
    expect(tokensOf(prose)).toHaveLength(0)
  })
})

describe('live prompt editor: pill drag and restore', () => {
  function dragFixture(frame = 'A{value}BC') {
    const handle = mountWithDrafts(warmth({ frame }))
    const outside = vi.fn()
    for (const type of ['dragstart', 'dragover', 'drop']) handle.parent.addEventListener(type, outside)
    handle.prose.focus()
    return { ...handle, outside, token: tokensOf(handle.prose)[0]! }
  }

  it('moves a pill forward with caretPositionFromPoint as one local edit', () => {
    const { prose, parent, token, onInput, onBlur, outside, editor, commits } = dragFixture()
    Range.prototype.getBoundingClientRect = () => rect(40, 4, 0, 16)
    const transfer = makeTransfer()

    const start = dragEvent(token, 'dragstart', transfer)
    expect(start.defaultPrevented).toBe(false)
    expect(transfer.types).toEqual([DRAG_MIME])
    expect([...transfer.data.values()].join('')).not.toContain('{value}')
    expect(transfer.effectAllowed).toBe('move')
    expect(token.dataset.dragging).toBe('true')

    mockCaretPosition(textAt(prose, 2), 2)
    const over = dragEvent(prose, 'dragover', transfer, { clientX: 60, clientY: 8 })
    expect(over.defaultPrevented).toBe(true)
    expect(transfer.dropEffect).toBe('move')
    const marker = parent.querySelector<HTMLElement>('.mod-live-drop-caret')!
    expect(marker.hidden).toBe(false)
    expect(prose.contains(marker)).toBe(false)

    const drop = dragEvent(prose, 'drop', transfer, { clientX: 60, clientY: 8 })
    expect(drop.defaultPrevented).toBe(true)
    expect(outside).not.toHaveBeenCalled()
    expect(domToFrame(prose, 'append')).toBe('ABC {value}')
    expect(tokensOf(prose)).toEqual([token])
    expect(onInput).toHaveBeenCalledOnce()
    expect(editor.bookmark()).toEqual({ anchor: 5, focus: 5 })
    expect(document.activeElement).toBe(prose)
    expect(token.dataset.dragging).toBeUndefined()
    expect(marker.hidden).toBe(true)

    expect(onBlur).not.toHaveBeenCalled()
    expect(commits).toEqual([])
    prose.blur()
    expect(commits).toEqual(['ABC {value}'])
  })

  it('moves a pill backward with caretRangeFromPoint, and over a pill by its midpoint', () => {
    const back = dragFixture()
    mockCaretRange(textAt(back.prose, 0), 0)
    const transfer = makeTransfer()
    dragEvent(back.token, 'dragstart', transfer)
    dragEvent(back.prose, 'drop', transfer)
    expect(domToFrame(back.prose, 'append')).toBe('{value} ABC')
    expect(back.editor.bookmark()).toEqual({ anchor: 1, focus: 1 })

    const pair = dragFixture('A{value}B{value}')
    const [, second] = tokensOf(pair.prose)
    second!.getBoundingClientRect = () => rect(100, 0, 40, 16)
    mockCaretPosition(second!.firstChild!, 1)
    const pairTransfer = makeTransfer()
    dragEvent(pair.token, 'dragstart', pairTransfer)
    dragEvent(pair.prose, 'drop', pairTransfer, { clientX: 130, clientY: 4 })
    expect(domToFrame(pair.prose, 'append')).toBe('AB{value} {value}')
    expect(pair.editor.bookmark()).toEqual({ anchor: 5, focus: 5 })
  })

  it('treats a drop beside its own source as a no-op', () => {
    for (const [nodeIndex, offset] of [[0, 1], [2, 0]] as const) {
      const fixture = dragFixture()
      mockCaretPosition(textAt(fixture.prose, nodeIndex), offset)
      const transfer = makeTransfer()
      dragEvent(fixture.token, 'dragstart', transfer)
      const drop = dragEvent(fixture.prose, 'drop', transfer)
      expect(drop.defaultPrevented).toBe(true)
      expect(domToFrame(fixture.prose, 'append')).toBe('A{value}BC')
      expect(fixture.onInput).not.toHaveBeenCalled()
      expect(fixture.token.dataset.dragging).toBeUndefined()
    }
  })

  it('falls back to the saved caret inside the editor when neither point API exists', () => {
    const fixture = dragFixture()
    fixture.prose.getBoundingClientRect = () => rect(0, 0, 200, 30)
    fixture.editor.focus({ anchor: 3, focus: 3 })
    const transfer = makeTransfer()
    dragEvent(fixture.token, 'dragstart', transfer)
    dragEvent(fixture.prose, 'drop', transfer, { clientX: 10, clientY: 10 })
    expect(domToFrame(fixture.prose, 'append')).toBe('AB {value} C')

    const outsideHit = dragFixture()
    outsideHit.prose.getBoundingClientRect = () => rect(0, 0, 200, 30)
    const again = makeTransfer()
    dragEvent(outsideHit.token, 'dragstart', again)
    dragEvent(outsideHit.prose, 'drop', again, { clientX: 500, clientY: 500 })
    expect(domToFrame(outsideHit.prose, 'append')).toBe('A{value}BC')
    expect(outsideHit.onInput).not.toHaveBeenCalled()
  })

  it('rejects a foreign hit, another row, a changed template and a canceled drag', () => {
    const foreign = dragFixture()
    const elsewhere = document.createElement('p')
    elsewhere.textContent = 'elsewhere'
    document.body.append(elsewhere)
    mockCaretPosition(elsewhere.firstChild!, 2)
    const transfer = makeTransfer()
    dragEvent(foreign.token, 'dragstart', transfer)
    dragEvent(foreign.prose, 'dragover', transfer)
    expect(foreign.parent.querySelector<HTMLElement>('.mod-live-drop-caret')!.hidden).toBe(true)
    dragEvent(foreign.prose, 'drop', transfer)
    expect(domToFrame(foreign.prose, 'append')).toBe('A{value}BC')
    expect(foreign.onInput).not.toHaveBeenCalled()

    const source = dragFixture()
    const other = mount(warmth({ key: 'frame:other', name: 'Other prompt' }))
    mockCaretPosition(textAt(other.prose, 0), 2)
    const crossTransfer = makeTransfer()
    dragEvent(source.token, 'dragstart', crossTransfer)
    expect(dragEvent(other.prose, 'dragover', crossTransfer).defaultPrevented).toBe(false)
    expect(dragEvent(other.prose, 'drop', crossTransfer).defaultPrevented).toBe(false)
    dragEvent(source.token, 'dragend', crossTransfer)
    expect(source.token.dataset.dragging).toBeUndefined()
    expect(domToFrame(source.prose, 'append')).toBe('A{value}BC')
    expect(domToFrame(other.prose, 'append')).toBe('Warmth: {value}.')
    expect(other.onInput).not.toHaveBeenCalled()

    const changed = dragFixture()
    const changedTransfer = makeTransfer()
    dragEvent(changed.token, 'dragstart', changedTransfer)
    const tail = textAt(changed.prose, 2)
    typeNative(changed.prose, tail, 2, 'Z')
    mockCaretPosition(textAt(changed.prose, 0), 0)
    dragEvent(changed.prose, 'drop', changedTransfer)
    expect(domToFrame(changed.prose, 'append')).toBe('A{value}BCZ')

    const canceled = dragFixture()
    dragEvent(canceled.token, 'dragstart', makeTransfer())
    canceled.editor.cancelInteraction()
    expect(canceled.token.dataset.dragging).toBeUndefined()
    mockCaretPosition(textAt(canceled.prose, 0), 0)
    dragEvent(canceled.prose, 'drop', makeTransfer())
    expect(domToFrame(canceled.prose, 'append')).toBe('A{value}BC')
  })

  it('never drags words natively and suppresses paired native drag edits', () => {
    const { prose } = dragFixture()
    const words = dragEvent(textAt(prose, 0), 'dragstart', makeTransfer())
    expect(words.defaultPrevented).toBe(true)
    expect(prose.draggable).toBe(false)
    expect(prose.parentElement!.draggable).toBe(false)
    expect(beforeInput(prose, 'deleteByDrag').defaultPrevented).toBe(true)
    expect(beforeInput(prose, 'insertFromDrop').defaultPrevented).toBe(true)
    expect(beforeInput(prose, 'formatBold').defaultPrevented).toBe(true)
    expect(beforeInput(prose, 'insertOrderedList').defaultPrevented).toBe(true)
  })

  it('shows restore only for custom text without a pill, dashed for append and amber when omitted', () => {
    const automatic = mount(warmth())
    expect(automatic.editor.restore.hidden).toBe(true)

    const withPill = mount(warmth({ frame: 'Keep {value} warm' }))
    expect(withPill.editor.restore.hidden).toBe(true)

    const append = mount(warmth({ frame: 'Keep it warm' }))
    const restore = append.editor.restore
    expect(restore.hidden).toBe(false)
    expect(restore.dataset.kind).toBe('append')
    expect(restore.getAttribute('aria-label')).toBe('Insert 62% into Warmth prompt')
    expect(restore.querySelector('.mod-restore-value')!.textContent).toBe('62%')
    expect(restore.querySelector('[aria-hidden="true"]')!.textContent).toBe('+')
    const appendHint = document.getElementById(restore.getAttribute('aria-describedby')!)!
    expect(appendHint.textContent).toBe('Name and value are added at the start.')
    expect(append.prose.parentElement!.dataset.restore).toBe('append')

    append.editor.update(warmth({ frame: 'Keep it warm', value: '70%' }), 'paint')
    expect(restore.querySelector('.mod-restore-value')!.textContent).toBe('70%')
    expect(restore.getAttribute('aria-label')).toBe('Insert 70% into Warmth prompt')

    const optional = mount(depth({ frame: 'deep cuts' }))
    expect(optional.editor.restore.hidden).toBe(false)
    expect(optional.editor.restore.dataset.kind).toBe('optional')
    const omittedHint = document.getElementById(optional.editor.restore.getAttribute('aria-describedby')!)!
    expect(omittedHint.textContent).toBe('Value is omitted.')
    optional.editor.update(depth({ frame: 'deep cuts', value: '40%' }), 'paint')
    expect(optional.editor.restore.querySelector('.mod-restore-value')!.textContent).toBe('40%')

    const plain = mount(cite({ frame: 'No pill here' }))
    expect(plain.editor.restore.hidden).toBe(true)
    expect(plain.editor.restore.disabled).toBe(true)
  })

  it('restores a deleted pill at the saved boundary and hides at once', () => {
    const field = mountWithDrafts(warmth({ frame: 'Keep {value} warm' }))
    const { prose, editor } = field
    prose.focus()
    caretAt(textAt(prose, 2), 0)
    key(prose, 'Backspace')
    key(prose, 'Backspace')
    expect(field.view().frame).toBe('Keep  warm')
    expect(editor.restore.hidden).toBe(false)

    const down = new Event('pointerdown', { bubbles: true, cancelable: true })
    editor.restore.dispatchEvent(down)
    expect(down.defaultPrevented).toBe(true)
    const mouse = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    editor.restore.dispatchEvent(mouse)
    expect(mouse.defaultPrevented).toBe(true)
    editor.restore.click()

    expect(domToFrame(prose, 'append')).toBe('Keep {value} warm')
    expect(editor.restore.hidden).toBe(true)
    expect(editor.bookmark()).toEqual({ anchor: 6, focus: 6 })
    expect(document.activeElement).toBe(prose)
    expect(field.dirty()).toBe(false)
    for (const call of field.onInput.mock.calls) {
      expect(call[0]).not.toContain('+')
      expect(call[0]).not.toContain('Insert')
    }
  })

  it('restores at the caret saved before keyboard focus moved to the button', () => {
    const { prose, editor, onInput } = mount(warmth({ frame: 'Keep it warm' }))
    prose.focus()
    caretAt(textAt(prose, 0), 5)
    editor.restore.focus()
    expect(document.activeElement).toBe(editor.restore)
    editor.restore.click()
    expect(onInput).toHaveBeenLastCalledWith('Keep {value} it warm')
    expect(document.activeElement).toBe(prose)
    expect(editor.bookmark()).toEqual({ anchor: 6, focus: 6 })
  })

  it('restores at the end with one separating space when no caret was saved', () => {
    const { onInput, editor } = mount(warmth({ frame: 'Keep it warm' }))
    editor.restore.click()
    expect(onInput).toHaveBeenCalledOnce()
    expect(onInput).toHaveBeenLastCalledWith('Keep it warm {value}')
    expect(editor.restore.hidden).toBe(true)
  })

  describe('restore spacing', () => {
    const savedCases: ReadonlyArray<readonly [string, string, number, string, number]> = [
      ['the end of the words', 'Keep warmth', 11, 'Keep warmth {value}', 13],
      ['directly before a period', 'Keep warmth.', 11, 'Keep warmth {value}.', 13],
      ['the start, before a word', 'warmth', 0, '{value} warmth', 1],
      ['the start of the line', 'Keep warmth', 0, '{value} Keep warmth', 1],
      ['the end of a middle word', 'Keep warmth', 4, 'Keep {value} warmth', 6],
      ['the start of a middle word', 'Keep warmth', 5, 'Keep {value} warmth', 6],
      ['the middle of a word', 'Keep warmth', 2, 'Ke {value} ep warmth', 4],
      ['two spaces', 'Keep  warmth', 5, 'Keep {value} warmth', 6],
      ['an opening bracket', '(warmth)', 1, '({value} warmth)', 2],
      ['a closing bracket', '(warmth)', 7, '(warmth {value})', 9],
    ]

    for (const [where, frame, at, expected, caret] of savedCases) {
      it(`restores at a saved caret at ${where} with single spaces`, () => {
        const { editor, prose, onInput } = mount(warmth({ frame }))
        editor.focus({ anchor: at, focus: at })
        editor.restore.click()
        expect(onInput).toHaveBeenCalledOnce()
        expect(onInput).toHaveBeenLastCalledWith(expected)
        expect(prose.textContent).not.toContain('  ')
        expect(editor.bookmark()).toEqual({ anchor: caret, focus: caret })
      })
    }

    it('restores at the end with the same spacing when no caret was saved', () => {
      for (const [frame, expected] of [
        ['Keep warmth', 'Keep warmth {value}'],
        ['Keep warmth.', 'Keep warmth. {value}'],
        ['Keep (warmth', 'Keep (warmth {value}'],
      ] as const) {
        const { editor, onInput } = mount(warmth({ frame }))
        expect(editor.bookmark()).toBeNull()
        editor.restore.click()
        expect(onInput).toHaveBeenLastCalledWith(expected)
      }
    })

    it('gives the saved end caret and the fallback the same sentence', () => {
      const savedAtEnd = mount(warmth({ frame: 'Keep warmth' }))
      savedAtEnd.editor.focus({ anchor: 11, focus: 11 })
      savedAtEnd.editor.restore.click()
      const fallback = mount(warmth({ frame: 'Keep warmth' }))
      fallback.editor.restore.click()
      expect(savedAtEnd.onInput).toHaveBeenLastCalledWith('Keep warmth {value}')
      expect(fallback.onInput).toHaveBeenLastCalledWith('Keep warmth {value}')
      expect(savedAtEnd.prose.textContent).toBe('Keep warmth 62%')
      expect(fallback.prose.textContent).toBe('Keep warmth 62%')
    })

    it('moves a pill between words without gluing it or leaving a double space', () => {
      const toEnd = dragFixture('Keep {value} warm')
      mockCaretPosition(textAt(toEnd.prose, 2), 5)
      const transfer = makeTransfer()
      dragEvent(toEnd.token, 'dragstart', transfer)
      dragEvent(toEnd.prose, 'drop', transfer)
      expect(domToFrame(toEnd.prose, 'append')).toBe('Keep warm {value}')
      expect(toEnd.editor.bookmark()).toEqual({ anchor: 11, focus: 11 })

      const beforePeriod = dragFixture('{value} keep it warm.')
      mockCaretPosition(textAt(beforePeriod.prose, 1), 13)
      const periodTransfer = makeTransfer()
      dragEvent(beforePeriod.token, 'dragstart', periodTransfer)
      dragEvent(beforePeriod.prose, 'drop', periodTransfer)
      expect(domToFrame(beforePeriod.prose, 'append')).toBe('keep it warm {value}.')
      expect(beforePeriod.onInput).toHaveBeenCalledOnce()
    })

    it('treats a move that only trades spaces as no edit', () => {
      const fixture = dragFixture('Keep {value} warm')
      mockCaretPosition(textAt(fixture.prose, 0), 4)
      const transfer = makeTransfer()
      dragEvent(fixture.token, 'dragstart', transfer)
      expect(dragEvent(fixture.prose, 'drop', transfer).defaultPrevented).toBe(true)
      expect(domToFrame(fixture.prose, 'append')).toBe('Keep {value} warm')
      expect(fixture.onInput).not.toHaveBeenCalled()
    })
  })
})

describe('live prompt editor: external values and composition', () => {
  it('changes only pill text while typing, keeping nodes, caret, focus, words and scroll', () => {
    const field = mountWithDrafts(warmth())
    const { prose, parent, editor } = field
    let scrollTop = 40
    Object.defineProperty(parent, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value },
    })
    prose.focus()
    const words = textAt(prose, 0)
    const token = tokensOf(prose)[0]!
    const tokenText = token.firstChild
    const tail = textAt(prose, 2)
    typeNative(prose, words, 0, 'Keep ')

    field.repaint({ value: '63%' })
    field.repaint({ value: '64%' })
    field.repaint({ automatic: 'Tone: {value}.', name: 'Tone prompt' })

    expect(prose.firstChild).toBe(words)
    expect(prose.childNodes[1]).toBe(token)
    expect(token.firstChild).toBe(tokenText)
    expect(prose.childNodes[2]).toBe(tail)
    expect(token.textContent).toBe('64%')
    expect(selection().anchorNode).toBe(words)
    expect(selection().anchorOffset).toBe(5)
    expect(selection().focusOffset).toBe(5)
    expect(document.activeElement).toBe(prose)
    expect(scrollTop).toBe(40)
    expect(domToFrame(prose, 'append')).toBe('Keep Warmth: {value}.')
    expect(prose.getAttribute('aria-label')).toBe('Tone prompt')
    expect(editor.bookmark()).toEqual({ anchor: 5, focus: 5 })
  })

  it('patches automatic words in place for a title change when not focused', () => {
    const { prose, editor } = mount(warmth())
    const token = tokensOf(prose)[0]!
    editor.update(warmth({ automatic: 'Tone: {value}.', name: 'Tone prompt' }), 'paint')
    expect(prose.textContent).toBe('Tone: 62%.')
    expect(tokensOf(prose)[0]).toBe(token)
    expect(document.activeElement).not.toBe(prose)
  })

  it('leaves an active composition untouched, then applies one draft and the newest value', () => {
    const { prose, editor, onInput, onComposition, onBlur } = mount(warmth())
    prose.focus()
    const words = textAt(prose, 0)
    const token = tokensOf(prose)[0]!
    caretAt(words, 0)

    prose.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(onComposition).toHaveBeenLastCalledWith(true)
    words.insertData(0, '日')
    caretAt(words, 1)
    inputEvent(prose, 'insertCompositionText', { isComposing: true, data: '日' })
    editor.update(warmth({ value: '70%' }), 'paint')
    editor.update(warmth({ value: '71%' }), 'paint')
    words.insertData(1, '本')
    caretAt(words, 2)
    inputEvent(prose, 'insertCompositionText', { isComposing: true, data: '日本' })

    expect(key(prose, 'Enter', { isComposing: true }).defaultPrevented).toBe(false)
    expect(key(prose, 'Backspace', { keyCode: 229 }).defaultPrevented).toBe(false)
    expect(onBlur).not.toHaveBeenCalled()
    expect(onInput).not.toHaveBeenCalled()
    expect(prose.firstChild).toBe(words)
    expect(token.textContent).toBe('62%')

    prose.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '日本' }))
    expect(onInput).toHaveBeenCalledOnce()
    expect(onInput).toHaveBeenLastCalledWith('日本Warmth: {value}.')
    expect(token.textContent).toBe('71%')
    expect(onComposition).toHaveBeenLastCalledWith(false)

    inputEvent(prose, 'insertText', { data: '日本' })
    expect(onInput).toHaveBeenCalledOnce()
  })

  it('defers a blur during composition until it ends', () => {
    const { prose, onBlur, onInput } = mount(warmth())
    prose.focus()
    prose.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    textAt(prose, 0).insertData(0, 'é')
    prose.blur()
    expect(onBlur).not.toHaveBeenCalled()
    prose.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    expect(onInput).toHaveBeenLastCalledWith('éWarmth: {value}.')
    expect(onBlur).toHaveBeenCalledOnce()
  })

  it('ends a composition under a guard on settle and ignores its late result', () => {
    const { prose, editor, onBlur, onInput, onComposition } = mount(warmth())
    prose.focus()
    prose.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    textAt(prose, 0).insertData(0, '日')
    editor.update(warmth(), 'settle')

    expect(onComposition).toHaveBeenLastCalledWith(false)
    expect(onBlur).not.toHaveBeenCalled()
    expect(domToFrame(prose, 'append')).toBe('Warmth: {value}.')
    prose.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    expect(onInput).not.toHaveBeenCalled()
  })
})

describe('live prompt editor: native and local undo', () => {
  const meta = (shiftKey = false) => ({ metaKey: true, shiftKey })

  it('leaves ordinary typing to native undo and reaches the clean baseline', () => {
    const { prose, parent, onInput } = mount(warmth())
    const bubbled = vi.fn()
    parent.addEventListener('keydown', bubbled)
    prose.focus()
    const tail = textAt(prose, 2)
    typeNative(prose, tail, 1, 'X')
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.X')

    const undoKey = key(prose, 'z', meta())
    expect(undoKey.defaultPrevented).toBe(false)
    expect(bubbled).not.toHaveBeenCalled()
    expect(beforeInput(prose, 'historyUndo').defaultPrevented).toBe(false)
    tail.deleteData(1, 1)
    caretAt(tail, 1)
    inputEvent(prose, 'historyUndo')
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.')
    const reported = onInput.mock.calls.length

    key(prose, 'z', meta())
    expect(onInput).toHaveBeenCalledTimes(reported)
    expect(prose.textContent).toBe('Warmth: 62%.')
  })

  it('undoes and redoes controller surgery locally, then hands typing back to native history', () => {
    const { prose, onInput, editor } = mount(warmth())
    prose.focus()
    const words = textAt(prose, 0)
    typeNative(prose, words, 0, 'Keep ')
    caretAt(textAt(prose, 2), 0)
    key(prose, 'Backspace')
    key(prose, 'Backspace')
    expect(onInput).toHaveBeenLastCalledWith('Keep Warmth: .')

    const undo = key(prose, 'z', meta())
    expect(undo.defaultPrevented).toBe(true)
    expect(onInput).toHaveBeenLastCalledWith('Keep Warmth: {value}.')
    expect(editor.bookmark()).toEqual({ anchor: 14, focus: 14 })

    const redo = key(prose, 'z', meta(true))
    expect(redo.defaultPrevented).toBe(true)
    expect(onInput).toHaveBeenLastCalledWith('Keep Warmth: .')

    expect(beforeInput(prose, 'historyUndo').defaultPrevented).toBe(true)
    expect(onInput).toHaveBeenLastCalledWith('Keep Warmth: {value}.')

    expect(key(prose, 'z', meta()).defaultPrevented).toBe(false)
    const first = prose.firstChild as Text
    first.deleteData(0, 5)
    caretAt(first, 0)
    inputEvent(prose, 'historyUndo')
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.')

    const calls = onInput.mock.calls.length
    expect(key(prose, 'y', { ctrlKey: true }).defaultPrevented).toBe(true)
    expect(onInput).toHaveBeenCalledTimes(calls)
  })

  it('restores the nearest checkpoint once when a keyboard undo produces no input', () => {
    vi.useFakeTimers()
    const { prose, onInput } = mount(warmth())
    prose.focus()
    const tail = textAt(prose, 2)
    typeNative(prose, tail, 1, 'X')
    expect(key(prose, 'z', meta()).defaultPrevented).toBe(false)
    vi.runAllTimers()
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.')
    expect(prose.textContent).toBe('Warmth: 62%.')
  })

  it('cancels the delayed fallback on input, blur and dispose', () => {
    vi.useFakeTimers()
    const typed = mount(warmth())
    typed.prose.focus()
    const tail = textAt(typed.prose, 2)
    typeNative(typed.prose, tail, 1, 'X')
    key(typed.prose, 'z', meta())
    tail.deleteData(1, 1)
    inputEvent(typed.prose, 'historyUndo')
    const afterInput = typed.onInput.mock.calls.length
    vi.runAllTimers()
    expect(typed.onInput).toHaveBeenCalledTimes(afterInput)

    const blurred = mount(warmth())
    blurred.prose.focus()
    typeNative(blurred.prose, textAt(blurred.prose, 2), 1, 'X')
    key(blurred.prose, 'z', meta())
    blurred.prose.blur()
    vi.runAllTimers()
    expect(domToFrame(blurred.prose, 'append')).toBe('Warmth: {value}.X')

    const disposed = mount(warmth())
    disposed.prose.focus()
    typeNative(disposed.prose, textAt(disposed.prose, 2), 1, 'X')
    key(disposed.prose, 'z', meta())
    const calls = disposed.onInput.mock.calls.length
    disposed.editor.dispose()
    vi.runAllTimers()
    expect(disposed.onInput).toHaveBeenCalledTimes(calls)
    expect(disposed.prose.isConnected).toBe(false)
  })

  function stepByKey(prose: HTMLElement, shiftKey = false) {
    key(prose, 'z', meta(shiftKey))
    vi.runAllTimers()
  }

  function backspaceNative(prose: HTMLElement, text: Text, offset: number) {
    caretAt(text, offset)
    beforeInput(prose, 'deleteContentBackward')
    text.deleteData(offset - 1, 1)
    caretAt(text, offset - 1)
    inputEvent(prose, 'deleteContentBackward')
  }

  it('joins contiguous typing within 600ms of the last keystroke into one step', () => {
    vi.useFakeTimers()
    const { prose, onInput } = mount(warmth())
    prose.focus()
    const tail = textAt(prose, 2)
    caretAt(tail, 1)
    typeNative(prose, tail, 1, 'o')
    vi.advanceTimersByTime(500)
    typeNative(prose, tail, 2, 'k')
    vi.advanceTimersByTime(500)
    typeNative(prose, tail, 3, '!')
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.ok!')

    stepByKey(prose)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.')
    expect(prose.textContent).toBe('Warmth: 62%.')
  })

  it('starts a new step after a pause, a caret jump or a switch between typing and deleting', () => {
    vi.useFakeTimers()
    const { prose, onInput } = mount(warmth())
    prose.focus()
    const tail = textAt(prose, 2)
    caretAt(tail, 1)
    typeNative(prose, tail, 1, 'a')
    vi.advanceTimersByTime(601)
    typeNative(prose, tail, 2, 'b')
    vi.advanceTimersByTime(100)
    typeNative(prose, tail, 3, 'c')
    vi.advanceTimersByTime(100)
    const head = textAt(prose, 0)
    caretAt(head, 0)
    typeNative(prose, head, 0, 'X')
    vi.advanceTimersByTime(100)
    backspaceNative(prose, head, 1)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.abc')

    stepByKey(prose)
    expect(onInput).toHaveBeenLastCalledWith('XWarmth: {value}.abc')
    stepByKey(prose)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.abc')
    stepByKey(prose)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.a')
    stepByKey(prose)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.')
  })

  it('keeps pill removal and restore as their own steps between typing runs', () => {
    vi.useFakeTimers()
    const { prose, editor, onInput } = mountWithDrafts(warmth())
    prose.focus()
    const tail = textAt(prose, 2)
    caretAt(tail, 1)
    typeNative(prose, tail, 1, 'x')
    vi.advanceTimersByTime(50)
    caretAt(tail, 0)
    key(prose, 'Backspace')
    key(prose, 'Backspace')
    expect(onInput).toHaveBeenLastCalledWith('Warmth: .x')
    vi.advanceTimersByTime(50)
    const words = textAt(prose, 0)
    caretAt(words, 10)
    typeNative(prose, words, 10, 'y')
    vi.advanceTimersByTime(50)
    editor.restore.click()
    expect(onInput).toHaveBeenLastCalledWith('Warmth: .xy {value}')

    const undoKey = key(prose, 'z', meta())
    expect(undoKey.defaultPrevented).toBe(true)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: .xy')
    stepByKey(prose)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: .x')
    expect(key(prose, 'z', meta()).defaultPrevented).toBe(true)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.x')
    stepByKey(prose)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.')
  })

  it('keeps a native deletion that takes a pill as its own step', () => {
    vi.useFakeTimers()
    const { prose, onInput } = mount(warmth())
    prose.focus()
    const words = textAt(prose, 0)
    const tail = textAt(prose, 2)
    caretAt(words, 6, tail, 0)
    beforeInput(prose, 'deleteContentBackward')
    words.deleteData(6, 2)
    tokensOf(prose)[0]!.remove()
    caretAt(words, 6)
    inputEvent(prose, 'deleteContentBackward')
    expect(onInput).toHaveBeenLastCalledWith('Warmth.')
    vi.advanceTimersByTime(50)
    backspaceNative(prose, words, 6)
    expect(onInput).toHaveBeenLastCalledWith('Warmt.')

    stepByKey(prose)
    expect(onInput).toHaveBeenLastCalledWith('Warmth.')
    stepByKey(prose)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.')
  })

  it('keeps only the newest 100 local steps', () => {
    const { prose, onInput } = mount(warmth())
    prose.focus()
    caretAt(textAt(prose, 2), 1)
    for (let index = 0; index < 105; index += 1) clipboard(prose, 'paste', { 'text/plain': 'x' })
    expect(onInput).toHaveBeenLastCalledWith(`Warmth: {value}.${'x'.repeat(105)}`)

    const before = onInput.mock.calls.length
    for (let index = 0; index < 100; index += 1) {
      expect(key(prose, 'z', meta()).defaultPrevented).toBe(true)
    }
    expect(onInput).toHaveBeenCalledTimes(before + 100)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.xxxxx')

    expect(key(prose, 'z', meta()).defaultPrevented).toBe(true)
    expect(onInput).toHaveBeenCalledTimes(before + 100)
    expect(domToFrame(prose, 'append')).toBe('Warmth: {value}.xxxxx')

    expect(key(prose, 'z', meta(true)).defaultPrevented).toBe(true)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.xxxxxx')
  })

  it('keeps a browser result that undoes part of a joined step and splits the step there', () => {
    vi.useFakeTimers()
    const { prose, onInput } = mount(warmth())
    prose.focus()
    const tail = textAt(prose, 2)
    caretAt(tail, 1)
    typeNative(prose, tail, 1, 'a')
    typeNative(prose, tail, 2, 'b')
    typeNative(prose, tail, 3, 'c')

    expect(beforeInput(prose, 'historyUndo').defaultPrevented).toBe(false)
    tail.deleteData(3, 1)
    caretAt(tail, 3)
    inputEvent(prose, 'historyUndo')
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.ab')
    expect(prose.textContent).toBe('Warmth: 62%.ab')

    stepByKey(prose, true)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.abc')
    stepByKey(prose)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.ab')
    stepByKey(prose)
    expect(onInput).toHaveBeenLastCalledWith('Warmth: {value}.')
  })

  it('clears local history on settle', () => {
    const { prose, editor, onInput } = mount(warmth())
    prose.focus()
    caretAt(textAt(prose, 2), 0)
    key(prose, 'Backspace')
    key(prose, 'Backspace')
    editor.update(warmth({ frame: 'Warmth: .' }), 'settle')
    const calls = onInput.mock.calls.length
    key(prose, 'z', meta())
    expect(onInput).toHaveBeenCalledTimes(calls)
    expect(domToFrame(prose, 'append')).toBe('Warmth: .')
  })
})

describe('live prompt editor: selection, lock and lifetime', () => {
  it('keeps backward selections and restores their direction', () => {
    const { prose, editor } = mount(warmth())
    prose.focus()
    caretAt(textAt(prose, 2), 1, textAt(prose, 0), 2)
    expect(editor.bookmark()).toEqual({ anchor: 10, focus: 2 })
    const caret: Caret = { anchor: 9, focus: 1 }
    editor.focus(caret)
    expect(editor.bookmark()).toEqual(caret)
    expect(selection().anchorNode).toBe(textAt(prose, 2))
    expect(selection().focusNode).toBe(textAt(prose, 0))
  })

  it('places a collapsed caret beside a clicked pill by its midpoint, reversed for RTL', () => {
    const { prose, editor } = mount(warmth())
    const token = tokensOf(prose)[0]!
    token.getBoundingClientRect = () => rect(100, 0, 40, 16)
    token.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 130 }))
    expect(document.activeElement).toBe(prose)
    expect(editor.bookmark()).toEqual({ anchor: 9, focus: 9 })
    token.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 105 }))
    expect(editor.bookmark()).toEqual({ anchor: 8, focus: 8 })

    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ direction: 'rtl' } as CSSStyleDeclaration)
    token.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 130 }))
    expect(editor.bookmark()).toEqual({ anchor: 8, focus: 8 })
  })

  it('locks every edit path when it loses interactivity and recovers later', () => {
    const { prose, editor, onInput } = mount(warmth({ frame: 'Keep it warm' }))
    editor.update(warmth({ frame: 'Keep it warm', interactive: false }), 'paint')
    expect(prose.getAttribute('contenteditable')).toBe('false')
    expect(prose.getAttribute('aria-disabled')).toBe('true')
    expect(prose.tabIndex).toBe(-1)
    expect(editor.restore.disabled).toBe(true)

    editor.focus()
    expect(document.activeElement).not.toBe(prose)
    expect(beforeInput(prose, 'insertText', { data: 'x' }).defaultPrevented).toBe(true)
    textAt(prose, 0).appendData('x')
    inputEvent(prose, 'insertText', { data: 'x' })
    expect(onInput).not.toHaveBeenCalled()
    editor.restore.click()
    expect(onInput).not.toHaveBeenCalled()

    const pill = mount(warmth({ interactive: false }))
    expect(tokensOf(pill.prose)[0]!.draggable).toBe(false)
    pill.editor.update(warmth(), 'settle')
    expect(tokensOf(pill.prose)[0]!.draggable).toBe(true)
    expect(pill.prose.getAttribute('contenteditable')).toBe('true')
    expect(pill.prose.hasAttribute('aria-disabled')).toBe(false)
    expect(pill.prose.tabIndex).toBe(0)
  })

  it('uses no em dash in its copy and disposes idempotently', () => {
    for (const copy of Object.values(liveEditorWords)) expect(copy).not.toContain(EM_DASH)
    const { editor, prose, onInput } = mount(warmth())
    editor.dispose()
    editor.dispose()
    expect(prose.isConnected).toBe(false)
    inputEvent(prose, 'insertText')
    editor.update(warmth({ value: '99%' }), 'paint')
    expect(onInput).not.toHaveBeenCalled()
    expect(tokensOf(prose)[0]!.textContent).toBe('62%')
  })
})

describe('live prompt editor: leaving the words', () => {
  it('keeps the edit open when Tab moves from the words to "+ value", so one entry saves', () => {
    const { prose, editor, onBlur, onInput } = mount(warmth({ frame: 'Keep it warm' }))
    const elsewhere = document.createElement('button')
    document.body.append(elsewhere)
    prose.focus()
    caretAt(textAt(prose, 0), 5)
    editor.restore.focus()
    expect(onBlur).not.toHaveBeenCalled()
    editor.restore.click()
    expect(onInput).toHaveBeenLastCalledWith('Keep {value} it warm')
    expect(document.activeElement).toBe(prose)
    prose.blur()
    expect(onBlur).toHaveBeenCalledOnce()
  })

  it('ends the held edit when focus leaves "+ value" without pressing it', () => {
    const { prose, editor, onBlur } = mount(warmth({ frame: 'Keep it warm' }))
    const elsewhere = document.createElement('button')
    document.body.append(elsewhere)
    prose.focus()
    editor.restore.focus()
    expect(onBlur).not.toHaveBeenCalled()
    elsewhere.focus()
    expect(onBlur).toHaveBeenCalledOnce()
  })

  it('arms then removes a pill with macOS Control-H instead of re-arming forever', () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    try {
      const { prose, parent } = mount(warmth())
      prose.focus()
      const [token] = tokensOf(prose)
      caretAt(prose.childNodes[2]!, 0)
      expect(key(prose, 'h', { ctrlKey: true }).defaultPrevented).toBe(true)
      expect(token!.dataset.armed).toBe('true')
      expect(statusOf(parent).textContent).toBe(liveEditorWords.pressAgain)
      expect(key(prose, 'h', { ctrlKey: true }).defaultPrevented).toBe(true)
      expect(token!.isConnected).toBe(false)

      const again = mount(warmth())
      again.prose.focus()
      caretAt(again.prose.childNodes[0]!, 8)
      key(again.prose, 'd', { ctrlKey: true })
      key(again.prose, 'd', { ctrlKey: true })
      expect(tokensOf(again.prose)).toHaveLength(0)
    } finally {
      platform.mockRestore()
    }
  })

  it('gives the "+ value" key an Eido tooltip and drops it on dispose', () => {
    const { editor } = mount(warmth({ frame: 'Keep it warm' }))
    expect(modTooltipLabel(editor.restore)).toBe('Restore value')
    editor.dispose()
    expect(modTooltipLabel(editor.restore)).toBeNull()
  })

  it('leaves Control-H alone off macOS, where it is not a deletion key', () => {
    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32')
    try {
      const { prose } = mount(warmth())
      prose.focus()
      caretAt(prose.childNodes[2]!, 0)
      expect(key(prose, 'h', { ctrlKey: true }).defaultPrevented).toBe(false)
      expect(tokensOf(prose)[0]!.dataset.armed).toBeUndefined()
    } finally {
      platform.mockRestore()
    }
  })

  it('forgets a stale caret when unfocused text is rewritten, so "+ value" appends', () => {
    const { prose, editor, onInput } = mount(warmth({ frame: 'Keep it warm' }))
    prose.focus()
    caretAt(textAt(prose, 0), 2)
    prose.blur()
    editor.update(warmth({ frame: 'Stay cosy' }), 'settle')
    editor.restore.click()
    expect(onInput).toHaveBeenLastCalledWith('Stay cosy {value}')
  })

  it('ends a composition at once, so a late compositionend neither edits nor saves', () => {
    const { prose, editor, onInput, onBlur, onComposition } = mount(warmth())
    prose.focus()
    prose.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(editor.composing()).toBe(true)
    editor.endComposition()
    expect(editor.composing()).toBe(false)
    expect(onComposition).toHaveBeenLastCalledWith(false)
    prose.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: 'x' }))
    expect(onInput).not.toHaveBeenCalled()
    expect(onBlur).not.toHaveBeenCalled()
  })
})
