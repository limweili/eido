import {
  $createRangeSelection,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isLineBreakNode,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  SELECTION_CHANGE_COMMAND,
  getNearestEditorFromDOMNode,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
  type PointType,
  type RangeSelection,
} from 'lexical'
import { changedPart, charactersOf } from '../../shared/changedPart'

type Place = Pick<PointType, 'key' | 'offset' | 'type'> & { start: number; length: number }

function readEditorText() {
  const places: Place[] = []
  const starts = new Map<string, number>()
  const ends = new Map<string, number>()
  let text = ''
  const addEmptyLine = (key: string, offset: number) => {
    places.push({ key, offset, type: 'element', start: text.length, length: 0 })
  }
  const read = (node: LexicalNode) => {
    const key = node.getKey()
    starts.set(key, text.length)
    if (!$isElementNode(node)) {
      if ($isTextNode(node)) {
        places.push({ key, offset: 0, type: 'text', start: text.length, length: node.getTextContentSize() })
      }
      text += node.getTextContent()
      ends.set(key, text.length)
      return
    }
    const children = node.getChildren()
    children.forEach((child, index) => {
      if ($isLineBreakNode(child)) addEmptyLine(key, index)
      read(child)
    })
    if (!children.length) addEmptyLine(key, 0)
    ends.set(key, children.length ? ends.get(children[children.length - 1].getKey())! : text.length)
    text += '\n'
  }
  read($getRoot())
  const offsetOf = ({ key, offset, type }: PointType) => {
    if (type === 'text') return starts.get(key)! + offset
    const next = $getNodeByKey<ElementNode>(key)!.getChildAtIndex(offset)
    return next ? starts.get(next.getKey())! : ends.get(key)!
  }
  return { text, places, offsetOf }
}

type Ends = { anchor: number; focus: number }

function placeOfSameLines(before: string, after: string, { anchor, focus }: Ends): Ends | undefined {
  const start = before.slice(0, Math.min(anchor, focus)).lastIndexOf('\n') + 1
  const lines = before.slice(start, before.indexOf('\n', Math.max(anchor, focus)))
  const onlyPlaceIn = (text: string) => {
    const place = `\n${text}`.indexOf(`\n${lines}\n`)
    return place === `\n${text}`.lastIndexOf(`\n${lines}\n`) ? place : -1
  }
  const place = onlyPlaceIn(before) < 0 ? -1 : onlyPlaceIn(after)
  return place < 0 ? undefined : { anchor: place + anchor - start, focus: place + focus - start }
}

function placeAfterChange(before: string, after: string, ends: Ends): Ends {
  const { textBefore, text, textAfter } = changedPart(charactersOf(before), charactersOf(after))
  const moved = (offset: number) => {
    if (offset <= textBefore.length) return offset
    const fromEnd = before.length - offset
    if (fromEnd <= textAfter.length) return after.length - fromEnd
    let place = textBefore.length
    for (const { length } of charactersOf(text)) {
      if (place + length > offset) break
      place += length
    }
    return place
  }
  const anchor = moved(ends.anchor)
  const focus = moved(ends.focus)
  const selectedIn = (whole: string, a: number, b: number) => whole.slice(Math.min(a, b), Math.max(a, b))
  const sameTextIsSelected = selectedIn(before, ends.anchor, ends.focus) === selectedIn(after, anchor, focus)
  return { anchor: sameTextIsSelected ? anchor : focus, focus }
}

export function placeInNewText(before: string, after: string, ends: Ends): Ends {
  return placeOfSameLines(before, after, ends) ?? placeAfterChange(before, after, ends)
}

function setPoint(point: PointType, offset: number, places: readonly Place[]) {
  const place = places.find(({ start, length }) => offset <= start + length) ?? places[places.length - 1]
  const offsetInPlace = Math.min(Math.max(offset - place.start, 0), place.length)
  point.set(place.key, place.offset + offsetInPlace, place.type)
}

function unlessItFails<Result>(work: () => Result): Result | undefined {
  try {
    return work()
  } catch {
    return undefined
  }
}

function formatOfText({ anchor }: RangeSelection): number {
  const node = anchor.getNode()
  return $isTextNode(node) ? node.getFormat() : 0
}

function readCursor(editor: LexicalEditor) {
  return editor.getEditorState().read(() => {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return undefined
    const { text, offsetOf } = readEditorText()
    return { text, ends: { anchor: offsetOf(selection.anchor), focus: offsetOf(selection.focus) }, chosenFormat: selection.format ^ formatOfText(selection) }
  })
}

type Cursor = NonNullable<ReturnType<typeof readCursor>>

function putCursor({ anchor, focus }: Ends, chosenFormat: number, places = readEditorText().places) {
  const selection = $createRangeSelection()
  setPoint(selection.anchor, anchor, places)
  setPoint(selection.focus, focus, places)
  selection.format = formatOfText(selection) ^ chosenFormat
  $setSelection(selection)
}

function putCursorBack({ text: before, ends, chosenFormat }: Cursor) {
  const { text, places } = readEditorText()
  putCursor(placeInNewText(before, text, ends), chosenFormat, places)
}

const cursorMark = '\u{FDD0}'

export function markdownWithCursor(
  field: HTMLElement | null,
  getMarkdown: () => string,
): { text: string; cursor: number } | undefined {
  const editor = field && getNearestEditorFromDOMNode(field)
  if (!editor) return undefined
  editor.update(() => {
    const selection = $getSelection()
    if (!$isRangeSelection(selection)) return
    selection.format = formatOfText(selection)
    selection.insertText(cursorMark)
  }, { discrete: true })
  const marked = getMarkdown()
  const cursor = marked.lastIndexOf(cursorMark)
  return cursor < 0
    ? undefined
    : { text: marked.slice(0, cursor) + marked.slice(cursor + cursorMark.length), cursor }
}

export function keepCursorWhile(field: HTMLElement | null, replaceText: () => void) {
  const editor = field && getNearestEditorFromDOMNode(field)
  const userIsInField = editor && field === field.ownerDocument.activeElement
  const cursor = userIsInField ? unlessItFails(() => readCursor(editor)) : undefined
  replaceText()
  if (editor && cursor) editor.update(() => { unlessItFails(() => putCursorBack(cursor)) })
}

type FieldKind = {
  textOf: (field: HTMLElement) => string
  cursorIn: (field: HTMLElement) => Pick<Cursor, 'ends' | 'chosenFormat'> | undefined
  putCursorIn: (field: HTMLElement, ends: Ends, chosenFormat: number) => void
}

export const editorField: FieldKind = {
  textOf: (field) => getNearestEditorFromDOMNode(field)!.getEditorState().read(() => readEditorText().text),
  cursorIn: (field) => readCursor(getNearestEditorFromDOMNode(field)!),
  putCursorIn: (field, ends, chosenFormat) => {
    const editor = getNearestEditorFromDOMNode(field)!
    editor.update(() => putCursor(ends, chosenFormat))
    editor.dispatchCommand(SELECTION_CHANGE_COMMAND, undefined)
  },
}

export const plainTextField: FieldKind = {
  textOf: (field) => `${field.textContent}\n`,
  cursorIn: (field) => {
    const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection()!
    if (!field.contains(anchorNode)) return undefined
    const offsetOf = (node: Node, offset: number) => {
      const textBefore = document.createRange()
      textBefore.setStart(field, 0)
      textBefore.setEnd(node, offset)
      return textBefore.toString().length
    }
    return {
      ends: { anchor: offsetOf(anchorNode!, anchorOffset), focus: offsetOf(focusNode!, focusOffset) },
      chosenFormat: 0,
    }
  },
  putCursorIn: (field, { anchor, focus }) => {
    const text = field.firstChild ?? field
    const offsetInText = (offset: number) => Math.min(Math.max(offset, 0), field.textContent!.length)
    getSelection()!.setBaseAndExtent(text, offsetInText(anchor), text, offsetInText(focus))
  },
}

export function cursorInFields(
  openField: HTMLElement,
  currentFields: () => HTMLElement[],
  { textOf, cursorIn, putCursorIn }: FieldKind,
): (() => void) | undefined {
  const readFields = () => {
    let text = ''
    const fields = currentFields().map((field) => {
      const start = text.length
      text += textOf(field)
      return { field, start }
    })
    return { text, fields }
  }
  const { text: before, fields } = readFields()
  const open = fields.find(({ field }) => field === openField)
  const cursor = open && cursorIn(openField)
  if (!open || !cursor) return undefined
  const ends = { anchor: open.start + cursor.ends.anchor, focus: open.start + cursor.ends.focus }
  return () => {
    const { text, fields } = readFields()
    const { anchor, focus } = placeInNewText(before, text, ends)
    const place = fields.reverse().find(({ start }) => start <= focus)
    if (!place) return
    const { field, start } = place
    field.focus({ preventScroll: true })
    putCursorIn(field, { anchor: anchor - start, focus: focus - start }, cursor.chosenFormat)
  }
}
