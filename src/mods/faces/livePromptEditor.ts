import { VALUE_SLOT, type PromptField } from '../prompt'
import { attachModTooltip } from './domTooltip'

export type Caret = Readonly<{ anchor: number; focus: number }>

export type LiveEditorView = PromptField & Readonly<{
  name: string
  interactive: boolean
  placeholder?: string
}>

export type LiveEditorOptions = Readonly<{
  id: string
  initial: LiveEditorView
  onInput: (rawFrame: string) => void
  onBlur: () => void
  onComposition?: (active: boolean) => void
}>

export type LiveEditor = Readonly<{
  element: HTMLDivElement
  restore: HTMLButtonElement
  update: (view: LiveEditorView, reason: 'paint' | 'settle') => void
  bookmark: () => Caret | null
  focus: (caret?: Caret) => void
  cancelInteraction: () => void
  composing: () => boolean
  endComposition: () => void
  dispose: () => void
}>

export const liveEditorWords = {
  pressAgain: 'Press again to remove value',
  restoreTip: 'Restore value',
  appendHint: 'Name and value are added at the start.',
  omittedHint: 'Value is omitted.',
} as const

type Token = Readonly<{ token: true }>
const TOKEN: Token = Object.freeze({ token: true as const })
type Unit = string | Token
type Doc = readonly Unit[]
type Snapshot = Readonly<{ doc: Doc; caret: Caret | null }>
type Direction = 'backward' | 'forward'

export type EditorMode =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'editing'; pendingBefore: Snapshot }>
  | Readonly<{ kind: 'composing'; before: Snapshot; session: number; deferredBlur: boolean }>
  | Readonly<{ kind: 'armed'; token: HTMLElement; direction: Direction; position: number }>
  | Readonly<{ kind: 'dragging'; token: HTMLElement; source: number; template: string }>

const IDLE: EditorMode = Object.freeze({ kind: 'idle' })

function emacsDeletion(event: KeyboardEvent): Direction | null {
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return null
  if (!/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) return null
  const key = event.key.toLowerCase()
  return key === 'h' ? 'backward' : key === 'd' ? 'forward' : null
}
type TypingKind = 'insert' | 'delete'
type Checkpoint = Readonly<{
  before: Snapshot
  after: Snapshot
  manual: boolean
  typing: TypingKind | null
  time: number
  merged: boolean
}>

const HISTORY_LIMIT = 100
const TYPING_JOIN_MS = 600

const DRAG_MIME = 'application/x-eido-mod-token'
const LINE_BREAKS = /[\r\n\t\u2028\u2029]+/g
const DROPPED_TAGS = new Set([
  'SCRIPT', 'STYLE', 'TEMPLATE', 'IMG', 'PICTURE', 'VIDEO', 'AUDIO', 'IFRAME', 'OBJECT',
  'EMBED', 'CANVAS', 'SVG', 'MATH', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'METER',
  'PROGRESS',
])
const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIELDSET',
  'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
  'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT',
  'TH', 'THEAD', 'TR', 'UL',
])
const REJECTED_INPUT = new Set([
  'insertOrderedList', 'insertUnorderedList', 'insertHorizontalRule', 'insertLink',
  'insertFromYank', 'insertFromDrop', 'deleteByDrag', 'deleteByCut',
])
const RANGE_DELETIONS = new Set([
  'deleteWordBackward', 'deleteWordForward', 'deleteSoftLineBackward',
  'deleteSoftLineForward', 'deleteHardLineBackward', 'deleteHardLineForward',
  'deleteEntireSoftLine',
])
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'OS'])

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

const OPENING_MARKS = new Set(['(', '[', '{', '"', "'", '/', '-'])
const CLOSING_MARKS = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}', '"', "'", '/', '-'])

const isSpace = (unit: Unit | undefined): boolean => typeof unit === 'string' && /\s/.test(unit)
const isMark = (unit: Unit | undefined, marks: ReadonlySet<string>): boolean => (
  typeof unit === 'string' && marks.has(unit)
)

function placePill(doc: Doc, at: number): { doc: Unit[]; caret: number } {
  const index = clamp(at, 0, doc.length)
  const previous = doc[index - 1]
  const next = doc[index]
  const leading = previous !== undefined && !isSpace(previous) && !isMark(previous, OPENING_MARKS)
  const trailing = next !== undefined && !isSpace(next) && !isMark(next, CLOSING_MARKS)
  const inserted: Unit[] = []
  if (leading) inserted.push(' ')
  inserted.push(TOKEN)
  if (trailing) inserted.push(' ')
  return {
    doc: [...doc.slice(0, index), ...inserted, ...doc.slice(index)],
    caret: index + (leading ? 2 : 1),
  }
}

function liftUnit(doc: Doc, index: number): { doc: Unit[]; dropped: number | null } {
  const next = [...doc.slice(0, index), ...doc.slice(index + 1)]
  const before = next[index - 1]
  const after = next[index]
  if (isSpace(before) && (after === undefined || isSpace(after) || isMark(after, CLOSING_MARKS))) {
    next.splice(index - 1, 1)
    return { doc: next, dropped: index - 1 }
  }
  if (isSpace(after) && (before === undefined || isMark(before, OPENING_MARKS))) {
    next.splice(index, 1)
    return { doc: next, dropped: index }
  }
  return { doc: next, dropped: null }
}

function sameCaret(left: Caret | null, right: Caret | null): boolean {
  return Boolean(left && right && left.anchor === right.anchor && left.focus === right.focus)
}

function typingKindOf(inputType: string): TypingKind | null {
  if (inputType === 'insertText' || inputType === 'insertCompositionText') return 'insert'
  if (inputType === 'deleteContentBackward' || inputType === 'deleteContentForward') return 'delete'
  return null
}

function bound(stack: Checkpoint[]): void {
  if (stack.length > HISTORY_LIMIT) stack.splice(0, stack.length - HISTORY_LIMIT)
}

function isTokenElement(node: Node | null): node is HTMLElement {
  return node instanceof HTMLElement && node.dataset.token === 'value'
}

function isOwnedToken(root: HTMLElement, node: Node | null): node is HTMLElement {
  return isTokenElement(node) && node.parentNode === root
}

function tokenOf(root: HTMLElement, node: Node | null): HTMLElement | null {
  let current: Node | null = node
  while (current && current !== root) {
    if (isOwnedToken(root, current)) return current
    current = current.parentNode
  }
  return null
}

function isTrailingFiller(root: HTMLElement, node: Node): boolean {
  if (node.nodeName !== 'BR' || node.parentNode !== root) return false
  let next = node.nextSibling
  while (next) {
    if (!(next instanceof Text) || next.data) return false
    next = next.nextSibling
  }
  return true
}

function pushText(units: Unit[], text: string): void {
  for (let index = 0; index < text.length; index += 1) units.push(text.charAt(index))
}

function unitLength(root: HTMLElement, node: Node): number {
  if (node instanceof Text) return node.data.length
  if (!(node instanceof Element)) return 0
  if (isOwnedToken(root, node)) return 1
  if (DROPPED_TAGS.has(node.nodeName.toUpperCase())) return 0
  if (node.nodeName === 'BR') return isTrailingFiller(root, node) ? 0 : 1
  let total = 0
  for (const child of node.childNodes) total += unitLength(root, child)
  return total
}

function unitsBefore(root: HTMLElement, node: Node): number {
  let total = 0
  let current: Node | null = node
  while (current && current !== root) {
    let sibling = current.previousSibling
    while (sibling) {
      total += unitLength(root, sibling)
      sibling = sibling.previousSibling
    }
    current = current.parentNode
  }
  return total
}

type Bias = 'nearest' | 'before' | 'after'

function logicalOf(root: HTMLElement, node: Node, offset: number, bias: Bias): number | null {
  if (node !== root && !root.contains(node)) return null
  const token = tokenOf(root, node)
  if (token) {
    const start = unitsBefore(root, token)
    if (bias === 'before') return start
    if (bias === 'after') return start + 1
    if (node === token) return offset <= 0 ? start : start + 1
    const length = node instanceof Text ? node.data.length : node.childNodes.length
    return offset <= length / 2 ? start : start + 1
  }
  if (node instanceof Text) return unitsBefore(root, node) + clamp(offset, 0, node.data.length)
  let position = node === root ? 0 : unitsBefore(root, node)
  const children = node.childNodes
  const end = clamp(offset, 0, children.length)
  for (let index = 0; index < end; index += 1) position += unitLength(root, children[index]!)
  return position
}

function domPointOf(root: HTMLElement, position: number): [Node, number] {
  let total = 0
  const children = Array.from(root.childNodes)
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]!
    if (child instanceof Text) {
      if (!child.data.length) continue
      if (position <= total + child.data.length) return [child, position - total]
      total += child.data.length
      continue
    }
    const length = unitLength(root, child)
    if (position <= total) return [root, index]
    total += length
  }
  return [root, children.length]
}

function docOf(root: HTMLElement): Unit[] {
  const units: Unit[] = []
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child instanceof Text) pushText(units, child.data)
      else if (isOwnedToken(root, child)) units.push(TOKEN)
      else if (child instanceof Element) {
        const tag = child.nodeName.toUpperCase()
        if (DROPPED_TAGS.has(tag)) continue
        if (tag === 'BR') {
          if (!isTrailingFiller(root, child)) units.push(' ')
          continue
        }
        walk(child)
      }
    }
  }
  walk(root)
  return units
}

function isCanonical(root: HTMLElement): boolean {
  for (const child of root.childNodes) {
    if (child instanceof Text) continue
    if (isOwnedToken(root, child) && child.childNodes.length <= 1
      && (!child.firstChild || child.firstChild instanceof Text)) continue
    return false
  }
  return true
}

function sameDoc(left: Doc, right: Doc): boolean {
  return left.length === right.length && left.every((unit, index) => right[index] === unit)
}

function tokenCount(doc: Doc): number {
  let count = 0
  for (const unit of doc) if (unit === TOKEN) count += 1
  return count
}

function docFromTemplate(template: string, policy: PromptField['policy']): Unit[] {
  const units: Unit[] = []
  if (policy === 'plain') {
    pushText(units, template)
    return units
  }
  template.split(VALUE_SLOT).forEach((part, index) => {
    if (index > 0) units.push(TOKEN)
    pushText(units, part)
  })
  return units
}

function matchesSlot(doc: Doc, start: number): boolean {
  for (let index = 0; index < VALUE_SLOT.length; index += 1) {
    if (doc[start + index] !== VALUE_SLOT.charAt(index)) return false
  }
  return true
}

function convertSlots(doc: Doc, positions: readonly number[]): { doc: Unit[]; positions: number[]; changed: boolean } {
  const starts: number[] = []
  const next: Unit[] = []
  for (let index = 0; index < doc.length;) {
    if (matchesSlot(doc, index)) {
      starts.push(index)
      next.push(TOKEN)
      index += VALUE_SLOT.length
    } else {
      next.push(doc[index]!)
      index += 1
    }
  }
  if (!starts.length) return { doc: [...doc], positions: [...positions], changed: false }
  const shrink = VALUE_SLOT.length - 1
  const mapped = positions.map((position) => {
    let shift = 0
    for (const start of starts) {
      if (position >= start + VALUE_SLOT.length) shift += shrink
      else if (position > start) return start - shift + 1
      else break
    }
    return position - shift
  })
  return { doc: next, positions: mapped, changed: true }
}

function makeToken(value: string, interactive: boolean): HTMLSpanElement {
  const span = document.createElement('span')
  span.setAttribute('contenteditable', 'false')
  span.draggable = interactive
  span.dataset.token = 'value'
  span.className = 'mod-token'
  span.textContent = value
  return span
}

function setTokenText(token: HTMLElement, value: string): void {
  const text = token.firstChild
  if (text instanceof Text && token.childNodes.length === 1) {
    if (text.data !== value) text.data = value
  } else if (token.textContent !== value) {
    token.textContent = value
  }
}

function writeDoc(root: HTMLElement, doc: Doc, value: string, interactive: boolean): void {
  const runs: Unit[] = []
  let text = ''
  for (const unit of doc) {
    if (unit === TOKEN) {
      if (text) runs.push(text)
      text = ''
      runs.push(TOKEN)
    } else {
      text += unit
    }
  }
  if (text) runs.push(text)

  let child: ChildNode | null = root.firstChild
  const skipForeign = () => {
    while (child && !(child instanceof Text) && !isOwnedToken(root, child)) {
      const next: ChildNode | null = child.nextSibling
      child.remove()
      child = next
    }
    while (child instanceof Text && !child.data) {
      const next: ChildNode | null = child.nextSibling
      child.remove()
      child = next
    }
  }
  for (const run of runs) {
    skipForeign()
    if (typeof run === 'string') {
      if (child instanceof Text) {
        if (child.data !== run) child.data = run
        child = child.nextSibling
      } else {
        root.insertBefore(document.createTextNode(run), child)
      }
    } else if (child && isOwnedToken(root, child)) {
      setTokenText(child, value)
      child.draggable = interactive
      child = child.nextSibling
    } else {
      root.insertBefore(makeToken(value, interactive), child)
    }
  }
  while (child) {
    const next: ChildNode | null = child.nextSibling
    child.remove()
    child = next
  }
}

function displayTemplate(field: PromptField): string {
  if (!field.frame.trim()) return field.automatic
  return field.automatic === '' ? field.frame : field.frame.trim()
}

function modeOf(field: PromptField): 'automatic' | 'custom' {
  const trimmed = field.frame.trim()
  if (!trimmed) return 'automatic'
  return field.automatic !== '' && trimmed === field.automatic.trim() ? 'automatic' : 'custom'
}

export function frameToDom(root: HTMLElement, field: PromptField): void {
  const template = displayTemplate(field)
  const nodes: Node[] = []
  if (field.policy === 'plain') {
    if (template) nodes.push(document.createTextNode(template))
  } else {
    template.split(VALUE_SLOT).forEach((part, index) => {
      if (index > 0) nodes.push(makeToken(field.value, true))
      if (part) nodes.push(document.createTextNode(part))
    })
  }
  root.replaceChildren(...nodes)
}

export function domToFrame(root: HTMLElement, policy: PromptField['policy']): string {
  const out: string[] = []
  const walk = (node: Node) => {
    for (const child of node.childNodes) {
      if (child instanceof Text) {
        out.push(child.data)
        continue
      }
      if (!(child instanceof Element)) continue
      if (isOwnedToken(root, child)) {
        out.push(policy === 'plain' ? child.textContent ?? '' : VALUE_SLOT)
        continue
      }
      const tag = child.nodeName.toUpperCase()
      if (DROPPED_TAGS.has(tag)) continue
      if (tag === 'BR') {
        if (!isTrailingFiller(root, child)) out.push('\n')
        continue
      }
      const block = BLOCK_TAGS.has(tag)
      if (block) out.push(' ')
      walk(child)
      if (block) out.push(' ')
    }
  }
  walk(root)
  return out.join('').replace(/\u00A0/g, ' ').replace(LINE_BREAKS, ' ')
}

let editorOrdinal = 0

export function createLivePromptEditor(parent: HTMLElement, options: LiveEditorOptions): LiveEditor {
  const listeners = new AbortController()
  const { signal } = listeners
  const editorKey = `mod-live-${++editorOrdinal}`
  let view: LiveEditorView = options.initial
  let disposed = false

  const line = document.createElement('div')
  line.className = 'mod-live-line'
  line.dataset.policy = view.policy
  const prose = document.createElement('div')
  prose.id = options.id
  prose.className = 'mod-live-prose'
  prose.setAttribute('role', 'textbox')
  prose.setAttribute('contenteditable', 'true')
  prose.setAttribute('aria-multiline', 'false')
  prose.spellcheck = true
  prose.tabIndex = 0
  const restore = document.createElement('button')
  restore.type = 'button'
  restore.className = 'mod-restore'
  restore.dataset.kind = view.policy === 'optional' ? 'optional' : 'append'
  restore.hidden = true
  const plus = document.createElement('span')
  plus.className = 'mod-restore-plus'
  plus.setAttribute('aria-hidden', 'true')
  plus.textContent = '+'
  const restoreValue = document.createElement('span')
  restoreValue.className = 'mod-restore-value'
  restore.append(plus, restoreValue)
  const hint = document.createElement('span')
  hint.id = `${options.id}-restore-hint`
  hint.hidden = true
  hint.textContent = view.policy === 'optional' ? liveEditorWords.omittedHint : liveEditorWords.appendHint
  restore.setAttribute('aria-describedby', hint.id)
  const status = document.createElement('span')
  status.className = 'mod-live-status'
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  const caretMarker = document.createElement('span')
  caretMarker.className = 'mod-live-drop-caret'
  caretMarker.setAttribute('aria-hidden', 'true')
  caretMarker.hidden = true
  line.append(prose, restore, hint, status, caretMarker)
  parent.append(line)
  const disposeRestoreTip = attachModTooltip(restore, liveEditorWords.restoreTip)
  if (view.policy === 'plain') restore.disabled = true

  let mode: EditorMode = IDLE
  let pendingView: LiveEditorView | null = null
  let session = 0
  let inputRevision = 0
  let saved: Caret | null = null
  let dragEndedAt = 0
  let blurHeldByRestore = false
  let undo: Checkpoint[] = []
  let redo: Checkpoint[] = []
  let typingRun: Checkpoint | null = null
  let replaceAll = false
  let fallbackTimer: number | null = null
  let skipIdentical: string | null = null
  let suppressBlur = false
  let settledTemplate = displayTemplate(view)
  let lastSnapshot: Snapshot = { doc: [], caret: null }

  const focused = () => document.activeElement === prose
  const composing = () => mode.kind === 'composing'
  const armed = () => (mode.kind === 'armed' ? mode : null)
  const drag = () => (mode.kind === 'dragging' ? mode : null)
  const leaveEditing = () => {
    if (mode.kind === 'editing') mode = IDLE
  }

  const liveCaret = (): Caret | null => {
    const selection = document.getSelection()
    if (!selection || selection.rangeCount === 0) return null
    const { anchorNode, focusNode, anchorOffset, focusOffset } = selection
    if (!anchorNode || !focusNode) return null
    if ((anchorNode !== prose && !prose.contains(anchorNode)) || (focusNode !== prose && !prose.contains(focusNode))) {
      return null
    }
    const anchorNear = logicalOf(prose, anchorNode, anchorOffset, 'nearest')
    const focusNear = logicalOf(prose, focusNode, focusOffset, 'nearest')
    if (anchorNear === null || focusNear === null) return null
    if (selection.isCollapsed) return { anchor: anchorNear, focus: anchorNear }
    const forward = anchorNear <= focusNear
    const anchor = logicalOf(prose, anchorNode, anchorOffset, forward ? 'before' : 'after')
    const focus = logicalOf(prose, focusNode, focusOffset, forward ? 'after' : 'before')
    return anchor === null || focus === null ? null : { anchor, focus }
  }

  const record = () => {
    const caret = liveCaret()
    if (caret) saved = caret
    return caret
  }

  const writeCaret = (caret: Caret) => {
    const length = docOf(prose).length
    const anchor = clamp(caret.anchor, 0, length)
    const focus = clamp(caret.focus, 0, length)
    saved = { anchor, focus }
    if (!focused()) return
    const selection = document.getSelection()
    if (!selection) return
    const [anchorNode, anchorOffset] = domPointOf(prose, anchor)
    const [focusNode, focusOffset] = domPointOf(prose, focus)
    if (typeof selection.setBaseAndExtent === 'function') {
      selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset)
      return
    }
    const range = document.createRange()
    const [startNode, startOffset] = anchor <= focus ? [anchorNode, anchorOffset] : [focusNode, focusOffset]
    range.setStart(startNode, startOffset)
    range.collapse(true)
    selection.removeAllRanges()
    selection.addRange(range)
    if (anchor !== focus && typeof selection.extend === 'function') selection.extend(focusNode, focusOffset)
  }

  const snapshot = (): Snapshot => ({ doc: docOf(prose), caret: liveCaret() ?? saved })

  const clearStatus = () => {
    if (status.textContent) status.textContent = ''
  }

  const onOutsidePointer = () => disarm()

  function disarm() {
    const current = armed()
    if (!current) return
    delete current.token.dataset.armed
    mode = IDLE
    clearStatus()
    document.removeEventListener('pointerdown', onOutsidePointer, true)
  }

  const arm = (token: HTMLElement, direction: Direction, position: number) => {
    disarm()
    mode = { kind: 'armed', token, direction, position }
    token.dataset.armed = 'true'
    status.textContent = liveEditorWords.pressAgain
    document.addEventListener('pointerdown', onOutsidePointer, { capture: true, signal })
  }

  const cancelFallback = () => {
    if (fallbackTimer !== null) window.clearTimeout(fallbackTimer)
    fallbackTimer = null
  }

  const clearCaretMarker = () => {
    caretMarker.hidden = true
  }

  const cancelDrag = (): boolean => {
    const active = drag()
    if (!active) return false
    mode = IDLE
    delete active.token.dataset.dragging
    clearCaretMarker()
    return true
  }

  const clearHistory = () => {
    undo = []
    redo = []
    typingRun = null
    leaveEditing()
  }

  const report = () => {
    const raw = domToFrame(prose, view.policy)
    options.onInput(raw)
    return raw
  }

  const cleanReturn = () => domToFrame(prose, view.policy).trim() === settledTemplate.trim()

  const applyChrome = () => {
    const { interactive } = view
    line.dataset.policy = view.policy
    line.dataset.inactive = String(view.muted)
    prose.setAttribute('aria-label', view.name)
    prose.setAttribute('contenteditable', interactive ? 'true' : 'false')
    prose.tabIndex = interactive ? 0 : -1
    if (interactive) prose.removeAttribute('aria-disabled')
    else prose.setAttribute('aria-disabled', 'true')
    prose.dataset.mode = modeOf(view)
    const doc = docOf(prose)
    if (view.placeholder && doc.length === 0) {
      prose.setAttribute('aria-placeholder', view.placeholder)
      prose.dataset.empty = 'true'
    } else {
      prose.removeAttribute('aria-placeholder')
      delete prose.dataset.empty
    }
    for (const child of prose.childNodes) {
      if (isOwnedToken(prose, child)) {
        setTokenText(child, view.value)
        child.draggable = interactive
      }
    }
    if (view.policy === 'plain') {
      restore.hidden = true
      restore.disabled = true
      line.removeAttribute('data-restore')
      return
    }
    const textOnly = doc.length > 0 && tokenCount(doc) === 0
    const show = textOnly && modeOf(view) === 'custom'
    restore.hidden = !show
    restore.disabled = !interactive
    restore.dataset.kind = view.policy === 'optional' ? 'optional' : 'append'
    hint.textContent = view.policy === 'optional' ? liveEditorWords.omittedHint : liveEditorWords.appendHint
    if (restoreValue.textContent !== view.value) restoreValue.textContent = view.value
    restore.setAttribute('aria-label', `Insert ${view.value} into ${view.name}`)
    if (show) line.dataset.restore = restore.dataset.kind
    else line.removeAttribute('data-restore')
  }

  const reconcile = (template: string) => {
    const caret = focused() ? liveCaret() ?? saved : null
    const before = docOf(prose)
    const after = docFromTemplate(template, view.policy)
    writeDoc(prose, after, view.value, view.interactive)
    if (!caret) return
    let prefix = 0
    while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix += 1
    let suffix = 0
    while (
      suffix < before.length - prefix
      && suffix < after.length - prefix
      && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
    ) suffix += 1
    const map = (position: number) => {
      if (position <= prefix) return position
      if (position >= before.length - suffix) return position - before.length + after.length
      return clamp(position, prefix, after.length - suffix)
    }
    writeCaret({ anchor: map(caret.anchor), focus: map(caret.focus) })
  }

  const paint = (reason: 'paint' | 'settle') => {
    const required = displayTemplate(view)
    const current = domToFrame(prose, view.policy)
    if (reason === 'settle') {
      settledTemplate = required
      if (current !== required) reconcile(required)
    } else if (current.trim() !== required.trim() && !focused()) {
      reconcile(required)
    }
    applyChrome()
    if (reason === 'settle') lastSnapshot = snapshot()
  }

  const pushCheckpoint = (before: Snapshot, manual: boolean, typing: TypingKind | null = null) => {
    const after = snapshot()
    lastSnapshot = after
    if (sameDoc(before.doc, after.doc)) return
    const time = Date.now()
    const kind = manual || tokenCount(before.doc) !== tokenCount(after.doc) ? null : typing
    const head = undo[undo.length - 1]
    if (
      kind && head && head === typingRun && head.typing === kind
      && time - head.time <= TYPING_JOIN_MS
      && sameCaret(head.after.caret, before.caret)
      && sameDoc(head.after.doc, before.doc)
    ) {
      const joined: Checkpoint = { ...head, after, time, merged: true }
      undo[undo.length - 1] = joined
      typingRun = joined
    } else {
      const entry: Checkpoint = { before, after, manual, typing: kind, time, merged: false }
      undo.push(entry)
      bound(undo)
      typingRun = kind ? entry : null
    }
    redo = []
  }

  const applyEdit = (doc: Doc, caret: Caret) => {
    const before = snapshot()
    writeDoc(prose, doc, view.value, view.interactive)
    writeCaret(caret)
    pushCheckpoint(before, true)
    inputRevision += 1
    report()
    if (cleanReturn()) clearHistory()
    applyChrome()
  }

  const applySnapshot = (target: Snapshot) => {
    writeDoc(prose, target.doc, view.value, view.interactive)
    if (target.caret) writeCaret(target.caret)
  }

  const stepLocal = (direction: 'undo' | 'redo') => {
    const from = direction === 'undo' ? undo : redo
    const to = direction === 'undo' ? redo : undo
    const entry = from.pop()
    if (!entry) return
    typingRun = null
    to.push(entry)
    applySnapshot(direction === 'undo' ? entry.before : entry.after)
    lastSnapshot = snapshot()
    inputRevision += 1
    report()
    if (cleanReturn()) clearHistory()
    applyChrome()
  }

  const reconcileNative = (direction: 'undo' | 'redo') => {
    typingRun = null
    const now = docOf(prose)
    const partial = (entry: Checkpoint) => (
      entry.merged && !entry.manual && !sameDoc(entry.before.doc, now) && !sameDoc(entry.after.doc, now)
    )
    if (direction === 'undo') {
      for (let index = undo.length - 1; index >= 0; index -= 1) {
        if (sameDoc(undo[index]!.before.doc, now)) {
          redo.push(...undo.splice(index).reverse())
          return
        }
      }
      const entry = undo.pop()
      if (!entry) return
      if (partial(entry)) {
        const middle = snapshot()
        undo.push({ ...entry, after: middle })
        redo.push({ ...entry, before: middle })
        bound(redo)
        return
      }
      redo.push(entry)
      applySnapshot(entry.before)
      return
    }
    for (let index = redo.length - 1; index >= 0; index -= 1) {
      if (sameDoc(redo[index]!.after.doc, now)) {
        undo.push(...redo.splice(index).reverse())
        return
      }
    }
    const entry = redo.pop()
    if (!entry) return
    if (partial(entry)) {
      const middle = snapshot()
      undo.push({ ...entry, after: middle })
      redo.push({ ...entry, before: middle })
      bound(undo)
      return
    }
    undo.push(entry)
    applySnapshot(entry.after)
  }

  const processInput = (inputType: string) => {
    disarm()
    inputRevision += 1
    let caret = liveCaret()
    let rewrote = false
    if (!isCanonical(prose)) {
      const length = docOf(prose).length
      const frame = domToFrame(prose, view.policy)
      const doc = docFromTemplate(frame, view.policy)
      writeDoc(prose, doc, view.value, view.interactive)
      if (caret) {
        const scale = (position: number) => (length ? Math.round(position / length * doc.length) : 0)
        caret = { anchor: scale(caret.anchor), focus: scale(caret.focus) }
      }
      rewrote = true
    }
    let manual = rewrote
    if (view.policy !== 'plain') {
      const doc = docOf(prose)
      const positions = caret ? [caret.anchor, caret.focus] : []
      const converted = convertSlots(doc, positions)
      if (converted.changed) {
        writeDoc(prose, converted.doc, view.value, view.interactive)
        if (caret) caret = { anchor: converted.positions[0]!, focus: converted.positions[1]! }
        manual = true
        rewrote = true
      }
    }
    if (docOf(prose).length === 0 && view.automatic !== '') {
      const doc = docFromTemplate(view.automatic, view.policy)
      writeDoc(prose, doc, view.value, view.interactive)
      caret = replaceAll ? { anchor: 0, focus: doc.length } : { anchor: 0, focus: 0 }
      manual = true
      rewrote = true
    }
    replaceAll = false
    if (rewrote && caret) writeCaret(caret)
    else record()

    if (inputType === 'historyUndo' || inputType === 'historyRedo') {
      reconcileNative(inputType === 'historyUndo' ? 'undo' : 'redo')
    } else {
      const before = mode.kind === 'editing' ? mode.pendingBefore : lastSnapshot
      leaveEditing()
      pushCheckpoint(before, manual, typingKindOf(inputType))
    }
    lastSnapshot = snapshot()
    const raw = report()
    skipIdentical = null
    if (cleanReturn()) clearHistory()
    applyChrome()
    return raw
  }

  const deleteAdjacent = (direction: Direction, repeat: boolean): boolean => {
    const caret = liveCaret()
    if (!caret || caret.anchor !== caret.focus) {
      disarm()
      return false
    }
    const current = armed()
    if (current && repeat) return true
    const position = caret.focus
    const doc = docOf(prose)
    const unit = direction === 'backward' ? position - 1 : position
    if (unit < 0 || unit >= doc.length || doc[unit] !== TOKEN) {
      disarm()
      return false
    }
    let token: HTMLElement | null = null
    let total = 0
    for (const child of prose.childNodes) {
      if (isOwnedToken(prose, child) && total === unit) {
        token = child
        break
      }
      total += unitLength(prose, child)
    }
    if (!token) return false
    if (current && current.token === token && current.direction === direction && current.position === position) {
      disarm()
      applyEdit([...doc.slice(0, unit), ...doc.slice(unit + 1)], { anchor: unit, focus: unit })
      return true
    }
    arm(token, direction, position)
    return true
  }

  const insertPlain = (raw: string) => {
    const text = raw.replace(LINE_BREAKS, ' ')
    if (!text) return
    disarm()
    const doc = docOf(prose)
    const caret = liveCaret() ?? saved ?? { anchor: doc.length, focus: doc.length }
    const start = clamp(Math.min(caret.anchor, caret.focus), 0, doc.length)
    const end = clamp(Math.max(caret.anchor, caret.focus), 0, doc.length)
    const inserted: Unit[] = []
    pushText(inserted, text)
    let next: Unit[] = [...doc.slice(0, start), ...inserted, ...doc.slice(end)]
    let after = start + inserted.length
    if (view.policy !== 'plain') {
      const converted = convertSlots(next, [after])
      next = converted.doc
      after = converted.positions[0]!
    }
    applyEdit(next, { anchor: after, focus: after })
  }

  const selectedText = (): { start: number; end: number; text: string } | null => {
    const caret = liveCaret()
    if (!caret || caret.anchor === caret.focus) return null
    const start = Math.min(caret.anchor, caret.focus)
    const end = Math.max(caret.anchor, caret.focus)
    const text = docOf(prose).slice(start, end).map((unit) => (unit === TOKEN ? view.value : unit)).join('')
    return { start, end, text }
  }

  const scheduleFallback = (direction: 'undo' | 'redo') => {
    cancelFallback()
    const revision = inputRevision
    const sessionAtKey = session
    const before = docOf(prose)
    fallbackTimer = window.setTimeout(() => {
      fallbackTimer = null
      if (disposed || composing() || session !== sessionAtKey || inputRevision !== revision) return
      if (!focused() || !sameDoc(docOf(prose), before)) return
      stepLocal(direction)
    }, 0)
  }

  const historyKey = (event: KeyboardEvent): 'undo' | 'redo' | null => {
    if (event.altKey || !(event.metaKey || event.ctrlKey)) return null
    const key = event.key.toLowerCase()
    if (key === 'y') return 'redo'
    if (key !== 'z') return null
    return event.shiftKey ? 'redo' : 'undo'
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (disposed || !view.interactive) return
    if (composing() || event.isComposing || event.keyCode === 229) return
    const direction = historyKey(event)
    if (direction) {
      const stack = direction === 'undo' ? undo : redo
      const head = stack[stack.length - 1]
      if (!head || head.manual) {
        event.preventDefault()
        event.stopPropagation()
        if (head) stepLocal(direction)
        return
      }
      event.stopPropagation()
      scheduleFallback(direction)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      disarm()
      prose.blur()
      return
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      if (event.altKey || event.ctrlKey || event.metaKey) {
        disarm()
        return
      }
      if (deleteAdjacent(event.key === 'Backspace' ? 'backward' : 'forward', event.repeat)) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    const emacs = emacsDeletion(event)
    if (emacs) {
      if (deleteAdjacent(emacs, event.repeat)) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    if (event.key === 'Escape' || MODIFIER_KEYS.has(event.key)) return
    disarm()
  }

  const onKeyUp = () => {
    record()
  }

  const rangeDeletion = (event: InputEvent): boolean => {
    const caret = liveCaret()
    if (!caret || caret.anchor !== caret.focus) return false
    const backward = event.inputType.endsWith('Backward')
    const position = caret.focus
    const doc = docOf(prose)
    const ranges = typeof event.getTargetRanges === 'function' ? event.getTargetRanges() : []
    let start = position
    let end = position
    const target = ranges[0]
    if (target) {
      const from = logicalOf(prose, target.startContainer, target.startOffset, 'before')
      const to = logicalOf(prose, target.endContainer, target.endOffset, 'after')
      if (from === null || to === null) return false
      start = Math.min(from, to)
      end = Math.max(from, to)
    } else if (backward ? doc[position - 1] === TOKEN : doc[position] === TOKEN) {
      return deleteAdjacent(backward ? 'backward' : 'forward', false)
    } else {
      return false
    }
    if (backward) {
      let edge = -1
      for (let index = position - 1; index >= start; index -= 1) {
        if (doc[index] === TOKEN) {
          edge = index
          break
        }
      }
      if (edge < 0) return false
      if (edge === position - 1) return deleteAdjacent('backward', false)
      applyEdit([...doc.slice(0, edge + 1), ...doc.slice(position)], { anchor: edge + 1, focus: edge + 1 })
      return true
    }
    let edge = -1
    for (let index = position; index < end; index += 1) {
      if (doc[index] === TOKEN) {
        edge = index
        break
      }
    }
    if (edge < 0) return false
    if (edge === position) return deleteAdjacent('forward', false)
    applyEdit([...doc.slice(0, position), ...doc.slice(edge)], { anchor: position, focus: position })
    return true
  }

  const onBeforeInput = (event: InputEvent) => {
    if (disposed) return
    if (!view.interactive) {
      event.preventDefault()
      return
    }
    const type = event.inputType
    if (composing() || event.isComposing || type === 'insertCompositionText') return
    if (type === 'insertParagraph' || type === 'insertLineBreak') {
      event.preventDefault()
      event.stopPropagation()
      disarm()
      prose.blur()
      return
    }
    if (type === 'insertFromPaste' || type === 'insertFromPasteAsQuotation') {
      event.preventDefault()
      const text = event.dataTransfer?.getData('text/plain') ?? ''
      if (text) insertPlain(text)
      return
    }
    if (type.startsWith('format') || REJECTED_INPUT.has(type)) {
      event.preventDefault()
      return
    }
    if (type === 'historyUndo' || type === 'historyRedo') {
      const stack = type === 'historyUndo' ? undo : redo
      if (stack[stack.length - 1]?.manual) {
        event.preventDefault()
        stepLocal(type === 'historyUndo' ? 'undo' : 'redo')
      }
      return
    }
    if (type === 'deleteContentBackward' || type === 'deleteContentForward') {
      const caret = liveCaret()
      if (caret && caret.anchor === caret.focus) {
        if (deleteAdjacent(type === 'deleteContentBackward' ? 'backward' : 'forward', false)) {
          event.preventDefault()
          return
        }
      }
    } else if (RANGE_DELETIONS.has(type)) {
      if (rangeDeletion(event)) {
        event.preventDefault()
        return
      }
    }
    const caret = liveCaret()
    const length = docOf(prose).length
    replaceAll = Boolean(
      caret && type.startsWith('delete') && length > 0
      && Math.min(caret.anchor, caret.focus) === 0 && Math.max(caret.anchor, caret.focus) === length,
    )
    if (mode.kind !== 'editing') {
      disarm()
      cancelDrag()
      mode = { kind: 'editing', pendingBefore: snapshot() }
    }
  }

  const onInput = (event: Event) => {
    if (disposed || !view.interactive) return
    const input = event as InputEvent
    if (composing() || input.isComposing) return
    cancelFallback()
    const raw = domToFrame(prose, view.policy)
    if (skipIdentical !== null && raw === skipIdentical) {
      skipIdentical = null
      return
    }
    processInput(input.inputType ?? '')
  }

  const onPaste = (event: ClipboardEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (disposed || !view.interactive || composing()) return
    insertPlain(event.clipboardData?.getData('text/plain') ?? '')
  }

  const onCopy = (event: ClipboardEvent) => {
    const selected = selectedText()
    if (!selected) return
    event.preventDefault()
    event.stopPropagation()
    event.clipboardData?.setData('text/plain', selected.text)
  }

  const onCut = (event: ClipboardEvent) => {
    const selected = selectedText()
    if (!selected) return
    event.preventDefault()
    event.stopPropagation()
    event.clipboardData?.setData('text/plain', selected.text)
    if (!view.interactive || composing()) return
    const doc = docOf(prose)
    applyEdit([...doc.slice(0, selected.start), ...doc.slice(selected.end)], {
      anchor: selected.start,
      focus: selected.start,
    })
  }

  const pointToLogical = (x: number, y: number): number | null => {
    type CaretPosition = { offsetNode: Node; offset: number }
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => CaretPosition | null
      caretRangeFromPoint?: (x: number, y: number) => Range | null
    }
    let node: Node | null = null
    let offset = 0
    const position = doc.caretPositionFromPoint?.(x, y)
    if (position) {
      node = position.offsetNode
      offset = position.offset
    } else {
      const range = doc.caretRangeFromPoint?.(x, y)
      if (range) {
        node = range.startContainer
        offset = range.startOffset
      }
    }
    if (node) {
      if (node !== prose && !prose.contains(node)) return null
      const token = tokenOf(prose, node)
      if (token) {
        const rect = token.getBoundingClientRect()
        const rtl = window.getComputedStyle(prose).direction === 'rtl'
        let after = x > rect.left + rect.width / 2
        if (rtl) after = !after
        const start = unitsBefore(prose, token)
        return after ? start + 1 : start
      }
      return logicalOf(prose, node, offset, 'nearest')
    }
    const bounds = prose.getBoundingClientRect()
    const inside = x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom
    if (!inside) return null
    return saved?.focus ?? docOf(prose).length
  }

  const drawCaretMarker = (position: number) => {
    const [node, offset] = domPointOf(prose, position)
    const range = document.createRange()
    try {
      range.setStart(node, offset)
      range.collapse(true)
    } catch {
      clearCaretMarker()
      return
    }
    const rect = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null
    const host = line.getBoundingClientRect()
    if (!rect || (!rect.height && !rect.width && !rect.left)) {
      clearCaretMarker()
      return
    }
    caretMarker.style.left = `${rect.left - host.left}px`
    caretMarker.style.top = `${rect.top - host.top}px`
    caretMarker.style.height = `${rect.height || 16}px`
    caretMarker.hidden = false
  }

  const onDragStart = (event: DragEvent) => {
    const token = event.target instanceof Node ? tokenOf(prose, event.target) : null
    if (!token || !view.interactive || composing() || !event.dataTransfer) {
      event.preventDefault()
      return
    }
    disarm()
    leaveEditing()
    event.stopPropagation()
    mode = { kind: 'dragging', token, source: unitsBefore(prose, token), template: domToFrame(prose, view.policy) }
    event.dataTransfer.setData(DRAG_MIME, editorKey)
    event.dataTransfer.effectAllowed = 'move'
    token.dataset.dragging = 'true'
  }

  const ownsDrag = (event: DragEvent) => Boolean(
    drag() && event.dataTransfer && Array.from(event.dataTransfer.types).includes(DRAG_MIME),
  )

  const onDragOver = (event: DragEvent) => {
    if (!ownsDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    const position = pointToLogical(event.clientX, event.clientY)
    if (position === null) clearCaretMarker()
    else drawCaretMarker(position)
  }

  const onDrop = (event: DragEvent) => {
    const active = drag()
    if (!active) return
    event.preventDefault()
    event.stopPropagation()
    const destination = ownsDrag(event) ? pointToLogical(event.clientX, event.clientY) : null
    cancelDrag()
    dragEndedAt = Date.now()
    if (destination === null || domToFrame(prose, view.policy) !== active.template) return
    if (!active.token.isConnected || unitsBefore(prose, active.token) !== active.source) return
    const source = active.source
    if (destination === source || destination === source + 1) return
    const doc = docOf(prose)
    const lifted = liftUnit(doc, source)
    let at = destination > source ? destination - 1 : destination
    if (lifted.dropped !== null && lifted.dropped < at) at -= 1
    const placed = placePill(lifted.doc, at)
    if (sameDoc(placed.doc, doc)) return
    prose.focus({ preventScroll: true })
    applyEdit(placed.doc, { anchor: placed.caret, focus: placed.caret })
  }

  const onDragEnd = () => {
    if (cancelDrag()) dragEndedAt = Date.now()
  }

  const onClick = (event: MouseEvent) => {
    const token = event.target instanceof Node ? tokenOf(prose, event.target) : null
    if (!token || !view.interactive || Date.now() - dragEndedAt < 50) return
    const rect = token.getBoundingClientRect()
    const rtl = window.getComputedStyle(prose).direction === 'rtl'
    let after = event.clientX > rect.left + rect.width / 2
    if (rtl) after = !after
    const start = unitsBefore(prose, token)
    if (!focused()) prose.focus({ preventScroll: true })
    writeCaret({ anchor: after ? start + 1 : start, focus: after ? start + 1 : start })
  }

  const onSelectionChange = () => {
    if (disposed) return
    const caret = liveCaret()
    if (!caret) return
    const previous = saved
    saved = caret
    const current = armed()
    if (current && (!previous || previous.anchor !== caret.anchor || previous.focus !== caret.focus)) {
      if (caret.anchor !== current.position || caret.focus !== current.position) disarm()
    }
  }

  const restoreUsable = () => !restore.hidden && !restore.disabled && view.interactive

  const onBlur = (event: FocusEvent) => {
    record()
    disarm()
    cancelDrag()
    cancelFallback()
    leaveEditing()
    if (disposed || suppressBlur) return
    if (mode.kind === 'composing') {
      mode = { ...mode, deferredBlur: true }
      return
    }
    if (event.relatedTarget === restore && restoreUsable()) {
      blurHeldByRestore = true
      return
    }
    options.onBlur()
  }

  const onRestoreBlur = (event: FocusEvent) => {
    if (!blurHeldByRestore) return
    if (event.relatedTarget === prose) return
    blurHeldByRestore = false
    if (!disposed && !suppressBlur) options.onBlur()
  }

  const onFocus = () => {
    blurHeldByRestore = false
    record()
  }

  const onCompositionStart = () => {
    if (disposed) return
    disarm()
    cancelFallback()
    cancelDrag()
    mode = { kind: 'composing', before: snapshot(), session, deferredBlur: false }
    options.onComposition?.(true)
  }

  const onCompositionEnd = () => {
    if (mode.kind !== 'composing') return
    const ended = mode
    mode = IDLE
    if (disposed) return
    if (ended.session !== session) {
      options.onComposition?.(false)
      return
    }
    mode = { kind: 'editing', pendingBefore: ended.before }
    const raw = processInput('insertCompositionText')
    skipIdentical = raw
    options.onComposition?.(false)
    if (pendingView) {
      const next = pendingView
      pendingView = null
      view = next
      paint('paint')
    }
    if (ended.deferredBlur) options.onBlur()
  }

  const closeComposition = () => {
    if (mode.kind !== 'composing') return
    session += 1
    pendingView = null
    mode = IDLE
    suppressBlur = true
    try {
      if (focused()) prose.blur()
    } finally {
      suppressBlur = false
    }
    options.onComposition?.(false)
  }

  const onRestorePointer = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }

  const onRestoreClick = (event: MouseEvent) => {
    event.stopPropagation()
    if (disposed || restore.disabled || restore.hidden || !view.interactive || composing()) return
    blurHeldByRestore = false
    disarm()
    const doc = docOf(prose)
    const placed = placePill(doc, saved ? saved.focus : doc.length)
    restore.hidden = true
    line.removeAttribute('data-restore')
    prose.focus({ preventScroll: true })
    applyEdit(placed.doc, { anchor: placed.caret, focus: placed.caret })
  }

  const listen = <T extends Event>(
    target: EventTarget,
    type: string,
    handler: (event: T) => void,
    capture = false,
  ) => target.addEventListener(type, handler as EventListener, { signal, capture })

  listen<KeyboardEvent>(prose, 'keydown', onKeyDown)
  listen(prose, 'keyup', onKeyUp)
  listen<InputEvent>(prose, 'beforeinput', onBeforeInput)
  listen(prose, 'input', onInput)
  listen<ClipboardEvent>(prose, 'paste', onPaste)
  listen<ClipboardEvent>(prose, 'copy', onCopy)
  listen<ClipboardEvent>(prose, 'cut', onCut)
  listen<DragEvent>(prose, 'dragstart', onDragStart)
  listen<DragEvent>(prose, 'dragover', onDragOver)
  listen<DragEvent>(prose, 'drop', onDrop)
  listen(prose, 'dragend', onDragEnd)
  listen(prose, 'dragleave', clearCaretMarker)
  listen<MouseEvent>(prose, 'click', onClick)
  listen(prose, 'focus', onFocus)
  listen<FocusEvent>(prose, 'blur', onBlur)
  listen(prose, 'compositionstart', onCompositionStart)
  listen(prose, 'compositionend', onCompositionEnd)
  listen(prose, 'pointerup', () => record())
  listen(prose, 'pointerdown', () => disarm())
  listen(document, 'selectionchange', onSelectionChange)
  listen(restore, 'pointerdown', onRestorePointer)
  listen(restore, 'mousedown', onRestorePointer)
  listen<MouseEvent>(restore, 'click', onRestoreClick)
  listen<FocusEvent>(restore, 'blur', onRestoreBlur)

  frameToDom(prose, view)
  applyChrome()
  lastSnapshot = { doc: docOf(prose), caret: null }

  return {
    element: prose,
    restore,
    update(next, reason) {
      if (disposed) return
      const wasInteractive = view.interactive
      const locking = wasInteractive && !next.interactive
      if (composing()) {
        if (reason !== 'settle' && !locking) {
          pendingView = next
          return
        }
        closeComposition()
      }
      const docBefore = docOf(prose)
      view = next
      if (reason === 'settle' || locking) {
        session += 1
        disarm()
        cancelDrag()
        cancelFallback()
        clearHistory()
        skipIdentical = null
      }
      paint(reason)
      if (!focused() && !sameDoc(docBefore, docOf(prose))) saved = null
    },
    bookmark() {
      return liveCaret() ?? saved
    },
    focus(caret) {
      if (disposed || !view.interactive) return
      prose.focus({ preventScroll: true })
      const target = caret ?? saved
      if (target) writeCaret(target)
    },
    cancelInteraction() {
      cancelDrag()
      disarm()
      cancelFallback()
    },
    composing,
    endComposition: closeComposition,
    dispose() {
      if (disposed) return
      disposed = true
      cancelFallback()
      disarm()
      cancelDrag()
      listeners.abort()
      disposeRestoreTip()
      clearHistory()
      line.remove()
    },
  }
}
