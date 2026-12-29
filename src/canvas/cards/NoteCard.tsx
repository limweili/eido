import type { NodeProps } from '@xyflow/react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { canEditSelectedCard, highlightableTextDragBlockingClass, useRelativeScrollPosition, useWheelGate } from '../cardInteraction'
import { followCardTextLink } from '../cardLinks'
import { useGraph } from '../../graph/store'
import { filesRoomUsed } from '../../persistence/profileRoom'
import { cardTextFromBlocks, textHasContent } from '../../graph/graphHelpers'
import { assetsFromClipboard, clipboardHasSupportedAssets } from '../../shared/clipboardAssets'
import {
  linkPreviewAttempted,
  linkPreviewDismissed,
  LINK_PREVIEW_MAX_PER_NOTE,
  noteLinkPreviews,
  webUrlsInText,
} from '../../shared/linkPreview'
import { renderMarkdown } from '../../shared/markdown'
import { markdownPreviewText } from '../../shared/markdownPreview'
import { words } from '../../shared/words'
import { displayHost } from '../../shared/webUrl'
import { CardFileAttachments, CardImagePanel } from './CardAssets'
import { cardImageRenditionPlan } from './cardImageRenditionPolicy'
import type { AttachmentPanelKind } from '../../graph/attachmentPanelGrowth'
import { AddModButton } from './AddModButton'
import { CardShell } from './CardShell'
import { NotePreviewPanel } from './NotePreviewPanel'
import { MarkdownCardEditor, type EditorFocusPoint } from './MarkdownCardEditor'
import {
  armCardPointerEditIntent,
  consumeCardEditIntent,
  subscribeToCardEditIntent,
} from './cardEditIntent'
import { noteFontSizeOf } from '../../graph/noteFontSize'
import { proseRoleClass } from './proseRoles'
import { useCardHighlights } from './useCardHighlights'

const NOTE_LINK_PREVIEW_DEBOUNCE_MS = 600

export function NoteCard({ id, selected, data }: NodeProps) {
  const card = useGraph(useShallow((s) => {
    const found = s.graph().cardById(id)
    return {
      exists: Boolean(found),
      blocks: s.waitingText[id]?.blocks ?? found?.blocks,
      fixedHeight: Boolean(found?.size?.height),
      fontSize: noteFontSizeOf(found),
      source: found?.source,
      assets: found?.assets,
      linkPreview: found?.linkPreview,
      meta: found?.meta,
      localHtmlPreview: found?.localHtmlPreview,
    }
  }))
  const setCardText = useGraph((s) => s.setCardText)
  const ensureNoteLinkPreview = useGraph((s) => s.ensureNoteLinkPreview)
  const recordCardContentEdited = useGraph((s) => s.recordCardContentEdited)
  const addCardAssets = useGraph((s) => s.addCardAssets)
  const removeCardAsset = useGraph((s) => s.removeCardAsset)
  const activeTool = useGraph((s) => s.activeTool)
  const growCardForAttachmentPanels = useGraph((s) => s.growCardForAttachmentPanels)
  const fixedHeight = card.fixedHeight

  const [editing, setEditing] = useState(false)
  const [editIntentVersion, setEditIntentVersion] = useState(0)
  const editingRef = useRef(false)
  const editFocusPointRef = useRef<EditorFocusPoint>(null)
  const pointerFocusRef = useRef(false)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const editStartTextRef = useRef('')
  const renderRef = useRef<HTMLDivElement | null>(null)
  const currentIdeaId = useGraph((s) => s.currentIdeaId)
  const text = card.blocks ? cardTextFromBlocks(card.blocks) : ''
  const passiveText = useMemo(() => {
    if (editing) return ''
    return fixedHeight ? markdownPreviewText(text, false, fixedHeight) : text
  }, [editing, fixedHeight, text])
  const hasPassiveText = useMemo(() => textHasContent(passiveText), [passiveText])
  const renderedPassiveText = useMemo(
    () => (hasPassiveText ? renderMarkdown(passiveText) : ''),
    [hasPassiveText, passiveText],
  )
  const canEdit = canEditSelectedCard({ activeTool, data, selected: !!selected })
  const bodyWheelGate = useWheelGate(!!selected, bodyRef)
  const { rememberScrollPosition, restoreScrollPosition } = useRelativeScrollPosition(
    currentIdeaId,
    id,
    bodyRef,
  )

  useCardHighlights(id, renderRef, editing ? null : renderedPassiveText)

  useEffect(() => {
    if (card.localHtmlPreview) return
    const shown = noteLinkPreviews(card)
    if (shown.length >= LINK_PREVIEW_MAX_PER_NOTE) return
    const timer = window.setTimeout(
      () => {
        if (useGraph.getState().currentIdeaId !== currentIdeaId) return
        const pending = webUrlsInText(text)
          .filter((url) => !shown.some((preview) => preview.url === url))
          .filter((url) => !linkPreviewDismissed(card, url))
          .filter((url) => !linkPreviewAttempted(card, url))
          .slice(0, LINK_PREVIEW_MAX_PER_NOTE - shown.length)
        for (const url of pending) ensureNoteLinkPreview(id, url)
      },
      NOTE_LINK_PREVIEW_DEBOUNCE_MS,
    )
    return () => window.clearTimeout(timer)
  }, [card, currentIdeaId, ensureNoteLinkPreview, id, text])

  const presentPanels = useMemo<string>(() => {
    const previewAssetId = card.localHtmlPreview?.assetId
    const ordinary = (card.assets ?? []).filter((asset) => asset.id !== previewAssetId)
    const panels: AttachmentPanelKind[] = []
    if (cardImageRenditionPlan(ordinary).images.length) panels.push('images')
    if (noteLinkPreviews(card).length || card.localHtmlPreview) panels.push('previews')
    return panels.join(',')
  }, [card])

  const panelsSeenOnce = useRef(false)
  useEffect(() => {
    const how = panelsSeenOnce.current ? 'arrived' : 'already-there'
    panelsSeenOnce.current = true
    if (!presentPanels) return
    growCardForAttachmentPanels(id, presentPanels.split(',') as AttachmentPanelKind[], how)
  }, [growCardForAttachmentPanels, id, presentPanels])

  function beginEditing(focusPoint: EditorFocusPoint) {
    if (editingRef.current) return
    editingRef.current = true
    editFocusPointRef.current = focusPoint
    rememberScrollPosition()
    editStartTextRef.current = text
    setEditing(true)
  }

  function startEditing(focusPoint: EditorFocusPoint = null) {
    if (activeTool !== 'select') return
    if (!canEdit || editingRef.current) return
    const pointerIntent = consumeCardEditIntent(currentIdeaId, id)
    if (focusPoint && pointerIntent === undefined) return
    beginEditing(pointerIntent ?? focusPoint)
  }

  function armPointerEditIntent(e: React.PointerEvent<HTMLDivElement>) {
    const target = e.target
    if (
      e.button !== 0 ||
      e.shiftKey ||
      e.metaKey ||
      e.ctrlKey ||
      activeTool !== 'select' ||
      (target instanceof Element && target.closest('a'))
    ) {
      return
    }
    pointerFocusRef.current = true
    armCardPointerEditIntent({
      ideaId: currentIdeaId,
      cardId: id,
      pointerId: e.pointerId,
      clientX: e.clientX,
      clientY: e.clientY,
      onClear: e.pointerType === 'mouse'
        ? () => { pointerFocusRef.current = false }
        : undefined,
    })
  }

  function commitTextEdit(nextText: string) {
    if (nextText !== editStartTextRef.current) recordCardContentEdited(id)
    editStartTextRef.current = nextText
  }

  function finishEditing(nextText: string) {
    if (!editingRef.current) return
    editingRef.current = false
    rememberScrollPosition()
    commitTextEdit(nextText)
    setEditing(false)
  }

  useLayoutEffect(() => {
    if (canEdit && !editing) {
      const focusPoint = consumeCardEditIntent(currentIdeaId, id)
      if (focusPoint !== undefined) {
        beginEditing(focusPoint)
        return
      }
    }
    if (activeTool !== 'select' && editing) finishEditing(text)
  }, [activeTool, canEdit, currentIdeaId, editIntentVersion, editing, id, text])

  useLayoutEffect(() => subscribeToCardEditIntent(
    currentIdeaId,
    id,
    () => setEditIntentVersion((version) => version + 1),
  ), [currentIdeaId, id])

  useLayoutEffect(() => {
    restoreScrollPosition()
  }, [editing, restoreScrollPosition])

  if (!card.exists) return null
  const fontStep = card.fontSize
  const previewAssetId = card.localHtmlPreview?.assetId
  const ordinaryAssets = (card.assets ?? []).filter((asset) => asset.id !== previewAssetId)

  const removeAsset = (assetId: string) => {
    removeCardAsset(id, assetId)
    recordCardContentEdited(id)
  }

  const onPasteAssets = async (e: React.ClipboardEvent) => {
    if (!clipboardHasSupportedAssets(e)) return
    e.preventDefault()
    const assets = await assetsFromClipboard(e)
    if (!assets.length || !useGraph.getState().admitNewContent(filesRoomUsed(assets))) return
    addCardAssets(id, assets)
    recordCardContentEdited(id)
  }

  return (
    <CardShell
      id={id}
      kind="note"
      selected={!!selected}
      data={data}
      headActions={<AddModButton cardId={id} className={highlightableTextDragBlockingClass(activeTool, !!selected)} />}
    >
      <div
        className={`card-body note-body note-font-${fontStep} ${editing ? 'editing' : ''}`}
        ref={bodyWheelGate}
        onScroll={rememberScrollPosition}
        onPaste={onPasteAssets}
      >
        {card.source ? (
          <div className="card-meta t-micro">
            <span className="web-source-chip" title={card.source.url}>
              {words.webSource}: {displayHost(card.source.url)}
            </span>
          </div>
        ) : null}
        {editing ? (
          <MarkdownCardEditor
            ariaLabel="Note body"
            placeholder={words.notePlaceholder}
            markdown={text}
            proseSize={fontStep}
            focusPoint={editFocusPointRef.current}
            onBlur={finishEditing}
            onChange={(nextText) => setCardText(id, nextText)}
            onContentReady={restoreScrollPosition}
          />
        ) : (
          <div
            ref={renderRef}
            className={`note-render markdown e-prose ${proseRoleClass(fontStep)} ${
              highlightableTextDragBlockingClass(activeTool, !!selected)
            }`}
            tabIndex={0}
            role="textbox"
            aria-label="Note body"
            onPointerDown={armPointerEditIntent}
            onClick={(e) => {
              if (followCardTextLink(e)) return
              startEditing({ x: e.clientX, y: e.clientY })
            }}
            onFocus={(e) => {
              if (pointerFocusRef.current) {
                pointerFocusRef.current = false
                return
              }
              const target = e.target
              if (target instanceof Element && target.closest('a')) return
              startEditing()
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return
              e.preventDefault()
              startEditing()
            }}
          >
            {hasPassiveText ? (
              <div dangerouslySetInnerHTML={{ __html: renderedPassiveText }} />
            ) : (
              <span className="result-empty">{words.notePlaceholder}</span>
            )}
          </div>
        )}
        <CardFileAttachments
          assets={ordinaryAssets}
          selected={!!selected}
          onRemove={removeAsset}
        />
      </div>
      <CardImagePanel
        assets={ordinaryAssets}
        selected={!!selected}
        onRemove={removeAsset}
      />
      <NotePreviewPanel
        cardId={id}
        selected={!!selected}
        linkPreviews={noteLinkPreviews(card)}
        localHtmlPreview={card.localHtmlPreview}
        assets={card.assets ?? []}
      />
    </CardShell>
  )
}
