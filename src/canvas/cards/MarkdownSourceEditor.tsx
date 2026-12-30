import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import { historyDirection } from '../../mods/faces/settingsHistory'
import { placeInNewText } from './editorCursor'
import { proseRoleClass } from './proseRoles'
import type { MountedRichMarkdownEditorProps } from './RichMarkdownEditor'

export type MarkdownSource = { text: string; cursor?: number; textBeforePaste?: string }

type MarkdownSourceEditorProps = Omit<MountedRichMarkdownEditorProps, 'onContentReady'> & {
  source: MarkdownSource
  onReady?: () => void
}

type Point = { x: number; y: number }

function positionIn(element: HTMLElement, { x, y }: Point): CaretPosition | null | undefined {
  element.style.pointerEvents = 'auto'
  const position = element.ownerDocument.caretPositionFromPoint?.(x, y)
  element.style.pointerEvents = ''
  return position
}

function offsetOfShownWord(shownNote: HTMLElement, markdown: string, point: Point): number | undefined {
  const { offsetNode: node, offset = 0 } = positionIn(shownNote, point) ?? {}
  if (!(node instanceof Text)) return undefined
  const start = node.data.slice(0, offset).search(/\S*$/)
  const word = node.data.slice(start).match(/^\S+/)?.[0]
  if (!word) return undefined
  const textBefore = shownNote.ownerDocument.createRange()
  textBefore.setStart(shownNote, 0)
  textBefore.setEnd(node, start)
  const parts = markdown.split(word)
  if (parts.length !== shownNote.textContent!.split(word).length) return undefined
  const wordsBefore = textBefore.toString().split(word).length
  return parts.slice(0, wordsBefore).join(word).length + offset - start
}

function offsetAtPoint(field: HTMLTextAreaElement, point: Point): number | undefined {
  const boundary = field.parentElement!
  const offset = offsetOfShownWord(boundary.previousElementSibling as HTMLElement, field.value, point)
  if (offset !== undefined) return offset
  const position = positionIn(boundary, point)
  return position?.offsetNode === field ? position.offset : undefined
}

export function MarkdownSourceEditor({
  markdown,
  source,
  placeholder,
  ariaLabel,
  proseSize,
  focusPoint,
  onChange,
  onBlur,
  onReady,
  sourceRevision = 0,
  restoreScroll,
}: MarkdownSourceEditorProps) {
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const textRef = useRef(source.text)
  const shownRevisionRef = useRef(sourceRevision)
  const isPasteUndoneRef = useRef(false)

  const replaceText = (text: string) => {
    textRef.current = text
    const field = fieldRef.current!
    const { value: before, selectionStart, selectionEnd } = field
    field.value = text
    const { anchor, focus } = placeInNewText(
      `${before}\n`,
      `${field.value}\n`,
      { anchor: selectionStart, focus: selectionEnd },
    )
    field.setSelectionRange(anchor, focus)
  }

  const undoOrRedoPaste = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const { textBeforePaste } = source
    const step = historyDirection(event.nativeEvent)
    if (!step || textBeforePaste === undefined) return
    const isUndo = step === 'undo'
    if (isUndo ? textRef.current !== source.text : !isPasteUndoneRef.current) return
    event.preventDefault()
    replaceText(isUndo ? textBeforePaste : source.text)
    if (!isUndo) fieldRef.current!.setSelectionRange(source.cursor!, source.cursor!)
    isPasteUndoneRef.current = isUndo
    onChange(textRef.current)
  }

  useLayoutEffect(() => {
    const field = fieldRef.current!
    field.focus({ preventScroll: true })
    restoreScroll?.()
    const cursor = source.cursor ?? (focusPoint && offsetAtPoint(field, focusPoint)) ?? field.value.length
    field.setSelectionRange(cursor, cursor)
    onReady?.()
  }, [])

  useLayoutEffect(() => {
    if (sourceRevision === shownRevisionRef.current) return
    shownRevisionRef.current = sourceRevision
    isPasteUndoneRef.current = false
    replaceText(markdown)
  }, [markdown, sourceRevision])

  return (
    <div
      className={`markdown-card-editor-boundary ${proseRoleClass(proseSize)}`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <textarea
        ref={fieldRef}
        className="markdown-card-editor-source note-render e-prose nodrag"
        aria-label={ariaLabel}
        placeholder={placeholder}
        defaultValue={source.text}
        onChange={(event) => {
          textRef.current = event.currentTarget.value
          isPasteUndoneRef.current = false
          onChange(textRef.current)
        }}
        onKeyDown={undoOrRedoPaste}
        onBlur={() => onBlur(textRef.current)}
      />
    </div>
  )
}
