import { useLayoutEffect, useRef } from 'react'

type AutoGrowElement = {
  style: { height: string }
  scrollHeight: number
  clientHeight: number
}

export function applyAutoGrow(
  el: AutoGrowElement,
  input: {
    focused: boolean
    fixedHeight: boolean
    growWithinFixedHeight?: boolean
    skipWhileFocused?: boolean
  },
) {
  const skipFocused = (input.skipWhileFocused ?? true) && input.focused
  if (input.fixedHeight && !input.growWithinFixedHeight) {
    if (skipFocused) return
    el.style.height = ''
    return
  }
  if (skipFocused) {
    if (el.scrollHeight > el.clientHeight + 1) el.style.height = `${el.scrollHeight}px`
    return
  }
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

export function useAutoGrow(
  _value: string,
  fixedHeight: boolean,
  options: { growWithinFixedHeight?: boolean; skipWhileFocused?: boolean } = {},
) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const modeRef = useRef({ fixedHeight, options })
  modeRef.current = { fixedHeight, options }

  const isFocused = (el: HTMLTextAreaElement) =>
    typeof document !== 'undefined' && document.activeElement === el

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    applyAutoGrow(el, { focused: isFocused(el), fixedHeight, ...options })
  })

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let lastWidth = el.clientWidth
    let settleTimer: number | undefined
    const observer = new ResizeObserver(() => {
      const width = el.clientWidth
      if (Math.abs(width - lastWidth) < 1) return
      lastWidth = width
      window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => {
        const { fixedHeight, options } = modeRef.current
        const scroller = el.parentElement
        const scrollTop = scroller?.scrollTop ?? 0
        applyAutoGrow(el, { focused: isFocused(el), fixedHeight, ...options })
        if (scroller) scroller.scrollTop = scrollTop
      }, 150)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      window.clearTimeout(settleTimer)
    }
  }, [])

  return ref
}
