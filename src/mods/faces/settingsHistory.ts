export const MOD_SETTINGS_FLUSH_EVENT = 'eido:mod-settings-flush'
export const MOD_SETTINGS_DISCARD_EVENT = 'eido:mod-settings-discard'

export function flushModSettings(root: HTMLElement | null | undefined): boolean {
  return root?.dispatchEvent(new Event(MOD_SETTINGS_FLUSH_EVENT, { cancelable: true })) ?? true
}

export function discardModSettings(root: HTMLElement | null | undefined): void {
  root?.dispatchEvent(new Event(MOD_SETTINGS_DISCARD_EVENT))
}

export type HistoryDirection = 'undo' | 'redo'
export type HistoryActions = { undo: () => void; redo: () => void }

export function historyDirection(event: KeyboardEvent): HistoryDirection | null {
  if (event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return null
  const key = event.key.toLowerCase()
  if (key === 'y') return 'redo'
  if (key !== 'z') return null
  return event.shiftKey ? 'redo' : 'undo'
}

const EDITABLE_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[contenteditable=""]',
].join(',')

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (
    target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement
  ) return true
  if (target instanceof HTMLElement && target.isContentEditable) return true
  return target.closest(EDITABLE_SELECTOR) !== null
}

export type SettingsSession = Readonly<{
  dirty: () => boolean
  interactive: () => boolean
  composing: () => boolean
  cancelDrag: () => boolean
  cancelFaceGesture: () => void
  resync: () => void
  refused: () => boolean
  focusRefusal: () => void
  onStatus: (listener: (status: 'clean' | 'dirty' | 'refused') => void) => () => void
}>

const sessions = new WeakMap<HTMLElement, SettingsSession>()
const listeners = new Set<() => void>()

export function notifySettingsChange(): void {
  for (const listener of [...listeners]) listener()
}

export function registerSettings(root: HTMLElement, session: SettingsSession): () => void {
  sessions.set(root, session)
  notifySettingsChange()
  let released = false
  return () => {
    if (released) return
    released = true
    if (sessions.get(root) === session) sessions.delete(root)
    notifySettingsChange()
  }
}

export function sessionFor(root: HTMLElement): SettingsSession | undefined {
  return sessions.get(root)
}

export type ActiveSettings = Readonly<{ root: HTMLElement; session: SettingsSession }>

type Resolution =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'one'; active: ActiveSettings }>
  | Readonly<{ kind: 'ambiguous' }>

const OPEN_SELECTOR = '.mod-settings-body[data-mod-settings-open="true"]'
const RETIRED_SELECTOR = '[hidden], [inert], [aria-hidden="true"], [data-state="exiting"]'

function resolveActive(): Resolution {
  if (typeof document === 'undefined') return { kind: 'none' }
  const live: ActiveSettings[] = []
  for (const root of document.querySelectorAll<HTMLElement>(OPEN_SELECTOR)) {
    if (!root.isConnected || root.closest(RETIRED_SELECTOR)) continue
    const session = sessions.get(root)
    if (!session || !session.interactive()) continue
    live.push({ root, session })
  }
  if (live.length === 0) return { kind: 'none' }
  if (live.length === 1) return { kind: 'one', active: live[0]! }
  const focused = document.activeElement
  const owner = focused ? live.find(({ root }) => root.contains(focused)) : undefined
  return owner ? { kind: 'one', active: owner } : { kind: 'ambiguous' }
}

export function activeSettings(): ActiveSettings | undefined {
  const resolved = resolveActive()
  return resolved.kind === 'one' ? resolved.active : undefined
}

export function subscribeSettingsDirty(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function hasDirtySettings(): boolean {
  if (typeof document === 'undefined') return false
  return activeSettings()?.session.dirty() ?? false
}

let dispatching = false

export function runBoardHistory(direction: HistoryDirection, actions: HistoryActions): void {
  if (dispatching) return
  dispatching = true
  try {
    const resolved = resolveActive()
    if (resolved.kind === 'ambiguous') return
    if (resolved.kind === 'none') {
      actions[direction]()
      return
    }
    const { root, session } = resolved.active
    if (direction === 'redo' && session.refused()) {
      session.focusRefusal()
      return
    }
    session.cancelDrag()
    session.cancelFaceGesture()
    if (direction === 'undo') {
      if (!flushModSettings(root) || session.refused()) {
        session.focusRefusal()
        return
      }
    } else {
      discardModSettings(root)
    }
    actions[direction]()
    if (sessions.get(root) === session && root.isConnected) session.resync()
  } finally {
    dispatching = false
  }
}
