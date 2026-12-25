import {
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, CornerDownRight, Crosshair, GripVertical, History, Trash2 } from 'lucide-react'
import type { ContextPreviewBudgetStatus } from '../brain/compiler'
import { useGraph } from '../graph/store'
import type { ConnectionGroupMode, ConnectionStrength } from '../graph/types'
import {
  contextGoToCardLabel,
  contextGroupModeLabel,
  contextGroupModeTooltip,
  contextMovedAnnouncement,
  contextRemoveConnectionLabel,
  contextStrengthLabel,
  contextStrengthTooltip,
  words,
} from '../shared/words'
import { getReducedMotionSnapshot } from '../ui/motion'
import {
  DRAG_IDLE,
  NO_FOCUS_INTENT,
  dragDisplayOrder,
  dragOrigin,
  dragTransition,
  placeId,
  sameIdOrder,
  type ContextDragBand,
  type FocusIntent,
} from './contextListMachine'
import { Badge, Chip, IconButton, Tooltip, useFloatingPortalDestination } from '../ui/primitives'

export type ContextRowKey = string

export type ContextReorderBand = ContextDragBand

export const MAX_CONTEXT_VISUAL_DEPTH = 5

type ContextRowBase = Readonly<{
  key: ContextRowKey
  title: string
  countBadge?: number
  secondary?: ReactNode
  chips?: ReactNode
  budgetStatus?: ContextPreviewBudgetStatus
  groupMode?: ConnectionGroupMode
  groupModeEditable?: boolean
  renderBody: () => ReactNode
}>

export type ContextChildItem = ContextRowBase & Readonly<{
  kind: 'indirect' | 'private-note' | 'unread'
  cardId?: string
  connectionId?: string
  children?: readonly ContextChildItem[]
}>

export type ContextPositiveItem = ContextRowBase & Readonly<{
  kind: 'positive'
  cardId: string
  connectionId: string
  strength: ConnectionStrength
  editable: boolean
  children?: readonly ContextChildItem[]
}>

export type ContextMemberItem = ContextRowBase & Readonly<{
  kind: 'member'
  cardId: string
}>

export type ContextAvoidItem = ContextRowBase & Readonly<{
  kind: 'avoid'
  cardId: string
  connectionId: string
  strength?: ConnectionStrength
  editable?: boolean
}>

export type ContextModItem = ContextRowBase & Readonly<{
  kind: 'mod'
  cardId: string
  connectionId: string
  kindIcon?: ReactNode
}>

export type ContextSpeakerItem = ContextRowBase & Readonly<{
  kind: 'speaker'
  participantId: string
  cardId?: string
  connectionId?: string
  seatColor: string
  modelName: string
  children?: readonly ContextChildItem[]
}>

export type ContextSyntheticItem = ContextRowBase & Readonly<{
  kind: 'history' | 'guidance'
  cardId?: never
}>

export type ContextItem =
  | ContextPositiveItem
  | ContextMemberItem
  | ContextAvoidItem
  | ContextModItem
  | ContextSpeakerItem
  | ContextSyntheticItem
  | ContextChildItem

export type ContextListProps = Readonly<{
  items: readonly ContextItem[]
  ariaLabel: string
  expandedKeys: ReadonlySet<ContextRowKey>
  onToggleExpanded: (key: ContextRowKey) => void
  onGoToCard: (cardId: string) => void
  onToggleStrength?: (connectionId: string, nextStrength: ConnectionStrength) => void
  onToggleGroupMode?: (connectionId: string, nextMode: ConnectionGroupMode) => void
  onDeleteConnection?: (connectionId: string) => void
  onReorder?: (band: ContextReorderBand, orderedIds: string[]) => void
}>

export function goToContextCard(cardId: string, closeModal: () => void): void {
  const state = useGraph.getState()
  if (!state.graph().cardById(cardId)) return
  state.setActiveTool('select')
  state.requestCardFocus(cardId)
  closeModal()
}

export function countContextItems(items: readonly ContextItem[]): number {
  let total = 0
  const stack: ContextItem[] = [...items]
  while (stack.length > 0) {
    const item = stack.pop()!
    total += 1
    const children = itemChildren(item)
    for (let index = 0; index < children.length; index += 1) {
      stack.push(children[index]!)
    }
  }
  return total
}

function collectStructureKey(items: readonly ContextItem[]): string {
  const keys: string[] = []
  const stack: Array<{ list: readonly ContextItem[]; index: number }> = [{ list: items, index: 0 }]
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!
    if (frame.index >= frame.list.length) {
      stack.pop()
      continue
    }
    const item = frame.list[frame.index++]!
    keys.push(item.key)
    const children = itemChildren(item)
    if (children.length) stack.push({ list: children, index: 0 })
  }
  return keys.join('\u0000')
}

function flattenAtMaxDepth(children: readonly ContextChildItem[]): ContextChildItem[] {
  const flat: ContextChildItem[] = []
  const stack: Array<{ list: readonly ContextChildItem[]; index: number }> = [{ list: children, index: 0 }]
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!
    if (frame.index >= frame.list.length) {
      stack.pop()
      continue
    }
    const child = frame.list[frame.index++]!
    flat.push(child)
    const grandChildren = itemChildren(child)
    if (grandChildren.length) stack.push({ list: grandChildren, index: 0 })
  }
  return flat
}

function reorderBand(item: ContextItem): ContextReorderBand | undefined {
  if (item.kind === 'member') return 'members'
  if (item.kind === 'positive' && item.editable) return item.strength
  return undefined
}

function reorderId(item: ContextItem): string | undefined {
  if (item.kind === 'member') return item.cardId
  if (item.kind === 'positive' && item.editable) return item.connectionId
  return undefined
}

function itemChildren(item: ContextItem): readonly ContextChildItem[] {
  if (item.kind === 'positive' || item.kind === 'speaker' || item.kind === 'indirect' || item.kind === 'private-note' || item.kind === 'unread') {
    return item.children ?? []
  }
  return []
}

function itemConnectionId(item: ContextItem): string | undefined {
  return 'connectionId' in item ? item.connectionId || undefined : undefined
}

function itemCardId(item: ContextItem): string | undefined {
  return 'cardId' in item && typeof item.cardId === 'string' ? item.cardId : undefined
}

function cssTimeMilliseconds(value: string): number {
  const time = value.trim()
  const scalar = Number.parseFloat(time)
  if (!Number.isFinite(scalar)) return 0
  return time.endsWith('ms') ? scalar : time.endsWith('s') ? scalar * 1000 : 0
}

function reducedMotionActive(): boolean {
  if (typeof document !== 'undefined' && document.documentElement.dataset.reducedMotion === 'true') return true
  try {
    return getReducedMotionSnapshot()
  } catch {
    return false
  }
}

export function ContextList({
  items,
  ariaLabel,
  expandedKeys,
  onToggleExpanded,
  onGoToCard,
  onToggleStrength,
  onToggleGroupMode,
  onDeleteConnection,
  onReorder,
}: ContextListProps) {
  const floatingPortalDestination = useFloatingPortalDestination()
  const listRef = useRef<HTMLUListElement | null>(null)
  const [drag, dispatchDrag] = useReducer(dragTransition, DRAG_IDLE)
  const [announcement, setAnnouncement] = useState('')
  const [focusIntent, setFocusIntent] = useState<FocusIntent>(NO_FOCUS_INTENT)
  const lastFocusRef = useRef<{ element: HTMLElement; flatIndex: number } | null>(null)
  const previousSlotTopsRef = useRef(new Map<string, number>())
  const previousDragKeyRef = useRef<string | null>(null)
  const slotAnimationsRef = useRef(new Map<string, Animation>())

  const bandIds = new Map<ContextReorderBand, string[]>()
  const bandItems = new Map<string, ContextItem>()
  for (const item of items) {
    const band = reorderBand(item)
    const id = reorderId(item)
    if (!band || !id) continue
    bandIds.set(band, [...(bandIds.get(band) ?? []), id])
    bandItems.set(`${band}\u0000${id}`, item)
  }
  const idsFor = (band: ContextReorderBand) => bandIds.get(band) ?? []
  const canReorder = (item: ContextItem) => {
    const band = reorderBand(item)
    const id = reorderId(item)
    return Boolean(band && id && onReorder && idsFor(band).length >= 2)
  }

  const origin = dragOrigin(drag)
  const dragValid = Boolean(
    origin
    && bandItems.has(`${origin.band}\u0000${origin.id}`)
    && (drag.kind === 'committing' || sameIdOrder(idsFor(origin.band), origin.ids)),
  )
  const activeOrigin = dragValid ? origin : null
  const activePreview = dragValid ? dragDisplayOrder(drag) : null
  const draggedItem = activeOrigin ? bandItems.get(`${activeOrigin.band}\u0000${activeOrigin.id}`) : undefined
  const overlay = dragValid && (drag.kind === 'pressed' || drag.kind === 'dragging') ? drag.overlay : null

  let position = 0
  const displayed = items.map((item) => {
    if (!activeOrigin || !activePreview) return item
    const band = reorderBand(item)
    if (band !== activeOrigin.band || !reorderId(item)) return item
    const nextId = activePreview[position++]
    return (nextId && bandItems.get(`${band}\u0000${nextId}`)) || item
  })
  const displayedOrderKey = displayed.map((item) => item.key).join('\u0000')
  const displayedStructureKey = collectStructureKey(displayed)

  const endDragging = () => dispatchDrag({ type: 'cancel' })

  useEffect(() => {
    if (origin && !dragValid) endDragging()
  }, [origin, dragValid])

  useLayoutEffect(() => {
    if (drag.kind === 'committing') dispatchDrag({ type: 'committed' })
  }, [drag])

  const dragActive = drag.kind === 'pressed' || drag.kind === 'dragging'
  useEffect(() => {
    if (!dragActive) return
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') endDragging()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [dragActive])

  const slots = () => Array.from(
    listRef.current?.querySelectorAll<HTMLElement>(':scope > .context-surface__row-slot') ?? [],
  )

  const captureSlotTops = () => {
    previousSlotTopsRef.current = new Map(
      slots().flatMap((slot) => {
        const key = slot.dataset.rowKey
        return key ? [[key, slot.getBoundingClientRect().top] as const] : []
      }),
    )
  }

  useLayoutEffect(() => {
    const rowSlots = slots()
    const nextTops = new Map<string, number>()
    for (const slot of rowSlots) {
      const key = slot.dataset.rowKey
      if (!key) continue
      const transform = getComputedStyle(slot).transform
      const translatedY =
        transform && transform !== 'none' && typeof DOMMatrixReadOnly === 'function'
          ? new DOMMatrixReadOnly(transform).m42
          : 0
      nextTops.set(key, slot.getBoundingClientRect().top - translatedY)
    }
    const dragKey = activeOrigin?.key ?? null
    if (dragKey && previousDragKeyRef.current === dragKey && !reducedMotionActive()) {
      for (const slot of rowSlots) {
        const key = slot.dataset.rowKey
        if (!key) continue
        const previousTop = previousSlotTopsRef.current.get(key)
        const nextTop = nextTops.get(key)
        if (previousTop === undefined || nextTop === undefined) continue
        const delta = previousTop - nextTop
        if (Math.abs(delta) < 0.5) continue
        slotAnimationsRef.current.get(key)?.cancel()
        if (typeof slot.animate !== 'function') continue
        const styles = getComputedStyle(slot)
        const animation = slot.animate(
          [{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }],
          {
            duration: cssTimeMilliseconds(styles.getPropertyValue('--e-t-move')),
            easing: styles.getPropertyValue('--e-ease-settle').trim() || undefined,
          },
        )
        slotAnimationsRef.current.set(key, animation)
        animation.onfinish = () => {
          if (slotAnimationsRef.current.get(key) === animation) slotAnimationsRef.current.delete(key)
        }
      }
    }
    previousSlotTopsRef.current = nextTops
    previousDragKeyRef.current = dragKey
    if (!dragKey) {
      for (const animation of slotAnimationsRef.current.values()) animation.cancel()
      slotAnimationsRef.current.clear()
    }
  }, [activeOrigin?.key, displayedOrderKey])

  useEffect(() => () => {
    for (const animation of slotAnimationsRef.current.values()) animation.cancel()
    slotAnimationsRef.current.clear()
  }, [])

  useLayoutEffect(() => {
    if (focusIntent.kind !== 'row') return
    setFocusIntent(NO_FOCUS_INTENT)
    const slot = slots().find((candidate) => candidate.dataset.rowKey === focusIntent.key)
    const gripButton = slot?.querySelector<HTMLButtonElement>(':scope > .context-item .context-item__grip')
    if (gripButton && document.activeElement !== gripButton) gripButton.focus()
  }, [focusIntent, displayedOrderKey])

  useLayoutEffect(() => {
    const record = lastFocusRef.current
    if (!record || record.element.isConnected) return
    const active = document.activeElement
    if (active && active !== document.body && listRef.current?.ownerDocument.contains(active)) return
    lastFocusRef.current = null
    const allItems = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>('.context-item') ?? [],
    )
    const fallback = allItems[Math.min(record.flatIndex, allItems.length - 1)]
    const target =
      fallback?.querySelector<HTMLElement>(':scope > .context-item__head > .context-item__disclosure')
      ?? listRef.current?.closest<HTMLElement>('[role="dialog"]')
    target?.focus()
  }, [displayedStructureKey])

  useLayoutEffect(() => {
    const list = listRef.current
    return () => {
      if (list && list.contains(document.activeElement)) {
        list.closest<HTMLElement>('[role="dialog"]')?.focus()
      }
    }
  }, [])

  const rememberFocus = (event: FocusEvent<HTMLUListElement>) => {
    const target = event.target as HTMLElement
    const list = listRef.current
    const itemEl = target.closest<HTMLElement>('.context-item')
    const allItems = Array.from(list?.querySelectorAll<HTMLElement>('.context-item') ?? [])
    const flatIndex = itemEl ? allItems.indexOf(itemEl) : -1
    lastFocusRef.current = { element: target, flatIndex: Math.max(flatIndex, 0) }
  }

  const moveWithKeyboard = (item: ContextItem, direction: -1 | 1) => {
    const band = reorderBand(item)
    const id = reorderId(item)
    if (!band || !id || !onReorder) return
    const ids = idsFor(band)
    const index = ids.indexOf(id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= ids.length) return
    const next = [...ids]
    next.splice(index, 1)
    next.splice(target, 0, id)
    setFocusIntent({ kind: 'row', key: item.key })
    setAnnouncement(contextMovedAnnouncement(item.title, target + 1, ids.length))
    onReorder(band, next)
  }

  const startDragging = (item: ContextItem, event: DragEvent<HTMLButtonElement>) => {
    const band = reorderBand(item)
    const id = reorderId(item)
    if (!band || !id) return
    const slot = event.currentTarget.closest<HTMLElement>('.context-surface__row-slot')
    const rowRect = (slot?.querySelector<HTMLElement>(':scope > .context-item') ?? slot)?.getBoundingClientRect()
    const gripRect = event.currentTarget.getBoundingClientRect()
    const pointerX = event.clientX || gripRect.left + gripRect.width / 2
    const pointerY = event.clientY || gripRect.top + gripRect.height / 2
    const offsetX = rowRect ? pointerX - rowRect.left : 0
    const offsetY = rowRect ? pointerY - rowRect.top : 0
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData?.('text/plain', id)
      if (typeof event.dataTransfer.setDragImage === 'function') {
        const transparent = document.createElement('span')
        transparent.className = 'context-drag-image'
        document.body.appendChild(transparent)
        event.dataTransfer.setDragImage(transparent, 0, 0)
        requestAnimationFrame(() => transparent.remove())
      }
    }
    dispatchDrag({
      type: 'press',
      origin: { key: item.key, id, band, ids: idsFor(band) },
      overlay: {
        offsetX,
        offsetY,
        x: pointerX - offsetX,
        y: pointerY - offsetY,
        width: rowRect?.width ?? 0,
      },
    })
  }

  const moveDragging = (event: DragEvent<HTMLButtonElement>) => {
    if (!dragValid || (!event.clientX && !event.clientY)) return
    dispatchDrag({ type: 'move', x: event.clientX, y: event.clientY })
  }

  const previewPlacement = (event: DragEvent<HTMLElement>, target: ContextItem) => {
    if (!activeOrigin || !dragActive) return
    const targetBand = reorderBand(target)
    const targetId = reorderId(target)
    if (targetBand !== activeOrigin.band || !targetId || targetId === activeOrigin.id) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const placement = !event.clientY || event.clientY <= bounds.top + bounds.height / 2 ? 'before' : 'after'
    const current = activePreview ?? activeOrigin.ids
    const next = placeId(current, activeOrigin.id, targetId, placement)
    if (next === current) return
    captureSlotTops()
    dispatchDrag({ type: 'preview', order: next })
  }

  const commitDragging = (target: ContextItem) => {
    if (drag.kind !== 'dragging' || !activeOrigin) {
      endDragging()
      return
    }
    const live = idsFor(activeOrigin.band)
    const order = drag.order
    const valid = reorderBand(target) === activeOrigin.band
      && sameIdOrder(live, activeOrigin.ids)
      && order.length === live.length
      && order.every((id) => live.includes(id))
    if (!valid) {
      endDragging()
      return
    }
    onReorder?.(activeOrigin.band, [...order])
    dispatchDrag({ type: 'drop' })
  }

  const renderRow = (item: ContextItem, depth: number) => {
    const nested = depth > 0
    const visualDepth = Math.min(depth, MAX_CONTEXT_VISUAL_DEPTH)
    const reorderable = !nested && canReorder(item)
    return (
      <ContextItemRow
        item={item}
        expanded={expandedKeys.has(item.key)}
        depth={visualDepth}
        reorderable={reorderable}
        dragging={Boolean(dragActive && activeOrigin && activeOrigin.key === item.key)}
        onExpand={() => onToggleExpanded(item.key)}
        onGoToCard={onGoToCard}
        onToggleStrength={onToggleStrength}
        onToggleGroupMode={onToggleGroupMode}
        onDeleteConnection={onDeleteConnection}
        onMove={reorderable ? (direction) => moveWithKeyboard(item, direction) : undefined}
        dragHandlers={reorderable
          ? {
              onDragStart: (event) => startDragging(item, event),
              onDrag: moveDragging,
              onDragEnd: endDragging,
            }
          : undefined}
      />
    )
  }

  const renderNestedChildren = (children: readonly ContextChildItem[], depth: number): ReactNode => {
    if (!children.length) return null
    if (depth >= MAX_CONTEXT_VISUAL_DEPTH) {
      const flat = flattenAtMaxDepth(children)
      return (
        <ul className="context-list__children">
          {flat.map((child) => (
            <li
              key={child.key}
              className="context-surface__row-slot context-surface__row-slot--nested"
              data-row-key={child.key}
              data-connection-id={child.connectionId || undefined}
              data-depth={MAX_CONTEXT_VISUAL_DEPTH}
            >
              {renderRow(child, MAX_CONTEXT_VISUAL_DEPTH)}
            </li>
          ))}
        </ul>
      )
    }
    return (
      <ul className="context-list__children">
        {children.map((child) => {
          const grandChildren = itemChildren(child)
          return (
            <li
              key={child.key}
              className="context-surface__row-slot context-surface__row-slot--nested"
              data-row-key={child.key}
              data-connection-id={child.connectionId || undefined}
              data-depth={depth}
            >
              {renderRow(child, depth)}
              {renderNestedChildren(grandChildren, depth + 1)}
            </li>
          )
        })}
      </ul>
    )
  }

  return (
    <>
      <ul className="context-list" aria-label={ariaLabel} ref={listRef} onFocus={rememberFocus}>
        {displayed.map((item) => {
          const children = itemChildren(item)
          const band = reorderBand(item)
          const dropTarget = Boolean(activeOrigin && band && reorderId(item))
          return (
            <li
              key={item.key}
              className="context-surface__row-slot"
              data-row-key={item.key}
              data-connection-id={itemConnectionId(item)}
              data-band={band}
              onDragEnter={dropTarget ? (event) => previewPlacement(event, item) : undefined}
              onDragOver={dropTarget
                ? (event) => {
                    event.preventDefault()
                    previewPlacement(event, item)
                  }
                : undefined}
              onDrop={dropTarget
                ? (event) => {
                    event.preventDefault()
                    commitDragging(item)
                  }
                : undefined}
            >
              {renderRow(item, 0)}
              {renderNestedChildren(children, 1)}
            </li>
          )
        })}
      </ul>
      {onReorder && (
        <div className="context-list__announcer" aria-live="polite">
          {announcement}
        </div>
      )}
      {overlay && draggedItem && floatingPortalDestination && createPortal(
        <div
          className="context-drag-overlay"
          aria-hidden="true"
          style={{
            '--e-context-drag-x': `${overlay.x}px`,
            '--e-context-drag-y': `${overlay.y}px`,
            width: overlay.width || undefined,
          } as CSSProperties}
        >
          <div className="context-item" data-kind={draggedItem.kind} data-depth={0}>
            <div className="context-item__head">
              <span className="context-item__grip-slot">
                <GripVertical size={14} aria-hidden="true" />
              </span>
              <span className="context-item__signal">
                <StaticSignal item={draggedItem} />
              </span>
              <span className="context-item__overlay-title">
                <span className="context-item__title">{draggedItem.title}</span>
                {draggedItem.countBadge !== undefined && (
                  <Badge className="context-item__count">{draggedItem.countBadge}</Badge>
                )}
              </span>
            </div>
          </div>
        </div>,
        floatingPortalDestination,
      )}
    </>
  )
}

type ContextItemRowProps = Readonly<{
  item: ContextItem
  expanded: boolean
  depth: number
  reorderable: boolean
  dragging: boolean
  onExpand: () => void
  onGoToCard: (cardId: string) => void
  onToggleStrength?: ContextListProps['onToggleStrength']
  onToggleGroupMode?: ContextListProps['onToggleGroupMode']
  onDeleteConnection?: ContextListProps['onDeleteConnection']
  onMove?: (direction: -1 | 1) => void
  dragHandlers?: Readonly<{
    onDragStart: (event: DragEvent<HTMLButtonElement>) => void
    onDrag: (event: DragEvent<HTMLButtonElement>) => void
    onDragEnd: () => void
  }>
}>

function ContextItemRow({
  item,
  expanded,
  depth,
  reorderable,
  dragging,
  onExpand,
  onGoToCard,
  onToggleStrength,
  onToggleGroupMode,
  onDeleteConnection,
  onMove,
  dragHandlers,
}: ContextItemRowProps) {
  const bodyId = useId()
  const titleId = useId()
  const cardId = itemCardId(item)
  const connectionId = itemConnectionId(item)
  const strength = item.kind === 'positive'
    ? item.strength
    : item.kind === 'avoid'
      ? (item.strength ?? 'strong')
      : undefined
  const nested = depth > 0

  return (
    <div
      className="context-item"
      data-card-id={cardId}
      data-kind={item.kind}
      data-strength={strength}
      data-budget={item.budgetStatus && item.budgetStatus !== 'full' ? item.budgetStatus : undefined}
      data-nested={nested || undefined}
      data-depth={depth}
      data-expanded={expanded || undefined}
      data-dragging={dragging || undefined}
    >
      <div className="context-item__head">
        {!nested && (
          <div className="context-item__grip-slot">
            {reorderable && dragHandlers && (
              <IconButton
                variant="ghost"
                size="compact"
                className="context-item__grip"
                label={words.dragToRearrange}
                aria-describedby={titleId}
                icon={<GripVertical size={14} aria-hidden="true" />}
                draggable
                onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
                  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
                  event.preventDefault()
                  event.stopPropagation()
                  onMove?.(event.key === 'ArrowUp' ? -1 : 1)
                }}
                onClick={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onDragStart={dragHandlers.onDragStart}
                onDrag={dragHandlers.onDrag}
                onDragEnd={dragHandlers.onDragEnd}
              />
            )}
          </div>
        )}
        <div className="context-item__signal">
          {(item.kind === 'positive' || item.kind === 'avoid') && item.editable && onToggleStrength ? (
            <StrengthButton item={item} onToggleStrength={onToggleStrength} />
          ) : (
            <StaticSignal item={item} />
          )}
        </div>
        <button
          type="button"
          className="context-item__disclosure"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={onExpand}
        >
          <span className="context-item__content">
            <span className="context-item__lead">
              <span className="context-item__title" id={titleId}>{item.title}</span>
              {item.countBadge !== undefined && (
                <Badge className="context-item__count">{item.countBadge}</Badge>
              )}
              {item.kind === 'speaker' && item.chips}
            </span>
            {item.secondary ? <span className="context-item__secondary">{item.secondary}</span> : null}
            {item.kind !== 'speaker' && item.chips}
          </span>
        </button>
        <div className="context-item__actions">
          {item.groupMode && (
            item.groupModeEditable && connectionId && onToggleGroupMode ? (
              <GroupModeButton
                title={item.title}
                connectionId={connectionId}
                mode={item.groupMode}
                onToggleGroupMode={onToggleGroupMode}
              />
            ) : (
              <Chip tone="scope" className="context-item__group-mode-static">
                {item.groupMode === 'compress' ? words.peekStatusCompacted : words.groupFull}
              </Chip>
            )
          )}
          {connectionId && onDeleteConnection && (
            <IconButton
              variant="ghost"
              size="compact"
              className="context-item__remove"
              label={contextRemoveConnectionLabel(item.title)}
              tooltip={words.deleteConnection}
              icon={<Trash2 size={14} aria-hidden="true" />}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation()
                onDeleteConnection(connectionId)
              }}
            />
          )}
          {cardId && (
            <IconButton
              variant="ghost"
              size="compact"
              className="context-item__go-to"
              label={contextGoToCardLabel(item.title)}
              tooltip={words.highlightGoToCard}
              icon={<Crosshair size={14} aria-hidden="true" />}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation()
                onGoToCard(cardId)
              }}
            />
          )}
          <button
            type="button"
            className="context-item__chevron-btn"
            tabIndex={-1}
            aria-hidden="true"
            onClick={(event) => {
              event.stopPropagation()
              onExpand()
            }}
          >
            <ChevronDown size={14} className="context-item__chevron" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div id={bodyId} className="context-item__body" hidden={!expanded}>
        {expanded && item.renderBody()}
      </div>
    </div>
  )
}

function GroupModeButton({
  title,
  connectionId,
  mode,
  onToggleGroupMode,
}: {
  title: string
  connectionId: string
  mode: ConnectionGroupMode
  onToggleGroupMode: NonNullable<ContextListProps['onToggleGroupMode']>
}) {
  const isCompacted = mode === 'compress'
  const nextMode: ConnectionGroupMode = isCompacted ? 'full' : 'compress'
  return (
    <Tooltip content={contextGroupModeTooltip(mode)}>
      <button
        type="button"
        className="context-item__group-mode"
        data-group-mode={mode}
        aria-label={contextGroupModeLabel(title)}
        aria-pressed={isCompacted}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          onToggleGroupMode(connectionId, nextMode)
        }}
      >
        {isCompacted ? words.peekStatusCompacted : words.groupFull}
      </button>
    </Tooltip>
  )
}

function StrengthButton({
  item,
  onToggleStrength,
}: {
  item: ContextPositiveItem | ContextAvoidItem
  onToggleStrength: NonNullable<ContextListProps['onToggleStrength']>
}) {
  const strength: ConnectionStrength = item.strength ?? 'strong'
  const isStrong = strength === 'strong'
  const isAvoid = item.kind === 'avoid'
  const nextStrength: ConnectionStrength = isStrong ? 'weak' : 'strong'
  return (
    <Tooltip content={contextStrengthTooltip(strength)}>
      <button
        type="button"
        className={isAvoid ? 'context-item__strength context-item__strength--avoid' : 'context-item__strength'}
        data-strength={strength}
        aria-label={contextStrengthLabel(item.title)}
        aria-pressed={isStrong}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation()
          onToggleStrength(item.connectionId, nextStrength)
        }}
      >
        <span className={isAvoid ? 'context-item__avoid-stem' : 'context-item__stem'} aria-hidden="true" />
      </button>
    </Tooltip>
  )
}

function StaticSignal({ item }: { item: ContextItem }) {
  switch (item.kind) {
    case 'positive':
      return (
        <span className="context-item__static-strength" data-strength={item.strength} aria-hidden="true">
          <span className="context-item__stem" />
        </span>
      )
    case 'indirect':
    case 'private-note':
    case 'unread':
      return <CornerDownRight className="context-item__branch" aria-hidden="true" />
    case 'avoid':
      return (
        <span
          className="context-item__static-strength context-item__static-strength--avoid"
          data-strength={item.strength ?? 'strong'}
          aria-hidden="true"
        >
          <span className="context-item__avoid-stem" />
        </span>
      )
    case 'mod':
      return (
        <span className="context-item__mod-mark" aria-hidden="true">
          <span className="context-item__mod-dot" />
          {item.kindIcon}
        </span>
      )
    case 'speaker':
      return (
        <span
          className="context-item__seat-dot"
          aria-hidden="true"
          style={{ background: item.seatColor }}
        />
      )
    case 'history':
      return <History className="context-item__history-glyph" aria-hidden="true" />
    case 'guidance':
    case 'member':
      return <span className="context-item__neutral-dot" aria-hidden="true" />
  }
}
