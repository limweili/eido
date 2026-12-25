// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { modTooltipLabel } from './domTooltip'
import { createModGlyphSvg } from './icons'
import {
  mountModPopoverStepper,
} from './popoverControls'

afterEach(() => {
  document.body.replaceChildren()
})

describe('shared Mod popover controls', () => {
  it('counts with a stepper that turns off below its minimum and names its keys', () => {
    const root = document.createElement('div')
    const onChange = vi.fn()
    const stepper = mountModPopoverStepper(root, {
      id: 'steps',
      label: 'Stops',
      value: 0,
      enabled: true,
      min: 2,
      max: 10,
      off: true,
      offLabel: 'Smooth',
      formatValue: (steps) => String(steps + 1),
      onChange,
    })

    expect(stepper.element).toHaveAttribute('role', 'group')
    expect(stepper.element).toHaveAccessibleName('Stops')
    expect(stepper.element).toHaveTextContent('Smooth')
    expect(stepper.minus).toBeDisabled()
    expect(stepper.minus).toHaveAccessibleName('Fewer stops')
    expect(stepper.plus).toHaveAccessibleName('More stops')
    expect(stepper.element.querySelector('.val')).toHaveAttribute('aria-live', 'polite')
    stepper.plus.click()
    expect(onChange).toHaveBeenLastCalledWith(2)

    stepper.update({ value: 2, enabled: true })
    expect(stepper.element.querySelector('.val')).toHaveTextContent(/^3$/)
    stepper.minus.click()
    expect(onChange).toHaveBeenLastCalledWith(0)

    stepper.update({ value: 10, enabled: true })
    expect(stepper.element.querySelector('.val')).toHaveTextContent(/^11$/)
    expect(stepper.plus).toBeDisabled()
    stepper.update({ value: 4, enabled: false })
    expect(stepper.minus).toBeDisabled()
    expect(stepper.plus).toBeDisabled()
  })

  it('never stores 1 and never converts a value twice', () => {
    const root = document.createElement('div')
    const onChange = vi.fn()
    const format = vi.fn((steps: number) => String(steps + 1))
    const stepper = mountModPopoverStepper(root, {
      id: 'walk',
      label: 'Stops',
      value: 0,
      enabled: true,
      min: 2,
      max: 10,
      off: true,
      offLabel: 'Smooth',
      formatValue: format,
      onChange,
    })
    const readout = () => stepper.element.querySelector('.val')!.textContent
    const seen: string[] = [readout() ?? '']
    let value = 0
    for (;;) {
      onChange.mockClear()
      stepper.plus.click()
      if (!onChange.mock.calls.length) break
      value = onChange.mock.calls[0]![0] as number
      stepper.update({ value, enabled: true })
      seen.push(readout() ?? '')
    }
    expect(seen).toEqual(['Smooth', '3', '4', '5', '6', '7', '8', '9', '10', '11'])
    expect(value).toBe(10)
    const stored: number[] = []
    for (;;) {
      onChange.mockClear()
      stepper.minus.click()
      if (!onChange.mock.calls.length) break
      value = onChange.mock.calls[0]![0] as number
      stored.push(value)
      stepper.update({ value, enabled: true })
    }
    expect(stored).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 0])
    expect(stored).not.toContain(1)
    expect(readout()).toBe('Smooth')
    expect(format.mock.calls.every(([steps]) => steps >= 2 && steps <= 10)).toBe(true)
  })

  it.each([
    ['Grid stops', true, 2, 10, (s: number) => `${s + 1}×${s + 1}`, ['Smooth', '3×3', '4×4', '11×11']],
    ['Snap rings', true, 2, 10, (s: number) => String(s), ['Smooth', '2', '3', '10']],
    ['Scale max', false, 2, 10, (s: number) => String(s), ['2', '3', '10']],
    ['Levels', false, 2, 5, (s: number) => String(s), ['2', '3', '5']],
  ] as const)('formats %s readouts from stored steps', (label, off, min, max, format, expected) => {
    const root = document.createElement('div')
    const stepper = mountModPopoverStepper(root, {
      id: 'fmt',
      label,
      value: off ? 0 : min,
      enabled: true,
      min,
      max,
      off,
      offLabel: 'Smooth',
      formatValue: format,
      onChange: vi.fn(),
    })
    const readout = () => stepper.element.querySelector('.val')!.textContent
    const values = off ? [0, min, min + 1, max] : [min, min + 1, max]
    const shown = values.map((value) => {
      stepper.update({ value, enabled: true })
      return readout()
    })
    expect(shown).toEqual(expected)
    expect(stepper.minus).toHaveAccessibleName(`Fewer ${label.toLowerCase()}`)
    expect(stepper.plus).toHaveAccessibleName(`More ${label.toLowerCase()}`)
  })

  it('falls back to the plain number without a formatter', () => {
    const root = document.createElement('div')
    const stepper = mountModPopoverStepper(root, {
      id: 'plain',
      label: 'Levels',
      value: 3,
      enabled: true,
      min: 2,
      max: 5,
      off: false,
      offLabel: 'Smooth',
      onChange: vi.fn(),
    })
    expect(stepper.element.querySelector('.val')).toHaveTextContent(/^3$/)
  })

  it('ignores clicks while disabled, even when a click is synthesized', () => {
    const root = document.createElement('div')
    const onChange = vi.fn()
    const stepper = mountModPopoverStepper(root, {
      id: 'locked',
      label: 'Stops',
      value: 4,
      enabled: false,
      min: 2,
      max: 10,
      off: true,
      offLabel: 'Smooth',
      onChange,
    })
    stepper.minus.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    stepper.plus.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onChange).not.toHaveBeenCalled()
  })

  it('keeps a bounded stepper at its minimum', () => {
    const root = document.createElement('div')
    const onChange = vi.fn()
    const stepper = mountModPopoverStepper(root, {
      id: 'levels',
      label: 'Levels',
      value: 2,
      enabled: true,
      min: 2,
      max: 5,
      off: false,
      offLabel: 'Smooth',
      onChange,
    })
    expect(stepper.minus).toBeDisabled()
    expect(stepper.element).toHaveTextContent('2')
  })

  it('explains each step key with a tooltip that names what it changes, and disposes it', () => {
    vi.useFakeTimers()
    try {
      const root = document.createElement('div')
      document.body.append(root)
      const stepper = mountModPopoverStepper(root, {
        id: 'grid',
        label: 'Grid stops',
        value: 3,
        enabled: true,
        min: 2,
        max: 5,
        off: false,
        offLabel: 'Smooth',
        onChange: vi.fn(),
      })
      expect(modTooltipLabel(stepper.minus)).toBe('Fewer grid stops')
      expect(modTooltipLabel(stepper.plus)).toBe('More grid stops')
      for (const key of [stepper.minus, stepper.plus]) {
        const label = modTooltipLabel(key)!
        expect(label.split(/\s+/).length).toBeLessThanOrEqual(3)
        expect(key).toHaveAccessibleName(label)
      }

      stepper.plus.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }))
      vi.advanceTimersByTime(1000)
      const tip = document.querySelector<HTMLElement>('.e-tooltip[role="tooltip"]')
      expect(tip).toHaveTextContent('More grid stops')

      stepper.dispose()
      expect(modTooltipLabel(stepper.minus)).toBeNull()
      expect(modTooltipLabel(stepper.plus)).toBeNull()
      expect(root.contains(stepper.element)).toBe(false)
      expect(document.querySelector('.e-tooltip')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('draws the grip and reset glyphs as hidden, rounded 12-unit SVGs', () => {
    for (const kind of ['gripVertical', 'rotateCcw'] as const) {
      const svg = createModGlyphSvg(kind)
      expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg')
      expect(svg).toHaveAttribute('viewBox', '0 0 12 12')
      expect(svg).toHaveAttribute('aria-hidden', 'true')
      expect(svg).toHaveAttribute('stroke-linecap', 'round')
      expect(svg.dataset.modGlyph).toBe(kind)
    }
    expect(createModGlyphSvg('gripVertical').querySelector('path')!.getAttribute('d'))
      .toBe('M4 2.5h.01 M8 2.5h.01 M4 6h.01 M8 6h.01 M4 9.5h.01 M8 9.5h.01')
    expect(createModGlyphSvg('rotateCcw').querySelector('path')!.getAttribute('d'))
      .toBe('M1.5 1.5V5H5 M1.7 5A4.3 4.3 0 1 1 2.5 9')
  })
})
