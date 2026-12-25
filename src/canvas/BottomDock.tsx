import { useReactFlow } from '@xyflow/react'
import {
  Bot,
  BringToFront,
  Check,
  Copy,
  FolderInput,
  GitBranch,
  Group,
  Hand,
  Highlighter,
  Link2,
  MessagesSquare,
  Minus,
  MousePointer2,
  Plus,
  SendToBack,
  SlidersHorizontal,
  Space,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  Redo2,
  type LucideIcon,
} from 'lucide-react'
import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEventHandler,
  type ReactNode,
} from 'react'
import { useShallow } from 'zustand/react/shallow'
import { paletteColor } from '../graph/highlights'
import { noteFontSizeOf, type NoteFontSize } from '../graph/noteFontSize'
import { useGraph } from '../graph/store'

import type { CardKind } from '../graph/types'
import { hasDirtySettings, runBoardHistory, subscribeSettingsDirty } from '../mods/faces/settingsHistory'
import { cardLabel } from '../graph/graphHelpers'
import { unreadableCard } from '../graph/unreadable'
import { formatCardDeepLink } from '../shared/deepLinks'
import { writeTextToClipboard } from '../shared/clipboardText'
import { words } from '../shared/words'
import { isModalOverlayActive, useDialogs } from '../ui/overlays'
import { DockKey, Tooltip } from '../ui/primitives'
import { NOTE_FONT_STEP_MAX, NOTE_FONT_STEP_MIN } from '../ui/tokens'
import { chosenTool, dockTransition, effectiveTool, highlighterTrayOpen, initialDockState } from './dockMachine'
import { useCard } from './graphSelectors'
import { HighlighterTray } from './HighlighterTray'
import { ModLibraryPicker } from './ModLibraryPicker'

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  )
}

export function BottomDock() {
  const selection = useGraph((s) => s.selection)
  const selectedCardIds = useGraph((s) => s.selectedCardIds)
  const activeTool = useGraph((s) => s.activeTool)
  const setActiveTool = useGraph((s) => s.setActiveTool)
  const activeHighlightTag = useGraph((s) =>
    s.highlightTags.find((tag) => tag.id === s.activeHighlightTagId),
  )
  const undo = useGraph((s) => s.undo)
  const redo = useGraph((s) => s.redo)
  const pendingSettings = useSyncExternalStore(
    subscribeSettingsDirty, hasDirtySettings, () => false,
  )
  const canUndo = useGraph((s) => s.undoStack.length > 0) || pendingSettings
  const canRedo = useGraph((s) => s.redoStack.length > 0)
  const selectedGroupableCards = useGraph(useShallow((s) => {
    const graph = s.graph()
    return s.selectedCardIds
      .flatMap((id) => {
        const card = graph.cardById(id)
        return card && card.kind !== 'group' && card.kind !== 'title' ? [card] : []
      })
      .sort((left, right) => (graph.cardOrder(left.id) ?? 0) - (graph.cardOrder(right.id) ?? 0))
  }))
  const addCard = useGraph((s) => s.addCard)
  const addModFromLibrary = useGraph((s) => s.addModFromLibrary)
  const createGroupFromSelection = useGraph((s) => s.createGroupFromSelection)
  const createDebateFromSelection = useGraph((s) => s.createDebateFromSelection)
  const { screenToFlowPosition } = useReactFlow()
  const modTrigger = useRef<HTMLButtonElement | null>(null)
  const [dock, dispatch] = useReducer(dockTransition, activeTool, initialDockState)
  const dockTool = effectiveTool(dock)
  const modLibraryOpen = dock.popup === 'modLibrary'
  const selectedCardId =
    selection?.kind === 'card' ? selection.id : selection ? null : selectedCardIds.length === 1 ? selectedCardIds[0] : null
  const contextualActionsOpen = selectedGroupableCards.length >= 2 || Boolean(selectedCardId)
  const selectedNoteIds = selectedGroupableCards
    .filter((card) => card.kind === 'note' && !unreadableCard(card))
    .map((card) => card.id)
  const currentContext = {
    cardId: selectedCardId,
    groupableIds: selectedGroupableCards.length >= 2
      ? selectedGroupableCards.map(card => card.id)
      : [],
    debatableNoteIds: selectedNoteIds.length >= 2 ? selectedNoteIds : [],
  }
  const contextKey = [
    currentContext.cardId ?? '',
    currentContext.groupableIds.join(','),
    currentContext.debatableNoteIds.join(','),
  ].join('|')
  const [retainedContext, setRetainedContext] = useState(currentContext)
  useEffect(() => {
    if (contextualActionsOpen) setRetainedContext(currentContext)
  }, [contextualActionsOpen, contextKey])
  const renderedContext = contextualActionsOpen ? currentContext : retainedContext

  useLayoutEffect(() => {
    if (useGraph.getState().activeTool !== dockTool) setActiveTool(dockTool)
  }, [dockTool, setActiveTool])
  useLayoutEffect(() => {
    dispatch({ type: 'toolSynced', tool: activeTool })
  }, [activeTool])

  useEffect(() => {
    dispatch({ type: 'selectionChanged' })
  }, [selectedCardId])

  useEffect(() => {
    const onSpaceUp = () => dispatch({ type: 'spaceUp' })
    const onBlur = () => dispatch({ type: 'windowBlur' })
    const onKeyDown = (event: KeyboardEvent) => {
      const isSpacebar = event.code === 'Space' || event.key === ' '
      if (
        !isSpacebar
        || isEditableTarget(event.target)
        || isModalOverlayActive(event.target)
        || event.metaKey
        || event.ctrlKey
        || event.altKey
      ) return
      dispatch({ type: 'spaceDown' })
    }

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space' || event.key === ' ') onSpaceUp()
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  const center = () => {
    try {
      return screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 })
    } catch {
      return { x: 120, y: 120 }
    }
  }

  const createCard = (kind: CardKind) => {
    dispatch({ type: 'pickTool', tool: 'select' })
    dispatch({ type: 'closePopup' })
    addCard(kind, center())
  }

  const createModFromLibrary = (libraryId: string) => {
    dispatch({ type: 'pickTool', tool: 'select' })
    dispatch({ type: 'closePopup' })
    addModFromLibrary(libraryId, center())
  }

  const openPopup = dock.popup
  useEffect(() => {
    if (openPopup === 'none') return
    const insideSelector = openPopup === 'modLibrary'
      ? '.bottom-dock'
      : '.dock-context-tray.open .card-context-tools'
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(insideSelector)) return
      dispatch({ type: 'closePopup', popup: openPopup })
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      dispatch({ type: 'closePopup', popup: openPopup })
      if (openPopup === 'modLibrary') modTrigger.current?.focus()
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [openPopup])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        isEditableTarget(event.target)
        || isModalOverlayActive(event.target)
        || event.metaKey
        || event.ctrlKey
        || event.altKey
      ) return

      const key = event.key.toLowerCase()
      if (key === 'v') {
        event.preventDefault()
        dispatch({ type: 'pickTool', tool: 'select' })
      } else if (key === 'h') {
        event.preventDefault()
        dispatch({ type: 'pickTool', tool: 'highlight' })
      } else if (key === 'n') {
        event.preventDefault()
        createCard('note')
      } else if (key === 'a') {
        event.preventDefault()
        createCard('askAi')
      } else if (key === 'm') {
        event.preventDefault()
        createCard('mod')
      } else if (key === 't') {
        event.preventDefault()
        createCard('title')
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [addCard, screenToFlowPosition])

  return (
    <div className="bottom-dock" aria-label={words.toolbox}>
      {highlighterTrayOpen(dock) && <HighlighterTray />}
      {modLibraryOpen && (
        <ModLibraryPicker onSelect={createModFromLibrary} autoFocusFirst />
      )}
      <div className="dock-stack">
        <div
          className={`dock-context-tray dock-group context ${contextualActionsOpen ? 'open' : ''}`}
          role="toolbar"
          aria-label={words.selectedCardActions}
          aria-hidden={!contextualActionsOpen || undefined}
          {...(!contextualActionsOpen ? { inert: true } : {})}
        >
          {renderedContext.groupableIds.length >= 2 && (
            <ToolButton
              key={contextualActionsOpen ? 'group-active' : 'group-retired'}
              icon={Group}
              label={words.groupSelection}
              onClick={() => createGroupFromSelection(renderedContext.groupableIds)}
            />
          )}
          {renderedContext.debatableNoteIds.length >= 2 && (
            <ToolButton
              key={contextualActionsOpen ? 'debate-active' : 'debate-retired'}
              icon={MessagesSquare}
              label="AI room"
              onClick={() => createDebateFromSelection(renderedContext.debatableNoteIds)}
            />
          )}
          {renderedContext.cardId && (
            <CardControls
              key={`${renderedContext.cardId}-${contextualActionsOpen ? 'active' : 'retired'}`}
              id={renderedContext.cardId}
              groupMenuOpen={contextualActionsOpen && dock.popup === 'groupMenu'}
              onToggleGroupMenu={() => dispatch({ type: 'togglePopup', popup: 'groupMenu' })}
              onCloseGroupMenu={() => dispatch({ type: 'closePopup', popup: 'groupMenu' })}
            />
          )}
        </div>
        <div className="canvas-toolbox" role="toolbar" aria-label={words.toolbox}>
          <div className="tool-cluster">
            <ToolButton
              icon={MousePointer2}
              label={words.toolSelect}
              shortcut="V"
              active={dockTool === 'select'}
              onClick={() => dispatch({ type: 'pickTool', tool: 'select' })}
            />
            <ToolButton
              icon={Hand}
              label={words.toolPan}
              shortcut={<SpacebarShortcutIcon />}
              active={dockTool === 'pan'}
              onClick={() => dispatch({ type: 'pickTool', tool: 'pan' })}
            />
            <div
              className="highlighter-btn-wrap"
              style={
                activeHighlightTag
                  ? ({ '--active-tag-color': paletteColor(activeHighlightTag.color).swatch } as CSSProperties)
                  : undefined
              }
            >
              <ToolButton
                icon={Highlighter}
                label={
                  activeHighlightTag
                    ? `${words.toolHighlighter} · ${activeHighlightTag.name}`
                    : words.toolHighlighter
                }
                shortcut="H"
                preserveTooltipCase={Boolean(activeHighlightTag)}
                active={dockTool === 'highlight'}
                onClick={() => dispatch({
                  type: 'pickTool',
                  tool: chosenTool(dock) === 'highlight' ? 'select' : 'highlight',
                })}
              />
              {activeHighlightTag && <span className="highlighter-tag-ink" aria-hidden="true" />}
            </div>
          </div>
          <div className="tool-divider" />
          <div className="tool-cluster">
            <ToolButton
              icon={StickyNote}
              label={words.addNote}
              shortcut="N"
              onClick={() => createCard('note')}
            />
            <ToolButton
              icon={Bot}
              label={words.askAi}
              shortcut="A"
              onClick={() => createCard('askAi')}
            />
            <ToolButton
              icon={SlidersHorizontal}
              label={words.addMod}
              shortcut="M"
              className="dock-mod-key"
              hasPopup
              expanded={modLibraryOpen}
              onClick={(event) => {
                modTrigger.current = event.currentTarget
                dispatch({ type: 'togglePopup', popup: 'modLibrary' })
              }}
            />
            <ToolButton
              icon={Type}
              label={words.addTitle}
              shortcut="T"
              onClick={() => createCard('title')}
            />
          </div>
          <div className="tool-divider" />
          <div className="tool-cluster" data-floating-preserve="history">
            <ToolButton
              icon={Undo2}
              label={words.undo}
              shortcut="⌘Z"
              disabled={!canUndo}
              onClick={() => runBoardHistory('undo', { undo, redo })}
            />
            <ToolButton
              icon={Redo2}
              label={words.redo}
              shortcut="⇧⌘Z"
              disabled={!canRedo}
              onClick={() => runBoardHistory('redo', { undo, redo })}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

function ToolButton({
  icon: Icon,
  label,
  shortcut,
  className,
  active,
  primary = false,
  danger = false,
  disabled = false,
  hasPopup = false,
  preserveTooltipCase = false,
  expanded = false,
  onClick,
}: {
  icon: LucideIcon
  label: string
  shortcut?: ReactNode
  className?: string
  active?: boolean
  primary?: boolean
  danger?: boolean
  disabled?: boolean
  hasPopup?: boolean
  preserveTooltipCase?: boolean
  expanded?: boolean
  onClick: MouseEventHandler<HTMLButtonElement>
}) {
  const shortcutLabel = preserveTooltipCase || label.trim().split(/\s+/).length > 2
    ? label
    : label.toUpperCase()
  const tooltip = shortcut ? <>{shortcutLabel} · {shortcut}</> : label
  return (
    <DockKey
      className={className}
      label={label}
      tooltip={tooltip}
      icon={<Icon aria-hidden="true" />}
      pressed={!hasPopup && active === true}
      aria-pressed={!hasPopup && active !== undefined ? active : undefined}
      variant={primary ? 'primary' : danger ? 'danger' : 'quiet'}
      aria-haspopup={hasPopup ? 'menu' : undefined}
      aria-expanded={hasPopup ? expanded : undefined}
      disabled={disabled}
      onPointerDown={(e) => e.preventDefault()}
      onClick={onClick}
    />
  )
}

function NoteSizeStepper({
  step,
  onStep,
}: {
  step: NoteFontSize
  onStep: (step: NoteFontSize) => void
}) {
  const atMin = step <= NOTE_FONT_STEP_MIN
  const atMax = step >= NOTE_FONT_STEP_MAX
  const moveTo = (next: number) => {
    const bounded = Math.min(NOTE_FONT_STEP_MAX, Math.max(NOTE_FONT_STEP_MIN, next))
    if (bounded !== step) onStep(bounded as NoteFontSize)
  }
  const onValueKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const next = event.key === 'ArrowUp' || event.key === 'ArrowRight' ? step + 1
      : event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? step - 1
        : event.key === 'Home' ? NOTE_FONT_STEP_MIN
          : event.key === 'End' ? NOTE_FONT_STEP_MAX
            : null
    if (next === null) return
    event.preventDefault()
    event.stopPropagation()
    moveTo(next)
  }
  return (
    <Tooltip content={`${words.noteSize}: ${step}`}>
      <div className="e-stepper dock-stepper" role="group" aria-label={words.noteSize}>
        <button
          type="button"
          aria-label={words.noteSizeSmaller}
          disabled={atMin}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => moveTo(step - 1)}
        >
          <Minus aria-hidden="true" />
        </button>
        <div
          className="e-stepper__value dock-stepper__value t-value"
          role="spinbutton"
          tabIndex={0}
          aria-label={words.noteSize}
          aria-valuenow={step}
          aria-valuemin={NOTE_FONT_STEP_MIN}
          aria-valuemax={NOTE_FONT_STEP_MAX}
          onKeyDown={onValueKeyDown}
        >
          {step}
        </div>
        <span className="dock-stepper__divider" aria-hidden="true" />
        <button
          type="button"
          aria-label={words.noteSizeBigger}
          disabled={atMax}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => moveTo(step + 1)}
        >
          <Plus aria-hidden="true" />
        </button>
      </div>
    </Tooltip>
  )
}

function SpacebarShortcutIcon() {
  return (
    <Space
      aria-label={words.spacebar}
      className="shortcut-spacebar-icon"
      size={18}
      strokeWidth={1.75}
    />
  )
}

function CardControls({
  id,
  groupMenuOpen,
  onToggleGroupMenu,
  onCloseGroupMenu,
}: {
  id: string
  groupMenuOpen: boolean
  onToggleGroupMenu: () => void
  onCloseGroupMenu: () => void
}) {
  const card = useCard(id)
  const groups = useGraph(useShallow((s) => s.graph().cardsByKind('group')))
  const hasConnections = useGraph((s) => s.graph().connectionsForCard(id).length > 0)
  const currentIdeaId = useGraph((s) => s.currentIdeaId)
  const deleteCard = useGraph((s) => s.deleteCard)
  const duplicateCard = useGraph((s) => s.duplicateCard)
  const bringCardsToFront = useGraph((s) => s.bringCardsToFront)
  const sendCardsToBack = useGraph((s) => s.sendCardsToBack)
  const setCardFontSize = useGraph((s) => s.setCardFontSize)
  const addCardToGroup = useGraph((s) => s.addCardToGroup)
  const removeCardFromGroup = useGraph((s) => s.removeCardFromGroup)
  const dialogs = useDialogs()
  const { getViewport } = useReactFlow()
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timeout = window.setTimeout(() => setCopied(false), 1200)
    return () => window.clearTimeout(timeout)
  }, [copied])

  if (!card) return null
  const currentGroup = groups.find((group) => group.id === card.groupId)
  const canAssignGroup = card.kind !== 'group' && card.kind !== 'title' && groups.length > 0

  const onDelete = async () => {
    const targetId = id
    if (card.kind === 'group') {
      const confirmed = await dialogs.confirm({
        title: words.deleteGroup,
        message: words.deleteGroupConfirm,
        confirmLabel: words.deleteGroup,
        tone: 'danger',
      })
      if (!confirmed) return
    }
    deleteCard(targetId)
  }

  const copyCardLink = async () => {
    if (!currentIdeaId) return
    const href = formatCardDeepLink(window.location.href, {
      ideaId: currentIdeaId,
      cardId: id,
      viewport: getViewport(),
    })
    if (await writeTextToClipboard(href)) {
      setCopied(true)

    }
  }

  return (
    <div className="card-context-tools">
      <ToolButton icon={Link2} label={copied ? words.cardLinkCopied : words.copyCardLink} onClick={copyCardLink} disabled={!currentIdeaId} />
      <ToolButton icon={Copy} label={words.duplicateCard} onClick={() => duplicateCard(id)} />
      {hasConnections && (
        <ToolButton
          icon={GitBranch}
          label={words.duplicateWithConnections}
          onClick={() => duplicateCard(id, { cloneConnections: true })}
        />
      )}
      <ToolButton icon={BringToFront} label={words.bringForward} onClick={() => bringCardsToFront([id])} />
      <ToolButton icon={SendToBack} label={words.sendBackward} onClick={() => sendCardsToBack([id])} />
      {card.kind === 'note' && !unreadableCard(card) && (
        <NoteSizeStepper
          step={noteFontSizeOf(card)}
          onStep={(step) => setCardFontSize(id, step)}
        />
      )}
      {canAssignGroup && (
        <div className={`dock-popover-wrap ${groupMenuOpen ? 'open' : ''}`}>
          <ToolButton
            icon={FolderInput}
            label={currentGroup ? `${words.groupMode}: ${cardLabel(currentGroup)}` : words.notInGroup}
            active={groupMenuOpen}
            hasPopup
            expanded={groupMenuOpen}
            onClick={onToggleGroupMenu}
          />
          {groupMenuOpen && (
            <div className="dock-popover dock-menu" role="menu" aria-label={words.groupMode}>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={!card.groupId}
                className={!card.groupId ? 'active' : ''}
                onClick={() => {
                  removeCardFromGroup(id)
                  onCloseGroupMenu()
                }}
              >
                <span>{words.notInGroup}</span>
                <span className="dock-check-slot">
                  {!card.groupId && <Check size={14} strokeWidth={2} aria-hidden="true" />}
                </span>
              </button>
              {groups.map((group) => (
                <button
                  key={group.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={card.groupId === group.id}
                  className={card.groupId === group.id ? 'active' : ''}
                  onClick={() => {
                    addCardToGroup(id, group.id)
                    onCloseGroupMenu()
                  }}
                >
                  <span>{cardLabel(group)}</span>
                  <span className="dock-check-slot">
                    {card.groupId === group.id && <Check size={14} strokeWidth={2} aria-hidden="true" />}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <ToolButton
        icon={Trash2}
        label={card.kind === 'group' ? words.deleteGroup : words.deleteCard}
        danger
        onClick={() => void onDelete()}
      />
    </div>
  )
}
