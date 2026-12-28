// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAutoGrow } from './useAutoGrow'

const LINE = 20
const layout = { width: 200, glyph: 10, resets: 0 }
const fonts = new EventTarget()
let resized: (() => void) | undefined

function contentHeight(el: HTMLTextAreaElement): number {
  const text = el.value || el.placeholder
  const style = getComputedStyle(el)
  const line = Number.parseFloat(style.lineHeight) || LINE
  const padding = (Number.parseFloat(style.paddingTop) || 0) + (Number.parseFloat(style.paddingBottom) || 0)
  return Math.max(Number.parseFloat(style.minHeight) || 0,
    Math.max(1, Math.ceil(text.length * layout.glyph / layout.width)) * line + padding)
}

function Box({ value, fixed = false, growWithinFixedHeight, skipWhileFocused = false, placeholder = '', fontSize, tick = 0, boxKey = 'a' }: {
  value: string
  fixed?: boolean
  growWithinFixedHeight?: boolean
  skipWhileFocused?: boolean
  placeholder?: string
  fontSize?: string
  tick?: number
  boxKey?: string
}) {
  const ref = useAutoGrow(value, fixed, { growWithinFixedHeight, skipWhileFocused })
  return <div data-tick={tick}>
    <textarea key={boxKey} ref={ref} value={value} placeholder={placeholder} style={{ fontSize }} onChange={() => {}} />
  </div>
}

const box = () => document.querySelector('textarea')!

beforeEach(() => {
  Object.assign(layout, { width: 200, glyph: 10, resets: 0 })
  resized = undefined
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resized = callback }
    observe() {}
    disconnect() {}
  })
  Object.defineProperty(document, 'fonts', { configurable: true, value: fonts })
  vi.spyOn(HTMLTextAreaElement.prototype, 'clientWidth', 'get').mockImplementation(() => layout.width)
  vi.spyOn(HTMLTextAreaElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLTextAreaElement) {
    return Number.parseFloat(this.style.height) || contentHeight(this)
  })
  vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLTextAreaElement) {
    if (this.style.height === 'auto') layout.resets += 1
    return Math.max(contentHeight(this), Number.parseFloat(this.style.height) || 0)
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(document, 'fonts')
})

describe('useAutoGrow measuring', () => {
  it('does not measure again when an unrelated render leaves the box unchanged', () => {
    const view = render(<Box value="question" />)
    expect(layout.resets).toBe(1)
    for (let tick = 1; tick <= 20; tick += 1) view.rerender(<Box value="question" tick={tick} />)
    expect(layout.resets).toBe(1)
  })

  it('grows and shrinks with the text, whoever changed it', () => {
    const view = render(<Box value="short" />)
    expect(box().style.height).toBe('20px')
    view.rerender(<Box value={'x'.repeat(60)} />)
    expect(box().style.height).toBe('60px')
    view.rerender(<Box value="short" />)
    expect(box().style.height).toBe('20px')
  })

  it('follows a new width on the next render and after the resize settles', () => {
    vi.useFakeTimers()
    const view = render(<Box value={'x'.repeat(40)} />)
    expect(box().style.height).toBe('40px')
    layout.width = 100
    view.rerender(<Box value={'x'.repeat(40)} tick={1} />)
    expect(box().style.height).toBe('80px')
    layout.width = 400
    view.rerender(<Box value={'x'.repeat(40)} tick={2} />)
    expect(box().style.height).toBe('20px')
    layout.width = 100
    act(() => {
      resized!()
      vi.advanceTimersByTime(150)
    })
    expect(box().style.height).toBe('80px')
  })

  it('measures again when the box gains or loses focus in a mode that skips while focused', () => {
    const view = render(<Box value={'x'.repeat(60)} skipWhileFocused />)
    act(() => box().focus())
    view.rerender(<Box value="short" skipWhileFocused />)
    expect(box().style.height).toBe('60px')
    act(() => box().blur())
    view.rerender(<Box value="short" skipWhileFocused tick={1} />)
    expect(box().style.height).toBe('20px')
  })

  it('clears and restores the height when the fixed-height mode changes', () => {
    const view = render(<Box value={'x'.repeat(60)} />)
    view.rerender(<Box value={'x'.repeat(60)} fixed />)
    expect(box().style.height).toBe('')
    view.rerender(<Box value={'x'.repeat(60)} />)
    expect(box().style.height).toBe('60px')
  })

  it('measures again when either option changes', () => {
    const text = 'x'.repeat(60)
    const view = render(<Box value={text} fixed />)
    expect(box().style.height).toBe('')
    view.rerender(<Box value={text} fixed growWithinFixedHeight />)
    expect(box().style.height).toBe('60px')
    view.rerender(<Box value="short" skipWhileFocused />)
    act(() => box().focus())
    view.rerender(<Box value={text} skipWhileFocused />)
    view.rerender(<Box value="short" skipWhileFocused />)
    expect(box().style.height).toBe('60px')
    view.rerender(<Box value="short" />)
    expect(box().style.height).toBe('20px')
  })

  it('measures a replaced box, a new placeholder and a new font size', () => {
    const view = render(<Box value="" placeholder={'x'.repeat(60)} />)
    expect(box().style.height).toBe('60px')
    view.rerender(<Box value="" placeholder="Ask" />)
    expect(box().style.height).toBe('20px')
    view.rerender(<Box value="" placeholder="Ask" boxKey="b" />)
    expect(box().style.height).toBe('20px')
    layout.glyph = 80
    view.rerender(<Box value="" placeholder="Ask" boxKey="b" fontSize="80px" />)
    expect(box().style.height).toBe('40px')
    layout.glyph = 10
    view.rerender(<Box value="" placeholder="Ask" boxKey="b" fontSize="10px" />)
    expect(box().style.height).toBe('20px')
  })

  it.each([
    ['padding', 'padding-top: 10px; padding-bottom: 4px', '54px'],
    ['bottom padding', 'padding-bottom: 10px', '50px'],
    ['minimum height', 'min-height: 70px', '70px'],
    ['line height', 'line-height: 30px', '60px'],
  ])('shrinks when a style rule for a short Card takes away its %s', (_name, rule, before) => {
    const sheet = document.head.appendChild(document.createElement('style'))
    sheet.textContent = `textarea { ${rule} }`
    const view = render(<Box value={'x'.repeat(40)} />)
    expect(box().style.height).toBe(before)
    sheet.remove()
    view.rerender(<Box value={'x'.repeat(40)} tick={1} />)
    expect(box().style.height).toBe('40px')
  })

  it('measures again when a style rule changes the font family', () => {
    const view = render(<Box value="question" />)
    const sheet = document.head.appendChild(document.createElement('style'))
    sheet.textContent = 'textarea { font-family: Wide }'
    view.rerender(<Box value="question" tick={1} />)
    sheet.remove()
    expect(layout.resets).toBe(2)
  })

  it('follows a web font that makes the text taller or shorter', () => {
    const view = render(<Box value={'x'.repeat(40)} />)
    layout.glyph = 20
    view.rerender(<Box value={'x'.repeat(40)} tick={1} />)
    expect(box().style.height).toBe('80px')
    layout.glyph = 10
    fonts.dispatchEvent(new Event('loadingdone'))
    view.rerender(<Box value={'x'.repeat(40)} tick={2} />)
    expect(box().style.height).toBe('40px')
  })

  it('stops listening for web fonts when the box goes away', () => {
    const listening = new Set<unknown>()
    vi.spyOn(fonts, 'addEventListener').mockImplementation((_type, listener) => { listening.add(listener) })
    vi.spyOn(fonts, 'removeEventListener').mockImplementation((_type, listener) => { listening.delete(listener) })
    const view = render(<Box value="question" />)
    expect(listening.size).toBe(1)
    view.unmount()
    expect(listening.size).toBe(0)
  })
})
