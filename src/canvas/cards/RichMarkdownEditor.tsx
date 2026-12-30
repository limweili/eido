import {
  MDXEditor,
  addExportVisitor$,
  addImportVisitor$,
  codeBlockPlugin,
  createRootEditorSubscription$,
  headingsPlugin,
  linkPlugin,
  listsPlugin,
  quotePlugin,
  realmPlugin,
  tablePlugin,
  thematicBreakPlugin,
  useCodeBlockEditorContext,
  type CodeBlockEditorProps,
  type MDXEditorMethods,
} from '@mdxeditor/editor'
import '@mdxeditor/editor/style.css'
import {
  $createParagraphNode,
  $getNodeByKey,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
  type ElementNode,
  type LexicalNode,
} from 'lexical'
import { Component, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { NoteFontSize } from '../../graph/noteFontSize'
import { markdownTextFromClipboard, tableCellTextFromClipboard } from '../../shared/clipboardText'
import {
  authoredBlankParagraphs,
  createCodeLineReader,
  isDirectMarkdownHref,
  isSafeMarkdownHref,
  neutralizeMarkdownAngles,
  neutralizeUnsafeMarkdownLinks,
  normalizeMarkdownTransport,
  renderMarkdown,
  restoreEncodedLetters,
  restoreMarkdownAngles,
  startsMarkdownTable,
} from '../../shared/markdown'
import {
  createBoundedEditorReadinessCoordinator,
  findMarkdownEditor,
  focusEditorForFirstIntent,
} from './markdownEditorReadiness'
import { cursorInFields, keepCursorWhile, markdownWithCursor, placeInNewText, plainTextField } from './editorCursor'
import { cardShortcutPlugin, openCellField, openTableCellPlugin, tableCellCursor } from './openTableCell'
import { MarkdownSourceEditor, type MarkdownSource } from './MarkdownSourceEditor'
import { createMarkdownReader } from './markdownReader'
import { markdownLinkDialogPlugin } from './MarkdownLinkDialog'
import { proseRoleClass } from './proseRoles'
import { safeNoteLinksPlugin } from './safeNoteLinks'

export type EditorFocusPoint = { x: number; y: number } | null

export type RichMarkdownEditorProps = {
  markdown: string
  placeholder: string
  ariaLabel: string
  proseSize?: NoteFontSize
  focusPoint: EditorFocusPoint
  onChange: (markdown: string) => void
  onBlur: (markdown: string) => void
  onContentReady?: () => void
}

export type MountedRichMarkdownEditorProps = Omit<RichMarkdownEditorProps, 'onContentReady'> & {
  onContentReady?: (editor: HTMLElement) => void
  sourceRevision?: number
  restoreScroll?: () => void
}

const blankParagraphMark = '​'

const blankParagraphPlugin = realmPlugin({
  init(realm) {
    const authoredEmptyParagraphKeys = new Set<string>()
    const furnitureParagraphKeys = new Set<string>()

    realm.pub(addImportVisitor$, {
      priority: 1,
      testNode: (node) => (
        node.type === 'paragraph' &&
        node.children.length === 1 &&
        node.children[0].type === 'text' &&
        node.children[0].value === blankParagraphMark
      ),
      visitNode: ({ lexicalParent }) => {
        const paragraph = $createParagraphNode()
        authoredEmptyParagraphKeys.add(paragraph.getKey());
        (lexicalParent as ElementNode).append(paragraph)
      },
    })
    realm.pub(addImportVisitor$, {
      priority: 1,
      testNode: (node) => node.type === 'paragraph' && node.children.length === 0,
      visitNode: ({ lexicalParent }) => {
        const paragraph = $createParagraphNode()
        furnitureParagraphKeys.add(paragraph.getKey());
        (lexicalParent as ElementNode).append(paragraph)
      },
    })
    realm.pub(createRootEditorSubscription$, (lexicalEditor) => (
      lexicalEditor.registerUpdateListener(({ editorState }) => {
        editorState.read(() => {
          for (const key of furnitureParagraphKeys) {
            const node = $getNodeByKey(key)
            if (!node || !$isParagraphNode(node)) {
              furnitureParagraphKeys.delete(key)
              continue
            }
            const selection = $getSelection()
            const occupied = $isRangeSelection(selection) &&
              (selection.anchor.getNode().getKey() === key ||
                selection.focus.getNode().getKey() === key)
            const spare = node.getChildrenSize() === 0 &&
              node.getNextSibling() === null &&
              !occupied
            lexicalEditor.getElementByKey(key)?.toggleAttribute('data-editor-spare', spare)
          }
        })
      })
    ))
    realm.pub(addExportVisitor$, {
      priority: 1,
      testLexicalNode: (node): node is LexicalNode => (
        $isParagraphNode(node) && node.getChildrenSize() === 0
      ),
      visitLexicalNode: ({ lexicalNode, actions }) => {
        const authored = authoredEmptyParagraphKeys.has(lexicalNode.getKey())
        const previous = lexicalNode.getPreviousSibling()
        if (!authored && lexicalNode.getNextSibling() === null && previous && !$isParagraphNode(previous)) {
          actions.nextVisitor()
          return
        }
        actions.addAndStepInto(
          'paragraph',
          { children: [{ type: 'text', value: blankParagraphMark }] },
          false,
        )
      },
    })
  },
})

function plugins(restoreScroll: () => void) {
  return [
    headingsPlugin(),
    listsPlugin(),
    quotePlugin(),
    thematicBreakPlugin(),
    linkPlugin({ validateUrl: isSafeMarkdownHref }),
    safeNoteLinksPlugin(),
    markdownLinkDialogPlugin(),
    tablePlugin(),
    openTableCellPlugin(),
    codeBlockPlugin({
      defaultCodeBlockLanguage: 'txt',
      codeBlockEditorDescriptors: [
        {
          priority: 0,
          match: () => true,
          Editor: CardCodeBlockEditor,
        },
      ],
    }),
    cardShortcutPlugin(),
    blankParagraphPlugin(),
    caretFollowPlugin({ restoreScroll }),
  ]
}

const userActions = ['beforeinput', 'compositionstart', 'cut', 'drop', 'keydown', 'paste', 'pointerdown'] as const

let markdownReader: ReturnType<typeof createMarkdownReader> | undefined

function editorBlocks(markdown: string) {
  markdownReader ??= createMarkdownReader(plugins(() => undefined))
  return markdownReader(markdown)
}

const editorReads = (markdown: string) => Boolean(editorBlocks(markdown))

function lineIsParagraph(line: string): boolean {
  const block = editorBlocks(line)?.[0]
  return block?.type === 'paragraph' && block.children!.length > 0
}

function isRuleLine(line: string): boolean {
  return /^(?:---|\*\*\*|___)$/.test(line.trim())
}

function isBlockLine(line: string): boolean {
  return isRuleLine(line) || /^(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s?|```|~~~|\|)/.test(line.trim())
}

type MarkdownLineEdit = {
  line: string
  replacePrevious?: boolean
}

function transformMarkdownLines(
  markdown: string,
  transform: (context: {
    line: string
    next: string | undefined
    previous: string | undefined
    inCode: boolean
    followsCode: boolean
  }) => MarkdownLineEdit,
): string {
  const sourceLines = markdown.split('\n')
  const lines: string[] = []
  const isCodeLine = createCodeLineReader()
  let followsCode = false

  for (let index = 0; index < sourceLines.length; index += 1) {
    const line = sourceLines[index]
    const inCode = isCodeLine(line)
    const edit = transform({
      line,
      next: sourceLines[index + 1],
      previous: lines[lines.length - 1],
      inCode,
      followsCode,
    })
    followsCode = inCode
    if (edit.replacePrevious && lines.length > 0) lines[lines.length - 1] = edit.line
    else lines.push(edit.line)
  }

  return lines.join('\n')
}

function editorBlankParagraphs(markdown: string): string {
  const lines = markdown.split('\n')
  const out: string[] = []
  const isCodeLine = createCodeLineReader()

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (isCodeLine(line) || line.trim() !== '') {
      out.push(line)
      continue
    }

    let last = index
    while (last + 1 < lines.length && lines[last + 1].trim() === '') last += 1
    const opensDocument = out.length === 0
    const betweenBlocks = !opensDocument && last < lines.length - 1
    const empties = authoredBlankParagraphs(last - index + 1, betweenBlocks)
    const marked = Array.from({ length: empties }, () => [blankParagraphMark, '']).flat()
    out.push(...(opensDocument ? marked : ['', ...marked]))
    index = last
  }

  return out.join('\n')
}

function withTableEdges(markdown: string): string {
  let inTable = false
  return transformMarkdownLines(markdown, ({ line, next, inCode }) => {
    inTable = !inCode && (startsMarkdownTable(line, next) || (inTable && line.includes('|')))
    return { line: inTable && !line.trimStart().startsWith('|') ? `| ${line.trimStart()}` : line }
  })
}

function editorMarkdown(markdown: string): string {
  return editorBlankParagraphs(transformMarkdownLines(withTableEdges(markdown), ({ line, previous, inCode, followsCode }) => {
    const joinsPrevious =
      !followsCode &&
      previous !== undefined &&
      previous.trim() !== '' &&
      line.trim() !== '' &&
      !/(?: {2}|\\)$/.test(previous) &&
      !isBlockLine(previous) &&
      !isBlockLine(line)

    if (!inCode && isRuleLine(line) && previous?.trim()) return { line: `\n${line}` }
    return joinsPrevious
      ? { line: `${previous} ${line.trimStart()}`, replacePrevious: true }
      : { line }
  }))
}

function persistedEditorMarkdown(markdown: string): string {
  const asBlankLines = transformMarkdownLines(markdown, ({ line, inCode }) => ({
    line: !inCode && line.trim() === blankParagraphMark ? '' : line,
  }))
  const withHardBreaks = transformMarkdownLines(asBlankLines, ({ line, next, inCode }) => {
    const needsHardBreak =
      !inCode &&
      next !== undefined &&
      line.trim() !== '' &&
      next.trim() !== '' &&
      !/(?: {2}|\\)$/.test(line) &&
      !isBlockLine(line) &&
      !isBlockLine(next)

    return { line: needsHardBreak ? `${line}  ` : line }
  })
  return restoreEncodedLetters(restoreMarkdownAngles(withHardBreaks))
}

const inOneLine = (text: string) => text
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && line !== blankParagraphMark)
  .join(' ')

const withLineFeeds = (text: string) => text.replace(/\r\n?/g, '\n')

const onlyLetters = (text: string) => text.replace(/[^\p{L}\p{N}\p{So}]/gu, '')

const formatTags = new Set(['del', 'em', 'strong'])

function shownLetters(markdown: string): string {
  const isCodeLine = createCodeLineReader()
  const codeLines: string[] = []
  const prose = markdown.split('\n').map((line) => {
    if (!isCodeLine(line)) return /^[\s>]*$/.test(line) ? '' : line
    const code = line.replace(/^[^`~]*(?:`{3,}|~{3,})/, '')
    if (/[^\s>]/.test(code)) codeLines.push(onlyLetters(code))
    return ''
  }).join('\n')
  const page = renderMarkdown(prose.replace(/^([ \t>*+-]*)\d+[.)](?=\s)/gm, '$1')).replace(/<a [^>]*>https?:.*?<\/a>/g, (link) => link.replace(/<[^>]+>/g, ''))
  const formats = new Set<string>()
  let shown = ''
  let lastFormat = ''
  for (const [text, isEnd, tag] of page.matchAll(/<(\/?)(\w+)[^>]*>|[^<]+/g)) {
    if (tag === 'hr' || tag === 'input') shown += `<${tag}>`
    if (formatTags.has(tag)) {
      if (isEnd) formats.delete(tag)
      else formats.add(tag)
    }
    const letters = tag ? '' : onlyLetters(text)
    if (!letters) continue
    const format = [...formats].sort().join()
    shown += format === lastFormat ? letters : `<${format}>${letters}`
    lastFormat = format
  }
  return [shown, ...codeLines].join('\n')
}

function markdownForEditor(markdown: string): string {
  return editorMarkdown(
    neutralizeMarkdownAngles(neutralizeUnsafeMarkdownLinks(normalizeMarkdownTransport(markdown))),
  )
}

function caretBlock(node: Node, editor: HTMLElement): HTMLElement | null {
  let block = node instanceof Element ? node : node.parentElement
  while (block && block.parentElement !== editor) block = block.parentElement
  return block instanceof HTMLElement ? block : null
}

function caretLineBox(
  range: Range,
  editor: HTMLElement,
): { block: HTMLElement; top: number; bottom: number } | null {
  const block = caretBlock(range.startContainer, editor)
  if (!block) return null
  const caret = range.getBoundingClientRect()
  const measured = caret.height > 0 ? caret : block.getBoundingClientRect()
  const centre = (measured.top + measured.bottom) / 2
  const leading = Number.parseFloat(getComputedStyle(block).lineHeight)
  const half = (Number.isFinite(leading) ? leading : measured.height) / 2
  return { block, top: centre - half, bottom: centre + half }
}

function isLastBlock(block: HTMLElement): boolean {
  for (let after = block.nextElementSibling; after; after = after.nextElementSibling) {
    if (!(after instanceof HTMLElement) || !after.hasAttribute('data-editor-spare')) return false
  }
  return true
}

function followCaretLineInCardBody(editor: HTMLElement): void {
  const body = editor.closest('.card-body')
  if (!(body instanceof HTMLElement)) return
  const selection = window.getSelection()
  if (!selection?.isCollapsed || selection.rangeCount === 0) return
  const range = selection.getRangeAt(0)
  if (!editor.contains(range.startContainer)) return
  const line = caretLineBox(range, editor)
  if (!line) return

  const view = body.getBoundingClientRect()
  const delta = line.top < view.top
    ? line.top - view.top
    : line.bottom > view.bottom
      ? line.bottom - view.bottom
      : 0
  if (delta === 0) return
  const step = delta > 0 ? Math.ceil(delta) : Math.floor(delta)

  const remaining = body.scrollHeight - body.clientHeight - body.scrollTop
  const pinsToBottom = step > 0 &&
    remaining > step &&
    isLastBlock(line.block) &&
    line.top - remaining >= view.top
  if (pinsToBottom) body.scrollTop = body.scrollHeight - body.clientHeight
  else body.scrollTop += step
}

const caretFollowPlugin = realmPlugin<{ restoreScroll: () => void }>({
  init(realm, params) {
    realm.pub(createRootEditorSubscription$, (lexicalEditor) => (
      lexicalEditor.registerUpdateListener(() => {
        const editor = lexicalEditor.getRootElement()
        if (!editor || document.activeElement !== editor) return
        if (editor.closest('.markdown-card-editor-transition[data-editor-ready="false"]')) {
          params?.restoreScroll()
          return
        }
        followCaretLineInCardBody(editor)
      })
    ))
  },
})

function codeCursor(container: HTMLElement): (() => void) | undefined {
  return cursorInFields(
    document.activeElement as HTMLElement,
    () => [...container.querySelectorAll<HTMLElement>('.markdown-card-code-block code')],
    plainTextField,
  )
}

function CardCodeBlockEditor({ code, focusEmitter }: CodeBlockEditorProps) {
  const codeRef = useRef<HTMLElement>(null)
  const { setCode } = useCodeBlockEditorContext()

  useEffect(() => {
    focusEmitter.subscribe(() => codeRef.current?.focus())
  }, [focusEmitter])

  useEffect(() => {
    const field = codeRef.current!
    const insertLineBreak = (event: InputEvent) => {
      if (event.inputType !== 'insertParagraph') return
      event.preventDefault()
      document.execCommand('insertLineBreak')
    }
    field.addEventListener('beforeinput', insertLineBreak)
    return () => field.removeEventListener('beforeinput', insertLineBreak)
  }, [])

  useLayoutEffect(() => {
    const field = codeRef.current!
    if (field.textContent !== code) field.textContent = code
  }, [code])

  return (
    <pre className="markdown-card-code-block">
      <code
        ref={codeRef}
        contentEditable
        role="textbox"
        aria-label="Code block"
        spellCheck={false}
        onInput={(event) => setCode(event.currentTarget.textContent ?? '')}
        onKeyDown={(event) => event.stopPropagation()}
        onPaste={(event) => {
          const text = event.clipboardData.getData('text/plain')
          if (!text) return
          event.preventDefault()
          const plainText = document.createElement('p')
          plainText.textContent = withLineFeeds(text)
          document.execCommand('insertHTML', false, plainText.innerHTML)
        }}
      />
    </pre>
  )
}

class EditorFailureBoundary extends Component<{ onFailure: () => void; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  override componentDidCatch() {
    this.props.onFailure()
  }

  override render() {
    return this.state.failed ? null : this.props.children
  }
}

export function RichMarkdownEditor({
  onSourceReady,
  ...props
}: MountedRichMarkdownEditorProps & { onSourceReady?: () => void }) {
  const { markdown, onChange, sourceRevision } = props
  const normalizedMarkdown = useMemo(() => markdownForEditor(markdown), [markdown])
  const latestTextRef = useRef(markdown)
  useLayoutEffect(() => { latestTextRef.current = markdown }, [markdown, sourceRevision])
  const [source, setSource] = useState<MarkdownSource | undefined>(
    () => (editorReads(normalizedMarkdown) ? undefined : { text: markdown }),
  )
  if (source) return <MarkdownSourceEditor {...props} source={source} onReady={onSourceReady} />
  return (
    <EditorFailureBoundary onFailure={() => setSource({ text: latestTextRef.current })}>
      <FormattedMarkdownEditor
        {...props}
        normalizedMarkdown={normalizedMarkdown}
        onChange={(nextMarkdown) => {
          latestTextRef.current = nextMarkdown
          onChange(nextMarkdown)
        }}
        onUnreadable={setSource}
      />
    </EditorFailureBoundary>
  )
}

function FormattedMarkdownEditor({
  markdown,
  placeholder,
  ariaLabel,
  proseSize,
  focusPoint,
  onChange,
  onBlur,
  onContentReady,
  sourceRevision = 0,
  restoreScroll,
  normalizedMarkdown,
  onUnreadable,
}: MountedRichMarkdownEditorProps & {
  normalizedMarkdown: string
  onUnreadable: (source: MarkdownSource) => void
}) {
  const editorRef = useRef<MDXEditorMethods>(null)
  const boundaryRef = useRef<HTMLDivElement>(null)
  const userActedRef = useRef(false)
  useLayoutEffect(() => {
    const boundary = boundaryRef.current!
    const noteAction = () => { userActedRef.current = true }
    for (const action of userActions) boundary.addEventListener(action, noteAction, { capture: true })
    return () => {
      for (const action of userActions) boundary.removeEventListener(action, noteAction, { capture: true })
    }
  }, [])
  const leftRef = useRef(false)
  const leave = (source: MarkdownSource) => {
    leftRef.current = true
    onUnreadable(source)
  }
  const textWithCursor = () => {
    leftRef.current = true
    return markdownWithCursor(
      openCellField(boundaryRef.current) ?? findMarkdownEditor(boundaryRef.current),
      () => persistedEditorMarkdown(editorRef.current!.getMarkdown()),
    )
  }
  const leaveAtCursor = (shown = textWithCursor()) => {
    const place = shown && placeInNewText(
      `${shown.text}\n`,
      `${withLineFeeds(markdown)}\n`,
      { anchor: shown.cursor, focus: shown.cursor },
    )
    leave({ text: markdown, cursor: place?.focus ?? withLineFeeds(markdown).length })
  }
  const showsTheSame = (editedMarkdown: string) => (
    shownLetters(persistedEditorMarkdown(editedMarkdown)) === shownLetters(markdown)
  )
  const importedSourceRef = useRef({
    markdown: normalizedMarkdown,
    revision: sourceRevision,
  })
  const restoreScrollRef = useRef(restoreScroll)
  const [, showCells] = useReducer((shown: number) => shown + 1, 0)
  restoreScrollRef.current = restoreScroll
  const editorPlugins = useMemo(() => plugins(() => restoreScrollRef.current?.()), [])
  const proseClass = proseRoleClass(proseSize)

  useEffect(() => {
    const imported = importedSourceRef.current
    if (normalizedMarkdown === imported.markdown && sourceRevision === imported.revision) return
    const editor = editorRef.current
    if (!editor) return
    importedSourceRef.current = {
      markdown: normalizedMarkdown,
      revision: sourceRevision,
    }
    const reads = editorReads(normalizedMarkdown)
    const putCellCursorBack = tableCellCursor(boundaryRef.current)
    const putCursorBack = putCellCursorBack ?? codeCursor(boundaryRef.current!)
    const cellText = putCellCursorBack && textWithCursor()
    if (reads) keepCursorWhile(findMarkdownEditor(boundaryRef.current), () => editor.setMarkdown(normalizedMarkdown))
    queueMicrotask(() => {
      if (!reads || !showsTheSame(editor.getMarkdown())) {
        flushSync(() => leaveAtCursor(cellText))
      } else if (putCursorBack) {
        flushSync(showCells)
        putCursorBack()
        leftRef.current = false
      }
    })
  }, [normalizedMarkdown, sourceRevision])

  useLayoutEffect(() => {
    let cancelled = false
    let lexicalFocusStarted = false
    let lexicalFocusReady = false
    let lexicalFocusFailed = false
    const currentEditor = () => {
      if (lexicalFocusFailed) throw new Error('Markdown editor focus preparation failed')
      const editor = findMarkdownEditor(boundaryRef.current)
      const methods = editorRef.current
      if (!editor || !methods) return null
      if (!lexicalFocusStarted) {
        lexicalFocusStarted = true
        if (focusPoint) {
          lexicalFocusReady = focusEditorForFirstIntent(editor, focusPoint) !== 'failed'
          lexicalFocusFailed = !lexicalFocusReady
        } else {
          methods.focus(() => {
            if (cancelled) return
            const focusedEditor = findMarkdownEditor(boundaryRef.current)
            if (!focusedEditor || focusEditorForFirstIntent(focusedEditor, null) === 'failed') {
              lexicalFocusFailed = true
              return
            }
            lexicalFocusReady = true
          }, { defaultSelection: 'rootEnd', preventScroll: true })
        }
      }
      return lexicalFocusReady ? editor : null
    }
    const coordinator = createBoundedEditorReadinessCoordinator({
      currentEditor,
      prepareEditor: (editor) => focusEditorForFirstIntent(editor, focusPoint) !== 'failed',
      requestFrame: window.requestAnimationFrame,
      cancelFrame: window.cancelAnimationFrame,
      now: () => performance.now(),
      onReady: (editor) => {
        if (!cancelled) onContentReady?.(editor)
      },
      onFailure: () => undefined,
    })
    coordinator.start()
    return () => {
      cancelled = true
      coordinator.cancel()
    }
  }, [focusPoint, onContentReady])

  return (
    <div
      ref={boundaryRef}
      className={`markdown-card-editor-boundary ${proseClass}`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onPasteCapture={(event) => {
        if (event.target instanceof Element && event.target.closest('.markdown-card-code-block')) return
        const selection = window.getSelection()
        const selectedTextIsInsideEditor =
          selection &&
          !selection.isCollapsed &&
          selection.rangeCount > 0 &&
          boundaryRef.current?.contains(selection.getRangeAt(0).commonAncestorContainer)
        const directHref = event.clipboardData.getData('text/plain').trim()
        if (selectedTextIsInsideEditor && isDirectMarkdownHref(directHref)) return
        const cellPaste = openCellField(boundaryRef.current) && tableCellTextFromClipboard(event.clipboardData)
        const pastedMarkdown = withLineFeeds(cellPaste ? cellPaste.text : markdownTextFromClipboard(event.clipboardData) ?? '')
        const editor = editorRef.current
        if (!pastedMarkdown || !editor) return
        event.preventDefault()
        event.stopPropagation()
        if (cellPaste && !cellPaste.isMarkdown) {
          document.execCommand('insertText', false, inOneLine(pastedMarkdown))
          return
        }
        const markdown = withLineFeeds(normalizeMarkdownTransport(pastedMarkdown))
        const cellLine = cellPaste ? inOneLine(markdown) : null
        const insertedMarkdown = editorMarkdown(neutralizeMarkdownAngles(cellLine ?? markdown))
        if (cellLine !== null && !lineIsParagraph(insertedMarkdown)) {
          document.execCommand('insertText', false, cellLine)
          return
        }
        if (editorReads(insertedMarkdown)) {
          editor.insertMarkdown(insertedMarkdown)
          return
        }
        const field = findMarkdownEditor(boundaryRef.current)
        if (field !== document.activeElement) {
          document.execCommand('insertText', false, pastedMarkdown)
          return
        }
        const textBeforePaste = persistedEditorMarkdown(editor.getMarkdown())
        const shown = textWithCursor()
        const text = shown?.text ?? textBeforePaste
        const cursor = shown?.cursor ?? text.length
        const nextText = text.slice(0, cursor) + pastedMarkdown + text.slice(cursor)
        onChange(nextText)
        leave({ text: nextText, cursor: cursor + pastedMarkdown.length, textBeforePaste })
      }}
    >
      <MDXEditor
        ref={editorRef}
        className="markdown-card-editor"
        contentEditableClassName={`note-render markdown e-prose ${proseClass} markdown-card-editor-content nodrag`}
        markdown={normalizedMarkdown}
        trim={false}
        placeholder={
          <span className={`markdown-card-editor-empty result-empty e-prose ${proseClass}`}>
            {placeholder}
          </span>
        }
        plugins={editorPlugins}
        onChange={(nextMarkdown, initialMarkdownNormalize) => {
          if (leftRef.current) return
          if (initialMarkdownNormalize) {
            if (!showsTheSame(nextMarkdown)) leave({ text: markdown })
            return
          }
          userActedRef.current ||= !showsTheSame(nextMarkdown)
          if (userActedRef.current) onChange(persistedEditorMarkdown(nextMarkdown))
        }}
        onError={() => leave({ text: markdown })}
        onBlur={(event) => {
          if (leftRef.current) return
          const nextFocus = event.relatedTarget
          if (
            nextFocus instanceof Element &&
            nextFocus.closest('[data-markdown-link-dialog]')
          ) return
          onBlur(userActedRef.current
            ? persistedEditorMarkdown(editorRef.current?.getMarkdown() ?? markdown)
            : normalizeMarkdownTransport(markdown))
        }}
        translation={(key, defaultValue) => (
          key === 'contentArea.editableMarkdown' ? ariaLabel : defaultValue
        )}
      />
    </div>
  )
}
