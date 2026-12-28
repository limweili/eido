import { setCountMode, setCountScale, type CountShareMemory } from '../countMode'
import { settleFilterBand } from '../filterBand'
import type { CountMode, Mod, ModKind } from '../model'
import {
  normalizeTreatmentOverride,
  promptFields,
  renameModPart,
  readModContext,
  snap,
  treatment,
  type PromptField,
} from '../prompt'
import { holdUnsentText } from '../../shared/unsentWork'
import { cloneDetached } from '../snapshot'
import { attachModTooltip } from './domTooltip'
import { createModGlyphSvg } from './icons'
import {
  createLivePromptEditor,
  domToFrame,
  type LiveEditor,
  type LiveEditorView,
} from './livePromptEditor'
import {
  focusable,
  focusReturnTarget,
  SAVE_CLEAN,
  saveTransition,
  type Refusal,
  type SaveEvent,
  type SaveState,
} from './modSettingsSheetMachine'
import { mountModPopoverStepper, type MountedModPopoverStepper } from './popoverControls'
import {
  historyDirection,
  MOD_SETTINGS_DISCARD_EVENT,
  MOD_SETTINGS_FLUSH_EVENT,
  notifySettingsChange,
  registerSettings,
} from './settingsHistory'
import { moveModPart, mountSettingsGrip, visualIds, type ListKind, type SettingsGrip } from './settingsReorder'
import type { ModFaceSettingsMountContext, MountedModFaceSettings } from './types'

export {
  discardModSettings,
  flushModSettings,
  MOD_SETTINGS_DISCARD_EVENT,
  MOD_SETTINGS_FLUSH_EVENT,
} from './settingsHistory'

export const modSettingsWords = {
  prompts: 'Prompts',
  prompt: 'Prompt',
  items: 'Items',
  channels: 'Channels',
  axes: 'Axes',
  rows: 'Rows',
  columns: 'Columns',
  stops: 'Stops',
  gridStops: 'Grid stops',
  snapRings: 'Snap rings',
  scaleMax: 'Scale max',
  lowerScaleMax: 'Lower scale max',
  raiseScaleMax: 'Raise scale max',
  levels: 'Levels',
  mode: 'Mode',
  number: 'Number',
  percent: 'Percent',
  ratio: 'Ratio',
  smooth: 'Smooth',
  aiGuide: 'AI guide',
  reset: 'Reset',
  on: 'On',
  off: 'Off',
  picked: 'Picked',
  overallPrompt: 'Overall prompt',
  stopPlaceholder: 'Label',
  fillBothEnds: 'Fill both ends to name the scale.',
  moveHint: 'Use Up or Down to move. Escape cancels a drag.',
  saveFailed: "Couldn't save changes.",
  saveFailedCount: (count: number) => `Couldn't save ${count} changes.`,
  retry: 'Retry',
  discard: 'Discard',
  retryTip: 'Save again',
  discardTip: 'Drop changes',
  resetTip: 'Reset prompt',
  resetGuideTip: 'Reset guide',
  showGuideTip: 'Show guide',
  hideGuideTip: 'Hide guide',
  countModeTips: { number: 'Plain count', percent: 'Share of max', ratio: 'Count of max' },
  unevenGrid: 'The two axes have different stops.',
} as const

type Part = { id: string; label: string; frame?: string }
type Reason = 'paint' | 'settle'
type TextControl = HTMLInputElement | HTMLTextAreaElement

type View = Readonly<{
  base: Mod
  mod: Mod
  fields: ReadonlyMap<string, PromptField>
}>

type PaintContext = Readonly<{
  view: View
  reasonFor: (key: string) => Reason
}>

type Controller = Readonly<{
  element: HTMLElement
  paint: (context: PaintContext) => void
  dispose: () => void
}>

const COUNT_MODES: readonly CountMode[] = ['number', 'percent', 'ratio']

const capWord = (value: string) => {
  if (value !== value.toUpperCase()) return value.charAt(0).toUpperCase() + value.slice(1)
  const lower = value.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

function splitKey(key: string): [string, string] {
  const at = key.indexOf(':')
  return at < 0 ? [key, ''] : [key.slice(0, at), key.slice(at + 1)]
}

function partsOf(mod: Mod): Part[] {
  switch (mod.kind) {
    case 'slider':
    case 'dial':
    case 'count':
    case 'switch':
    case 'order':
    case 'mixer':
      return mod.state.items
    case 'select':
      return mod.state.options
    case 'filter':
      return mod.state.lanes
    case 'radar':
      return mod.state.axes
    case 'pad':
      return [mod.state.axes.x, mod.state.axes.y]
    case 'matrix':
      return [...mod.state.rows, ...mod.state.cols]
  }
}

function partById(mod: Mod, id: string): Part | undefined {
  return partsOf(mod).find((part) => part.id === id)
}

function padAxisById(mod: Mod, id: string) {
  if (mod.kind !== 'pad') return undefined
  const { x, y } = mod.state.axes
  return x.id === id ? x : y.id === id ? y : undefined
}

function padPositionOf(mod: Mod, id: string): 'X' | 'Y' {
  return mod.kind === 'pad' && mod.state.axes.y.id === id ? 'Y' : 'X'
}

function isFrameKey(key: string): boolean {
  return key === 'order-frame' || key === 'mixer-frame' || splitKey(key)[0] === 'frame'
}

function frameOf(mod: Mod, key: string): string {
  return fieldFor(mod, key)?.frame ?? ''
}

function setFrame(mod: Mod, key: string, value: string): void {
  if (key === 'order-frame') {
    if (mod.kind === 'order') mod.state.frame = value
    return
  }
  if (key === 'mixer-frame') {
    if (mod.kind === 'mixer') mod.state.frame = value
    return
  }
  const [slot, id] = splitKey(key)
  if (slot !== 'frame' || mod.kind === 'matrix') return
  const part = partById(mod, id)
  if (!part || (part.frame === undefined && value === '')) return
  part.frame = value
}

function projectFrame(raw: string, field: PromptField): string {
  const trimmed = raw.trim()
  return !trimmed || trimmed.toLowerCase() === field.automatic.trim().toLowerCase() ? '' : trimmed
}

function fieldFor(mod: Mod, key: string): PromptField | undefined {
  return promptFields(mod).find((field) => field.key === key)
}

function committedModSettingsValue(mod: Mod, key: string): string {
  const [slot, arg] = splitKey(key)
  switch (slot) {
    case 'frame':
    case 'order-frame':
    case 'mixer-frame':
      return frameOf(mod, key)
    case 'label':
      return partById(mod, arg)?.label ?? ''
    case 'pad-lo':
    case 'pad-hi': {
      const axis = padAxisById(mod, arg)
      if (!axis) return ''
      return slot === 'pad-lo' ? axis.lo : axis.hi
    }
    case 'stop':
      return mod.kind === 'slider' || mod.kind === 'dial' || mod.kind === 'filter'
        ? mod.state.stops[Number(arg)] ?? ''
        : ''
    case 'matrix-step':
      return mod.kind === 'matrix' ? mod.state.stepNames[Number(arg)] ?? '' : ''
    case 'treatment':
      return treatment(mod)
    default:
      return ''
  }
}

function applyNameDraft(mod: Mod, key: string, raw: string): void {
  const [slot, arg] = splitKey(key)
  switch (slot) {
    case 'label': {
      const part = partById(mod, arg)
      const next = raw.trim()
      if (!part || !next || next === part.label) return
      renameModPart(mod, part, next)
      return
    }
    case 'pad-lo':
    case 'pad-hi': {
      const axis = padAxisById(mod, arg)
      if (!axis) return
      if (slot === 'pad-lo') axis.lo = raw.trim()
      else axis.hi = raw.trim()
      return
    }
    case 'stop': {
      if (mod.kind !== 'slider' && mod.kind !== 'dial' && mod.kind !== 'filter') return
      const { steps } = mod.state
      const index = Number(arg)
      if (steps < 2 || !Number.isInteger(index) || index < 0 || index > steps) return
      const stops = mod.state.stops
      mod.state.stops = Array.from({ length: steps + 1 }, (_, at) => stops[at] ?? '')
      mod.state.stops[index] = raw.trim()
      return
    }
    case 'matrix-step': {
      if (mod.kind !== 'matrix') return
      const index = Number(arg)
      if (!Number.isInteger(index) || index < 0 || index >= mod.state.steps) return
      while (mod.state.stepNames.length <= index) {
        mod.state.stepNames.push(mod.state.stepNames.length === 0 ? 'none' : '')
      }
      mod.state.stepNames[index] = raw.trim()
      return
    }
  }
}

function applyFrameDraft(mod: Mod, key: string, raw: string): void {
  const field = fieldFor(mod, key)
  if (!field) return
  const next = projectFrame(raw, field)
  if (projectFrame(frameOf(mod, key), field) === next) return
  setFrame(mod, key, next)
}

export function buildDraftMod(base: Mod, drafts: ReadonlyMap<string, string>): Mod {
  const draft = cloneDetached(base) as Mod
  for (const [key, value] of drafts) {
    if (key !== 'treatment' && !isFrameKey(key)) applyNameDraft(draft, key, value)
  }
  for (const [key, value] of drafts) {
    if (isFrameKey(key)) applyFrameDraft(draft, key, value)
  }
  const guide = drafts.get('treatment')
  if (guide !== undefined) draft.treatOverride = normalizeTreatmentOverride(draft, guide)
  return draft
}

function storedValue(mod: Mod, key: string): string {
  const [slot, arg] = splitKey(key)
  if (isFrameKey(key)) return frameOf(mod, key)
  switch (slot) {
    case 'label':
      return partById(mod, arg)?.label ?? ''
    case 'pad-lo':
    case 'pad-hi':
    case 'stop':
    case 'matrix-step':
      return committedModSettingsValue(mod, key)
    case 'treatment':
      return JSON.stringify(customTreatment(mod))
    default:
      return ''
  }
}

function customTreatment(mod: Mod): string | null {
  return mod.treatOverride === null ? null : normalizeTreatmentOverride(mod, mod.treatOverride)
}

export function stopPositionKey(index: number, steps: number): string {
  if (steps <= 0) return '0/1'
  let a = index
  let b = steps
  while (b) [a, b] = [b, a % b]
  return `${index / a}/${steps / a}`
}

export type StopNameMemory = Map<string, string>

function rememberStopNames(stops: readonly string[], memory: StopNameMemory): void {
  const span = stops.length - 1
  stops.forEach((name, index) => {
    const key = stopPositionKey(index, Math.max(span, 0))
    if (name.trim()) memory.set(key, name)
    else memory.delete(key)
  })
}

export function resizeStopNames(
  stops: readonly string[],
  steps: number,
  memory: StopNameMemory = new Map(),
): string[] {
  rememberStopNames(stops, memory)
  if (steps < 2) return []
  return Array.from({ length: steps + 1 }, (_, index) => memory.get(stopPositionKey(index, steps)) ?? '')
}

export function resizeLevelNames(
  names: readonly string[],
  steps: number,
  memory: StopNameMemory = new Map(),
): string[] {
  names.forEach((name, index) => {
    if (index < steps) return
    const key = `level:${index}`
    if (name.trim()) memory.set(key, name)
    else memory.delete(key)
  })
  return Array.from({ length: steps }, (_, index) => (
    names[index] ?? memory.get(`level:${index}`) ?? (index === 0 ? 'none' : '')
  ))
}

const stopNameMemories = new Map<string, StopNameMemory>()

function stopNameMemoryFor(cardId: string, kind: ModKind): StopNameMemory {
  const key = `${cardId}:${kind}`
  let memory = stopNameMemories.get(key)
  if (!memory) {
    memory = new Map()
    stopNameMemories.set(key, memory)
  }
  return memory
}

export function clearStopNameMemory(cardId?: string): void {
  if (cardId === undefined) {
    stopNameMemories.clear()
    return
  }
  for (const key of [...stopNameMemories.keys()]) {
    if (key.slice(0, key.lastIndexOf(':')) === cardId) stopNameMemories.delete(key)
  }
}

export function modSettingsStructuralKey(mod: Mod, interactive: boolean): string {
  const shape: unknown[] = [mod.kind, interactive]
  switch (mod.kind) {
    case 'matrix':
      shape.push(mod.state.rows.map(({ id }) => id), mod.state.cols.map(({ id }) => id), mod.state.steps)
      break
    case 'order':
      shape.push(mod.state.items.map(({ id }) => id), mod.state.perm)
      break
    case 'count':
      shape.push(mod.state.items.map(({ id }) => id), mod.state.mode)
      break
    case 'slider':
    case 'dial':
    case 'filter':
      shape.push(partsOf(mod).map(({ id }) => id), mod.state.steps)
      break
    default:
      shape.push(partsOf(mod).map(({ id }) => id))
  }
  return JSON.stringify(shape)
}

function commitLabelFor(key: string): string {
  const [slot] = splitKey(key)
  if (slot === 'label') return 'Rename Mod part'
  if (slot === 'pad-lo' || slot === 'pad-hi') return 'Rename Pad end'
  if (slot === 'stop') return 'Rename Mod stop'
  if (slot === 'matrix-step') return 'Rename Matrix level'
  if (slot === 'treatment') return 'Edit Mod treatment'
  return 'Edit Mod prompt'
}

function element<T extends keyof HTMLElementTagNameMap>(
  tag: T,
  className: string,
  parent?: HTMLElement,
  text?: string,
): HTMLElementTagNameMap[T] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  parent?.append(node)
  return node
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text
}

function setAttr(node: Element, name: string, value: string): void {
  if (node.getAttribute(name) !== value) node.setAttribute(name, value)
}

function keepFocusOnPress(button: HTMLButtonElement): void {
  const keep = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }
  button.addEventListener('pointerdown', keep)
  button.addEventListener('mousedown', keep)
}

function keyedChildren<T extends { element: HTMLElement; dispose: () => void }>(container: HTMLElement) {
  const entries = new Map<string, T>()
  let order: string[] = []
  return {
    get: (key: string) => entries.get(key),
    keys: () => order,
    values: () => order.map((key) => entries.get(key)!),
    sync(keys: readonly string[], create: (key: string) => T) {
      const wanted = new Set(keys)
      for (const [key, entry] of entries) {
        if (wanted.has(key)) continue
        entries.delete(key)
        entry.dispose()
        entry.element.remove()
      }
      for (const key of keys) if (!entries.has(key)) entries.set(key, create(key))
      order = [...keys]
      const elements = order.map((key) => entries.get(key)!.element)
      const active = document.activeElement
      const anchor = active ? elements.findIndex((node) => node.contains(active)) : -1
      const place = (from: number, to: number, next: Node | null) => {
        let reference = next
        for (let index = to; index >= from; index -= 1) {
          const node = elements[index]!
          if (node.parentNode !== container || node.nextSibling !== reference) {
            container.insertBefore(node, reference)
          }
          reference = node
        }
      }
      if (anchor < 0) {
        place(0, elements.length - 1, null)
      } else {
        place(anchor + 1, elements.length - 1, null)
        place(0, anchor - 1, elements[anchor]!)
      }
    },
    clear() {
      for (const entry of entries.values()) {
        entry.dispose()
        entry.element.remove()
      }
      entries.clear()
      order = []
    },
  }
}

let mountOrdinal = 0

type FocusCapture = Readonly<{
  key: string
  element: HTMLElement
  list?: Readonly<{ name: string; index: number }>
  selection?: Readonly<{ start: number; end: number; direction: 'forward' | 'backward' | 'none' }>
  caret?: Readonly<{ anchor: number; focus: number }>
}>

export function mountModSettings<K extends ModKind>(
  context: ModFaceSettingsMountContext<K>,
): MountedModFaceSettings<K> {
  const root = context.root
  const prefix = `mod-settings-${++mountOrdinal}`
  let base = cloneDetached(context.mod) as Mod
  let preview: Mod | null = null
  let interactive = context.interactive
  let disposed = false
  let baseRevision = 0
  let settling = false
  let renderedKey = ''
  let treatmentExpanded = root.dataset.focusTreatment === 'true'
  let liftActive = false
  let lastDirty = false
  let lastInteractive = interactive
  let revealFrame: number | null = null
  const drafts = new Map<string, string>()
  const composingKeys = new Set<string>()
  const editors = new Map<string, Readonly<{ editor: LiveEditor; policy: PromptField['policy'] }>>()
  const grips = new Set<SettingsGrip>()
  let moveOrdinal = 0
  const tips: Array<() => void> = []
  const sections: Controller[] = []
  const lists = new Map<string, Readonly<{
    element: HTMLElement
    rows: () => readonly HTMLElement[]
    reconcile: (view: View) => void
  }>>()
  const domIds = new Map<string, string>()
  const stopMemory: StopNameMemory = context.cardId === undefined
    ? new Map()
    : stopNameMemoryFor(context.cardId, base.kind)
  const countShares: CountShareMemory = new Map()
  let domOrdinal = 0
  let resizeObserver: ResizeObserver | null = null

  const idFor = (key: string) => {
    let id = domIds.get(key)
    if (!id) {
      id = `${prefix}-${++domOrdinal}`
      domIds.set(key, id)
    }
    return id
  }

  const scroller = () => root.closest<HTMLElement>('.mod-settings-popover') ?? root.closest<HTMLElement>('.e-popover')

  const makeView = (): View => {
    const mod = buildDraftMod(preview ?? base, drafts)
    return { base, mod, fields: new Map(promptFields(mod).map((field) => [field.key, field])) }
  }

  const publishDirty = () => {
    const dirty = drafts.size > 0
    sendSave({ type: dirty ? 'edit' : 'saved' })
    if (dirty === lastDirty && interactive === lastInteractive) return
    lastDirty = dirty
    lastInteractive = interactive
    notifySettingsChange()
  }

  const pruneDrafts = () => {
    if (!drafts.size) return
    const candidate = buildDraftMod(base, drafts)
    for (const key of [...drafts.keys()]) {
      if (storedValue(candidate, key) === storedValue(base, key)) drafts.delete(key)
    }
  }

  const pruneStale = (previous: Mod) => {
    for (const key of [...drafts.keys()]) {
      const [slot, arg] = splitKey(key)
      let alive = true
      if (slot === 'label' || slot === 'frame') alive = partById(base, arg) !== undefined
      else if (slot === 'stop') {
        alive = (base.kind === 'slider' || base.kind === 'dial' || base.kind === 'filter')
          && (previous.kind === base.kind && previous.state.steps === base.state.steps)
          && Number(arg) <= base.state.steps
      } else if (slot === 'matrix-step') {
        alive = base.kind === 'matrix' && Number(arg) < base.state.steps
      } else if (slot === 'pad-lo' || slot === 'pad-hi') {
        alive = padAxisById(base, arg) !== undefined
      }
      if (!alive) drafts.delete(key)
    }
  }

  const gripHint = element('span', 'mod-settings-visually-hidden', undefined, modSettingsWords.moveHint)
  gripHint.id = idFor('grip-hint')
  const status = element('div', 'mod-settings-status')
  status.setAttribute('role', 'status')
  status.setAttribute('aria-live', 'polite')
  status.setAttribute('aria-atomic', 'true')
  const announce = (text: string) => {
    status.textContent = ''
    status.textContent = text
  }

  type CommitResult = 'committed' | 'same' | 'refused'

  const commitCandidate = (candidate: Mod, label: string): CommitResult => {
    if (disposed || !interactive) return 'refused'
    if (JSON.stringify(candidate) === JSON.stringify(base)) return 'same'
    const revision = baseRevision
    const wasSettling = settling
    settling = true
    let accepted = false
    try {
      accepted = context.commit(cloneDetached(candidate) as Mod<K>, label)
    } catch {
      accepted = false
    } finally {
      settling = wasSettling
    }
    if (!accepted) return 'refused'
    if (baseRevision === revision) {
      base = cloneDetached(candidate) as Mod
      baseRevision += 1
    }
    return 'committed'
  }

  const rememberSavedStops = (keys: Iterable<string>) => {
    if (base.kind !== 'slider' && base.kind !== 'dial' && base.kind !== 'filter') return
    for (const key of keys) {
      if (splitKey(key)[0] !== 'stop') continue
      rememberStopNames(base.state.stops, stopMemory)
      return
    }
  }

  const commitKey = (key: string) => {
    if (disposed) return
    const raw = drafts.get(key)
    if (raw === undefined) {
      sync({ settle: new Set([key]) })
      return
    }
    if (!interactive) return
    const result = commitCandidate(buildDraftMod(base, new Map([[key, raw]])), commitLabelFor(key))
    if (result === 'refused') {
      refuse({ key: TEXT_REFUSAL, label: commitLabelFor(key), fieldKey: key })
    } else {
      drafts.delete(key)
      pruneDrafts()
      rememberSavedStops([key])
      supersedeResets([key])
    }
    sync({ settle: new Set([key]) })
  }

  const composingAny = () => composingKeys.size > 0
    || [...editors.values()].some(({ editor }) => editor.composing())

  const endComposition = () => {
    if (!composingAny()) return
    const wasSettling = settling
    settling = true
    try {
      for (const [key, { editor, policy }] of editors) {
        if (!editor.composing()) continue
        editor.endComposition()
        drafts.set(key, domToFrame(editor.element, policy))
      }
      for (const key of [...composingKeys]) {
        const target = Array.from(root.querySelectorAll<HTMLElement>('[data-settings-key]'))
          .find((node) => node.dataset.settingsKey === key)
        target?.blur()
        composingKeys.delete(key)
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
          drafts.set(key, target.value)
        }
      }
    } finally {
      settling = wasSettling
    }
    pruneDrafts()
  }

  const settleText = () => {
    endComposition()
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !root.contains(active)) return
    const key = active.dataset.settingsKey
    if (key && drafts.has(key)) commitKey(key)
  }

  const structural = (
    label: string,
    mutate: (candidate: Mod) => boolean,
    key = `edit:${label}`,
  ): boolean => {
    if (disposed || !interactive || preview) return false
    settleText()
    if (disposed || !interactive) return false
    const candidate = cloneDetached(base) as Mod
    if (!mutate(candidate)) return false
    const result = commitCandidate(candidate, label)
    if (result === 'refused') refuse({ key, label, replay: mutate })
    else sendSave({ type: 'resolved', key })
    sync({ structural: true })
    return result === 'committed'
  }

  const onFlush = (event: Event) => {
    if (disposed) return
    endComposition()
    if (!drafts.size) return
    if (!interactive) {
      if (saveState.kind === 'refused') {
        event.preventDefault()
        sync({})
        return
      }
      drafts.clear()
      sync({ settle: 'all' })
      return
    }
    const keys = [...drafts.keys()]
    const label = keys.length === 1 ? commitLabelFor(keys[0]!) : 'Edit Mod settings'
    const result = commitCandidate(buildDraftMod(base, drafts), label)
    if (result === 'refused') {
      event.preventDefault()
      refuse({ key: TEXT_REFUSAL, label })
      sync({})
      return
    }
    for (const key of keys) drafts.delete(key)
    rememberSavedStops(keys)
    supersedeResets(keys)
    sync({ settle: 'all' })
  }

  const cancelInteractions = () => {
    for (const grip of grips) grip.cancel()
    for (const { editor } of editors.values()) editor.cancelInteraction()
  }

  const onDiscard = () => {
    if (disposed) return
    cancelInteractions()
    composingKeys.clear()
    drafts.clear()
    preview = null
    sendSave({ type: 'discard' })
    sync({ settle: 'all', force: true })
  }

  const TEXT_REFUSAL = 'text'
  let saveState: SaveState = SAVE_CLEAN
  let refusalReturn: HTMLElement | null = null
  let returnFocusPending = false
  const statusListeners = new Set<(status: SaveState['kind']) => void>()

  const failureBanner = element('div', 'e-callout e-callout--avoid mod-settings-error')
  failureBanner.setAttribute('role', 'alert')
  failureBanner.hidden = true
  const failureMark = element('span', 'e-callout__mark', failureBanner, '!')
  failureMark.setAttribute('aria-hidden', 'true')
  const failureBody = element('span', 'mod-settings-error__body', failureBanner)
  const failureText = element('span', 'mod-settings-error__text', failureBody)
  const failureActions = element('span', 'mod-settings-error__actions', failureBody)
  const failureButton = (className: string, text: string, tip: string, onPress: () => void) => {
    const button = element('button', className, failureActions, text)
    button.type = 'button'
    tips.push(attachModTooltip(button, tip))
    keepFocusOnPress(button)
    button.addEventListener('keydown', (event) => {
      if (!historyDirection(event)) event.stopPropagation()
    })
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      if (!button.disabled) onPress()
    })
    return button
  }

  const paintRefusal = (announce: boolean) => {
    if (saveState.kind !== 'refused') {
      if (failureBanner.hidden) return
      if (failureBanner.contains(document.activeElement)) returnFocusPending = true
      failureBanner.hidden = true
      failureText.textContent = ''
      delete root.dataset.modSettingsRefused
      return
    }
    const count = saveState.pending.length
    const words = count > 1 ? modSettingsWords.saveFailedCount(count) : modSettingsWords.saveFailed
    if (announce || failureText.textContent !== words) {
      failureText.textContent = ''
      failureText.textContent = words
    }
    root.dataset.modSettingsRefused = 'true'
    failureBanner.hidden = false
  }

  const sendSave = (event: SaveEvent) => {
    const before = saveState
    saveState = saveTransition(saveState, event)
    if (saveState === before) return
    paintRefusal(event.type === 'refused')
    if (saveState.kind !== before.kind) {
      for (const listener of [...statusListeners]) listener(saveState.kind)
      notifySettingsChange()
    }
  }

  function supersedeResets(keys: Iterable<string>): void {
    for (const key of keys) sendSave({ type: 'resolved', key: `reset:${key}` })
  }

  function refuse(refusal: Refusal): void {
    if (disposed || !interactive) return
    const active = document.activeElement
    const field = refusal.fieldKey === undefined ? undefined : findKey(refusal.fieldKey)
    if (field) refusalReturn = field
    else if (active instanceof HTMLElement && root.contains(active) && !failureBanner.contains(active)) {
      refusalReturn = active
    }
    sendSave({ type: 'refused', refusal })
  }

  const settleRefusals = () => {
    if (saveState.kind !== 'refused' || drafts.size > 0) return
    if (saveState.pending.some(({ key }) => key === TEXT_REFUSAL)) sendSave({ type: 'resolved', key: TEXT_REFUSAL })
  }

  const returnFocusAfterRefusal = () => {
    if (!returnFocusPending) return
    returnFocusPending = false
    const remembered = refusalReturn
    refusalReturn = null
    const sheet = root.closest<HTMLElement>('.mod-settings-popover')
    const target = focusReturnTarget(remembered, root, focusables, () => {
      if (sheet) return sheet
      if (!root.hasAttribute('tabindex')) root.tabIndex = -1
      return root
    })
    if (!target) return
    const editor = editors.get(target.dataset.settingsKey ?? '')?.editor
    if (editor?.element === target) editor.focus()
    else target.focus({ preventScroll: true })
  }

  const focusRefusal = () => {
    const target = [retryButton, discardButton].find((button) => focusable(button, root))
      ?? root.closest<HTMLElement>('.mod-settings-popover')
    target?.focus({ preventScroll: true })
  }

  const retryFailure = () => {
    if (disposed || !interactive || saveState.kind !== 'refused') return
    endComposition()
    const pending = saveState.pending
    const saved: string[] = []
    let structuralChanged = false
    let textResult: CommitResult | null = null
    for (const refusal of pending) {
      let result: CommitResult
      if (refusal.replay) {
        const candidate = cloneDetached(base) as Mod
        result = refusal.replay(candidate) ? commitCandidate(candidate, refusal.label) : 'same'
        if (result === 'committed') structuralChanged = true
      } else {
        if (textResult === null) {
          textResult = 'same'
          if (drafts.size) {
            const keys = [...drafts.keys()]
            const label = keys.length === 1 ? commitLabelFor(keys[0]!) : 'Edit Mod settings'
            textResult = commitCandidate(buildDraftMod(base, drafts), label)
            if (textResult !== 'refused') {
              for (const key of keys) drafts.delete(key)
              rememberSavedStops(keys)
              supersedeResets(keys)
            }
          }
        }
        result = textResult
      }
      if (result === 'refused') break
      saved.push(refusal.key)
    }
    sendSave({ type: 'retry', saved })
    if (saveState.kind === 'refused') paintRefusal(true)
    sync({ settle: 'all', structural: structuralChanged })
  }

  const discardFailure = () => {
    if (disposed) return
    onDiscard()
  }

  const retryButton = failureButton(
    'e-button mod-settings-error__retry',
    modSettingsWords.retry,
    modSettingsWords.retryTip,
    retryFailure,
  )
  const discardButton = failureButton(
    'e-button e-button--ghost mod-settings-error__discard',
    modSettingsWords.discard,
    modSettingsWords.discardTip,
    discardFailure,
  )

  const onFieldInput = (key: string, raw: string) => {
    if (disposed || !interactive) return
    drafts.set(key, raw)
    pruneDrafts()
    sync({})
  }

  const onFieldBlur = (key: string) => {
    if (disposed || settling) return
    commitKey(key)
  }

  const resetKey = (key: string) => {
    if (disposed || !interactive) return
    endComposition()
    drafts.delete(key)
    settleText()
    let committedCustom: boolean
    if (key === 'treatment') {
      committedCustom = customTreatment(base) !== null
    } else {
      const field = fieldFor(base, key)
      committedCustom = field !== undefined && projectFrame(field.frame, field) !== ''
    }
    if (committedCustom) {
      const candidate = cloneDetached(base) as Mod
      if (key === 'treatment') candidate.treatOverride = null
      else setFrame(candidate, key, '')
      const label = commitLabelFor(key)
      const replay = (next: Mod) => {
        if (key === 'treatment') next.treatOverride = null
        else setFrame(next, key, '')
        return true
      }
      if (commitCandidate(candidate, label) === 'refused') {
        refuse({ key: `reset:${key}`, label, replay })
        pruneDrafts()
        sync({ settle: new Set([key]) })
        return
      }
    }
    sendSave({ type: 'resolved', key: `reset:${key}` })
    pruneDrafts()
    sync({ settle: new Set([key]) })
    if (key === 'treatment') {
      if (treatmentExpanded) guideText?.focus({ preventScroll: true })
      else guideTrigger?.focus({ preventScroll: true })
    } else {
      editors.get(key)?.editor.focus()
    }
  }

  const tag = (node: HTMLElement, key: string) => {
    node.dataset.settingsKey = key
  }

  const resetButton = (key: string) => {
    const button = element('button', 'mod-row-reset')
    button.type = 'button'
    tips.push(attachModTooltip(
      button,
      key === 'treatment' ? modSettingsWords.resetGuideTip : modSettingsWords.resetTip,
    ))
    button.append(createModGlyphSvg('rotateCcw'))
    button.hidden = true
    tag(button, `reset:${key}`)
    keepFocusOnPress(button)
    button.addEventListener('keydown', (event) => event.stopPropagation())
    button.addEventListener('click', (event) => {
      event.stopPropagation()
      if (!button.disabled) resetKey(key)
    })
    return button
  }

  const bindText = (control: TextControl, key: string, singleLine: boolean) => {
    tag(control, key)
    control.spellcheck = !singleLine
    control.addEventListener('input', () => {
      if (composingKeys.has(key)) return
      onFieldInput(key, control.value)
    })
    control.addEventListener('blur', () => onFieldBlur(key))
    control.addEventListener('compositionstart', () => {
      composingKeys.add(key)
    })
    control.addEventListener('compositionend', () => {
      if (!composingKeys.delete(key)) return
      onFieldInput(key, control.value)
    })
    control.addEventListener('pointerdown', (event) => event.stopPropagation())
    control.addEventListener('keydown', (event) => {
      const native = event as KeyboardEvent
      if (!historyDirection(native)) native.stopPropagation()
      if (native.isComposing || composingKeys.has(key)) return
      const commitKeyPressed = singleLine
        ? native.key === 'Enter'
        : native.key === 'Enter' && (native.metaKey || native.ctrlKey)
      if (commitKeyPressed) {
        native.preventDefault()
        native.stopPropagation()
        control.blur()
      }
    })
  }

  const paintText = (control: TextControl, key: string, value: string, context: PaintContext) => {
    control.disabled = !interactive
    const reason = context.reasonFor(key)
    if (document.activeElement === control && reason === 'paint') return
    if (composingKeys.has(key)) return
    const display = drafts.get(key) ?? value
    if (control.value !== display) control.value = display
  }

  const editorFor = (
    parent: HTMLElement,
    key: string,
    viewFor: (context: View) => LiveEditorView | undefined,
    initialView: View,
  ) => {
    const initial = viewFor(initialView)!
    const editor = createLivePromptEditor(parent, {
      id: idFor(`prose:${key}`),
      initial,
      onInput: (raw) => onFieldInput(key, raw),
      onBlur: () => onFieldBlur(key),
    })
    tag(editor.element, key)
    tag(editor.restore, `restore:${key}`)
    editors.set(key, { editor, policy: initial.policy })
    return {
      editor,
      paint(context: PaintContext) {
        const next = viewFor(context.view)
        if (next) editor.update(next, context.reasonFor(key))
      },
      dispose() {
        if (editors.get(key)?.editor === editor) editors.delete(key)
        editor.dispose()
      },
    }
  }

  const section = (title: string | null, className = '') => {
    const wrapper = element('div', `mod-settings-section ${className}`.trim(), root)
    let heading: HTMLElement | null = null
    if (title) {
      heading = element('div', 'mod-settings-heading t-micro', wrapper, title)
      heading.setAttribute('role', 'heading')
      heading.setAttribute('aria-level', '3')
      heading.id = idFor(`heading:${title}`)
    }
    return { wrapper, heading }
  }

  const stepperSection = (
    title: string,
    options: Readonly<{
      min: number
      max: number
      off: boolean
      value: (mod: Mod) => number
      format: (value: number) => string
      stepLabels?: Readonly<{ minus: string; plus: string }>
      onChange: (value: number) => void
      after?: (stepper: MountedModPopoverStepper, mod: Mod) => void
    }>,
    className = '',
  ) => {
    const wrapper = element('div', `mod-settings-section ${className}`.trim(), root)
    const row = element('div', 'mod-settings-stepper-row', wrapper)
    const heading = element('div', 'mod-settings-heading t-micro', row, title)
    heading.setAttribute('role', 'heading')
    heading.setAttribute('aria-level', '3')
    const stepper = mountModPopoverStepper(row, {
      id: idFor(`stepper:${title}`),
      label: title,
      value: options.value(base),
      enabled: interactive,
      min: options.min,
      max: options.max,
      off: options.off,
      offLabel: modSettingsWords.smooth,
      formatValue: options.format,
      ...(options.stepLabels ? { stepLabels: options.stepLabels } : {}),
      onChange: options.onChange,
    })
    tag(stepper.minus, `stepper:${title}:minus`)
    tag(stepper.plus, `stepper:${title}:plus`)
    const controller: Controller = {
      element: wrapper,
      paint({ view }) {
        stepper.update({ value: options.value(view.mod), enabled: interactive && !preview })
        options.after?.(stepper, view.mod)
      },
      dispose() {
        stepper.dispose()
        wrapper.remove()
      },
    }
    sections.push(controller)
    return { wrapper, row, stepper }
  }

  type RowSpec = Readonly<{
    list: ListKind
    noun: 'prompt' | 'phrase'
    rank?: boolean
    tag?: (mod: Mod, id: string) => string
    titlePrefix?: (mod: Mod, id: string) => string
    padEnds?: boolean
    state?: (mod: Mod, id: string) => Readonly<{ text: string; tone: 'accent' | 'neutral' }> | null
    muted?: (mod: Mod, id: string) => boolean
    placeholder?: (name: string) => string
    titleOnly?: boolean
  }>

  const namesFor = (mod: Mod, list: ListKind): Map<string, string> => {
    let entries: Array<{ id: string; label: string }>
    if (list === 'rows') entries = mod.kind === 'matrix' ? mod.state.rows : []
    else if (list === 'cols') entries = mod.kind === 'matrix' ? mod.state.cols : []
    else {
      const ids = visualIds(mod, 'parts')
      entries = ids.map((id) => ({ id, label: partById(mod, id)?.label ?? '' }))
    }
    const counts = new Map<string, number>()
    for (const entry of entries) {
      const name = capWord(entry.label)
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return new Map(entries.map((entry, index) => {
      const name = capWord(entry.label)
      return [entry.id, (counts.get(name) ?? 0) > 1 ? `${name} ${index + 1}` : name]
    }))
  }

  const partRow = (id: string, spec: RowSpec, initialView: View, listId: string): Controller & { grip: SettingsGrip } => {
    const row = element('li', 'mod-script-row')
    row.dataset.modPartId = id
    if (spec.rank) row.dataset.hasRank = 'true'
    if (spec.titleOnly) row.dataset.titleOnly = 'true'
    const lead = element('div', 'mod-row-lead', row)
    const main = element('div', 'mod-row-main', row)
    const head = element('div', 'mod-row-head', main)
    const list = spec.list
    let currentName = namesFor(initialView.mod, list).get(id) ?? ''
    const grip = mountSettingsGrip({
      list,
      currentId: () => id,
      name: () => currentName,
      ids: () => visualIds(preview ?? base, list),
      rows: () => lists.get(listId)?.rows() ?? [],
      listElement: () => lists.get(listId)?.element ?? null,
      scroller,
      interactive: () => interactive && !disposed,
      canStart: () => !preview && !liftActive
        && !root.querySelector('.mod-token[data-dragging="true"]'),
      settle: settleText,
      submit: (partId, to) => movePart(list, partId, to),
      onLiftChange: (active) => {
        liftActive = active
      },
      describedBy: gripHint.id,
    })
    tag(grip.element, `grip:${list}:${id}`)
    grips.add(grip)
    lead.append(grip.element)
    const rank = spec.rank ? element('span', 'mod-row-rank t-micro', head) : null
    const positionTag = spec.tag ? element('span', 'mod-row-tag t-micro', head) : null
    positionTag?.setAttribute('aria-hidden', 'true')
    const title = element('input', 'e-edit mod-part-title', head)
    title.type = 'text'
    title.id = idFor(`label:${id}`)
    bindText(title, `label:${id}`, true)
    const fieldKey = `frame:${id}`
    const statePill = spec.state ? element('span', 'mod-row-state', head) : null
    const reset = spec.titleOnly ? null : resetButton(fieldKey)
    if (reset) head.append(reset)

    let ends: { lo: HTMLInputElement; hi: HTMLInputElement; hint: HTMLElement } | null = null
    if (spec.padEnds) {
      const box = element('div', 'mod-pad-ends', main)
      const lo = element('input', 'e-field', box)
      lo.type = 'text'
      const arrow = element('span', 'mod-pad-ends__arrow', box, '↔')
      arrow.setAttribute('aria-hidden', 'true')
      const hi = element('input', 'e-field', box)
      hi.type = 'text'
      bindText(lo, `pad-lo:${id}`, true)
      bindText(hi, `pad-hi:${id}`, true)
      const hint = element('div', 'mod-pad-hint', main)
      hint.id = idFor(`pad-hint:${id}`)
      hint.setAttribute('aria-live', 'polite')
      hint.hidden = true
      lo.setAttribute('aria-describedby', hint.id)
      hi.setAttribute('aria-describedby', hint.id)
      ends = { lo, hi, hint }
    }

    const proseView = (view: View): LiveEditorView | undefined => {
      const field = view.fields.get(fieldKey)
      if (!field) return undefined
      const name = namesFor(view.mod, list).get(id) ?? ''
      return {
        ...field,
        name: `${name} ${spec.noun}`,
        interactive,
        placeholder: spec.placeholder?.(name),
      }
    }
    const prose = spec.titleOnly ? null : editorFor(main, fieldKey, proseView, initialView)

    const paint = (context: PaintContext) => {
      const { view } = context
      const mod = view.mod
      const part = partById(mod, id)
      if (!part) return
      const names = namesFor(mod, list)
      currentName = names.get(id) ?? capWord(part.label)
      const prefixText = spec.titlePrefix?.(mod, id) ?? ''
      if (positionTag) setText(positionTag, spec.tag?.(mod, id) ?? '')
      setAttr(title, 'aria-label', `${prefixText}${currentName} title`)
      paintText(title, `label:${id}`, part.label, context)
      if (rank) {
        const index = visualIds(mod, 'parts').indexOf(id)
        setText(rank, index < 0 ? '' : `#${index + 1}`)
      }
      const state = spec.state?.(mod, id) ?? null
      if (statePill) {
        statePill.hidden = !state
        setText(statePill, state?.text ?? '')
        statePill.dataset.tone = state?.tone ?? 'neutral'
      }
      row.dataset.muted = String(spec.muted?.(mod, id) ?? false)
      if (reset) {
        const field = view.fields.get(fieldKey)
        reset.hidden = !field || projectFrame(field.frame, field) === ''
        reset.disabled = !interactive
        setAttr(reset, 'aria-label', `Reset ${currentName} ${spec.noun}`)
      }
      const axis = ends ? padAxisById(mod, id) : undefined
      if (ends && axis) {
        const position = padPositionOf(mod, id)
        setAttr(ends.lo, 'aria-label', `${position} low end`)
        setAttr(ends.hi, 'aria-label', `${position} high end`)
        paintText(ends.lo, `pad-lo:${id}`, axis.lo, context)
        paintText(ends.hi, `pad-hi:${id}`, axis.hi, context)
        const oneEnd = Boolean(axis.lo) !== Boolean(axis.hi)
        ends.hint.hidden = !oneEnd
        setText(ends.hint, oneEnd ? modSettingsWords.fillBothEnds : '')
      }
      prose?.paint(context)
      grip.update()
    }

    return {
      element: row,
      grip,
      paint,
      dispose() {
        grip.dispose()
        grips.delete(grip)
        prose?.dispose()
      },
    }
  }

  const partList = (
    parent: HTMLElement,
    heading: HTMLElement | null,
    listId: string,
    keysFor: (mod: Mod) => string[],
    spec: RowSpec,
    initialView: View,
  ) => {
    const listElement = element('ol', 'mod-script-list', parent)
    if (heading) listElement.setAttribute('aria-labelledby', heading.id)
    const rows = keyedChildren<ReturnType<typeof partRow>>(listElement)
    let current = initialView
    const create = (id: string) => partRow(id, spec, current, listId)
    lists.set(listId, {
      element: listElement,
      rows: () => rows.values().map((row) => row.element),
      reconcile(view) {
        current = view
        rows.sync(keysFor(view.mod), create)
      },
    })
    rows.sync(keysFor(initialView.mod), create)
    const controller: Controller = {
      element: listElement,
      paint(context) {
        for (const row of rows.values()) row.paint(context)
      },
      dispose() {
        rows.clear()
        lists.delete(listId)
      },
    }
    sections.push(controller)
  }

  const movePart = (list: ListKind, id: string, to: number): boolean => {
    const names = namesFor(base, list)
    const name = names.get(id) ?? ''
    const pad = base.kind === 'pad'
    const label = list === 'rows'
      ? 'Reorder Matrix rows'
      : list === 'cols'
        ? 'Reorder Matrix columns'
        : base.kind === 'order'
          ? 'Reorder priorities'
          : pad ? 'Swap Pad axes' : 'Reorder Mod parts'
    const committed = structural(
      label,
      (candidate) => moveModPart(candidate, list, id, to),
      `move:${++moveOrdinal}`,
    )
    if (!committed) return false
    const total = visualIds(base, list).length
    const grip = Array.from(grips).find((candidate) => candidate.element.dataset.settingsKey === `grip:${list}:${id}`)
    if (grip && root.contains(grip.element)) {
      grip.element.focus({ preventScroll: true })
      grip.element.scrollIntoView?.({ block: 'nearest' })
    }
    announce(pad ? `Moved ${name} to ${padPositionOf(base, id)}.` : `Moved ${name} to ${to + 1} of ${total}.`)
    return true
  }

  const overallSection = (key: 'order-frame' | 'mixer-frame', initialView: View) => {
    const wrapper = element('div', 'mod-settings-section mod-settings-section--overall', root)
    const head = element('div', 'mod-settings-section__head', wrapper)
    const heading = element('div', 'mod-settings-heading t-micro', head, modSettingsWords.prompt)
    heading.setAttribute('role', 'heading')
    heading.setAttribute('aria-level', '3')
    const reset = resetButton(key)
    reset.setAttribute('aria-label', 'Reset overall prompt')
    head.append(reset)
    const viewFor = (view: View): LiveEditorView | undefined => {
      const field = view.fields.get(key)
      return field ? { ...field, name: modSettingsWords.overallPrompt, interactive } : undefined
    }
    const prose = editorFor(wrapper, key, viewFor, initialView)
    sections.push({
      element: wrapper,
      paint(context) {
        const field = context.view.fields.get(key)
        reset.hidden = !field || projectFrame(field.frame, field) === ''
        reset.disabled = !interactive
        prose.paint(context)
      },
      dispose() {
        prose.dispose()
        wrapper.remove()
      },
    })
  }

  const stopNames = (parent: HTMLElement, initialView: View) => {
    const container = element('div', 'mod-settings-stops', parent)
    const rows = keyedChildren<Controller>(container)
    const create = (key: string) => {
      const index = Number(splitKey(key)[1])
      const row = element('div', 'mod-settings-stops__row')
      const position = element('span', 'mod-settings-stops__pos', row)
      position.setAttribute('aria-hidden', 'true')
      const input = element('input', 'e-field', row)
      input.type = 'text'
      input.placeholder = modSettingsWords.stopPlaceholder
      bindText(input, key, true)
      return {
        element: row,
        paint(context: PaintContext) {
          const mod = context.view.mod
          if (mod.kind !== 'slider' && mod.kind !== 'dial' && mod.kind !== 'filter') return
          const { steps, stops } = mod.state
          const label = `${Math.round(index / Math.max(1, steps) * 100)}%`
          setText(position, label)
          setAttr(input, 'aria-label', `Stop label at ${label}`)
          paintText(input, key, stops.length === steps + 1 ? stops[index] ?? '' : '', context)
        },
        dispose() {},
      }
    }
    const keysFor = (mod: Mod) => {
      if (mod.kind !== 'slider' && mod.kind !== 'dial' && mod.kind !== 'filter') return []
      const { steps } = mod.state
      return steps >= 2 ? Array.from({ length: steps + 1 }, (_, index) => `stop:${index}`) : []
    }
    lists.set('stops', {
      element: container,
      rows: () => rows.values().map((row) => row.element),
      reconcile: (view) => rows.sync(keysFor(view.mod), create),
    })
    rows.sync(keysFor(initialView.mod), create)
    sections.push({
      element: container,
      paint(context) {
        container.hidden = rows.keys().length === 0
        for (const row of rows.values()) row.paint(context)
      },
      dispose() {
        rows.clear()
      },
    })
  }

  const levelNames = (parent: HTMLElement, initialView: View) => {
    const container = element('div', 'mod-settings-levels', parent)
    const rows = keyedChildren<Controller>(container)
    const create = (key: string) => {
      const index = Number(splitKey(key)[1])
      const row = element('div', 'mod-settings-levels__row')
      const levelTag = element('span', 'mod-settings-levels__tag', row, String(index))
      levelTag.setAttribute('aria-hidden', 'true')
      const input = element('input', 'e-field', row)
      input.type = 'text'
      bindText(input, key, true)
      setAttr(input, 'aria-label', index === 0 ? 'Level 0 name, empty cells' : `Level ${index} name`)
      return {
        element: row,
        paint(context: PaintContext) {
          const mod = context.view.mod
          if (mod.kind !== 'matrix') return
          input.placeholder = index === 0
            ? 'none'
            : `${Math.round(index / Math.max(1, mod.state.steps - 1) * 100)}%`
          paintText(input, key, mod.state.stepNames[index] ?? '', context)
        },
        dispose() {},
      }
    }
    const keysFor = (mod: Mod) => (mod.kind === 'matrix'
      ? Array.from({ length: mod.state.steps }, (_, index) => `matrix-step:${index}`)
      : [])
    lists.set('levels', {
      element: container,
      rows: () => rows.values().map((row) => row.element),
      reconcile: (view) => rows.sync(keysFor(view.mod), create),
    })
    rows.sync(keysFor(initialView.mod), create)
    sections.push({
      element: container,
      paint(context) {
        for (const row of rows.values()) row.paint(context)
      },
      dispose() {
        rows.clear()
      },
    })
  }

  const partKeys = (mod: Mod) => visualIds(mod, 'parts')

  const stopsStepper = () => stepperSection(modSettingsWords.stops, {
    min: 2,
    max: 10,
    off: true,
    value: (mod) => (mod.kind === 'slider' || mod.kind === 'dial' || mod.kind === 'filter' ? mod.state.steps : 0),
    format: (steps) => String(steps + 1),
    onChange: (steps) => {
      structural('Set Mod stops', (candidate) => {
        if (candidate.kind === 'slider' || candidate.kind === 'dial') {
          candidate.state.steps = steps
          candidate.state.stops = resizeStopNames(candidate.state.stops, steps, stopMemory)
          candidate.state.items.forEach((item) => { item.v = snap(item.v, steps) })
          return true
        }
        if (candidate.kind === 'filter') {
          candidate.state.steps = steps
          candidate.state.stops = resizeStopNames(candidate.state.stops, steps, stopMemory)
          candidate.state.lanes.forEach((lane) => {
            Object.assign(lane, settleFilterBand(lane.mode, lane.lo, lane.hi, steps))
          })
          return true
        }
        return false
      })
    },
  })

  const promptRows: RowSpec = { list: 'parts', noun: 'prompt' }

  const buildLayout = (view: View) => {
    const mod = view.mod
    switch (mod.kind) {
      case 'slider':
      case 'dial':
      case 'filter': {
        const prompts = section(modSettingsWords.prompts)
        partList(prompts.wrapper, prompts.heading, 'parts', partKeys, promptRows, view)
        const stops = stopsStepper()
        stopNames(stops.wrapper, view)
        break
      }
      case 'count': {
        const prompts = section(modSettingsWords.prompts)
        partList(prompts.wrapper, prompts.heading, 'parts', partKeys, promptRows, view)
        modeSection()
        const scale = stepperSection(modSettingsWords.scaleMax, {
          min: 2,
          max: 10,
          off: false,
          value: (current) => (current.kind === 'count' ? current.state.steps : 2),
          format: (steps) => String(steps),
          stepLabels: { minus: modSettingsWords.lowerScaleMax, plus: modSettingsWords.raiseScaleMax },
          onChange: (steps) => {
            structural('Set Count steps', (candidate) => (
              candidate.kind === 'count' && setCountScale(candidate, steps, countShares)
            ))
          },
          after: (_stepper, current) => {
            scale.wrapper.hidden = current.kind === 'count' && current.state.mode === 'number'
          },
        })
        break
      }
      case 'switch': {
        const prompts = section(modSettingsWords.prompts)
        partList(prompts.wrapper, prompts.heading, 'parts', partKeys, {
          list: 'parts',
          noun: 'prompt',
          state: (current, id) => {
            if (current.kind !== 'switch') return null
            const on = current.state.items.find((item) => item.id === id)?.on ?? false
            return on
              ? { text: modSettingsWords.on, tone: 'accent' }
              : { text: modSettingsWords.off, tone: 'neutral' }
          },
          muted: (current, id) => current.kind === 'switch'
            && !current.state.items.find((item) => item.id === id)?.on,
        }, view)
        break
      }
      case 'select': {
        const prompts = section(modSettingsWords.prompts)
        partList(prompts.wrapper, prompts.heading, 'parts', partKeys, {
          list: 'parts',
          noun: 'prompt',
          state: (current, id) => (current.kind === 'select'
            && current.state.options[current.state.picked]?.id === id
            ? { text: modSettingsWords.picked, tone: 'accent' }
            : null),
          muted: (current, id) => current.kind === 'select'
            && current.state.options[current.state.picked]?.id !== id,
          placeholder: (name) => `Write prompt for ${name}…`,
        }, view)
        break
      }
      case 'order': {
        overallSection('order-frame', view)
        const items = section(modSettingsWords.items)
        partList(items.wrapper, items.heading, 'parts', partKeys, {
          list: 'parts',
          noun: 'phrase',
          rank: true,
        }, view)
        break
      }
      case 'mixer': {
        overallSection('mixer-frame', view)
        const channels = section(modSettingsWords.channels)
        partList(channels.wrapper, channels.heading, 'parts', partKeys, { list: 'parts', noun: 'phrase' }, view)
        break
      }
      case 'pad': {
        const axes = section(modSettingsWords.axes)
        partList(axes.wrapper, axes.heading, 'parts', partKeys, {
          list: 'parts',
          noun: 'prompt',
          tag: (current, id) => padPositionOf(current, id),
          titlePrefix: (current, id) => `${padPositionOf(current, id)} `,
          padEnds: true,
        }, view)
        stepperSection(modSettingsWords.gridStops, {
          min: 2,
          max: 10,
          off: true,
          value: (current) => (current.kind === 'pad' ? current.state.axes.x.steps : 0),
          format: (steps) => `${steps + 1}×${steps + 1}`,
          onChange: (steps) => {
            structural('Set Pad stops', (candidate) => {
              if (candidate.kind !== 'pad') return false
              for (const axisName of ['x', 'y'] as const) {
                candidate.state.axes[axisName].steps = steps
                candidate.state.v[axisName] = snap(candidate.state.v[axisName], steps)
              }
              return true
            })
          },
          after: (stepper, current) => {
            if (current.kind !== 'pad') return
            const { x, y } = current.state.axes
            const readout = stepper.element.querySelector<HTMLElement>('.val')
            if (x.steps === y.steps) {
              stepper.element.removeAttribute('aria-description')
              return
            }
            const side = (steps: number) => (steps < 2 ? modSettingsWords.smooth : String(steps + 1))
            if (readout) setText(readout, `${side(x.steps)}×${side(y.steps)}`)
            setAttr(stepper.element, 'aria-description', modSettingsWords.unevenGrid)
          },
        })
        break
      }
      case 'radar': {
        const readoutSection = element('div', 'mod-settings-section mod-settings-section--readout', root)
        const readout = element('div', 'mod-radar-readout', readoutSection)
        sections.push({
          element: readoutSection,
          paint({ view: current }) {
            const text = readModContext(current.mod).sentences[0]?.text ?? ''
            setText(readout, text)
            setAttr(readout, 'title', text)
          },
          dispose() {
            readoutSection.remove()
          },
        })
        const axes = section(modSettingsWords.axes)
        partList(axes.wrapper, axes.heading, 'parts', partKeys, { list: 'parts', noun: 'phrase' }, view)
        stepperSection(modSettingsWords.snapRings, {
          min: 2,
          max: 10,
          off: true,
          value: (current) => (current.kind === 'radar' ? current.state.steps : 0),
          format: (steps) => String(steps),
          onChange: (steps) => {
            structural('Set Mod stops', (candidate) => {
              if (candidate.kind !== 'radar') return false
              candidate.state.steps = steps
              candidate.state.axes.forEach((axis) => { axis.v = snap(axis.v, steps) })
              return true
            })
          },
        })
        break
      }
      case 'matrix': {
        const levels = stepperSection(modSettingsWords.levels, {
          min: 2,
          max: 5,
          off: false,
          value: (current) => (current.kind === 'matrix' ? current.state.steps : 2),
          format: (steps) => String(steps),
          onChange: (steps) => {
            structural('Set Matrix stops', (candidate) => {
              if (candidate.kind !== 'matrix') return false
              candidate.state.steps = steps
              candidate.state.stepNames = resizeLevelNames(candidate.state.stepNames, steps, stopMemory)
              candidate.state.cells.forEach((row) => row.forEach((cell, index) => {
                row[index] = Math.min(cell, steps - 1)
              }))
              return true
            })
          },
        })
        levelNames(levels.wrapper, view)
        const rows = section(modSettingsWords.rows)
        partList(rows.wrapper, rows.heading, 'rows', (current) => visualIds(current, 'rows'), {
          list: 'rows',
          noun: 'prompt',
          titleOnly: true,
          titlePrefix: () => 'Row ',
        }, view)
        const cols = section(modSettingsWords.columns)
        partList(cols.wrapper, cols.heading, 'cols', (current) => visualIds(current, 'cols'), {
          list: 'cols',
          noun: 'prompt',
          titleOnly: true,
          titlePrefix: () => 'Column ',
        }, view)
        break
      }
    }
    guideSection()
  }

  function modeSection() {
    const wrapper = element('div', 'mod-settings-section', root)
    const row = element('div', 'mod-settings-stepper-row', wrapper)
    const heading = element('div', 'mod-settings-heading t-micro', row, modSettingsWords.mode)
    heading.setAttribute('role', 'heading')
    heading.setAttribute('aria-level', '3')
    const group = element('div', 'e-segmented mod-settings-mode', row)
    group.setAttribute('role', 'radiogroup')
    group.setAttribute('aria-label', modSettingsWords.mode)
    const words: Record<CountMode, string> = {
      number: modSettingsWords.number,
      percent: modSettingsWords.percent,
      ratio: modSettingsWords.ratio,
    }
    const choose = (mode: CountMode) => {
      structural('Change count mode', (candidate) => (
        candidate.kind === 'count' && setCountMode(candidate, mode)
      ))
      radios.get(mode)?.focus({ preventScroll: true })
    }
    const radios = new Map<CountMode, HTMLButtonElement>()
    for (const mode of COUNT_MODES) {
      const radio = element('button', 'e-segmented__option', group, words[mode])
      radio.type = 'button'
      radio.setAttribute('role', 'radio')
      tips.push(attachModTooltip(radio, modSettingsWords.countModeTips[mode]))
      tag(radio, `mode:${mode}`)
      radio.addEventListener('click', (event) => {
        event.stopPropagation()
        if (!radio.disabled) choose(mode)
      })
      radio.addEventListener('keydown', (event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return
        const index = COUNT_MODES.indexOf(mode)
        let next: CountMode | null = null
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
          next = COUNT_MODES[(index + 1) % COUNT_MODES.length]!
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
          next = COUNT_MODES[(index - 1 + COUNT_MODES.length) % COUNT_MODES.length]!
        } else if (event.key === 'Home') {
          next = COUNT_MODES[0]!
        } else if (event.key === 'End') {
          next = COUNT_MODES[COUNT_MODES.length - 1]!
        }
        event.stopPropagation()
        if (!next) return
        event.preventDefault()
        if (!radio.disabled) choose(next)
      })
      radios.set(mode, radio)
    }
    sections.push({
      element: wrapper,
      paint({ view }) {
        const current = view.mod.kind === 'count' ? view.mod.state.mode : 'number'
        for (const [mode, radio] of radios) {
          const checked = mode === current
          setAttr(radio, 'aria-checked', String(checked))
          radio.tabIndex = checked ? 0 : -1
          radio.disabled = !interactive || Boolean(preview)
        }
      },
      dispose() {
        wrapper.remove()
      },
    })
  }

  let guideTrigger: HTMLButtonElement | null = null
  let guideText: HTMLTextAreaElement | null = null
  let guideBody: HTMLElement | null = null
  let lastGuideWidth = -1

  const fitGuide = () => {
    const text = guideText
    if (!text || !guideBody || guideBody.hidden || !text.isConnected) return
    const outer = scroller()
    const scrollTop = outer?.scrollTop
    text.style.height = 'auto'
    const height = text.scrollHeight + text.offsetHeight - text.clientHeight
    if (height > 0) text.style.height = `${height}px`
    if (outer && scrollTop !== undefined && outer.scrollTop !== scrollTop) outer.scrollTop = scrollTop
  }

  function guideSection() {
    const wrapper = element('div', 'mod-settings-section mod-guide', root)
    const head = element('div', 'mod-guide-head', wrapper)
    const headingWrap = element('div', 'mod-guide-heading', head)
    headingWrap.setAttribute('role', 'heading')
    headingWrap.setAttribute('aria-level', '3')
    const trigger = element('button', 'mod-guide-trigger', headingWrap)
    trigger.type = 'button'
    trigger.id = idFor('guide-trigger')
    tag(trigger, 'guide-trigger')
    element('span', 'mod-guide-label t-micro', trigger, modSettingsWords.aiGuide)
    const dot = element('span', 'mod-guide-dot', trigger)
    dot.setAttribute('aria-hidden', 'true')
    const chevron = element('span', 'mod-guide-chevron', trigger)
    chevron.setAttribute('aria-hidden', 'true')
    chevron.append(createModGlyphSvg('chevron'))
    const reset = element('button', 'mod-guide-reset t-label', head, modSettingsWords.reset)
    reset.type = 'button'
    reset.setAttribute('aria-label', 'Reset AI guide')
    tips.push(attachModTooltip(reset, modSettingsWords.resetGuideTip))
    tag(reset, 'reset:treatment')
    keepFocusOnPress(reset)
    reset.addEventListener('keydown', (event) => event.stopPropagation())
    reset.addEventListener('click', (event) => {
      event.stopPropagation()
      if (!reset.disabled) resetKey('treatment')
    })
    const body = element('div', 'mod-guide-body', wrapper)
    body.id = idFor('guide-body')
    body.setAttribute('role', 'region')
    body.setAttribute('aria-labelledby', trigger.id)
    trigger.setAttribute('aria-controls', body.id)
    const text = element('textarea', 'e-field e-field--prose mod-guide-text', body)
    text.rows = 1
    text.setAttribute('aria-label', modSettingsWords.aiGuide)
    bindText(text, 'treatment', false)
    text.addEventListener('input', fitGuide)
    tips.push(attachModTooltip(
      trigger,
      () => (treatmentExpanded ? modSettingsWords.hideGuideTip : modSettingsWords.showGuideTip),
    ))
    trigger.addEventListener('pointerdown', (event) => event.stopPropagation())
    trigger.addEventListener('keydown', (event) => event.stopPropagation())
    trigger.addEventListener('click', (event) => {
      event.stopPropagation()
      if (trigger.disabled) return
      if (treatmentExpanded && drafts.has('treatment')) commitKey('treatment')
      treatmentExpanded = !treatmentExpanded
      sync({})
    })
    guideTrigger = trigger
    guideText = text
    guideBody = body
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const width = entries[entries.length - 1]?.contentRect.width ?? -1
        if (width === lastGuideWidth) return
        lastGuideWidth = width
        fitGuide()
      })
      resizeObserver.observe(body)
    }
    sections.push({
      element: wrapper,
      paint(context) {
        const { view } = context
        const custom = customTreatment(view.mod) !== null
        setAttr(trigger, 'aria-expanded', String(treatmentExpanded))
        trigger.disabled = !interactive
        body.hidden = !treatmentExpanded
        dot.hidden = !custom
        reset.hidden = !custom
        reset.disabled = !interactive
        const before = text.value
        paintText(text, 'treatment', treatment(view.mod), context)
        if (text.value !== before) fitGuide()
      },
      dispose() {
        wrapper.remove()
      },
    })
  }

  const focusables = () => Array.from(root.querySelectorAll<HTMLElement>('[data-settings-key]'))

  const findKey = (key: string) => focusables().find((node) => node.dataset.settingsKey === key)

  const captureFocus = (): FocusCapture | null => {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || !root.contains(active)) return null
    const owner = active.closest<HTMLElement>('[data-settings-key]')
    if (!owner) return null
    const key = owner.dataset.settingsKey!
    let list: FocusCapture['list']
    for (const [name, entry] of lists) {
      const index = entry.rows().findIndex((row) => row.contains(owner))
      if (index >= 0) list = { name, index }
    }
    if (owner instanceof HTMLInputElement || owner instanceof HTMLTextAreaElement) {
      return {
        key,
        element: owner,
        list,
        selection: {
          start: owner.selectionStart ?? owner.value.length,
          end: owner.selectionEnd ?? owner.value.length,
          direction: owner.selectionDirection ?? 'none',
        },
      }
    }
    const editor = editors.get(key)?.editor
    return { key, element: owner, list, caret: editor?.bookmark() ?? undefined }
  }

  const restoreFocus = (capture: FocusCapture) => {
    const active = document.activeElement
    if (capture.element.isConnected && active === capture.element && !capture.element.matches(':disabled')) return
    let target = findKey(capture.key)
    if (target?.matches(':disabled')) {
      const [kind, name] = splitKey(capture.key)
      if (kind === 'stepper') {
        const partner = name.endsWith(':minus') ? name.replace(/:minus$/, ':plus') : name.replace(/:plus$/, ':minus')
        target = findKey(`stepper:${partner}`)
      }
      if (target?.matches(':disabled')) target = undefined
    }
    if (!target && capture.list) {
      const rows = lists.get(capture.list.name)?.rows() ?? []
      const row = rows[capture.list.index] ?? rows[capture.list.index - 1]
      target = row?.querySelector<HTMLElement>('[data-settings-key]:not(:disabled)') ?? undefined
    }
    if (!target) target = guideTrigger ?? undefined
    if (!target || target.matches(':disabled')) return
    if (target === document.activeElement) return
    const wasSettling = settling
    settling = true
    try {
      const editor = editors.get(target.dataset.settingsKey ?? '')?.editor
      if (editor && editor.element === target) {
        editor.focus(capture.key === target.dataset.settingsKey ? capture.caret : undefined)
        return
      }
      target.focus({ preventScroll: true })
      if (capture.selection && capture.key === target.dataset.settingsKey
        && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        target.setSelectionRange(capture.selection.start, capture.selection.end, capture.selection.direction)
      }
    } finally {
      settling = wasSettling
    }
  }

  type SyncOptions = Readonly<{
    settle?: ReadonlySet<string> | 'all'
    external?: boolean
    structural?: boolean
    force?: boolean
    preview?: boolean
  }>

  function sync(options: SyncOptions) {
    if (disposed) return
    const view = makeView()
    const key = modSettingsStructuralKey(view.mod, interactive)
    const structuralChange = key !== renderedKey
    if (structuralChange && renderedKey) {
      for (const grip of grips) grip.cancel()
    }
    const ownsFocus = root.contains(document.activeElement)
    const capture = !options.preview && ownsFocus && (structuralChange || options.external || options.settle)
      ? captureFocus()
      : null
    const outer = !options.preview && (structuralChange || options.external) ? scroller() : null
    const scrollTop = outer?.scrollTop
    renderedKey = key
    if (structuralChange) for (const list of lists.values()) list.reconcile(view)
    const settle = options.settle
    const reasonFor = (field: string): Reason => {
      if (drafts.has(field)) return 'paint'
      if (settle === 'all' || settle?.has(field) || options.external || options.force) return 'settle'
      return 'paint'
    }
    const context: PaintContext = { view, reasonFor }
    settleRefusals()
    retryButton.disabled = !interactive
    discardButton.disabled = !interactive
    for (const controller of sections) controller.paint(context)
    if (!options.preview) fitGuide()
    if (outer && scrollTop !== undefined) {
      outer.scrollTop = Math.min(scrollTop, Math.max(0, outer.scrollHeight - outer.clientHeight))
    }
    if (capture) restoreFocus(capture)
    returnFocusAfterRefusal()
    publishDirty()
  }

  root.classList.add('mod-settings-studio')
  root.addEventListener(MOD_SETTINGS_FLUSH_EVENT, onFlush)
  root.addEventListener(MOD_SETTINGS_DISCARD_EVENT, onDiscard)
  const releaseUnsentText = holdUnsentText(() => saveState.kind === 'refused' ? [...drafts.values()] : [])
  const unregister = registerSettings(root, {
    dirty: () => drafts.size > 0,
    interactive: () => interactive && !disposed,
    composing: composingAny,
    cancelDrag: () => {
      let consumed = false
      for (const grip of grips) if (grip.cancel()) consumed = true
      if (root.querySelector('.mod-token[data-dragging="true"]')) consumed = true
      for (const { editor } of editors.values()) editor.cancelInteraction()
      return consumed
    },
    cancelFaceGesture: () => context.cancelFaceGesture?.(),
    resync: () => context.resync?.(),
    refused: () => saveState.kind === 'refused',
    focusRefusal,
    onStatus: (listener) => {
      statusListeners.add(listener)
      return () => {
        statusListeners.delete(listener)
      }
    },
  })

  const initialView = makeView()
  buildLayout(initialView)
  root.append(failureBanner, gripHint, status)
  renderedKey = modSettingsStructuralKey(initialView.mod, interactive)
  sync({})

  const focusInitial = () => {
    if (!interactive) return
    if (root.dataset.focusTreatment === 'true' && guideText && !guideText.disabled) {
      guideText.focus({ preventScroll: true })
      const reveal = () => {
        revealFrame = null
        if (disposed) return
        fitGuide()
        guideText?.closest<HTMLElement>('.mod-settings-section')?.scrollIntoView?.({ block: 'nearest' })
      }
      if (typeof window.requestAnimationFrame === 'function') revealFrame = window.requestAnimationFrame(reveal)
      else reveal()
      return
    }
    let key: string | undefined
    switch (base.kind) {
      case 'select':
        key = `frame:${base.state.options[base.state.picked]?.id ?? ''}`
        break
      case 'order':
        key = 'order-frame'
        break
      case 'mixer':
        key = 'mixer-frame'
        break
      case 'radar':
        key = `frame:${base.state.axes[0]?.id ?? ''}`
        break
      case 'pad':
        key = `frame:${base.state.axes.x.id}`
        break
      case 'matrix': {
        ;(findKey('matrix-step:1') ?? findKey('matrix-step:0'))?.focus({ preventScroll: true })
        return
      }
      default:
        key = `frame:${visualIds(base, 'parts')[0] ?? ''}`
    }
    const editor = (key ? editors.get(key)?.editor : undefined) ?? editors.values().next().value?.editor
    editor?.focus({ anchor: Number.MAX_SAFE_INTEGER, focus: Number.MAX_SAFE_INTEGER })
  }
  focusInitial()

  return {
    update(next) {
      if (disposed) return
      const previous = base
      const incoming = cloneDetached(next.mod) as Mod
      const changed = JSON.stringify(incoming) !== JSON.stringify(previous)
      const wasInteractive = interactive
      base = incoming
      baseRevision += 1
      interactive = next.interactive
      if (changed) preview = null
      if (wasInteractive !== interactive) {
        cancelInteractions()
        preview = null
        if (saveState.kind === 'refused') {
          endComposition()
        } else {
          composingKeys.clear()
          drafts.clear()
        }
      }
      pruneStale(previous)
      pruneDrafts()
      sync({ external: changed || wasInteractive !== interactive })
    },
    preview(mod) {
      if (disposed) return
      if (mod === null) {
        if (!preview) return
        preview = null
        sync({ preview: true })
        return
      }
      if (!interactive) return
      preview = cloneDetached(mod) as Mod
      sync({ preview: true })
    },
    dispose() {
      if (disposed) return
      disposed = true
      unregister()
      releaseUnsentText()
      root.removeEventListener(MOD_SETTINGS_FLUSH_EVENT, onFlush)
      root.removeEventListener(MOD_SETTINGS_DISCARD_EVENT, onDiscard)
      if (revealFrame !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(revealFrame)
      }
      revealFrame = null
      resizeObserver?.disconnect()
      resizeObserver = null
      for (const controller of sections) controller.dispose()
      sections.length = 0
      for (const grip of grips) grip.dispose()
      grips.clear()
      for (const { editor } of editors.values()) editor.dispose()
      editors.clear()
      lists.clear()
      drafts.clear()
      composingKeys.clear()
      domIds.clear()
      if (saveState.kind !== 'clean') for (const listener of [...statusListeners]) listener('clean')
      saveState = SAVE_CLEAN
      statusListeners.clear()
      for (const dispose of tips) dispose()
      tips.length = 0
      delete root.dataset.modSettingsRefused
      root.classList.remove('mod-settings-studio')
      root.replaceChildren()
    },
  }
}
