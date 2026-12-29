import {
  MDXEditor,
  addExportVisitor$,
  addImportVisitor$,
  codeBlockPlugin,
  createRootEditorSubscription$,
  headingsPlugin,
  linkPlugin,
  listsPlugin,
  markdownShortcutPlugin,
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
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { NoteFontSize } from '../../graph/noteFontSize'
import { markdownTextFromClipboard } from '../../shared/clipboardText'
import {
  authoredBlankParagraphs,
  isDirectMarkdownHref,
  isSafeMarkdownHref,
  neutralizeMarkdownAngles,
  neutralizeUnsafeMarkdownLinks,
  normalizeMarkdownTransport,
  restoreMarkdownAngles,
} from '../../shared/markdown'
import {
  createBoundedEditorReadinessCoordinator,
  findMarkdownEditor,
  focusEditorForFirstIntent,
} from './markdownEditorReadiness'
import { keepCursorWhile } from './editorCursor'
import { markdownLinkDialogPlugin } from './MarkdownLinkDialog'
import { proseRoleClass } from './proseRoles'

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

type MountedRichMarkdownEditorProps = Omit<RichMarkdownEditorProps, 'onContentReady'> & {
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
    markdownLinkDialogPlugin(),
    tablePlugin(),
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
    markdownShortcutPlugin(),
    blankParagraphPlugin(),
    caretFollowPlugin({ restoreScroll }),
  ]
}

function isBlockLine(line: string): boolean {
  return /^(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s?|```|\|)/.test(line.trim())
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
  }) => MarkdownLineEdit,
): string {
  const sourceLines = markdown.split('\n')
  const lines: string[] = []
  let inCode = false

  for (let index = 0; index < sourceLines.length; index += 1) {
    const line = sourceLines[index]
    if (/^```/.test(line.trim())) {
      inCode = !inCode
      lines.push(line)
      continue
    }

    const edit = transform({
      line,
      next: sourceLines[index + 1],
      previous: lines[lines.length - 1],
      inCode,
    })
    if (edit.replacePrevious && lines.length > 0) lines[lines.length - 1] = edit.line
    else lines.push(edit.line)
  }

  return lines.join('\n')
}

function editorBlankParagraphs(markdown: string): string {
  const lines = markdown.split('\n')
  const out: string[] = []
  let inCode = false

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (/^```/.test(line.trim())) inCode = !inCode
    if (inCode || line.trim() !== '') {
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

function editorMarkdown(markdown: string): string {
  return editorBlankParagraphs(transformMarkdownLines(markdown, ({ line, previous, inCode }) => {
    const joinsPrevious =
      !inCode &&
      previous !== undefined &&
      previous.trim() !== '' &&
      line.trim() !== '' &&
      !/(?: {2}|\\)$/.test(previous) &&
      !isBlockLine(previous) &&
      !isBlockLine(line)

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
  return restoreMarkdownAngles(withHardBreaks)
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

function CardCodeBlockEditor({ code, focusEmitter }: CodeBlockEditorProps) {
  const codeRef = useRef<HTMLElement>(null)
  const { setCode } = useCodeBlockEditorContext()

  useEffect(() => {
    focusEmitter.subscribe(() => codeRef.current?.focus())
  }, [focusEmitter])

  return (
    <pre className="markdown-card-code-block">
      <code
        ref={codeRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-label="Code block"
        spellCheck={false}
        onInput={(event) => setCode(event.currentTarget.textContent ?? '')}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {code}
      </code>
    </pre>
  )
}

export function RichMarkdownEditor({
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
}: MountedRichMarkdownEditorProps) {
  const editorRef = useRef<MDXEditorMethods>(null)
  const boundaryRef = useRef<HTMLDivElement>(null)
  const normalizedMarkdown = useMemo(
    () => editorMarkdown(
      neutralizeMarkdownAngles(neutralizeUnsafeMarkdownLinks(normalizeMarkdownTransport(markdown))),
    ),
    [markdown],
  )
  const importedSourceRef = useRef({
    markdown: normalizedMarkdown,
    revision: sourceRevision,
  })
  const restoreScrollRef = useRef(restoreScroll)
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
    keepCursorWhile(findMarkdownEditor(boundaryRef.current), () => editor.setMarkdown(normalizedMarkdown))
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
        const pastedMarkdown = markdownTextFromClipboard(event.clipboardData)
        const editor = editorRef.current
        if (!pastedMarkdown || !editor) return
        event.preventDefault()
        event.stopPropagation()
        editor.insertMarkdown(
          editorMarkdown(neutralizeMarkdownAngles(normalizeMarkdownTransport(pastedMarkdown))),
        )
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
          if (!initialMarkdownNormalize) onChange(persistedEditorMarkdown(nextMarkdown))
        }}
        onBlur={(event) => {
          const nextFocus = event.relatedTarget
          if (
            nextFocus instanceof Element &&
            nextFocus.closest('[data-markdown-link-dialog]')
          ) return
          onBlur(persistedEditorMarkdown(editorRef.current?.getMarkdown() ?? markdown))
        }}
        translation={(key, defaultValue) => (
          key === 'contentArea.editableMarkdown' ? ariaLabel : defaultValue
        )}
      />
    </div>
  )
}
