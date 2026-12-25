export type LiveTransitionPulseScheduler = Readonly<{
  now: () => number
  requestFrame: (callback: () => void) => number
  cancelFrame: (handle: number) => void
  setTimeout: (callback: () => void, delayMs: number) => number
  clearTimeout: (handle: number) => void
}>

export const LIVE_TRANSITION_PULSE_MIN_VISIBLE_MS = 500

export type LiveTransitionPulseController = Readonly<{
  begin: (cardId: string) => void
  release: (cardId: string, onClear: () => void) => void
  cancel: (cardId: string) => void
  dispose: () => void
}>

type PendingRelease = {
  startedAt: number
  timer: number | null
  frame: number | null
  onClear: () => void
}

export function createLiveTransitionPulseController(
  scheduler: LiveTransitionPulseScheduler,
  minVisibleMs = LIVE_TRANSITION_PULSE_MIN_VISIBLE_MS,
): LiveTransitionPulseController {
  const minimumVisibleMs = Math.max(0, minVisibleMs)
  const pending = new Map<string, PendingRelease>()

  const cancelScheduledWork = (release: PendingRelease) => {
    if (release.timer !== null) scheduler.clearTimeout(release.timer)
    if (release.frame !== null) scheduler.cancelFrame(release.frame)
    release.timer = null
    release.frame = null
  }

  const cancel = (cardId: string) => {
    const release = pending.get(cardId)
    if (!release) return
    cancelScheduledWork(release)
    pending.delete(cardId)
  }

  const begin = (cardId: string) => {
    const current = pending.get(cardId)
    if (current) return
    pending.set(cardId, {
      startedAt: scheduler.now(),
      timer: null,
      frame: null,
      onClear: () => undefined,
    })
  }

  const release = (cardId: string, onClear: () => void) => {
    const current = pending.get(cardId)
    const transition = current ?? {
      startedAt: scheduler.now(),
      timer: null,
      frame: null,
      onClear,
    }
    transition.onClear = onClear
    if (!current) pending.set(cardId, transition)
    if (transition.timer !== null || transition.frame !== null) return

    const retireOnNextFrame = () => {
      transition.frame = scheduler.requestFrame(() => {
        transition.frame = null
        if (pending.get(cardId) !== transition) return
        pending.delete(cardId)
        transition.onClear()
      })
    }
    const remainingMs = minimumVisibleMs - (scheduler.now() - transition.startedAt)
    if (remainingMs <= 0) {
      retireOnNextFrame()
      return
    }
    transition.timer = scheduler.setTimeout(() => {
      transition.timer = null
      if (pending.get(cardId) !== transition) return
      retireOnNextFrame()
    }, remainingMs)
  }

  const dispose = () => {
    for (const cardId of pending.keys()) cancel(cardId)
  }

  return { begin, release, cancel, dispose }
}
