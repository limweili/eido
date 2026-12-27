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

type AutoGrowOptions = { growWithinFixedHeight?: boolean; skipWhileFocused?: boolean }

const measureInputs = (
  el: HTMLTextAreaElement,
  value: string,
  focused: boolean,
  fixedHeight: boolean,
  options: AutoGrowOptions,
) => [
  el, value, focused, fixedHeight, options.growWithinFixedHeight, options.skipWhileFocused,
  el.placeholder,
] as const

const measuredSize = (el: HTMLTextAreaElement) => {
  const style = getComputedStyle(el)
  return [
    el.clientWidth, el.scrollHeight,
    style.paddingTop, style.paddingBottom, style.minHeight, style.lineHeight, style.fontSize, style.fontFamily,
  ] as const
}

const sameItems = (left: readonly unknown[], right: readonly unknown[]) =>
  left.every((item, index) => item === right[index])

export function useAutoGrow(
  value: string,
  fixedHeight: boolean,
  options: AutoGrowOptions = {},
) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const modeRef = useRef({ value, fixedHeight, options })
  modeRef.current = { value, fixedHeight, options }
  const measuredRef = useRef<{
    inputs: ReturnType<typeof measureInputs>
    size: ReturnType<typeof measuredSize>
  } | undefined>(undefined)

  const isFocused = (el: HTMLTextAreaElement) =>
    typeof document !== 'undefined' && document.activeElement === el

  const measure = (el: HTMLTextAreaElement) => {
    const { value, fixedHeight, options } = modeRef.current
    const focused = isFocused(el)
    applyAutoGrow(el, { focused, fixedHeight, ...options })
    measuredRef.current = {
      inputs: measureInputs(el, value, focused, fixedHeight, options),
      size: measuredSize(el),
    }
  }

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const last = measuredRef.current
    if (last
      && sameItems(last.inputs, measureInputs(el, value, isFocused(el), fixedHeight, options))
      && sameItems(last.size, measuredSize(el))) return
    measure(el)
  })

  useLayoutEffect(() => {
    const fonts = typeof document === 'undefined' ? undefined : document.fonts
    if (!fonts?.addEventListener) return
    const forget = () => { measuredRef.current = undefined }
    fonts.addEventListener('loadingdone', forget)
    return () => fonts.removeEventListener('loadingdone', forget)
  }, [])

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
        const scroller = el.parentElement
        const scrollTop = scroller?.scrollTop ?? 0
        measure(el)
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
