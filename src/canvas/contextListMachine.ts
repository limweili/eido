import type { ConnectionStrength } from '../graph/types'

export type ContextDragBand = 'strong' | 'weak' | 'members'

export type DragOrigin = Readonly<{
  key: string
  id: string
  band: ContextDragBand
  ids: readonly string[]
}>

export type DragOverlay = Readonly<{
  offsetX: number
  offsetY: number
  x: number
  y: number
  width: number
}>

export type DragState =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'pressed'; origin: DragOrigin; overlay: DragOverlay }>
  | Readonly<{ kind: 'dragging'; origin: DragOrigin; order: readonly string[]; overlay: DragOverlay }>
  | Readonly<{ kind: 'committing'; origin: DragOrigin; order: readonly string[] }>

export type DragEvent =
  | Readonly<{ type: 'press'; origin: DragOrigin; overlay: DragOverlay }>
  | Readonly<{ type: 'move'; x: number; y: number }>
  | Readonly<{ type: 'preview'; order: readonly string[] }>
  | Readonly<{ type: 'drop' }>
  | Readonly<{ type: 'cancel' }>
  | Readonly<{ type: 'committed' }>

export const DRAG_IDLE: DragState = { kind: 'idle' }

export function sameIdOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

export function dragTransition(state: DragState, event: DragEvent): DragState {
  switch (event.type) {
    case 'press':
      return state.kind === 'idle' ? { kind: 'pressed', origin: event.origin, overlay: event.overlay } : state
    case 'move': {
      if (state.kind !== 'pressed' && state.kind !== 'dragging') return state
      const { overlay } = state
      const x = event.x - overlay.offsetX
      const y = event.y - overlay.offsetY
      if (x === overlay.x && y === overlay.y) return state
      return { ...state, overlay: { ...overlay, x, y } }
    }
    case 'preview': {
      if (state.kind !== 'pressed' && state.kind !== 'dragging') return state
      const current = state.kind === 'dragging' ? state.order : state.origin.ids
      if (sameIdOrder(current, event.order)) return state
      if (sameIdOrder(event.order, state.origin.ids)) {
        return { kind: 'pressed', origin: state.origin, overlay: state.overlay }
      }
      return { kind: 'dragging', origin: state.origin, order: event.order, overlay: state.overlay }
    }
    case 'drop':
      if (state.kind === 'dragging') return { kind: 'committing', origin: state.origin, order: state.order }
      return state.kind === 'pressed' ? DRAG_IDLE : state
    case 'cancel':
      return state.kind === 'committing' || state.kind === 'idle' ? state : DRAG_IDLE
    case 'committed':
      return state.kind === 'committing' ? DRAG_IDLE : state
    default: {
      const never: never = event
      return never
    }
  }
}

export function dragDisplayOrder(state: DragState): readonly string[] | null {
  return state.kind === 'dragging' || state.kind === 'committing' ? state.order : null
}

export function dragOrigin(state: DragState): DragOrigin | null {
  return state.kind === 'idle' ? null : state.origin
}

export function placeId(
  ids: readonly string[],
  draggedId: string,
  targetId: string,
  placement: 'before' | 'after',
): readonly string[] {
  if (!ids.includes(draggedId) || draggedId === targetId) return ids
  const next = ids.filter((candidate) => candidate !== draggedId)
  const targetIndex = next.indexOf(targetId)
  if (targetIndex < 0) return ids
  next.splice(targetIndex + (placement === 'after' ? 1 : 0), 0, draggedId)
  return sameIdOrder(next, ids) ? ids : next
}

export type FocusIntent =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'row'; key: string }>
  | Readonly<{ kind: 'strength'; connectionId: string; expect: ConnectionStrength }>

export const NO_FOCUS_INTENT: FocusIntent = { kind: 'none' }

export function resolveStrengthFocus(
  intent: Extract<FocusIntent, { kind: 'strength' }>,
  storeValue: ConnectionStrength | undefined,
  shownValue: ConnectionStrength | undefined,
): 'focus' | 'wait' | 'drop' {
  if (storeValue !== intent.expect || shownValue === undefined) return 'drop'
  return shownValue === intent.expect ? 'focus' : 'wait'
}
