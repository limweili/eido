// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCountMode, setCountScale } from '../countMode'
import type { Mod } from '../model'
import { defaultTreatment, readModContext } from '../prompt'
import { createSeedMod } from '../seeds'
import { countFaceDefinition } from './countFace'
import { modTooltipLabel } from './domTooltip'
import { mountModFaceHost } from './host'

const countSeed = () => createSeedMod('count', { createId: (_, ordinal) => `count-${ordinal}` })

function mountCount(mod: Mod<'count'> = countSeed()) {
  const root = document.createElement('div')
  document.body.append(root)
  const commits: Array<{ mod: Mod<'count'>; label: string }> = []
  const host = mountModFaceHost({
    root,
    definition: countFaceDefinition,
    mod,
    selected: true,
    canEdit: true,
    commit: (next, label) => {
      commits.push({ mod: next, label })
      return true
    },
  })
  return { root, commits, host }
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('the count face', () => {
  it('shows a bare number and commits one exact step through the accessible instrument', () => {
    const mounted = mountCount()
    const value = mounted.root.querySelector<HTMLElement>('.i-count .n')!
    const increase = mounted.root.querySelector<HTMLButtonElement>('[aria-label="Increase WORKED EXAMPLES"]')!

    expect(value).toHaveTextContent('2')
    expect(value.textContent).not.toContain('/')
    expect(value).toHaveAttribute('aria-live', 'polite')

    increase.click()

    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0]).toMatchObject({ label: 'Increase count' })
    expect(mounted.commits[0].mod.state.items[0].n).toBe(3)
    expect(value).toHaveTextContent('3')
  })

  it('keeps stepper keys inside the selected Mod face', () => {
    const mounted = mountCount()
    const boardKey = vi.fn()
    mounted.root.parentElement!.addEventListener('keydown', boardKey)
    const increase = mounted.root.querySelector<HTMLButtonElement>('[aria-label="Increase WORKED EXAMPLES"]')!
    const key = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    })

    increase.dispatchEvent(key)

    expect(boardKey).not.toHaveBeenCalled()
  })

  it('rescales counts while cycling NUMBER, PERCENT, and RATIO modes', () => {
    const mounted = mountCount()
    const mode = mounted.root.querySelector<HTMLButtonElement>('.count-mode')!
    const value = mounted.root.querySelector<HTMLElement>('.i-count .n')!

    expect(mode).toHaveTextContent('NUMBER')
    mode.click()

    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0]).toMatchObject({ label: 'Change count mode' })
    expect(mounted.commits[0].mod.state).toMatchObject({ mode: 'percent' })
    expect(mounted.commits[0].mod.state.items[0].n).toBe(1)
    expect(value).toHaveTextContent('25%')

    mode.click()
    expect(mounted.commits).toHaveLength(2)
    expect(mounted.commits[1].mod.state).toMatchObject({ mode: 'ratio' })
    expect(value).toHaveTextContent('1 / 4')
  })

  it('names its icon and mode buttons in tooltips and speaks a ratio as "of"', () => {
    const mounted = mountCount()
    const decrease = mounted.root.querySelector<HTMLButtonElement>('.i-count-step--decrease')!
    const increase = mounted.root.querySelector<HTMLButtonElement>('.i-count-step--increase')!
    const mode = mounted.root.querySelector<HTMLButtonElement>('.count-mode')!
    const remove = mounted.root.querySelector<HTMLButtonElement>('.row-x')!
    expect(modTooltipLabel(decrease)).toBe('Decrease')
    expect(modTooltipLabel(increase)).toBe('Increase')
    expect(modTooltipLabel(mode)).toBe('Change mode')
    expect(modTooltipLabel(remove)).toBe('Remove')

    mode.click()
    mode.click()
    const value = mounted.root.querySelector<HTMLElement>('.i-count .n')!
    expect(value).toHaveTextContent('1 / 4')
    expect(value).toHaveAttribute('aria-label', 'WORKED EXAMPLES: 1 of 4')

    remove.click()
    expect([decrease, increase, mode, remove].map(modTooltipLabel)).toEqual([null, null, null, null])
    expect(modTooltipLabel(mounted.root.querySelector<HTMLButtonElement>('.count-mode')!)).toBe('Change mode')
    mounted.host.dispose()
  })

  it('renames and removes counters with one discrete commit per action', () => {
    const mounted = mountCount()
    const label = mounted.root.querySelector<HTMLElement>('.mod-sub')!
    label.focus()
    label.textContent = 'EXAMPLES'
    label.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    }))

    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0]).toMatchObject({ label: 'Rename count' })
    expect(mounted.commits[0].mod.state.items[0].label).toBe('EXAMPLES')
    expect(readModContext(mounted.commits[0].mod).sentences[0].text).toBe('EXAMPLES: 2.')

    expect(mounted.root.querySelector('.mod-add')).toBeNull()

    mounted.root.querySelector<HTMLButtonElement>('.row-x')!.click()
    expect(mounted.commits).toHaveLength(2)
    expect(mounted.commits[1]).toMatchObject({ label: 'Remove count' })
    expect(mounted.root.querySelectorAll('.i-countrow')).toHaveLength(1)
  })
})

describe('the shared Count mode change', () => {
  const sentence = (mod: Mod<'count'>) => readModContext(mod).sentences[0]?.text

  it('rescales every count to the same share of the new cap and keeps the scale', () => {
    const mod = countSeed()
    expect(mod.state).toMatchObject({ mode: 'number', steps: 4 })
    expect(mod.state.items.map(({ n }) => n)).toEqual([2, 1])

    expect(setCountMode(mod, 'percent')).toBe(true)
    expect(mod.state).toMatchObject({ mode: 'percent', steps: 4 })
    expect(mod.state.items.map(({ n }) => n)).toEqual([1, 0])
    expect(sentence(mod)).toBe('WORKED EXAMPLES: 25%.')

    expect(setCountMode(mod, 'ratio')).toBe(true)
    expect(mod.state).toMatchObject({ mode: 'ratio', steps: 4 })
    expect(mod.state.items.map(({ n }) => n)).toEqual([1, 0])
    expect(sentence(mod)).toBe('WORKED EXAMPLES: 1 out of 4.')

    expect(setCountMode(mod, 'number')).toBe(true)
    expect(mod.state).toMatchObject({ mode: 'number', steps: 4 })
    expect(mod.state.items.map(({ n }) => n)).toEqual([3, 0])
  })

  it('clamps rescaled counts to the new cap and never below zero', () => {
    const full = countSeed()
    full.state.steps = 3
    full.state.items[0].n = 10
    full.state.items[1].n = 0
    setCountMode(full, 'percent')
    expect(full.state.items.map(({ n }) => n)).toEqual([3, 0])

    const outOfRange = countSeed()
    outOfRange.state.items[0].n = 12
    outOfRange.state.items[1].n = -2
    setCountMode(outOfRange, 'ratio')
    expect(outOfRange.state.items.map(({ n }) => n)).toEqual([4, 0])
  })

  it('keeps each Percent share and each Ratio count when the scale max changes', () => {
    const percent = countSeed()
    percent.state.mode = 'percent'
    percent.state.items[0].n = 2
    expect(sentence(percent)).toBe('WORKED EXAMPLES: 50%.')
    expect(setCountScale(percent, 10)).toBe(true)
    expect(percent.state.items.map(({ n }) => n)).toEqual([5, 3])
    expect(sentence(percent)).toBe('WORKED EXAMPLES: 50%.')
    expect(setCountScale(percent, 10)).toBe(false)

    const walked = countSeed()
    walked.state.mode = 'percent'
    walked.state.items[0].n = 2
    const memory = new Map<string, number>()
    setCountScale(walked, 3, memory)
    expect(walked.state.items[0].n).toBe(2)
    for (let steps = 4; steps <= 10; steps += 1) setCountScale(walked, steps, memory)
    expect(sentence(walked)).toBe('WORKED EXAMPLES: 50%.')
    walked.state.items[0].n = 8
    setCountScale(walked, 5, memory)
    expect(sentence(walked)).toBe('WORKED EXAMPLES: 80%.')

    const ratio = countSeed()
    ratio.state.mode = 'ratio'
    ratio.state.items[0].n = 3
    setCountScale(ratio, 10)
    expect(sentence(ratio)).toBe('WORKED EXAMPLES: 3 out of 10.')
    setCountScale(ratio, 2)
    expect(ratio.state.items.map(({ n }) => n)).toEqual([2, 1])
    expect(sentence(ratio)).toBe('WORKED EXAMPLES: 2 out of 2.')

    const number = countSeed()
    setCountScale(number, 9)
    expect(number.state).toMatchObject({ mode: 'number', steps: 9 })
    expect(number.state.items.map(({ n }) => n)).toEqual([2, 1])
  })

  it('leaves the candidate untouched when the mode does not change', () => {
    const mod = countSeed()
    mod.treatOverride = defaultTreatment(mod)
    const before = structuredClone(mod)
    expect(setCountMode(mod, 'number')).toBe(false)
    expect(mod).toEqual(before)
  })

  it('drops a guide override that now equals the default and keeps a custom one byte for byte', () => {
    const matching = countSeed()
    const asPercent = structuredClone(matching)
    asPercent.state.mode = 'percent'
    matching.treatOverride = `  ${defaultTreatment(asPercent)}  `
    setCountMode(matching, 'percent')
    expect(matching.treatOverride).toBeNull()

    const custom = countSeed()
    custom.treatOverride = '  Treat counts loosely.  '
    setCountMode(custom, 'ratio')
    expect(custom.treatOverride).toBe('  Treat counts loosely.  ')

    const oldDefault = countSeed()
    oldDefault.treatOverride = defaultTreatment(oldDefault)
    setCountMode(oldDefault, 'percent')
    expect(oldDefault.treatOverride).toBe(defaultTreatment(countSeed()))
  })

  it('cycles the Card mode through the same rescale and guide rule', () => {
    const mod = countSeed()
    const asPercent = structuredClone(mod)
    asPercent.state.mode = 'percent'
    mod.treatOverride = defaultTreatment(asPercent)
    const mounted = mountCount(mod)
    const mode = mounted.root.querySelector<HTMLButtonElement>('.count-mode')!
    expect(mode).toHaveAccessibleName('Count mode NUMBER. Change to PERCENT')

    mode.click()

    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0].label).toBe('Change count mode')
    expect(mounted.commits[0].mod.state).toMatchObject({ mode: 'percent', steps: 4 })
    expect(mounted.commits[0].mod.state.items.map(({ n }) => n)).toEqual([1, 0])
    expect(mounted.commits[0].mod.treatOverride).toBeNull()
    expect(mode).toHaveAccessibleName('Count mode PERCENT. Change to RATIO')
  })
})
