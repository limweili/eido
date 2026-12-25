import type { Mod } from '../model'

export type SheetState =
  | Readonly<{ kind: 'closed' }>
  | Readonly<{
    kind: 'open'
    focusTreatment: boolean
    dirty: boolean
    remount: boolean
  }>
  | Readonly<{ kind: 'refused'; focusTreatment: boolean }>
  | Readonly<{ kind: 'closing'; reason: 'flush' | 'discard' }>

export type SheetEvent =
  | Readonly<{ type: 'open'; focusTreatment: boolean }>
  | Readonly<{ type: 'edited' }>
  | Readonly<{ type: 'saved' }>
  | Readonly<{ type: 'refused' }>
  | Readonly<{ type: 'resolved' }>
  | Readonly<{ type: 'escape' }>
  | Readonly<{ type: 'closeRequested' }>
  | Readonly<{ type: 'exited' }>
  | Readonly<{ type: 'mounted' }>

export const SHEET_CLOSED: SheetState = Object.freeze({ kind: 'closed' })

export function sheetTransition(state: SheetState, event: SheetEvent): SheetState {
  switch (event.type) {
    case 'open':
      return state.kind === 'closed' || state.kind === 'closing'
        ? { kind: 'open', focusTreatment: event.focusTreatment, dirty: false, remount: state.kind === 'closing' }
        : state
    case 'edited':
      return state.kind === 'open' && !state.dirty ? { ...state, dirty: true } : state
    case 'saved':
      return state.kind === 'open' && state.dirty ? { ...state, dirty: false } : state
    case 'refused':
      return state.kind === 'open' ? { kind: 'refused', focusTreatment: state.focusTreatment } : state
    case 'resolved':
      return state.kind === 'refused'
        ? { kind: 'open', focusTreatment: state.focusTreatment, dirty: false, remount: false }
        : state
    case 'escape':
      return state.kind === 'open' ? { kind: 'closing', reason: 'discard' } : state
    case 'closeRequested':
      return state.kind === 'open' ? { kind: 'closing', reason: 'flush' } : state
    case 'exited':
      return state.kind === 'closing' ? SHEET_CLOSED : state
    case 'mounted':
      return state.kind === 'open' && state.remount ? { ...state, remount: false } : state
    default: {
      const never: never = event
      return never
    }
  }
}

export function sheetIsLive(state: SheetState): state is Extract<SheetState, { kind: 'open' | 'refused' }> {
  return state.kind === 'open' || state.kind === 'refused'
}

export type Refusal = Readonly<{
  key: string
  label: string
  fieldKey?: string
  replay?: (candidate: Mod) => boolean
}>

export type SaveState =
  | Readonly<{ kind: 'clean' }>
  | Readonly<{ kind: 'dirty' }>
  | Readonly<{ kind: 'refused'; pending: readonly Refusal[] }>

export type SaveEvent =
  | Readonly<{ type: 'edit' }>
  | Readonly<{ type: 'saved' }>
  | Readonly<{ type: 'refused'; refusal: Refusal }>
  | Readonly<{ type: 'resolved'; key: string }>
  | Readonly<{ type: 'retry'; saved: readonly string[] }>
  | Readonly<{ type: 'discard' }>
  | Readonly<{ type: 'historyRequested' }>

export const SAVE_CLEAN: SaveState = Object.freeze({ kind: 'clean' })

const settledPending = (pending: readonly Refusal[]): SaveState => (
  pending.length ? { kind: 'refused', pending } : SAVE_CLEAN
)

export function saveTransition(state: SaveState, event: SaveEvent): SaveState {
  switch (event.type) {
    case 'edit':
      return state.kind === 'clean' ? { kind: 'dirty' } : state
    case 'saved':
      return state.kind === 'dirty' ? SAVE_CLEAN : state
    case 'refused': {
      if (state.kind !== 'refused') return { kind: 'refused', pending: [event.refusal] }
      const at = state.pending.findIndex(({ key }) => key === event.refusal.key)
      if (at < 0) return { kind: 'refused', pending: [...state.pending, event.refusal] }
      const pending = state.pending.slice()
      pending[at] = event.refusal
      return { kind: 'refused', pending }
    }
    case 'resolved':
      return state.kind === 'refused'
        ? settledPending(state.pending.filter(({ key }) => key !== event.key))
        : state
    case 'retry':
      return state.kind === 'refused'
        ? settledPending(state.pending.filter(({ key }) => !event.saved.includes(key)))
        : state
    case 'discard':
      return SAVE_CLEAN
    case 'historyRequested':
      return state
    default: {
      const never: never = event
      return never
    }
  }
}

export function focusReturnTarget(
  remembered: HTMLElement | null,
  scope: HTMLElement,
  candidates: () => readonly HTMLElement[],
  fallback: () => HTMLElement | null,
): HTMLElement | null {
  if (remembered && focusable(remembered, scope)) return remembered
  return candidates().find((node) => focusable(node, scope)) ?? fallback()
}

export function focusable(node: HTMLElement, scope: HTMLElement): boolean {
  if (!node.isConnected || !scope.contains(node)) return false
  if (node.matches(':disabled') || node.getAttribute('aria-disabled') === 'true') return false
  return node.closest('[hidden], [inert]') === null
}
