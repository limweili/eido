export type InlineRunOutcome = 'done' | 'canceled' | 'failed' | 'plan-changed' | 'busy' | 'workspace-unavailable'

export type RunKind = 'answer' | 'chat' | 'room' | 'roomQueue'

export const MAX_QUEUED_ROUNDS = 5

export type RunSlot =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{
      kind: 'running'
      run: RunKind
      controller: AbortController
      done: Promise<InlineRunOutcome>
      queued: number
    }>
  | Readonly<{
      kind: 'chain'
      controller: AbortController
      activeStepCardId: string | null
      done: Promise<InlineRunOutcome>
    }>
  | Readonly<{ kind: 'cancelling'; done: Promise<InlineRunOutcome> }>

export type RunSlotEvent =
  | Readonly<{ type: 'start'; run: RunKind; controller: AbortController; done: Promise<InlineRunOutcome> }>
  | Readonly<{ type: 'startChain'; controller: AbortController; done: Promise<InlineRunOutcome> }>
  | Readonly<{ type: 'chainStep'; cardId: string | null }>
  | Readonly<{ type: 'queueRound' }>
  | Readonly<{ type: 'roundFinished' }>
  | Readonly<{ type: 'cancel' }>
  | Readonly<{ type: 'settled'; done: Promise<InlineRunOutcome> }>

export const IDLE_SLOT: RunSlot = Object.freeze({ kind: 'idle' })

export function runSlotTransition(slot: RunSlot, event: RunSlotEvent): RunSlot {
  switch (event.type) {
    case 'start':
      return slot.kind === 'idle'
        ? {
            kind: 'running',
            run: event.run,
            controller: event.controller,
            done: event.done,
            queued: event.run === 'roomQueue' ? 1 : 0,
          }
        : slot
    case 'startChain':
      return slot.kind === 'idle'
        ? { kind: 'chain', controller: event.controller, activeStepCardId: null, done: event.done }
        : slot
    case 'chainStep':
      return slot.kind === 'chain' ? { ...slot, activeStepCardId: event.cardId } : slot
    case 'queueRound':
      return slot.kind === 'running' && slot.run === 'roomQueue'
        ? { ...slot, queued: Math.min(MAX_QUEUED_ROUNDS, slot.queued + 1) }
        : slot
    case 'roundFinished':
      return slot.kind === 'running' && slot.run === 'roomQueue'
        ? { ...slot, queued: Math.max(0, slot.queued - 1) }
        : slot
    case 'cancel':
      return slot.kind === 'running' || slot.kind === 'chain'
        ? { kind: 'cancelling', done: slot.done }
        : slot
    case 'settled':
      return slot.kind !== 'idle' && slot.done === event.done ? IDLE_SLOT : slot
    default: {
      const never: never = event
      return never
    }
  }
}

export function slotQueuedRounds(slot: RunSlot): number {
  return slot.kind === 'running' ? slot.queued : 0
}
