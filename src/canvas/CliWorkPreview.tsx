import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useReactFlow } from '@xyflow/react'
import { createPortal } from 'react-dom'
import { Check, ChevronLeft, ChevronRight, CodeXml, Copy, Download, FileText, FolderOpen, ImageOff, Minus, Pin, PinOff, Plus, X } from 'lucide-react'
import { writeTextToClipboard } from '../shared/clipboardText'
import { useOverlayContract } from '../ui/overlays'
import { words } from '../shared/words'
import { PaneResizeHandle } from '../ui/PaneResizeHandle'
import { Button, IconButton, Tooltip } from '../ui/primitives'
import { focusQuietly } from '../ui/primitives/focus'
import { SIDE_PREVIEW_METRICS } from '../ui/tokens'
import { MarkdownPreview } from './MarkdownPreview'
import { LivePage, useLivePage } from './LivePage'
import { CliPreviewText, drawSelectedText, placeAfterScroll, returnToPlace, showTextPlace, textPlace, type TextPlace } from './CliPreviewText'
import {
  cliPreviewState,
  cliWorkFileName,
  pageNeedsInternet,
  saveCliWorkDocument,
  type CliWorkDocument,
} from './cliWorkDocuments'
import { loadSidePreviewWidth, maximumSidePreviewWidth, saveSidePreviewWidth, sidePreviewWidth } from './sidePreviewWidth'
import type { WorkspaceOpenMode } from '../../electron/workspaceBridgeContract'
import '../styles/128-cli-preview.css'

type FileChoice = Readonly<{ id: string; name: string }>
type PreviewProps = {
  name: string
  document?: CliWorkDocument
  loading: boolean
  choices?: readonly FileChoice[]
  activeId?: string
  onSelect?: (id: string) => void
  kept?: boolean
  onKeep?: (kept: boolean) => void
  onClose: () => void
  onRetry?: () => void
  onOpenFile?: (mode: WorkspaceOpenMode) => Promise<boolean>
  returnFocusRef?: RefObject<HTMLElement | null>
}

type ReadingPosition = {
  source: boolean
  zoom: number
  previewTop: number
  sourceTop: number
  text?: TextPlace
  left: number
}

const narrowQuery = '(max-width: 960px)'

function KeepSourceVisible({ node }: { node: Element }) {
  const { getViewport, setViewport } = useReactFlow()
  useLayoutEffect(() => {
    const board = node.closest('.board-wrap')
    if (!board) return
    const initial = getViewport()
    let applied = initial
    const unchanged = () => {
      const view = getViewport()
      return Math.abs(view.x - applied.x) < 0.5 && Math.abs(view.y - applied.y) < 0.5 && Math.abs(view.zoom - applied.zoom) < 0.0001
    }
    const adjust = () => {
      if (!unchanged()) return
      const card = node.getBoundingClientRect()
      const area = board.getBoundingClientRect()
      if (area.width <= 40 || !card.width) return
      const undo = initial.zoom / applied.zoom
      const width = card.width * undo
      const left = initial.x + (card.left - area.left - applied.x) * undo
      const center = initial.y + (card.top - area.top + card.height / 2 - applied.y) * undo
      const scale = Math.min(1, (area.width - 40) / width)
      const x = Math.max(20, Math.min(left, area.width - 20 - width * scale))
      const next = scale === 1 && Math.abs(x - left) < 0.5 ? initial : {
        zoom: initial.zoom * scale,
        x: x - (left - initial.x) * scale,
        y: center - (center - initial.y) * scale,
      }
      if (Math.abs(next.x - applied.x) < 0.5 && Math.abs(next.y - applied.y) < 0.5 && Math.abs(next.zoom - applied.zoom) < 0.0001) return
      applied = next
      void setViewport(applied)
    }
    const observer = new ResizeObserver(adjust)
    observer.observe(board)
    return () => {
      observer.disconnect()
      if (applied !== initial && unchanged() && node.isConnected) void setViewport(initial)
    }
  }, [node, getViewport, setViewport])
  return null
}

function PreviewResizeHandle() {
  const [chosen, setChosen] = useState(loadSidePreviewWidth)
  const [viewport, setViewport] = useState(() => window.innerWidth)
  const latest = useRef(chosen)
  useEffect(() => {
    const update = () => setViewport(window.innerWidth)
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  useLayoutEffect(() => {
    const { style } = window.document.documentElement
    if (chosen === null) style.removeProperty('--e-side-preview-chosen')
    else style.setProperty('--e-side-preview-chosen', chosen + 'px')
  }, [chosen])
  const choose = (width: number | null) => {
    latest.current = width
    setChosen(width)
  }
  return <PaneResizeHandle
    className="cli-preview__resize" label={words.sidePreviewResize}
    width={sidePreviewWidth(chosen, viewport)}
    minimum={SIDE_PREVIEW_METRICS.minWidth} maximum={maximumSidePreviewWidth(viewport)} step={SIDE_PREVIEW_METRICS.keyboardStep}
    onResize={choose} onReset={() => choose(null)} onResizeEnd={() => saveSidePreviewWidth(latest.current)}
  />
}

function FileTabs({ choices, activeId, onSelect, panelId }: {
  choices: readonly FileChoice[]
  activeId: string
  onSelect: (id: string) => void
  panelId: string
}) {
  const strip = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  const selected = choices.findIndex(file => file.id === activeId)
  useLayoutEffect(() => {
    const list = strip.current
    if (!list || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => setOverflow(list.scrollWidth > list.clientWidth + 1))
    observer.observe(list)
    return () => observer.disconnect()
  }, [choices.length])
  const labels = useMemo(() => {
    const counts = new Map<string, number>()
    return choices.map(({ name }) => {
      const label = cliWorkFileName(name)
      const count = (counts.get(label) ?? 0) + 1
      counts.set(label, count)
      return count === 1 ? label : label + ' (' + count + ')'
    })
  }, [choices])

  useLayoutEffect(() => {
    strip.current?.querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [activeId, overflow])

  return <>
    {overflow && <IconButton label="Previous file" icon={<ChevronLeft />} variant="ghost" size="compact"
      onClick={() => onSelect(choices[(selected - 1 + choices.length) % choices.length].id)} />}
    <div className="cli-preview__tabs" ref={strip} role="tablist" aria-label="Files">
      {choices.map(({ id }, index) => (
        <Tooltip key={id} content={labels[index]}>
          <Button
            variant="ghost" size="compact" role="tab" aria-controls={panelId}
            aria-selected={id === activeId} tabIndex={id === activeId ? 0 : -1}
            onClick={() => { if (id !== activeId) onSelect(id) }}
            onKeyDown={event => {
              const { key } = event
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
              event.preventDefault()
              event.stopPropagation()
              const n = choices.length
              const next = key === 'Home' ? 0 : key === 'End' ? n - 1
                : (index + (key === 'ArrowLeft' ? -1 : 1) + n) % n
              strip.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus({ preventScroll: true })
              if (choices[next].id !== activeId) onSelect(choices[next].id)
            }}
          >
            <span>{labels[index]}</span>
          </Button>
        </Tooltip>
      ))}
    </div>
    {overflow && <IconButton label="Next file" icon={<ChevronRight />} variant="ghost" size="compact"
      onClick={() => onSelect(choices[(selected + 1) % choices.length].id)} />}
  </>
}

function EmptyFile({ onRetry, onOpenFile }: Pick<PreviewProps, 'onRetry' | 'onOpenFile'>) {
  const [missing, setMissing] = useState(false)
  return <div className="cli-preview__empty t-prose-s" role="status">
    <ImageOff size={20} aria-hidden="true" />
    <p>{missing ? 'This file is no longer in its folder.' : 'This file may have moved, or Eido can’t preview it.'}</p>
    {onRetry && <Button size="compact" onClick={onRetry}>Try again</Button>}
    {onOpenFile && !missing && <Button variant="quiet" size="compact"
      onClick={async () => setMissing(!await onOpenFile('folder'))}>Show in folder</Button>}
  </div>
}

type ActionStatus = 'idle' | 'copied' | 'copy-error' | 'save-error' | 'open-error'

const actionErrors: Partial<Record<ActionStatus, string>> = {
  'copy-error': 'Couldn’t copy. Select the text and copy it manually.',
  'save-error': 'Couldn’t save this file. Try again.',
  'open-error': 'Couldn’t open this file. It may have moved.',
}

function DocumentView({ file, name, fileId, positions, onRetry, onOpenFile }: Pick<PreviewProps, 'onRetry' | 'onOpenFile'> & {
  file: CliWorkDocument
  name: string
  fileId: string
  positions: Map<string, ReadingPosition>
}) {
  const { kind, content } = file
  const body = useRef<HTMLDivElement>(null)
  const [place] = useState<ReadingPosition>(() => positions.get(fileId)
    ?? { source: false, zoom: 1, previewTop: 0, sourceTop: 0, left: 0 })
  const [source, setSource] = useState(place.source)
  const [zoom, setZoom] = useState(place.zoom)
  const lastZoom = useRef(zoom)
  const [imageFailed, setImageFailed] = useState(false)
  const [action, setAction] = useState<ActionStatus>('idle')
  const canSwitch = kind === 'markdown' || kind === 'html'
  const showSource = canSwitch && source
  const image = kind === 'image'
  const empty = !content.trim()
  const code = showSource || /^Code \d+$/.test(name) || /\.(?:[cm]?[jt]sx?|json|css|scss|py|rb|rs|go|sh|sql|ya?ml|toml|xml)$/i.test(name)
  const address = useLivePage(file)
  const [stopped, setStopped] = useState(false)
  const stop = useCallback(() => setStopped(true), [])
  const page = kind === 'html' && !empty && !stopped && (!!address || !window.eidoWorkspaces)
  const opening = kind === 'html' && !empty && !page && !stopped && address === undefined
  const needsInternet = useMemo(() => page && pageNeedsInternet(file), [page, file])

  useLayoutEffect(() => {
    const node = body.current
    if (!node) return
    positions.set(fileId, place)
    place.source = showSource
    node.scrollTop = showSource ? place.sourceTop : place.previewTop
    if (place.text) showTextPlace(node, place.text)
    node.scrollLeft = place.left
  }, [fileId, place, positions, showSource])

  useLayoutEffect(() => {
    if (place.text) place.text = { ...place.text, end: false }
    const node = body.current
    const text = node?.querySelector('.cli-preview__text--long')
    if (!node || !text) return
    const drawn = new ResizeObserver(() => {
      place.text = place.text ? returnToPlace(node, place.text) : textPlace(node)
    })
    drawn.observe(text)
    const drawSelected = () => drawSelectedText(node)
    document.addEventListener('selectionchange', drawSelected)
    return () => {
      drawn.disconnect()
      document.removeEventListener('selectionchange', drawSelected)
    }
  }, [content, place, showSource])

  useLayoutEffect(() => {
    const node = body.current
    if (!node || !image || zoom === lastZoom.current) return
    const ratio = zoom / lastZoom.current
    node.scrollLeft = (node.scrollLeft + node.clientWidth / 2) * ratio - node.clientWidth / 2
    node.scrollTop = (node.scrollTop + node.clientHeight / 2) * ratio - node.clientHeight / 2
    lastZoom.current = zoom
  }, [image, zoom])

  useEffect(() => {
    if (action !== 'copied') return
    const timer = window.setTimeout(() => setAction('idle'), 1600)
    return () => window.clearTimeout(timer)
  }, [action])

  const save = () => {
    try {
      saveCliWorkDocument(file)
      setAction('idle')
    } catch {
      setAction('save-error')
    }
  }
  const openFile = async (mode: WorkspaceOpenMode) => setAction(await onOpenFile?.(mode) ? 'idle' : 'open-error')
  const changeZoom = (value: number) => {
    place.zoom = value
    setZoom(value)
  }
  const sourceLabel = showSource ? 'Back to preview' : kind === 'html' ? 'View code' : 'View text'
  const copyLabel = action === 'copied' ? 'Copied' : 'Copy'
  if (imageFailed) return <EmptyFile onRetry={onRetry} onOpenFile={onOpenFile} />
  return <>
    <div
      ref={body}
      className={'cli-preview__body' + (image ? ' is-image' : '') + (page ? showSource ? ' has-page' : ' is-page' : '')}
      tabIndex={0} aria-label="File contents"
      onKeyDown={event => {
        const node = event.currentTarget
        const toEnd = event.key === 'End' || (event.metaKey && event.key === 'ArrowDown')
        if (!toEnd || event.shiftKey || event.altKey || !node.querySelector('.cli-preview__text--long')) return
        event.preventDefault()
        node.scrollTop = node.scrollHeight
      }}
      onScroll={event => {
        const node = event.currentTarget
        if (showSource) place.sourceTop = node.scrollTop
        else place.previewTop = node.scrollTop
        place.text = placeAfterScroll(node, place.text) ?? place.text
        place.left = node.scrollLeft
      }}
    >
      {empty ? <p className="cli-preview__empty t-prose-s">This file is empty.</p>
        : showSource || kind === 'text' ? <CliPreviewText text={content} code={code} />
        : kind === 'markdown' ? <MarkdownPreview text={content} emptyText="This file is empty." />
        : image ? (
          <div className="cli-preview__canvas" style={{ width: zoom * 100 + '%', height: zoom * 100 + '%' }}>
            <img
              src={content} alt={name} draggable={false} onError={() => setImageFailed(true)}
              onLoad={() => {
                if (!body.current) return
                body.current.scrollTop = place.previewTop
                body.current.scrollLeft = place.left
              }}
            />
          </div>
        )
        : opening ? <p className="cli-preview__empty t-hint" role="status">Opening…</p>
        : stopped ? <div className="cli-preview__empty t-prose-s" role="status">
          <p>This page stopped. It closed itself, its file is gone, or it did too much at once.</p>
          <Button size="compact" onClick={() => setStopped(false)}>Start again</Button>
        </div>
        : kind === 'html' && !page ? <p className="cli-preview__empty t-prose-s" role="status">
          Eido can’t preview this page. {onOpenFile ? 'Open it in a browser instead.' : 'Save it, then open it in a browser.'}
        </p>
        : kind === 'pdf' ? <p className="cli-preview__empty t-prose-s">Save this PDF to open it in your PDF reader.</p>
        : null}
      {page && <LivePage address={address} content={content} name={name} hidden={showSource} onStop={stop} />}
    </div>
    {needsInternet && !showSource && !actionErrors[action] && <p className="cli-preview__notice t-hint" role="status">
      Parts of this page need the internet. {onOpenFile ? 'Open it in a browser to see them.' : 'Save it, then open it in a browser to see them.'}
    </p>}
    {actionErrors[action] && <p className="cli-preview__notice t-hint" role="alert">{actionErrors[action]}</p>}
    <footer className="cli-preview__footer">
      {canSwitch && !empty &&
        <Button variant="ghost" size="compact" onClick={() => setSource(!source)}>
          {showSource ? <FileText size={14} aria-hidden="true" /> : <CodeXml size={14} aria-hidden="true" />}
          {sourceLabel}
        </Button>}
      {image && <div role="group" aria-label="Image zoom" className="cli-preview__zoom">
        <IconButton variant="ghost" size="compact" label="Zoom out" disabled={zoom === 1}
          icon={<Minus />} onClick={() => changeZoom(zoom - 0.5)} />
        <Button variant="ghost" size="compact" disabled={zoom === 1} onClick={() => changeZoom(1)}>Fit</Button>
        <IconButton variant="ghost" size="compact" label="Zoom in" disabled={zoom === 4}
          icon={<Plus />} onClick={() => changeZoom(zoom + 0.5)} />
      </div>}
      <div className="cli-preview__actions">
        {onOpenFile && <IconButton variant="ghost" size="compact" label="Show in folder" tooltip="Show in folder"
          icon={<FolderOpen />} onClick={() => void openFile('folder')} />}
        {!empty && !image && kind !== 'pdf' && <IconButton variant="ghost" size="compact" label={copyLabel}
          icon={action === 'copied' ? <Check /> : <Copy />}
          onClick={async () => setAction(await writeTextToClipboard(content) ? 'copied' : 'copy-error')} />}
        {onOpenFile && kind === 'html' ? <>
          <IconButton variant="ghost" size="compact" label="Save" tooltip="Save" icon={<Download />} onClick={save} />
          <Button variant="quiet" size="compact" onClick={() => void openFile('browser')}>Open in browser</Button>
        </> : <Button variant="quiet" size="compact" onClick={save}>
          <Download size={14} aria-hidden="true" />Save
        </Button>}
      </div>
    </footer>
  </>
}

export function CliWorkPreview({
  name, document, loading, kept, onKeep, onClose, onRetry, onOpenFile, returnFocusRef, choices = [], activeId, onSelect,
}: PreviewProps) {
  const panelId = useId()
  const [positions] = useState(() => new Map<string, ReadingPosition>())
  const state = cliPreviewState(loading, document)
  const label = cliWorkFileName(name)
  const fileId = activeId ?? name
  const tabs = onSelect && choices.length > 1 && choices.some(c => c.id === fileId)
  return <BoardReadingPane label={label} kept={kept} onKeep={onKeep} onClose={onClose} returnFocusRef={returnFocusRef}
    heading={tabs && onSelect && activeId && <FileTabs choices={choices} activeId={activeId} onSelect={onSelect} panelId={panelId} />}>
    <div id={panelId} role={tabs ? 'tabpanel' : undefined} aria-label={tabs ? label : undefined}
      className="cli-preview__panel" aria-busy={loading}>
      {state.kind === 'loading' ? <p className="cli-preview__empty t-hint" role="status">Opening…</p>
        : state.kind === 'unavailable' ? <EmptyFile key={fileId} onRetry={onRetry} onOpenFile={onOpenFile} />
        : <DocumentView key={fileId} fileId={fileId} file={state.document} name={label} positions={positions} onRetry={onRetry} onOpenFile={onOpenFile} />}
    </div>
  </BoardReadingPane>
}

export function BoardReadingPane({ label, heading, kept = false, onKeep, onClose, onEscape = onClose, returnFocusRef, children, thread }: {
  label: string
  heading?: ReactNode
  children: ReactNode
  thread?: boolean
  kept?: boolean
  onKeep?: (kept: boolean) => void
  onClose: () => void
  onEscape?: () => void
  returnFocusRef?: RefObject<HTMLElement | null>
}) {
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(narrowQuery).matches ?? false)
  const docked = kept && !narrow
  const closeRef = useRef<HTMLButtonElement>(null)
  const keepRef = useRef<HTMLButtonElement>(null)
  const [keepChanged, setKeepChanged] = useState(false)
  const restoreFocus = useRef(true)
  useEffect(() => {
    const media = window.matchMedia?.(narrowQuery)
    if (!media) return
    const update = () => setNarrow(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const contract = useOverlayContract({
    active: !docked,
    modal: narrow,
    dismissOnBackdrop: true,
    initialFocusRef: keepChanged ? keepRef : closeRef,
    returnFocusRef,
    shouldReturnFocus: () => restoreFocus.current && !docked,
    preventScroll: true,
    onDismiss: reason => reason === 'escape' ? onEscape() : onClose(),
  })
  const { isTopmost, surfaceRef } = contract
  const covered = contract.isCoveredByModal || (docked && contract.hasActiveModal)
  const closeDocked = () => {
    onClose()
    const opener = returnFocusRef?.current
    if (opener?.isConnected) focusQuietly(opener, true)
  }
  const opened = useRef(false)
  useEffect(() => {
    if (opened.current || !closeRef.current) return
    opened.current = true
    if (docked) focusQuietly(closeRef.current, true)
  }, [docked, contract.overlayRoot])
  useEffect(() => {
    if (!docked) return
    const leaveToPage = (event: KeyboardEvent) => {
      const active = document.activeElement
      if (event.key === 'Escape' && active?.localName === 'webview' && contract.surfaceRef.current?.contains(active)) event.stopImmediatePropagation()
    }
    window.addEventListener('keydown', leaveToPage, true)
    return () => window.removeEventListener('keydown', leaveToPage, true)
  }, [docked, contract.surfaceRef])
  useEffect(() => {
    if (!docked) return
    const leave = (event: PointerEvent) => {
      const focused = window.document.activeElement
      if (focused instanceof HTMLElement && surfaceRef.current?.contains(focused)
        && event.target instanceof Node && !surfaceRef.current.contains(event.target)) focused.blur()
    }
    window.document.addEventListener('pointerdown', leave, true)
    return () => window.document.removeEventListener('pointerdown', leave, true)
  }, [docked, surfaceRef])
  useEffect(() => {
    if (!isTopmost || narrow || docked) return
    const outside = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || surfaceRef.current?.contains(event.target)
        || event.target.contains(surfaceRef.current)
        || event.target.closest('#eido-overlay-root, a[download]')
        || (!thread && event.target.closest('.cli-work, .ask-composer, a[href^="#ai-file="]'))
        || event.target.closest('.cli-skill-menu, .e-picker__listbox')) return
      restoreFocus.current = false
      onClose()
    }
    window.document.addEventListener('click', outside, true)
    return () => window.document.removeEventListener('click', outside, true)
  }, [isTopmost, narrow, docked, onClose, surfaceRef, thread])

  if (!contract.overlayRoot) return null
  const source = !narrow && returnFocusRef?.current?.closest('.react-flow__node')
  return createPortal(
    <div
      ref={element => { contract.scopeRef.current = element }}
      className={'cli-preview-layer' + (narrow ? ' is-sheet' : docked ? ' is-docked' : '')}
      onPointerDown={contract.onBackdropPointerDown}
    >
      {source && <KeepSourceVisible node={source} />}
      <aside
        className="cli-preview nodrag nopan nowheel"
        ref={element => { contract.surfaceRef.current = element }}
        role="dialog" aria-modal={narrow || undefined}
        aria-label={label} aria-hidden={covered || undefined}
        {...(covered ? { inert: true } : {})}
        tabIndex={-1}
        onPointerDown={event => event.stopPropagation()}
        onPointerUp={event => event.stopPropagation()}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (!docked || event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
          event.stopPropagation()
          closeDocked()
        }}
      >
        {!narrow && <PreviewResizeHandle />}
        <header className="cli-preview__header">
          {heading || <Tooltip content={label}><h2 className="t-title">{label}</h2></Tooltip>}
          {onKeep && !narrow && <IconButton ref={keepRef} variant="ghost" size="compact" label={words.sidePreviewKeep} pressed={kept}
            tooltip={kept ? words.sidePreviewKept : words.sidePreviewKeep} icon={kept ? <PinOff /> : <Pin />}
            onClick={() => { setKeepChanged(true); onKeep(!kept) }} />}
          <IconButton ref={closeRef} variant="ghost" size="compact" label={thread ? 'Close thread' : 'Close preview'}
            icon={<X />} onClick={docked ? closeDocked : onClose} />
        </header>
        {children}
      </aside>
    </div>,
    contract.overlayRoot,
  )
}
