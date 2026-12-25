import { DESIGN_TIMING_MS } from '../../ui/tokens'

export type ModTooltipLabel = string | (() => string)

type Attached = {
  label: ModTooltipLabel
  dispose: () => void
}

type Shown = {
  target: HTMLElement
  tip: HTMLSpanElement
  id: string
  stop: () => void
}

const VIEWPORT_INSET_PX = 8
const EXIT_GRACE_MS = 50

const attached = new WeakMap<HTMLElement, Attached>()
const watchedDocuments = new WeakSet<Document>()
let shown: Shown | null = null
let nextId = 0
let keyboardIntent = false

function watchInput(doc: Document): void {
  if (watchedDocuments.has(doc)) return
  watchedDocuments.add(doc)
  doc.addEventListener('keydown', () => { keyboardIntent = true }, true)
  doc.addEventListener('pointerdown', () => { keyboardIntent = false }, true)
}

function readLabel(label: ModTooltipLabel): string {
  return (typeof label === 'function' ? label() : label).trim()
}

function unavailable(target: HTMLElement): boolean {
  if (!target.isConnected) return true
  if ((target as HTMLButtonElement).disabled) return true
  if (target.getAttribute('aria-disabled') === 'true') return true
  return target.closest('[hidden], [inert]') !== null
}

function focusVisible(target: HTMLElement): boolean {
  try {
    return target.matches(':focus-visible')
  } catch {
    return false
  }
}

function destinationFor(target: HTMLElement): HTMLElement {
  for (let node = target.parentElement; node; node = node.parentElement) {
    const layer = node.querySelector<HTMLElement>(':scope > [data-eido-floating-destination]')
    if (layer) return layer
  }
  return target.ownerDocument.body
}

function describe(target: HTMLElement, id: string, on: boolean): void {
  const ids = (target.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(value => value && value !== id)
  if (on) ids.push(id)
  if (ids.length) target.setAttribute('aria-describedby', ids.join(' '))
  else target.removeAttribute('aria-describedby')
}

function place(target: HTMLElement, tip: HTMLElement): void {
  const view = target.ownerDocument.defaultView ?? window
  const bounds = target.getBoundingClientRect()
  const tipBounds = tip.getBoundingClientRect()
  const halfWidth = tipBounds.width / 2
  const preferred = bounds.left + bounds.width / 2
  const left = Math.max(
    VIEWPORT_INSET_PX + halfWidth,
    Math.min(view.innerWidth - VIEWPORT_INSET_PX - halfWidth, preferred),
  )
  const above = bounds.top - tipBounds.height - VIEWPORT_INSET_PX >= VIEWPORT_INSET_PX
  tip.dataset.side = above ? 'above' : 'below'
  tip.style.left = `${left}px`
  tip.style.top = `${above ? bounds.top : bounds.bottom}px`
}

export function hideModTooltip(immediate = false): void {
  const current = shown
  if (!current) return
  shown = null
  current.stop()
  describe(current.target, current.id, false)
  const { tip } = current
  if (immediate) {
    tip.remove()
    return
  }
  tip.dataset.state = 'exiting'
  tip.setAttribute('aria-hidden', 'true')
  const view = tip.ownerDocument.defaultView ?? window
  const done = () => tip.remove()
  tip.addEventListener('transitionend', done, { once: true })
  const reduced = tip.ownerDocument.documentElement.dataset.reducedMotion === 'true'
  view.setTimeout(done, (reduced ? DESIGN_TIMING_MS.reducedFade : DESIGN_TIMING_MS.exit) + EXIT_GRACE_MS)
}

function show(target: HTMLElement, label: string): void {
  if (shown?.target === target) {
    shown.tip.textContent = label
    return
  }
  hideModTooltip(true)
  const doc = target.ownerDocument
  const view = doc.defaultView ?? window
  const id = `e-mod-tooltip-${++nextId}`
  const tip = doc.createElement('span')
  tip.id = id
  tip.className = /[.!?…]$/.test(label) ? 'e-tooltip e-tooltip--sentence' : 'e-tooltip'
  tip.setAttribute('role', 'tooltip')
  tip.dataset.state = 'entering'
  tip.dataset.side = 'above'
  tip.textContent = label
  destinationFor(target).append(tip)
  place(target, tip)
  describe(target, id, true)

  let frame: number | null = null
  if (typeof view.requestAnimationFrame === 'function') {
    frame = view.requestAnimationFrame(() => {
      frame = null
      if (tip.dataset.state === 'entering') tip.dataset.state = 'entered'
    })
  } else {
    tip.dataset.state = 'entered'
  }

  const onScroll = () => hideModTooltip()
  const watch = typeof MutationObserver === 'function'
    ? new MutationObserver(() => {
      if (unavailable(target)) hideModTooltip(!target.isConnected)
    })
    : null
  watch?.observe(doc.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['disabled', 'hidden', 'inert', 'aria-disabled'],
  })
  view.addEventListener('scroll', onScroll, true)
  view.addEventListener('blur', onScroll)

  shown = {
    target,
    tip,
    id,
    stop: () => {
      if (frame !== null) view.cancelAnimationFrame?.(frame)
      watch?.disconnect()
      view.removeEventListener('scroll', onScroll, true)
      view.removeEventListener('blur', onScroll)
    },
  }
}

export function attachModTooltip(target: HTMLElement, label: ModTooltipLabel): () => void {
  const existing = attached.get(target)
  if (existing) {
    existing.label = label
    if (shown?.target === target) {
      const text = readLabel(label)
      if (text) shown.tip.textContent = text
      else hideModTooltip()
    }
    return existing.dispose
  }

  const view = target.ownerDocument.defaultView ?? window
  const title = target.getAttribute('title')
  if (title !== null) target.removeAttribute('title')

  let timer: number | null = null
  let pointerFocus = false
  watchInput(target.ownerDocument)

  const cancel = () => {
    if (timer !== null) view.clearTimeout(timer)
    timer = null
  }
  const schedule = () => {
    cancel()
    timer = view.setTimeout(() => {
      timer = null
      const record = attached.get(target)
      if (!record || unavailable(target)) return
      const text = readLabel(record.label)
      if (text) show(target, text)
    }, DESIGN_TIMING_MS.intent)
  }
  const hide = () => {
    cancel()
    if (shown?.target === target) hideModTooltip()
  }

  const onPointerEnter = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return
    schedule()
  }
  const onPointerDown = () => {
    pointerFocus = true
    hide()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    pointerFocus = false
    if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') hide()
  }
  const onFocus = () => {
    if (!pointerFocus && (keyboardIntent || focusVisible(target))) schedule()
  }
  const onBlur = () => {
    pointerFocus = false
    hide()
  }

  target.addEventListener('pointerenter', onPointerEnter)
  target.addEventListener('pointerleave', hide)
  target.addEventListener('pointerdown', onPointerDown)
  target.addEventListener('click', hide)
  target.addEventListener('keydown', onKeyDown)
  target.addEventListener('focus', onFocus)
  target.addEventListener('blur', onBlur)

  const record: Attached = {
    label,
    dispose: () => {
      if (attached.get(target) !== record) return
      attached.delete(target)
      cancel()
      if (shown?.target === target) hideModTooltip(true)
      target.removeEventListener('pointerenter', onPointerEnter)
      target.removeEventListener('pointerleave', hide)
      target.removeEventListener('pointerdown', onPointerDown)
      target.removeEventListener('click', hide)
      target.removeEventListener('keydown', onKeyDown)
      target.removeEventListener('focus', onFocus)
      target.removeEventListener('blur', onBlur)
      if (title !== null && !target.hasAttribute('title')) target.setAttribute('title', title)
    },
  }
  attached.set(target, record)
  return record.dispose
}

export function modTooltipLabel(target: HTMLElement): string | null {
  const record = attached.get(target)
  return record ? readLabel(record.label) : null
}
