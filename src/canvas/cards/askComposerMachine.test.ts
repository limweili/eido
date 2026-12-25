import { describe, expect, it } from 'vitest'
import {
  composerTransition,
  contextOpen,
  initialComposerState,
  paidJobsFor,
  paidNoticeText,
  runFeedback,
  sameAction,
  type ComposerEvent,
  type ComposerPhase,
  type ComposerState,
  type Overlay,
  type PaidAction,
} from './askComposerMachine'

const plan = { provider: 'openrouter', ideaId: null, steps: {} } as never

const PHASES: Record<ComposerPhase['kind'], ComposerPhase> = {
  idle: { kind: 'idle' },
  confirmPaid: { kind: 'confirmPaid', action: { kind: 'send' }, jobs: 3 },
  error: { kind: 'error', message: 'Nope.' },
}

const PHASE_EVENTS: Record<ComposerEvent['type'], ComposerEvent> = {
  requestPaid: { type: 'requestPaid', action: { kind: 'round' }, jobs: 2 },
  confirmPaid: { type: 'confirmPaid' },
  dismissPaid: { type: 'dismissPaid' },
  fail: { type: 'fail', message: 'Broke.' },
  clearError: { type: 'clearError' },
  open: { type: 'open', overlay: { kind: 'addMenu' } },
  close: { type: 'close', overlay: 'addMenu' },
  reminderExited: { type: 'reminderExited' },
  reminderInputsChanged: { type: 'reminderInputsChanged' },
}

const PHASE_TABLE: Record<ComposerPhase['kind'], Record<ComposerEvent['type'], ComposerPhase['kind']>> = {
  idle: { requestPaid: 'confirmPaid', confirmPaid: 'idle', dismissPaid: 'idle', fail: 'error', clearError: 'idle', open: 'idle', close: 'idle', reminderExited: 'idle', reminderInputsChanged: 'idle' },
  confirmPaid: { requestPaid: 'confirmPaid', confirmPaid: 'idle', dismissPaid: 'idle', fail: 'error', clearError: 'confirmPaid', open: 'idle', close: 'confirmPaid', reminderExited: 'confirmPaid', reminderInputsChanged: 'confirmPaid' },
  error: { requestPaid: 'confirmPaid', confirmPaid: 'error', dismissPaid: 'error', fail: 'error', clearError: 'idle', open: 'error', close: 'error', reminderExited: 'error', reminderInputsChanged: 'error' },
}

describe('composerTransition: phase', () => {
  for (const [phaseKind, row] of Object.entries(PHASE_TABLE) as [ComposerPhase['kind'], Record<ComposerEvent['type'], ComposerPhase['kind']>][]) {
    for (const [eventType, expected] of Object.entries(row) as [ComposerEvent['type'], ComposerPhase['kind']][]) {
      it(`${phaseKind} + ${eventType} -> ${expected}`, () => {
        const state: ComposerState = { phase: PHASES[phaseKind], overlay: { kind: 'none' } }
        expect(composerTransition(state, PHASE_EVENTS[eventType]).phase.kind).toBe(expected)
      })
    }
  }
})

const reminder: Overlay = { kind: 'webReminder', phase: 'open', then: { kind: 'run', intent: { kind: 'chain', everything: false, plan } } }

const OVERLAYS: Record<string, Overlay> = {
  none: { kind: 'none' },
  context: { kind: 'context' },
  chain: { kind: 'chain', mode: 'peek', opener: 'route', contextOnTop: false },
  chainWithContext: { kind: 'chain', mode: 'gate', opener: 'run', contextOnTop: true },
  reminderOpen: reminder,
  reminderExiting: { ...reminder, phase: 'exiting' } as Overlay,
  addMenu: { kind: 'addMenu' },
  addModelPicker: { kind: 'addModelPicker' },
  roster: { kind: 'roster' },
}

const at = (name: keyof typeof OVERLAYS): ComposerState => ({ phase: { kind: 'idle' }, overlay: OVERLAYS[name]! })

describe('composerTransition: overlay', () => {
  it('opening any overlay replaces the open one', () => {
    for (const name of Object.keys(OVERLAYS)) {
      const next = composerTransition(at(name), { type: 'open', overlay: { kind: 'roster' } })
      expect(next.overlay).toEqual({ kind: 'roster' })
    }
  })

  it('a close for another overlay is ignored', () => {
    for (const name of ['context', 'chain', 'addMenu', 'addModelPicker', 'roster'] as const) {
      const state = at(name)
      expect(composerTransition(state, { type: 'close', overlay: 'webReminder' })).toBe(state)
    }
    const menu = at('addMenu')
    expect(composerTransition(menu, { type: 'close', overlay: 'roster' })).toBe(menu)
  })

  it('closing the open overlay leaves none', () => {
    for (const name of ['context', 'chain', 'addMenu', 'addModelPicker', 'roster'] as const) {
      expect(composerTransition(at(name), { type: 'close', overlay: OVERLAYS[name]!.kind }).overlay).toEqual({ kind: 'none' })
    }
  })

  it('the Context window stacks over the Chain preview and nothing else', () => {
    const stacked = composerTransition(at('chain'), { type: 'open', overlay: { kind: 'context' } })
    expect(stacked.overlay).toMatchObject({ kind: 'chain', contextOnTop: true })
    expect(contextOpen(stacked.overlay)).toBe(true)
    const back = composerTransition(stacked, { type: 'close', overlay: 'context' })
    expect(back.overlay).toMatchObject({ kind: 'chain', contextOnTop: false })
    expect(contextOpen(back.overlay)).toBe(false)
    expect(composerTransition(stacked, { type: 'close', overlay: 'chain' }).overlay).toEqual({ kind: 'context' })
    expect(composerTransition(at('addMenu'), { type: 'open', overlay: { kind: 'context' } }).overlay).toEqual({ kind: 'context' })
  })

  it('the reminder exits before it closes', () => {
    const exiting = composerTransition(at('reminderOpen'), { type: 'close', overlay: 'webReminder' })
    expect(exiting.overlay).toMatchObject({ kind: 'webReminder', phase: 'exiting' })
    expect(composerTransition(exiting, { type: 'close', overlay: 'webReminder' })).toBe(exiting)
    expect(composerTransition(exiting, { type: 'reminderExited' }).overlay).toEqual({ kind: 'none' })
    const open = at('reminderOpen')
    expect(composerTransition(open, { type: 'reminderExited' })).toBe(open)
  })

  it('a key or provider change drops the reminder and the run it holds', () => {
    for (const name of ['reminderOpen', 'reminderExiting'] as const) {
      expect(composerTransition(at(name), { type: 'reminderInputsChanged' }).overlay).toEqual({ kind: 'none' })
    }
    for (const name of ['none', 'context', 'chain', 'addMenu'] as const) {
      const state = at(name)
      expect(composerTransition(state, { type: 'reminderInputsChanged' })).toBe(state)
    }
  })
})

describe('paid confirmation', () => {
  const room = 3

  it('re-arming for another action carries that action\'s own job count', () => {
    let state = initialComposerState
    const face: PaidAction = { kind: 'participant', participantId: 'seat-1' }
    state = composerTransition(state, { type: 'requestPaid', action: face, jobs: paidJobsFor(face, room) })
    expect(state.phase).toMatchObject({ kind: 'confirmPaid', jobs: 1 })
    state = composerTransition(state, { type: 'requestPaid', action: { kind: 'send' }, jobs: paidJobsFor({ kind: 'send' }, room) })
    expect(state.phase).toMatchObject({ kind: 'confirmPaid', jobs: 3 })
    const phase = state.phase as Extract<ComposerPhase, { kind: 'confirmPaid' }>
    expect(paidNoticeText(phase, true, 'single')).toBe('Up to 3 paid jobs. Prices are per job. Press again to confirm.')
  })

  it('counts jobs by action and room size', () => {
    expect(paidJobsFor({ kind: 'send' }, 1)).toBe(1)
    expect(paidJobsFor({ kind: 'rerun' }, 4)).toBe(4)
    expect(paidJobsFor({ kind: 'round' }, 2)).toBe(2)
    expect(paidJobsFor({ kind: 'participant', participantId: 'a' }, 5)).toBe(1)
  })

  it('notice text for a single-AI card and a one-job room action', () => {
    const one = { kind: 'confirmPaid', action: { kind: 'participant', participantId: 'a' }, jobs: 1 } as const
    expect(paidNoticeText(one, false, 'single')).toBe('single')
    expect(paidNoticeText(one, true, 'single')).toBe('Starts one paid research job. Press again to confirm.')
  })

  it('sameAction compares participants by id', () => {
    expect(sameAction({ kind: 'send' }, { kind: 'send' })).toBe(true)
    expect(sameAction({ kind: 'send' }, { kind: 'rerun' })).toBe(false)
    expect(sameAction({ kind: 'participant', participantId: 'a' }, { kind: 'participant', participantId: 'a' })).toBe(true)
    expect(sameAction({ kind: 'participant', participantId: 'a' }, { kind: 'participant', participantId: 'b' })).toBe(false)
    expect(sameAction({ kind: 'participant', participantId: 'a' }, { kind: 'round' })).toBe(false)
  })
})

describe('runFeedback', () => {
  it('a run that wrote nothing gives the draft back with a reason', () => {
    expect(runFeedback('plan-changed', false, false)).toEqual({ restoreDraft: true, error: 'generic' })
    expect(runFeedback('failed', false, false)).toEqual({ restoreDraft: true, error: 'generic' })
    expect(runFeedback('busy', false, false)).toEqual({ restoreDraft: true, error: 'busy' })
  })

  it('a run that wrote to the thread keeps the thread as the record', () => {
    expect(runFeedback('workspace-unavailable', false, false)).toEqual({ restoreDraft: true, error: 'workspace' })
    expect(runFeedback('failed', true, true)).toEqual({ restoreDraft: false, error: null })
    expect(runFeedback('failed', true, false)).toEqual({ restoreDraft: false, error: 'generic' })
    expect(runFeedback('plan-changed', true, false)).toEqual({ restoreDraft: false, error: 'generic' })
  })

  it('done and a person\'s own Stop say nothing', () => {
    expect(runFeedback('done', true, false)).toEqual({ restoreDraft: false, error: null })
    expect(runFeedback('canceled', false, false)).toEqual({ restoreDraft: false, error: null })
  })
})
