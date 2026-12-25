import { useReactFlow, type NodeProps } from '@xyflow/react'
import { Eye, Plus, SlidersHorizontal } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState, type MouseEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useGraph } from '../../graph/store'
import { commitV2Mod } from '../../mods/commit'
import { ModContextPopover, ModIdentityWell, modIdentityStyle } from '../../mods/chrome'
import { canGrowMod, growMod, modGrowthCount } from '../../mods/growth'
import { modFaceDefinitionFor } from '../../mods/faces/registry'
import { mountModFaceHost } from '../../mods/faces/host'
import {
  SHEET_CLOSED,
  sheetIsLive,
  sheetTransition,
  type SheetEvent,
  type SheetState,
} from '../../mods/faces/modSettingsSheetMachine'
import { clearStopNameMemory } from '../../mods/faces/settings'
import {
  discardModSettings,
  flushModSettings,
  historyDirection,
  isEditableTarget,
  notifySettingsChange,
  runBoardHistory,
  sessionFor,
} from '../../mods/faces/settingsHistory'
import type { ModFaceDefinition, MountedModFaceHost } from '../../mods/faces/types'
import type { Mod, ModKind } from '../../mods/model'
import { cloneDetached } from '../../mods/snapshot'
import { modChromeWords, modGrowWords } from '../../shared/words'
import { cameraDuration } from '../../ui/motion'
import { isModalOverlayActive } from '../../ui/overlays'
import { IconButton, Popover } from '../../ui/primitives'
import { computeSideSheetReframe } from '../../ui/primitives/floating'
import {
  canEditSelectedCard,
  dragBlockingClass,
  modFaceGestureReporterFromNodeData,
  useWheelGate,
} from '../cardInteraction'
import { CardShell, type CardColourMode } from './CardShell'

type ActiveModPanel =
  | null
  | { kind: 'context'; side: 'top' | 'bottom'; room: number }
  | { kind: 'settings' }

const DOCK_CLEARANCE = 92
const TOPBAR_CLEARANCE = 56
const MIN_ROOM_BELOW = 440
const POPOVER_EDGE = 8 + 2
const DOCK_GAP = 8
const MIN_POPOVER_ROOM = 160

function preferredPopoverSide(trigger: HTMLElement | null): 'top' | 'bottom' {
  if (!trigger) return 'bottom'
  const rect = trigger.getBoundingClientRect()
  const below = window.innerHeight - rect.bottom - DOCK_CLEARANCE
  const above = rect.top - TOPBAR_CLEARANCE
  return below < MIN_ROOM_BELOW && above > below ? 'top' : 'bottom'
}

function popoverRoom(trigger: HTMLElement | null, side: 'top' | 'bottom'): number {
  if (!trigger) return Math.max(MIN_POPOVER_ROOM, window.innerHeight - DOCK_CLEARANCE - TOPBAR_CLEARANCE)
  const rect = trigger.getBoundingClientRect()
  const room = side === 'top'
    ? rect.top - TOPBAR_CLEARANCE
    : window.innerHeight - rect.bottom - DOCK_CLEARANCE - DOCK_GAP
  return Math.max(MIN_POPOVER_ROOM, Math.floor(room - POPOVER_EDGE))
}

function placementFor(trigger: HTMLElement | null) {
  const side = preferredPopoverSide(trigger)
  return { side, room: popoverRoom(trigger, side) }
}

const SETTINGS_WIDTH = 344
const SETTINGS_MIN_WIDTH = 256
const SETTINGS_GAP = 8
const SETTINGS_PADDING = 12
const SETTINGS_REFRAME_MS = 180
const MIN_SETTINGS_REFRAME_ZOOM = 0.2
const REFRAME_SETTLED_PX = 0.5
const REFRAME_SETTLED_ZOOM = 0.0005

function topbarHeight(): number {
  const token = Number.parseFloat(
    window.getComputedStyle(document.documentElement).getPropertyValue('--e-topbar-height'),
  )
  return token > 0 ? token : TOPBAR_CLEARANCE - SETTINGS_PADDING
}

function modScrollItemCount(mod: Mod): number {
  if (mod.kind === 'matrix') return mod.state.rows.length
  return modGrowthCount(mod) ?? 0
}

export function ModCard({ id, selected, data }: NodeProps) {
  const card = useGraph(useShallow((state) => {
    const found = state.graph().cardById(id)
    return {
      exists: Boolean(found),
      modV2: found?.modV2,
      headerColor: found?.headerColor,
      headerFill: found?.headerFill,
    }
  }))
  const activeTool = useGraph((state) => state.activeTool)
  const mod = card?.modV2
  const definition = mod
    ? modFaceDefinitionFor(mod.kind) as ModFaceDefinition<ModKind> | undefined
    : undefined
  const canEdit = canEditSelectedCard({ activeTool, data, selected: !!selected })
  const dragBlock = dragBlockingClass(!!selected)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const faceRootRef = useRef<HTMLDivElement | null>(null)
  const faceWheelGate = useWheelGate(!!selected, faceRootRef)
  const hostRef = useRef<MountedModFaceHost<ModKind> | null>(null)
  const gestureReporterRef = useRef(modFaceGestureReporterFromNodeData(data))
  const cancelTitleEditRef = useRef(false)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState(mod?.title ?? '')
  const [activePanel, setActivePanel] = useState<ActiveModPanel>(null)
  const activePanelRef = useRef<ActiveModPanel>(null)
  activePanelRef.current = activePanel
  const contextTriggerRef = useRef<HTMLButtonElement | null>(null)
  const settingsTriggerRef = useRef<HTMLButtonElement | null>(null)
  const settingsRootRef = useRef<HTMLDivElement | null>(null)
  const mountedSettingsRef = useRef<Readonly<{ dispose: () => void }> | null>(null)
  const [sheet, dispatchSheet] = useReducer(sheetTransition, SHEET_CLOSED)
  const sheetRef = useRef<SheetState>(SHEET_CLOSED)
  const sendSheet = useCallback((event: SheetEvent) => {
    const next = sheetTransition(sheetRef.current, event)
    if (next === sheetRef.current) return
    sheetRef.current = next
    dispatchSheet(event)
  }, [])
  const pendingScrollToBottomRef = useRef(false)
  const latestEditRef = useRef({ selected: !!selected, canEdit })
  latestEditRef.current = { selected: !!selected, canEdit }
  const { getViewport, setViewport } = useReactFlow()

  gestureReporterRef.current = modFaceGestureReporterFromNodeData(data)

  useEffect(() => () => {
    if (!useGraph.getState().graph().cardById(id)) clearStopNameMemory(id)
  }, [id])

  const commitMod = useCallback(
    (nextMod: Mod, label: string) => {
      const current = useGraph.getState().graph().cardById(id)?.modV2
      const grew = Boolean(
        current && current.kind === nextMod.kind && modScrollItemCount(nextMod) > modScrollItemCount(current),
      )
      const accepted = commitV2Mod(useGraph.getState(), id, nextMod, label)
      if (accepted && grew) pendingScrollToBottomRef.current = true
      return accepted
    },
    [id],
  )
  const setCardHeaderColor = useGraph((state) => state.setCardHeaderColor)

  useEffect(() => {
    if (!editingTitle && mod) setTitleDraft(mod.title)
  }, [editingTitle, mod])

  useLayoutEffect(() => {
    const root = faceRootRef.current
    if (!root || !definition || !mod) return
    const host: MountedModFaceHost<ModKind> = mountModFaceHost<ModKind>({
      root,
      definition,
      cardId: id,
      mod,
      selected: !!selected,
      canEdit,
      commit: commitMod,
      onGestureChange: (active) => gestureReporterRef.current?.(id, active),
      onSettingsResync: () => {
        if (hostRef.current !== host) return
        const latest = useGraph.getState().graph().cardById(id)?.modV2
        if (!latest || latest.kind !== definition.kind) return
        host.update({ mod: latest, ...latestEditRef.current })
      },
    })
    hostRef.current = host
    return () => {
      host.dispose()
      if (hostRef.current === host) hostRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commitMod, definition, id])

  useLayoutEffect(() => {
    if (!mod) return
    hostRef.current?.update({ mod, selected: !!selected, canEdit })
    if (!pendingScrollToBottomRef.current) return
    pendingScrollToBottomRef.current = false
    const root = faceRootRef.current
    if (!root || root.scrollHeight <= root.clientHeight) return
    const reducedMotion = document.documentElement.dataset.reducedMotion === 'true'
    if (typeof root.scrollTo === 'function') {
      root.scrollTo({ top: root.scrollHeight, behavior: reducedMotion ? 'auto' : 'smooth' })
    } else {
      root.scrollTop = root.scrollHeight
    }
  }, [canEdit, mod, selected])

  const mountSettingsBody = useCallback((root: HTMLDivElement) => {
    const mounted = hostRef.current?.mountSettings(root) ?? null
    const unfollow = sessionFor(root)?.onStatus((status) => {
      if (status === 'refused') sendSheet({ type: 'refused' })
      else if (sheetRef.current.kind === 'refused') sendSheet({ type: 'resolved' })
      else sendSheet({ type: status === 'dirty' ? 'edited' : 'saved' })
    })
    return mounted
      ? {
        dispose: () => {
          unfollow?.()
          mounted.dispose()
        },
      }
      : null
  }, [sendSheet])

  const bindSettingsRoot = useCallback((root: HTMLDivElement | null) => {
    if (root === settingsRootRef.current) return
    mountedSettingsRef.current?.dispose()
    mountedSettingsRef.current = null
    settingsRootRef.current = root
    if (root) {
      mountedSettingsRef.current = mountSettingsBody(root)
      sendSheet({ type: 'mounted' })
    } else {
      sendSheet({ type: 'exited' })
    }
  }, [mountSettingsBody, sendSheet])

  useLayoutEffect(() => {
    if (sheet.kind !== 'open' || !sheet.remount) return
    sendSheet({ type: 'mounted' })
    const root = settingsRootRef.current
    if (!root) return
    mountedSettingsRef.current?.dispose()
    mountedSettingsRef.current = mountSettingsBody(root)
    notifySettingsChange()
  }, [mountSettingsBody, sendSheet, sheet])

  const settingsOpen = activePanel?.kind === 'settings'
  useEffect(() => {
    if (!settingsOpen) return
    const shell = cardRef.current
    if (!shell) return
    const onKeyDown = (event: KeyboardEvent) => {
      const direction = historyDirection(event)
      if (!direction || event.defaultPrevented) return
      if (isEditableTarget(event.target)) return
      const root = settingsRootRef.current
      const session = root ? sessionFor(root) : undefined
      if (!root || !session || !session.interactive() || session.composing()) return
      if (!root.hasAttribute('data-mod-settings-open') || isModalOverlayActive(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      runBoardHistory(direction, useGraph.getState())
    }
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
      const root = settingsRootRef.current
      const active = document.activeElement
      if (!root || !active || !root.contains(active) || !isEditableTarget(active)) return
      const target = event.target instanceof Element ? event.target : null
      if (!target || isEditableTarget(target)) return
      const button = target.closest('button')
      if (!button || !faceRootRef.current?.contains(button)) return
      event.preventDefault()
    }
    shell.addEventListener('keydown', onKeyDown, true)
    shell.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      shell.removeEventListener('keydown', onKeyDown, true)
      shell.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [settingsOpen])

  const commitTitle = () => {
    setEditingTitle(false)
    if (cancelTitleEditRef.current) {
      cancelTitleEditRef.current = false
      setTitleDraft(mod?.title ?? '')
      return
    }
    if (!mod || titleDraft === mod.title) return
    const next = cloneDetached(mod)
    next.title = titleDraft.trim() || mod.title
    setTitleDraft(next.title)
    commitMod(next, 'Rename Mod')
  }

  const retireSettings = (event: Extract<SheetEvent, { type: 'escape' | 'closeRequested' }>) => {
    sendSheet(event)
    settingsRootRef.current?.removeAttribute('data-mod-settings-open')
    notifySettingsChange()
  }

  const settleSettingsForClose = (): boolean => {
    const state = sheetRef.current
    if (state.kind === 'closing' || state.kind === 'closed') return true
    if (state.kind === 'refused') return false
    if (!flushModSettings(settingsRootRef.current) || sheetRef.current.kind === 'refused') return false
    retireSettings({ type: 'closeRequested' })
    return true
  }

  const onContextOpenChange = (open: boolean) => {
    if (open) {
      if (activePanelRef.current?.kind === 'settings' && !settleSettingsForClose()) return
      setActivePanel({ kind: 'context', ...placementFor(contextTriggerRef.current) })
      return
    }
    setActivePanel((current) => (current?.kind === 'context' ? null : current))
  }

  const reframeForSettings = (immediate = false) => {
    const shell = cardRef.current
    if (!shell) return
    const anchor = shell.getBoundingClientRect()
    const target = computeSideSheetReframe({
      anchor,
      viewportWidth: document.documentElement.clientWidth || window.innerWidth,
      viewportHeight: document.documentElement.clientHeight || window.innerHeight,
      topbarHeight: topbarHeight(),
      gap: SETTINGS_GAP,
      padding: SETTINGS_PADDING,
      bottomClearance: DOCK_CLEARANCE + DOCK_GAP,
      preferredWidth: SETTINGS_WIDTH,
      minPreferredWidth: SETTINGS_MIN_WIDTH,
      preferredSide: 'right',
    })
    if (!target) return
    const { x, y, zoom } = getViewport()
    if (!(zoom > 0)) return
    const origin = shell.closest('.react-flow')?.getBoundingClientRect()
    const originLeft = origin?.left ?? 0
    const originTop = origin?.top ?? 0
    const nextZoom = Math.max(MIN_SETTINGS_REFRAME_ZOOM, zoom * target.scale)
    const ratio = nextZoom / zoom
    const next = {
      x: target.left - originLeft - (anchor.left - originLeft - x) * ratio,
      y: target.top - originTop - (anchor.top - originTop - y) * ratio,
      zoom: nextZoom,
    }
    if (![next.x, next.y, next.zoom].every(Number.isFinite)) return
    if (
      Math.abs(next.x - x) < REFRAME_SETTLED_PX
      && Math.abs(next.y - y) < REFRAME_SETTLED_PX
      && Math.abs(next.zoom - zoom) < REFRAME_SETTLED_ZOOM
    ) return
    const reducedMotion = document.documentElement.dataset.reducedMotion === 'true'
    const duration = immediate ? 0 : cameraDuration(SETTINGS_REFRAME_MS, reducedMotion)
    void setViewport(next, { duration })
  }
  const reframeForSettingsRef = useRef(reframeForSettings)
  reframeForSettingsRef.current = reframeForSettings

  useEffect(() => {
    if (!settingsOpen) return
    const onResize = () => {
      if (activePanelRef.current?.kind === 'settings') reframeForSettingsRef.current(true)
    }
    window.addEventListener('resize', onResize, true)
    return () => {
      window.removeEventListener('resize', onResize, true)
    }
  }, [settingsOpen])

  const openSettings = (focusTreatment: boolean) => {
    if (!canEdit) return
    if (activePanelRef.current?.kind !== 'settings') reframeForSettings()
    sendSheet({ type: 'open', focusTreatment })
    setActivePanel({ kind: 'settings' })
  }

  const onSettingsOutsidePress = (event: PointerEvent) => {
    if (activePanelRef.current?.kind !== 'settings') return
    const root = settingsRootRef.current
    if (!root) return
    let refused = sheetRef.current.kind === 'refused'
    if (!refused && sessionFor(root)?.dirty()) {
      refused = !flushModSettings(root) || sheetRef.current.kind === 'refused'
    }
    if (!refused) return
    event.preventDefault()
    event.stopPropagation()
  }

  const onSettingsOpenChange = (open: boolean) => {
    if (open) {
      openSettings(false)
      return
    }
    if (activePanelRef.current?.kind !== 'settings') return
    if (!settleSettingsForClose()) return
    setActivePanel((current) => (current?.kind === 'settings' ? null : current))
  }

  const openSettingsFromContext = (focusTreatment: boolean) => openSettings(focusTreatment)

  const onSettingsEscape = (event: KeyboardEvent) => {
    if (activePanelRef.current?.kind !== 'settings') return
    const root = settingsRootRef.current
    const session = root ? sessionFor(root) : undefined
    if (session?.composing()) {
      event.preventDefault()
      return
    }
    if (session?.cancelDrag()) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    const target = event.target
    if (target instanceof Element && cardRef.current?.contains(target) && isEditableTarget(target)) {
      event.preventDefault()
      return
    }
    if (sheetRef.current.kind === 'refused') {
      event.preventDefault()
      event.stopPropagation()
      if (session) session.focusRefusal()
      else root?.closest<HTMLElement>('.mod-settings-popover')?.focus({ preventScroll: true })
      return
    }
    if (event.defaultPrevented) return
    discardModSettings(root)
    retireSettings({ type: 'escape' })
  }

  const gateChromeClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (canEdit) {
      event.stopPropagation()
      return
    }
    event.preventDefault()
  }

  if (!card.exists || !mod || !definition) return null

  const titleControl = editingTitle ? (
    <input
      autoFocus
      className={`mod-card-title-input e-edit nodrag t-title ${dragBlock}`}
      aria-label={modChromeWords.title}
      value={titleDraft}
      onChange={(event) => setTitleDraft(event.currentTarget.value)}
      onBlur={commitTitle}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') {
          cancelTitleEditRef.current = true
          setTitleDraft(mod.title)
          event.currentTarget.blur()
        }
      }}
    />
  ) : (
    <button
      className={`card-title-display mod-card-title t-title ${dragBlock}`}
      type="button"
      aria-label={modChromeWords.title}
      onClick={(event) => {
        if (!canEdit) return
        event.stopPropagation()
        cancelTitleEditRef.current = false
        setTitleDraft(mod.title)
        setEditingTitle(true)
      }}
    >
      <span>{mod.title}</span>
    </button>
  )

  const setAccent = (accent: string) => {
    if (!canEdit) return
    const next = cloneDetached(mod)
    next.accent = accent
    commitMod(next, 'Set Mod colour')
    if (card.headerColor) setCardHeaderColor(id, accent, card.headerFill ?? 'half')
  }

  const setFill = (mode: CardColourMode) => {
    if (!canEdit) return
    if (mode === 'none') setCardHeaderColor(id, undefined)
    else setCardHeaderColor(id, mod.accent, mode)
  }

  const growWord = modGrowWords[mod.kind]
  const growable = Boolean(growWord) && canGrowMod(mod)
  const grow = (event: MouseEvent<HTMLButtonElement>) => {
    gateChromeClick(event)
    if (!canEdit) return
    const next = cloneDetached(mod)
    if (growMod(next)) commitMod(next, growWord ?? 'Grow Mod')
  }

  return (
    <CardShell
      id={id}
      kind="mod"
      selected={!!selected}
      data={data}
      shellRef={cardRef}
      titleControl={titleControl}
      identity={{
        color: mod.accent,
        label: modChromeWords.colour,
        picker: (
          <ModIdentityWell
            mod={mod}
            onAccentChange={setAccent}
            fill={card.headerColor ? card.headerFill ?? 'half' : undefined}
            onFillChange={setFill}
          />
        ),
        interactive: canEdit,
      }}
      headActions={
        <>
          <ModContextPopover
            mod={mod}
            open={activePanel?.kind === 'context'}
            onOpenChange={onContextOpenChange}
            onEditPrompts={canEdit ? () => openSettingsFromContext(false) : undefined}
            onEditTreatment={canEdit ? () => openSettingsFromContext(true) : undefined}
            side={activePanel?.kind === 'context' ? activePanel.side : 'bottom'}
            maxHeight={activePanel?.kind === 'context' ? activePanel.room : undefined}
            sideOffset={8}
            collisionPadding={12}
            trigger={
              <IconButton
                ref={contextTriggerRef}
                label={modChromeWords.context}
                icon={<Eye aria-hidden="true" />}
                variant="ghost"
                size="inline"
                className={dragBlock}
                onClick={gateChromeClick}
              />
            }
          />
          {growable && (
            <IconButton
              className={dragBlock}
              label={growWord!}
              icon={<Plus aria-hidden="true" />}
              variant="ghost"
              size="inline"
              onClick={grow}
            />
          )}
          <Popover
            open={activePanel?.kind === 'settings'}
            onOpenChange={onSettingsOpenChange}
            side="right"
            align="start"
            anchorRef={cardRef}
            preserveWithinRef={cardRef}
            preserveOnHistoryControls
            preferredWidth={SETTINGS_WIDTH}
            minPreferredWidth={SETTINGS_MIN_WIDTH}
            sideOffset={SETTINGS_GAP}
            collisionPadding={SETTINGS_PADDING}
            bottomClearance={DOCK_CLEARANCE + DOCK_GAP}
            dismissOnTab={false}
            ariaHasPopup="dialog"
            onEscapeKeyDown={onSettingsEscape}
            onOutsidePointerDown={onSettingsOutsidePress}
            trigger={
              <IconButton
                ref={settingsTriggerRef}
                className={dragBlock}
                label={modChromeWords.settings}
                icon={<SlidersHorizontal aria-hidden="true" />}
                variant="ghost"
                size="inline"
                onClick={gateChromeClick}
              />
            }
          >
            <div
              className="mod-settings-popover"
              role="dialog"
              aria-label={modChromeWords.settings}
              tabIndex={0}
              style={modIdentityStyle(mod.accent).style}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              onKeyDownCapture={(event) => {
                const native = event.nativeEvent
                const direction = historyDirection(native)
                if (!direction || event.defaultPrevented || native.defaultPrevented) return
                const root = settingsRootRef.current
                const session = root ? sessionFor(root) : undefined
                if (!root || !session || !session.interactive() || session.composing()) return
                if (!root.hasAttribute('data-mod-settings-open') || isModalOverlayActive(event.target)) return
                if (isEditableTarget(event.target) && session.dirty()) return
                event.preventDefault()
                event.stopPropagation()
                runBoardHistory(direction, useGraph.getState())
              }}
              onKeyDown={(event) => {
                if (!historyDirection(event.nativeEvent)) event.stopPropagation()
              }}
            >
              <div
                ref={bindSettingsRoot}
                className="mod-settings-body"
                data-mod-settings-open={activePanel?.kind === 'settings' && sheetIsLive(sheet) ? 'true' : undefined}
                data-focus-treatment={
                  activePanel?.kind === 'settings' && sheetIsLive(sheet) && sheet.focusTreatment
                    ? 'true'
                    : undefined
                }
              />
            </div>
          </Popover>
        </>
      }
    >
      <div ref={faceWheelGate} />
    </CardShell>
  )
}
