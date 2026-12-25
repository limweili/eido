// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESIGN_TIMING_MS } from '../../ui/tokens'
import { attachModTooltip, hideModTooltip, modTooltipLabel } from './domTooltip'

function pointer(type: string, pointerType = 'mouse'): Event {
  const event = new Event(type, { bubbles: type !== 'pointerenter' && type !== 'pointerleave' })
  Object.defineProperty(event, 'pointerType', { value: pointerType })
  return event
}

const tips = () => Array.from(document.querySelectorAll<HTMLElement>('.e-tooltip'))

describe('Mod DOM tooltips', () => {
  let button: HTMLButtonElement
  let disposers: Array<() => void>

  beforeEach(() => {
    vi.useFakeTimers()
    button = document.createElement('button')
    button.type = 'button'
    button.setAttribute('aria-label', 'Remove Warmth')
    document.body.append(button)
    disposers = []
  })

  afterEach(() => {
    disposers.forEach((dispose) => dispose())
    hideModTooltip(true)
    document.body.replaceChildren()
    vi.useRealTimers()
  })

  const attach = (label: Parameters<typeof attachModTooltip>[1], target: HTMLElement = button) => {
    const dispose = attachModTooltip(target, label)
    disposers.push(dispose)
    return dispose
  }

  it('shows the Eido pill after the intent delay on hover, described by the button', () => {
    attach('Remove')
    button.dispatchEvent(pointer('pointerenter'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent - 1)
    expect(tips()).toHaveLength(0)
    vi.advanceTimersByTime(1)
    const [tip] = tips()
    expect(tip).toHaveTextContent('Remove')
    expect(tip).toHaveAttribute('role', 'tooltip')
    expect(tip).toHaveAttribute('data-side')
    expect(['entering', 'entered']).toContain(tip!.dataset.state)
    expect(button.getAttribute('aria-describedby')).toBe(tip!.id)
  })

  it('hides on leave, keeps other descriptions, and removes the pill after the exit beat', () => {
    button.setAttribute('aria-describedby', 'hint')
    attach('Remove')
    button.dispatchEvent(pointer('pointerenter'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    const [tip] = tips()
    expect(button.getAttribute('aria-describedby')).toBe(`hint ${tip!.id}`)
    button.dispatchEvent(pointer('pointerleave'))
    expect(tip!.dataset.state).toBe('exiting')
    expect(tip).toHaveAttribute('aria-hidden', 'true')
    expect(button.getAttribute('aria-describedby')).toBe('hint')
    vi.advanceTimersByTime(DESIGN_TIMING_MS.exit + 60)
    expect(tips()).toHaveLength(0)
  })

  it('never shows for touch, a press, a disabled button or a hidden one', () => {
    attach('Remove')
    button.dispatchEvent(pointer('pointerenter', 'touch'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    expect(tips()).toHaveLength(0)

    button.dispatchEvent(pointer('pointerenter'))
    button.dispatchEvent(pointer('pointerdown'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    expect(tips()).toHaveLength(0)

    button.disabled = true
    button.dispatchEvent(pointer('pointerenter'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    expect(tips()).toHaveLength(0)

    button.disabled = false
    const wrap = document.createElement('div')
    wrap.hidden = true
    document.body.append(wrap)
    wrap.append(button)
    button.dispatchEvent(pointer('pointerenter'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    expect(tips()).toHaveLength(0)
  })

  it('shows on keyboard focus and hides on blur, Escape and click', () => {
    attach('Remove')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    button.focus()
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    expect(tips()).toHaveLength(1)
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(tips()[0]!.dataset.state).toBe('exiting')
    hideModTooltip(true)

    button.blur()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    button.focus()
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    button.click()
    expect(tips()[0]!.dataset.state).toBe('exiting')
  })

  it('does not show for a focus that came from a pointer press', () => {
    attach('Remove')
    document.dispatchEvent(new Event('pointerdown'))
    button.dispatchEvent(pointer('pointerdown'))
    button.focus()
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    expect(tips()).toHaveLength(0)
  })

  it('hides when the page scrolls or the button leaves the document', async () => {
    attach('Remove')
    button.dispatchEvent(pointer('pointerenter'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    window.dispatchEvent(new Event('scroll'))
    expect(tips()[0]!.dataset.state).toBe('exiting')
    hideModTooltip(true)

    button.dispatchEvent(pointer('pointerenter'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    expect(tips()).toHaveLength(1)
    button.remove()
    await Promise.resolve()
    expect(tips()).toHaveLength(0)
  })

  it('shows one tip at a time, reads a live label, and updates on re-attach', () => {
    let expanded = false
    attach(() => (expanded ? 'Hide guide' : 'Show guide'))
    const other = document.createElement('button')
    document.body.append(other)
    attach('Reorder', other)
    expect(modTooltipLabel(button)).toBe('Show guide')
    expanded = true
    expect(modTooltipLabel(button)).toBe('Hide guide')

    button.dispatchEvent(pointer('pointerenter'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    other.dispatchEvent(pointer('pointerenter'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    expect(tips()).toHaveLength(1)
    expect(tips()[0]).toHaveTextContent('Reorder')

    const again = attachModTooltip(other, 'Move')
    expect(again).toBe(disposers[1])
    expect(tips()[0]).toHaveTextContent('Move')
  })

  it('replaces the native title and restores it on dispose', () => {
    button.title = 'Reset'
    const dispose = attach('Reset prompt')
    expect(button).not.toHaveAttribute('title')
    dispose()
    expect(button).toHaveAttribute('title', 'Reset')
    expect(modTooltipLabel(button)).toBeNull()
    button.dispatchEvent(pointer('pointerenter'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    expect(tips()).toHaveLength(0)
  })

  it('clamps the pill inside the viewport and flips below near the top edge', () => {
    attach('Remove')
    button.getBoundingClientRect = () => ({
      left: 0, right: 20, top: 2, bottom: 22, width: 20, height: 20, x: 0, y: 2, toJSON: () => ({}),
    })
    const original = HTMLElement.prototype.getBoundingClientRect
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.classList.contains('e-tooltip')) {
        return { left: 0, right: 80, top: 0, bottom: 20, width: 80, height: 20, x: 0, y: 0, toJSON: () => ({}) }
      }
      return original.call(this)
    }
    try {
      button.dispatchEvent(pointer('pointerenter'))
      vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
      const [tip] = tips()
      expect(tip!.dataset.side).toBe('below')
      expect(tip!.style.left).toBe('48px')
      expect(tip!.style.top).toBe('22px')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = original
    }
  })

  it('renders into the nearest floating layer of a modal sheet', () => {
    const shell = document.createElement('div')
    const content = document.createElement('div')
    const layer = document.createElement('div')
    layer.setAttribute('data-eido-floating-destination', '')
    shell.append(content, layer)
    content.append(button)
    document.body.append(shell)
    attach('Remove')
    button.dispatchEvent(pointer('pointerenter'))
    vi.advanceTimersByTime(DESIGN_TIMING_MS.intent)
    expect(layer.querySelector('.e-tooltip')).not.toBeNull()
  })
})
