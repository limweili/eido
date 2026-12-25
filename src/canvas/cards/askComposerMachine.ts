import type { InlineRunOutcome } from '../../brain/askRunSlot'
import type { ChainApprovedPaidPlan } from '../../brain/runEngine'

export type PaidAction =
  | Readonly<{ kind: 'send' }>
  | Readonly<{ kind: 'rerun' }>
  | Readonly<{ kind: 'round' }>
  | Readonly<{ kind: 'participant'; participantId: string }>
  | Readonly<{ kind: 'mentions'; ids: readonly string[]; rerun: boolean }>

export type RunIntent =
  | Readonly<{ kind: 'send'; plan?: ChainApprovedPaidPlan }>
  | Readonly<{ kind: 'rerun'; plan?: ChainApprovedPaidPlan }>
  | Readonly<{ kind: 'chain'; everything: boolean; plan: ChainApprovedPaidPlan }>

export type ReminderThen =
  | Readonly<{ kind: 'enable-web' }>
  | Readonly<{ kind: 'run'; intent: RunIntent }>

export type Overlay =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'context' }>
  | Readonly<{ kind: 'chain'; mode: 'gate' | 'peek'; opener: 'run' | 'route'; contextOnTop: boolean }>
  | Readonly<{ kind: 'webReminder'; phase: 'open' | 'exiting'; then: ReminderThen }>
  | Readonly<{ kind: 'addMenu' }>
  | Readonly<{ kind: 'addModelPicker' }>
  | Readonly<{ kind: 'roster' }>

export type ComposerPhase =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'confirmPaid'; action: PaidAction; jobs: number }>
  | Readonly<{ kind: 'error'; message: string }>

export type ComposerState = Readonly<{
  phase: ComposerPhase
  overlay: Overlay
}>

export type ComposerEvent =
  | Readonly<{ type: 'requestPaid'; action: PaidAction; jobs: number }>
  | Readonly<{ type: 'confirmPaid' }>
  | Readonly<{ type: 'dismissPaid' }>
  | Readonly<{ type: 'fail'; message: string }>
  | Readonly<{ type: 'clearError' }>
  | Readonly<{ type: 'open'; overlay: Exclude<Overlay, { kind: 'none' }> }>
  | Readonly<{ type: 'close'; overlay: Overlay['kind'] }>
  | Readonly<{ type: 'reminderExited' }>
  | Readonly<{ type: 'reminderInputsChanged' }>

const IDLE: ComposerPhase = Object.freeze({ kind: 'idle' })
const NO_OVERLAY: Overlay = Object.freeze({ kind: 'none' })

export const initialComposerState: ComposerState = Object.freeze({ phase: IDLE, overlay: NO_OVERLAY })

export function sameAction(a: PaidAction, b: PaidAction): boolean {
  if (a.kind === 'mentions' || b.kind === 'mentions') {
    return a.kind === 'mentions' && b.kind === 'mentions' && a.rerun === b.rerun
      && a.ids.length === b.ids.length && a.ids.every(id => b.ids.includes(id))
  }
  if (a.kind === 'participant' || b.kind === 'participant') {
    return a.kind === 'participant' && b.kind === 'participant' && a.participantId === b.participantId
  }
  return a.kind === b.kind
}

export function composerTransition(state: ComposerState, event: ComposerEvent): ComposerState {
  switch (event.type) {
    case 'requestPaid':
      return { ...state, phase: { kind: 'confirmPaid', action: event.action, jobs: event.jobs } }
    case 'confirmPaid':
    case 'dismissPaid':
      return state.phase.kind === 'confirmPaid' ? { ...state, phase: IDLE } : state
    case 'fail':
      return { ...state, phase: { kind: 'error', message: event.message } }
    case 'clearError':
      return state.phase.kind === 'error' ? { ...state, phase: IDLE } : state
    case 'open': {
      const phase = state.phase.kind === 'confirmPaid' ? IDLE : state.phase
      if (event.overlay.kind === 'context' && state.overlay.kind === 'chain') {
        return { phase, overlay: { ...state.overlay, contextOnTop: true } }
      }
      return { phase, overlay: event.overlay }
    }
    case 'close':
      if (event.overlay === 'context' && state.overlay.kind === 'chain') {
        return state.overlay.contextOnTop ? { ...state, overlay: { ...state.overlay, contextOnTop: false } } : state
      }
      if (state.overlay.kind !== event.overlay) return state
      if (state.overlay.kind === 'chain' && state.overlay.contextOnTop) {
        return { ...state, overlay: { kind: 'context' } }
      }
      return state.overlay.kind === 'webReminder'
        ? state.overlay.phase === 'exiting' ? state : { ...state, overlay: { ...state.overlay, phase: 'exiting' } }
        : { ...state, overlay: NO_OVERLAY }
    case 'reminderExited':
      return state.overlay.kind === 'webReminder' && state.overlay.phase === 'exiting'
        ? { ...state, overlay: NO_OVERLAY }
        : state
    case 'reminderInputsChanged':
      return state.overlay.kind === 'webReminder' ? { ...state, overlay: NO_OVERLAY } : state
    default: {
      const never: never = event
      return never
    }
  }
}

export function paidJobsFor(action: PaidAction, roomSize: number): number {
  if (action.kind === 'mentions') return action.ids.length
  return roomSize > 1 && action.kind !== 'participant' ? roomSize : 1
}

export function contextOpen(overlay: Overlay): boolean {
  return overlay.kind === 'context' || (overlay.kind === 'chain' && overlay.contextOnTop)
}

export function paidNoticeText(phase: Extract<ComposerPhase, { kind: 'confirmPaid' }>, isRoom: boolean, single: string): string {
  if (!isRoom) return single
  return phase.jobs > 1
    ? `Up to ${phase.jobs} paid jobs. Prices are per job. Press again to confirm.`
    : 'Starts one paid research job. Press again to confirm.'
}

export type RunFeedback = Readonly<{
  restoreDraft: boolean
  error: 'busy' | 'workspace' | 'generic' | null
}>

export function runFeedback(outcome: InlineRunOutcome, wrote: boolean, threadShowsError: boolean): RunFeedback {
  switch (outcome) {
    case 'done':
    case 'canceled':
      return { restoreDraft: false, error: null }
    case 'workspace-unavailable':
      return { restoreDraft: !wrote, error: 'workspace' }
    case 'busy':
      return { restoreDraft: true, error: 'busy' }
    case 'failed':
    case 'plan-changed':
      if (!wrote) return { restoreDraft: true, error: 'generic' }
      return { restoreDraft: false, error: threadShowsError ? null : 'generic' }
    default: {
      const never: never = outcome
      return never
    }
  }
}
