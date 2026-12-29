import type { NodeProps } from '@xyflow/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { shallow } from 'zustand/shallow'
import { useGraph } from '../../graph/store'
import { cardTextFromBlocks } from '../../graph/graphHelpers'
import { cancelConversation } from '../../brain/conversationRunner'
import { conversationImagesNotSent, conversationReadsNoImages } from '../../brain/conversationCompiler'
import { startConversation } from '../../brain/conversationStarts'
import { useOpenRouterCatalog } from '../../brain/openRouterCatalog'
import { CONVERSATION_STYLES, type Card, type ConversationStyle } from '../../graph/types'
import { contextImagesNotSentLine, words } from '../../shared/words'
import { Button, Callout, Picker, StateWord, Stepper } from '../../ui/primitives'
import { canEditSelectedCard, dragBlockingClass, useRelativeScrollPosition, useWheelGate } from '../cardInteraction'
import { boardSnapshotNow } from '../graphSelectors'
import { CardShell } from './CardShell'
import { roomModelLabel } from './RoomModelPicker'
import { useConversationStart } from './useConversationStart'
import {
  armCardPointerEditIntent,
  consumeCardEditIntent,
  subscribeToCardEditIntent,
} from './cardEditIntent'
import { HighlightableText } from './HighlightableText'
import { MarkdownCardEditor, type EditorFocusPoint } from './MarkdownCardEditor'

const STYLE_LABEL: Record<ConversationStyle, string> = {
  debate: words.conversationStyleDebate,
  critique: words.conversationStyleCritique,
  interview: words.conversationStyleInterview,
  collaborate: words.conversationStyleCollaborate,
}

const READ_WHEN_QUIET_MS = 300
const READ_AT_LATEST_MS = 1000

const onlyMoved = (cards: readonly Card[], before: readonly Card[]) => cards.every((card, index) => (
  card === before[index] || shallow({ ...card, position: undefined }, { ...before[index], position: undefined })
))

function useConversationImagesNotSent(id: string): readonly string[] {
  const catalog = useOpenRouterCatalog()
  const [lines, setLines] = useState<readonly string[]>([])
  useEffect(() => {
    let timer: number | undefined
    let readBy = Infinity
    const read = () => {
      const next = conversationReadsNoImages(useGraph.getState(), id)
        ? conversationImagesNotSent(boardSnapshotNow(), id)
          .map(({ provider, model, names }) => contextImagesNotSentLine(roomModelLabel(provider, model), names))
        : []
      setLines((current) => current.join('\n') === next.join('\n') ? current : next)
    }
    const readWhenQuiet = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        readBy = Infinity
        read()
      }, Math.min(READ_WHEN_QUIET_MS, readBy - Date.now()))
    }
    readWhenQuiet()
    const stop = useGraph.subscribe((state, before) => {
      const changed = state.connections !== before.connections || state.outputs !== before.outputs
        || state.settings !== before.settings
      if (!changed && state.cards === before.cards) return
      if (changed || !onlyMoved(state.cards, before.cards)) readBy = Math.min(readBy, Date.now() + READ_AT_LATEST_MS)
      readWhenQuiet()
    })
    return () => {
      window.clearTimeout(timer)
      stop()
    }
  }, [catalog, id])
  return lines
}

export function ConversationCard({ id, selected, data }: NodeProps) {
  const card = useGraph(useShallow((s) => {
    const found = s.graph().cardById(id)
    return {
      exists: Boolean(found),
      blocks: s.waitingText[id]?.blocks ?? found?.blocks,
      conversationStyle: found?.conversationStyle,
      conversationTurns: found?.conversationTurns,
    }
  }))
  const setCardText = useGraph((s) => s.setCardText)
  const recordCardContentEdited = useGraph((s) => s.recordCardContentEdited)
  const setConversationStyle = useGraph((s) => s.setConversationStyle)
  const setConversationTurns = useGraph((s) => s.setConversationTurns)
  const start = useConversationStart(id, id)
  const running = useGraph((s) =>
    s.graph().runsForCard(id).some((r) => r.kind === 'conversation' && r.status === 'running'),
  ) || Boolean(start?.active)
  const error = start?.startedFrom === id ? start.error : undefined

  const imagesNotSent = useConversationImagesNotSent(id)

  const [editing, setEditing] = useState(false)
  const [editIntentVersion, setEditIntentVersion] = useState(0)
  const editingRef = useRef(false)
  const editStartTextRef = useRef('')
  const editFocusPointRef = useRef<EditorFocusPoint>(null)
  const pointerFocusRef = useRef(false)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const currentIdeaId = useGraph((s) => s.currentIdeaId)
  const text = card.blocks ? cardTextFromBlocks(card.blocks) : ''
  const activeTool = useGraph((s) => s.activeTool)
  const canEdit = canEditSelectedCard({ activeTool, data, selected: !!selected })
  const bodyWheelGate = useWheelGate(editing, bodyRef)
  const dragBlock = dragBlockingClass(!!selected)
  const { rememberScrollPosition, restoreScrollPosition } = useRelativeScrollPosition(
    currentIdeaId,
    id,
    bodyRef,
  )

  function beginEditing(focusPoint: EditorFocusPoint) {
    if (editingRef.current) return
    editingRef.current = true
    editFocusPointRef.current = focusPoint
    rememberScrollPosition()
    editStartTextRef.current = text
    setEditing(true)
  }

  function startEditing(focusPoint: EditorFocusPoint = null) {
    if (activeTool !== 'select' || !canEdit || editingRef.current) return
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

  const style = card.conversationStyle ?? 'debate'
  const turns = card.conversationTurns ?? 3

  const stateLabel = running ? words.runningState : error ? words.couldntRun : words.ready
  const stateTone = running ? 'running' : error ? 'failed' : 'neutral'

  return (
    <CardShell id={id} kind="conversation" selected={!!selected} data={data}>
      <div
        className={editing ? 'card-body editing' : 'card-body'}
        ref={bodyWheelGate}
        onScroll={rememberScrollPosition}
      >
        <div className="card-kind card-eyebrow t-micro">
          {words.conversationHeading}
        </div>
        {editing ? (
          <MarkdownCardEditor
            ariaLabel={words.conversationHeading}
            placeholder={words.conversationTopicPlaceholder}
            markdown={text}
            focusPoint={editFocusPointRef.current}
            onBlur={finishEditing}
            onChange={(nextText) => setCardText(id, nextText)}
            onContentReady={restoreScrollPosition}
          />
        ) : (
          <HighlightableText
            cardId={id}
            text={text}
            placeholder={words.conversationTopicPlaceholder}
            ariaLabel={words.conversationHeading}
            selected={!!selected}
            onPointerDown={armPointerEditIntent}
            onEditPoint={startEditing}
            onFocus={(event) => {
              if (pointerFocusRef.current) {
                pointerFocusRef.current = false
                return
              }
              const target = event.target
              if (target instanceof Element && target.closest('a')) return
              startEditing()
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              startEditing()
            }}
          />
        )}
      </div>
      <div className="card-run-dock">
        <div className="conversation-controls">
          <div className={`model-pick ${dragBlock}`}>
            <span className="model-pick-label t-micro">{words.conversationStyle}</span>
            <Picker
              ariaLabel={words.conversationStyle}
              emptyLabel={words.none}
              className={dragBlock}
              variant="compact"
              value={style}
              options={CONVERSATION_STYLES.map((conversationStyle) => ({
                value: conversationStyle,
                label: STYLE_LABEL[conversationStyle],
              }))}
              onValueChange={(conversationStyle) => {
                setConversationStyle(id, conversationStyle)
                recordCardContentEdited(id, 'conversationSettings')
              }}
            />
          </div>
          <div className={`model-pick ${dragBlock}`}>
            <span className="model-pick-label t-micro">{words.conversationTurns}</span>
            <Stepper
              label={words.conversationTurns}
              value={turns}
              min={1}
              max={20}
              decrementLabel={words.decreaseConversationTurns}
              incrementLabel={words.increaseConversationTurns}
              onValueChange={(nextTurns) => {
                setConversationTurns(id, nextTurns)
                recordCardContentEdited(id, 'conversationSettings')
              }}
            />
          </div>
        </div>
        {imagesNotSent.length > 0 && <div className="conversation-not-sent nowheel t-hint">
          {imagesNotSent.map((line) => <p key={line}>{line}</p>)}
        </div>}
        {error && <Callout tone="avoid" className="card-run-callout">{error}</Callout>}
      </div>
      <div className="card-foot">
        <Button
          variant={running ? 'quiet' : 'primary'}
          size="compact"
          className={dragBlock}
          onClick={running ? () => cancelConversation(id) : () => void startConversation(id, id)}
        >
          {running ? words.conversationCancel : words.conversationRun}
        </Button>
        <StateWord tone={stateTone}>{stateLabel}</StateWord>
      </div>
    </CardShell>
  )
}
