import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'

export type FloatingDismissReason = 'escape' | 'outside' | 'tab' | 'superseded'

type ActiveFloatingLayer = {
  token: symbol
  dismiss: (reason: FloatingDismissReason) => void
}

const activeFloatingLayers = new Map<HTMLElement, ActiveFloatingLayer>()

function claimFloatingLayer(
  owner: HTMLElement,
  token: symbol,
  dismiss: (reason: FloatingDismissReason) => void,
): void {
  const activeFloatingLayer = activeFloatingLayers.get(owner)
  if (activeFloatingLayer && activeFloatingLayer.token !== token) {
    activeFloatingLayer.dismiss('superseded')
  }
  activeFloatingLayers.set(owner, { token, dismiss })
}

function releaseFloatingLayer(owner: HTMLElement, token: symbol): void {
  if (activeFloatingLayers.get(owner)?.token === token) {
    activeFloatingLayers.delete(owner)
  }
}

function isLayerSuppressed(layer: HTMLElement | null): boolean {
  if (!layer) return false
  if (layer.closest('[inert], [aria-hidden="true"]')) return true

  const topmostModalScope = document.querySelector<HTMLElement>(
    '#eido-overlay-root > .e-overlay-backdrop[data-topmost]',
  )
  return Boolean(topmostModalScope && !topmostModalScope.contains(layer))
}

function tokenPixels(name: string): number {
  if (typeof window === 'undefined') return 0
  return Number.parseFloat(
    window.getComputedStyle(document.documentElement).getPropertyValue(name),
  ) || 0
}

export type FloatingSide = 'top' | 'bottom' | 'left' | 'right'

export type FloatingPosition = Readonly<{
  left: number
  top: number
  minWidth: number
  maxWidth: number
  maxHeight: number
  side: FloatingSide
  width?: number
}>

export type FloatingExtras = {
  align?: 'start'
  anchorRef?: RefObject<HTMLElement | null>
  preserveWithinRef?: RefObject<HTMLElement | null>
  preserveOnHistoryControls?: boolean
  preferredWidth?: number
  minPreferredWidth?: number
  bottomClearance?: number
  onEscapeKeyDown?: (event: KeyboardEvent) => void
  onOutsidePointerDown?: (event: PointerEvent) => void
}

function blockPressRemainder(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const swallow = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
  }
  const settle = (event: Event) => {
    swallow(event)
    if (event.type === 'click') release()
    else if (timer === undefined) timer = setTimeout(release, 0)
  }
  const release = () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    window.removeEventListener('mousedown', swallow, true)
    window.removeEventListener('mouseup', swallow, true)
    window.removeEventListener('pointerup', settle, true)
    window.removeEventListener('click', settle, true)
    window.removeEventListener('pointercancel', release, true)
    window.removeEventListener('pointerdown', release, true)
  }
  window.addEventListener('mousedown', swallow, true)
  window.addEventListener('mouseup', swallow, true)
  window.addEventListener('pointerup', settle, true)
  window.addEventListener('click', settle, true)
  window.addEventListener('pointercancel', release, true)
  window.addEventListener('pointerdown', release, true)
  return release
}

type Bounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'width'>

type PlacementInput = {
  anchor: Bounds
  width: number
  height: number
  viewportWidth: number
  viewportHeight: number
  topbarHeight: number
  gap: number
  padding: number
  preferredSide: FloatingSide
  preferredWidth?: number
  minPreferredWidth?: number
  bottomClearance?: number
  align?: 'start'
}

const MIN_STACKED_HEIGHT = 160
const MIN_SQUEEZED_STACK_HEIGHT = 120
const SUBPIXEL_SLACK = 1 / 64

function freeBeside(
  anchor: Pick<DOMRect, 'left' | 'right'>,
  viewportWidth: number,
  gap: number,
  padding: number,
): Readonly<{ left: number; right: number }> {
  return {
    right: Math.floor(viewportWidth - anchor.right - gap - padding + SUBPIXEL_SLACK),
    left: Math.floor(anchor.left - gap - padding + SUBPIXEL_SLACK),
  }
}

export function computeFloatingPosition(i: PlacementInput): FloatingPosition {
  const { anchor: a, gap: g, padding: p, viewportWidth: w, viewportHeight: h } = i
  const topLimit = i.topbarHeight + p
  const bottomLimit = h - Math.max(p, i.bottomClearance ?? 0)
  const room = Math.max(0, bottomLimit - topLimit)
  const maxWidth = Math.max(0, w - 2 * p)
  const horizontal = i.preferredSide === 'left' || i.preferredSide === 'right'
  const fixed = i.preferredWidth !== undefined
  const requested = i.preferredWidth ?? i.width
  const minWidth = horizontal ? 0 : Math.min(a.width, maxWidth)
  const fullWidth = Math.min(Math.max(requested, minWidth), maxWidth)
  const clampX = (x: number, width: number) => Math.max(p, Math.min(x, w - p - width))
  const clampY = (y: number, size: number) =>
    Math.max(topLimit, Math.min(y, bottomLimit - size))
  const sized = (width: number) => (fixed ? { width } : {})

  let below = bottomLimit - a.bottom - g
  let above = a.top - g - topLimit
  if (horizontal) {
    const preferred = i.preferredSide as 'left' | 'right'
    const opposite = preferred === 'right' ? 'left' : 'right'
    const free = freeBeside(a, w, g, p)
    const dock = (side: 'left' | 'right', width: number): FloatingPosition => ({
      side,
      left: clampX(side === 'right' ? a.right + g : a.left - g - width, width),
      top: clampY(a.top, Math.min(i.height, room)),
      maxHeight: room,
      minWidth,
      maxWidth,
      ...sized(width),
    })
    if (free[preferred] >= requested) return dock(preferred, fullWidth)
    if (free[opposite] >= requested) return dock(opposite, fullWidth)

    const larger = free[opposite] > free[preferred] ? opposite : preferred
    const narrowest = fixed && i.minPreferredWidth !== undefined
      ? Math.min(i.minPreferredWidth, fullWidth)
      : fullWidth
    if (free[larger] >= narrowest) return dock(larger, Math.min(free[larger], fullWidth))
    const stacked = Math.max(below, above)
    const shortestStack = Math.min(MIN_SQUEEZED_STACK_HEIGHT, i.height, room)
    if (!(stacked > 0 && stacked >= shortestStack)) return dock(larger, narrowest)
  }

  const top = i.preferredSide === 'top'
    ? !(i.height > above && below > above)
    : i.height > below && above > below
  below = Math.max(0, below)
  above = Math.max(0, above)
  const available = top ? above : below
  const maxHeight = horizontal ? Math.min(room, available) : available
  const height = Math.min(i.height, maxHeight)
  const naturalTop = top ? a.top - g - height : a.bottom + g
  return {
    side: top ? 'top' : 'bottom',
    left: clampX(a.left, fullWidth),
    top: clampY(naturalTop, height),
    minWidth,
    maxWidth,
    maxHeight,
    ...sized(fullWidth),
  }
}

export type SideSheetReframeInput = Readonly<{
  anchor: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>
  viewportWidth: number
  viewportHeight: number
  topbarHeight: number
  gap: number
  padding: number
  bottomClearance?: number
  preferredWidth: number
  minPreferredWidth: number
  preferredSide?: 'left' | 'right'
}>

export type SideSheetReframe = Readonly<{ left: number; top: number; scale: number }>

const MIN_REFRAMED_ANCHOR = 120

export function computeSideSheetReframe(i: SideSheetReframeInput): SideSheetReframe | null {
  const { anchor: a, gap: g, padding: p, viewportWidth: w, viewportHeight: h } = i
  const width = a.right - a.left
  const height = a.bottom - a.top
  if (!(width > 0 && height > 0 && w > 0 && h > 0)) return null

  const narrowest = Math.min(i.minPreferredWidth, i.preferredWidth)
  const topLimit = i.topbarHeight + p
  const bottomLimit = h - Math.max(p, i.bottomClearance ?? 0)
  const room = Math.max(0, bottomLimit - topLimit)
  const free = freeBeside(a, w, g, p)
  const side = Math.max(free.left, free.right)
  const stacked = Math.max(bottomLimit - a.bottom - g, a.top - g - topLimit)
  if (side >= narrowest) return null
  if (stacked > 0 && stacked >= Math.min(MIN_STACKED_HEIGHT, room)) return null

  const shared = w - 2 * p - g
  const anchorWidth = width + narrowest <= shared
    ? width
    : Math.min(width, Math.max(MIN_REFRAMED_ANCHOR, shared - narrowest))
  const scale = anchorWidth / width
  const sheet = Math.min(i.preferredWidth, Math.max(narrowest, shared - anchorWidth))
  const forRight = Math.max(p, w - p - g - sheet - anchorWidth)
  const forLeft = Math.max(p, Math.min(w - p - anchorWidth, p + sheet + g))
  const preferLeft = i.preferredSide === 'left'
  const rightMove = Math.abs(forRight - a.left)
  const leftMove = Math.abs(forLeft - a.left)
  const left = rightMove < leftMove || (rightMove === leftMove && !preferLeft) ? forRight : forLeft
  return { left, top: a.top, scale }
}

type FloatingLayerOptions = FloatingExtras & {
  open: boolean
  triggerRef: RefObject<HTMLElement | null>
  layerRef: RefObject<HTMLElement | null>
  onDismiss: (reason: FloatingDismissReason) => void
  dismissOnTab?: boolean
  preferredSide?: FloatingSide
  sideOffset?: number
  collisionPadding?: number
}

const samePosition = (left: FloatingPosition | null, right: FloatingPosition) => Boolean(
  left
  && left.left === right.left
  && left.top === right.top
  && left.minWidth === right.minWidth
  && left.maxWidth === right.maxWidth
  && left.maxHeight === right.maxHeight
  && left.side === right.side
  && left.width === right.width,
)

export function useFloatingLayer({
  open,
  triggerRef,
  layerRef,
  onDismiss,
  dismissOnTab = true,
  preferredSide = 'bottom',
  sideOffset,
  collisionPadding,
  align,
  anchorRef,
  preserveWithinRef,
  preserveOnHistoryControls = false,
  preferredWidth,
  minPreferredWidth,
  bottomClearance,
  onEscapeKeyDown,
  onOutsidePointerDown,
}: FloatingLayerOptions): FloatingPosition | null {
  const tokenRef = useRef(Symbol('eido-floating-layer'))
  const dismissRef = useRef(onDismiss)
  dismissRef.current = onDismiss
  const escapeRef = useRef(onEscapeKeyDown)
  escapeRef.current = onEscapeKeyDown
  const outsidePointerDownRef = useRef(onOutsidePointerDown)
  outsidePointerDownRef.current = onOutsidePointerDown
  const preserveWithinLatest = useRef(preserveWithinRef)
  preserveWithinLatest.current = preserveWithinRef
  const preserveHistoryLatest = useRef(preserveOnHistoryControls)
  preserveHistoryLatest.current = preserveOnHistoryControls
  const [position, setPosition] = useState<FloatingPosition | null>(null)

  const reposition = useCallback(() => {
    const trigger = triggerRef.current
    const layer = layerRef.current
    if (!trigger || !layer) return

    const anchor = anchorRef?.current ?? trigger
    const layerBounds = layer.getBoundingClientRect()
    const body = preferredWidth === undefined ? null : layer.firstElementChild
    const height = body instanceof HTMLElement
      ? Math.max(layerBounds.height, body.scrollHeight)
      : layerBounds.height
    const next = computeFloatingPosition({
      anchor: anchor.getBoundingClientRect(),
      width: layerBounds.width,
      height,
      viewportWidth: document.documentElement.clientWidth || window.innerWidth,
      viewportHeight: document.documentElement.clientHeight || window.innerHeight,
      topbarHeight: tokenPixels('--e-topbar-height'),
      gap: sideOffset ?? tokenPixels('--e-sp-1'),
      padding: collisionPadding ?? tokenPixels('--e-sp-2'),
      preferredSide,
      preferredWidth,
      minPreferredWidth,
      bottomClearance,
      align,
    })
    setPosition((current) => (samePosition(current, next) ? current : next))
  }, [
    align,
    anchorRef,
    bottomClearance,
    collisionPadding,
    layerRef,
    minPreferredWidth,
    preferredSide,
    preferredWidth,
    sideOffset,
    triggerRef,
  ])

  useLayoutEffect(() => {
    if (!open) return

    const token = tokenRef.current
    const dismiss = (reason: FloatingDismissReason) => dismissRef.current(reason)
    const owner = layerRef.current?.parentElement ?? document.body
    claimFloatingLayer(owner, token, dismiss)
    reposition()

    let releaseBlockedPress: (() => void) | null = null
    const onPointerDown = (event: PointerEvent) => {
      releaseBlockedPress?.()
      releaseBlockedPress = null
      if (isLayerSuppressed(layerRef.current)) return
      const target = event.target
      if (!(target instanceof Node)) return
      if (triggerRef.current?.contains(target) || layerRef.current?.contains(target)) return
      if (preserveWithinLatest.current?.current?.contains(target)) return
      const element = target instanceof Element ? target : target.parentElement
      if (preserveHistoryLatest.current && element?.closest('[data-floating-preserve="history"]')) return
      const onOutside = outsidePointerDownRef.current
      if (onOutside) {
        onOutside(event)
        if (event.defaultPrevented) {
          event.stopPropagation()
          releaseBlockedPress = blockPressRemainder()
          return
        }
      }
      dismiss('outside')
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (isLayerSuppressed(layerRef.current)) return
      if (event.key === 'Escape') {
        const onEscape = escapeRef.current
        if (onEscape) {
          if (event.isComposing) return
          onEscape(event)
          if (event.defaultPrevented) return
        }
        event.preventDefault()
        event.stopPropagation()
        dismiss('escape')
      } else if (event.key === 'Tab' && dismissOnTab) {
        dismiss('tab')
      }
    }

    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)

    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reposition)
    const anchor = anchorRef?.current ?? null
    if (triggerRef.current) observer?.observe(triggerRef.current)
    if (anchor && anchor !== triggerRef.current) observer?.observe(anchor)
    if (layerRef.current) {
      observer?.observe(layerRef.current)
      const dialog = layerRef.current.firstElementChild
      if (dialog) observer?.observe(dialog)
      const body = dialog?.firstElementChild
      if (body) observer?.observe(body)
    }

    const anchorObserver =
      typeof MutationObserver === 'undefined' ? null : new MutationObserver(reposition)
    const watched = new Set<HTMLElement>()
    for (const start of [triggerRef.current, anchor]) {
      let currentAncestor: HTMLElement | null = start
      while (currentAncestor) {
        if (!watched.has(currentAncestor) && currentAncestor !== layerRef.current) {
          watched.add(currentAncestor)
          anchorObserver?.observe(currentAncestor, {
            attributes: true,
            attributeFilter: ['class', 'style'],
          })
        }
        currentAncestor = currentAncestor.parentElement
      }
    }

    return () => {
      releaseFloatingLayer(owner, token)
      releaseBlockedPress?.()
      releaseBlockedPress = null
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', reposition)
      observer?.disconnect()
      anchorObserver?.disconnect()
    }
  }, [anchorRef, dismissOnTab, layerRef, open, reposition, triggerRef])

  return position
}
