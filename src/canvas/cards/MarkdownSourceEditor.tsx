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

function offsetAtPoint(field: HTMLTextAreaElement, point: { x: number; y: number }): number | undefined {
  const { style } = field.parentElement!
  style.pointerEvents = 'auto'
  const position = field.ownerDocument.caretPositionFromPoint?.(point.x, point.y)
  style.pointerEvents = ''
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
