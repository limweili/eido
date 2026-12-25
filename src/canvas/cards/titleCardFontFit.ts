import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'

export const TITLE_CARD_TYPE_METRICS = Object.freeze({
  minFontSize: 11,
  maxFontSize: 200,
  lineHeight: 1.3,
})

export function fitFontSize(input: {
  box: { width: number; height: number }
  measure: (fontSize: number) => { width: number; height: number }
  bounds?: { min: number; max: number }
  lineHeight?: number
}): number {
  const { min, max } = input.bounds ?? {
    min: TITLE_CARD_TYPE_METRICS.minFontSize,
    max: TITLE_CARD_TYPE_METRICS.maxFontSize,
  }
  const lineHeight = input.lineHeight ?? TITLE_CARD_TYPE_METRICS.lineHeight
  if (!(input.box.height > 0) || !(input.box.width > 0)) return min

  let low = min
  let high = Math.min(max, Math.floor(input.box.height / lineHeight))
  let best = min
  while (low <= high) {
    const candidate = Math.floor((low + high) / 2)
    const measured = input.measure(candidate)
    if (measured.height <= input.box.height && measured.width <= input.box.width) {
      best = candidate
      low = candidate + 1
    } else {
      high = candidate - 1
    }
  }
  return best
}

const MEASURE_CLASS = 'title-card-measure'

function measureTwin(host: HTMLElement): HTMLDivElement {
  const existing = host.querySelector<HTMLDivElement>(`.${MEASURE_CLASS}`)
  if (existing) return existing
  const twin = document.createElement('div')
  twin.className = `t-title-canvas ${MEASURE_CLASS}`
  twin.setAttribute('aria-hidden', 'true')
  host.appendChild(twin)
  return twin
}

function measuredContent(text: string, placeholder: string): string {
  const content = text.length > 0 ? text : placeholder
  return content.endsWith('\n') ? `${content} ` : content
}

export function fitTitleFontSize(
  el: HTMLTextAreaElement,
  text: string,
  placeholder: string,
): number | undefined {
  const host = el.parentElement
  if (!host) return undefined
  const width = el.clientWidth
  const height = el.clientHeight
  if (width <= 0 || height <= 0) return undefined

  const twin = measureTwin(host)
  twin.style.width = `${width}px`
  twin.textContent = measuredContent(text, placeholder)
  const range = document.createRange()
  const fitted = fitFontSize({
    box: { width, height },
    measure: (fontSize) => {
      twin.style.fontSize = `${fontSize}px`
      const twinBox = twin.getBoundingClientRect()
      const scale = twinBox.width > 0 ? twinBox.width / width : 1
      range.selectNodeContents(twin)
      let widest = 0
      for (const rect of range.getClientRects()) widest = Math.max(widest, rect.width)
      return { width: widest / scale, height: twinBox.height / scale }
    },
  })
  range.detach()
  twin.textContent = ''
  return fitted
}

export function useFittedTitleFontSize(
  ref: RefObject<HTMLTextAreaElement | null>,
  text: string,
  placeholder: string,
  enabled: boolean,
) {
  const inputRef = useRef({ text, placeholder, enabled })
  inputRef.current = { text, placeholder, enabled }
  const lastFitRef = useRef<{ key: string; size: number } | null>(null)

  const apply = useCallback(() => {
    const el = ref.current
    if (!el) return
    const { text, placeholder, enabled } = inputRef.current
    if (!enabled) {
      el.style.fontSize = ''
      lastFitRef.current = null
      return
    }
    const key = `${el.clientWidth}x${el.clientHeight}:${text}:${placeholder}`
    const cached = lastFitRef.current
    if (cached?.key === key) {
      el.style.fontSize = `${cached.size}px`
      return
    }
    const fitted = fitTitleFontSize(el, text, placeholder)
    if (fitted === undefined) return
    lastFitRef.current = { key, size: fitted }
    el.style.fontSize = `${fitted}px`
  }, [ref])

  useLayoutEffect(apply)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let frame: number | undefined
    const observer = new ResizeObserver(() => {
      if (frame !== undefined) return
      frame = requestAnimationFrame(() => {
        frame = undefined
        apply()
      })
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [apply, ref])
}
