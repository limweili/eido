import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { normalizeMarkdownTransport, renderMarkdown } from '../../shared/markdown'
import type { RichMarkdownEditorProps } from './RichMarkdownEditor'
import {
  createBoundedEditorReadinessCoordinator,
  findMarkdownEditor,
  focusEditorForFirstIntent,
  type EditorReadinessCoordinator,
} from './markdownEditorReadiness'
import { proseRoleClass } from './proseRoles'

const RichMarkdownEditor = lazy(async () => {
  const { default: Prism } = await import('prismjs')
  ;(globalThis as typeof globalThis & { Prism: typeof Prism }).Prism = Prism
  const module = await import('./RichMarkdownEditor')
  return { default: module.RichMarkdownEditor }
})

export function MarkdownCardEditor(props: RichMarkdownEditorProps) {
  const [editorReady, setEditorReady] = useState(false)
  const readinessCoordinatorRef = useRef<EditorReadinessCoordinator | null>(null)
  const transitionRef = useRef<HTMLDivElement>(null)
  const [editorSource, setEditorSource] = useState(() => ({
    markdown: props.markdown,
    revision: 0,
  }))
  const graphMarkdownRef = useRef(props.markdown)
  const pendingLocalEchoRef = useRef<string | null>(null)

  const graphChanged = props.markdown !== graphMarkdownRef.current
  const isLocalEcho = graphChanged && props.markdown === pendingLocalEchoRef.current
  useLayoutEffect(() => {
    if (!graphChanged) return
    graphMarkdownRef.current = props.markdown
    pendingLocalEchoRef.current = null
    if (!isLocalEcho) {
      setEditorSource((current) => ({
        markdown: props.markdown,
        revision: current.revision + 1,
      }))
    }
  }, [graphChanged, isLocalEcho, props.markdown])
  const renderedText = useMemo(
    () => (editorSource.markdown.trim() ? renderMarkdown(editorSource.markdown) : ''),
    [editorSource.markdown],
  )
  const proseClass = proseRoleClass(props.proseSize)
  const handleChange = useCallback((nextMarkdown: string) => {
    pendingLocalEchoRef.current = nextMarkdown
    props.onChange(nextMarkdown)
  }, [props.onChange])
  const handleBlur = useCallback((nextMarkdown: string) => {
    const graphMarkdown = graphMarkdownRef.current
    if (
      normalizeMarkdownTransport(graphMarkdown) !== graphMarkdown &&
      nextMarkdown !== graphMarkdownRef.current &&
      nextMarkdown !== pendingLocalEchoRef.current
    ) handleChange(nextMarkdown)
    props.onBlur(nextMarkdown)
  }, [handleChange, props.onBlur])
  const handleContentReady = useCallback((preparedEditor?: HTMLElement) => {
    if (!preparedEditor) return
    readinessCoordinatorRef.current?.cancel()
    const createCoordinator = (
      onReady: (editor: HTMLElement) => void,
    ) => createBoundedEditorReadinessCoordinator({
      currentEditor: () => findMarkdownEditor(transitionRef.current),
      prepareEditor: (editor) => focusEditorForFirstIntent(editor, props.focusPoint) !== 'failed',
      requestFrame: window.requestAnimationFrame,
      cancelFrame: window.cancelAnimationFrame,
      now: () => performance.now(),
      onReady,
      onFailure: () => {
        readinessCoordinatorRef.current = null
      },
    })
    const beforeScrollRestore = createCoordinator((stableEditor) => {
      props.onContentReady?.()
      const afterScrollRestore = createCoordinator(() => {
        readinessCoordinatorRef.current = null
        setEditorReady(true)
      })
      readinessCoordinatorRef.current = afterScrollRestore
      afterScrollRestore.start(props.focusPoint ? null : stableEditor)
    })
    readinessCoordinatorRef.current = beforeScrollRestore
    beforeScrollRestore.start(preparedEditor)
  }, [props.focusPoint, props.onContentReady])

  const handleSourceReady = useCallback(() => {
    readinessCoordinatorRef.current?.cancel()
    readinessCoordinatorRef.current = null
    setEditorReady(true)
  }, [])

  useEffect(() => () => {
    readinessCoordinatorRef.current?.cancel()
    readinessCoordinatorRef.current = null
  }, [])

  return (
    <div
      ref={transitionRef}
      className={`markdown-card-editor-transition ${editorReady ? 'ready' : ''}`}
      data-editor-ready={editorReady}
    >
      <div
        className={`markdown-card-editor-placeholder note-render markdown e-prose ${proseClass} nodrag`}
        aria-hidden="true"
      >
        {editorSource.markdown.trim() ? (
          <div dangerouslySetInnerHTML={{ __html: renderedText }} />
        ) : (
          <span className="result-empty">{props.placeholder}</span>
        )}
      </div>
      <Suspense fallback={null}>
        <RichMarkdownEditor
          {...props}
          markdown={editorSource.markdown}
          sourceRevision={editorSource.revision}
          onChange={handleChange}
          onBlur={handleBlur}
          onContentReady={handleContentReady}
          onSourceReady={handleSourceReady}
          restoreScroll={props.onContentReady}
        />
      </Suspense>
    </div>
  )
}

export type { EditorFocusPoint } from './RichMarkdownEditor'
