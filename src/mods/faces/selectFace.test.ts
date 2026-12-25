// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mod, ModKind } from '../model'
import { createSeedMod } from '../seeds'
import { modTooltipLabel } from './domTooltip'
import { mountModFaceHost } from './host'
import type { AnimationFrameScheduler } from './pointerGesture'
import { removeSelectOption, selectFaceDefinition } from './selectFace'
import type { ModFaceDefinition, ModFaceSettingsMountContext } from './types'

function pointerEvent(
  type: string,
  { pointerId = 8, button = 0, clientX = 0, clientY = 0 } = {},
): PointerEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    button: { value: button },
    clientX: { value: clientX },
    clientY: { value: clientY },
  })
  return event
}

function frameHarness(): AnimationFrameScheduler & { flush: () => void; pending: () => number } {
  let nextHandle = 1
  const callbacks = new Map<number, FrameRequestCallback>()
  return {
    request(callback) {
      const handle = nextHandle++
      callbacks.set(handle, callback)
      return handle
    },
    cancel(handle) {
      callbacks.delete(handle)
    },
    flush() {
      const queued = [...callbacks.values()]
      callbacks.clear()
      queued.forEach((callback) => callback(0))
    },
    pending: () => callbacks.size,
  }
}

function optionRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  }
}

function mountSelect() {
  const root = document.createElement('div')
  document.body.append(root)
  const scheduler = frameHarness()
  const commits: Array<{ mod: Mod<'select'>; label: string }> = []
  const gestures: boolean[] = []
  const mod = createSeedMod('select', { createId: (_, ordinal) => `option-${ordinal}` })
  const host = mountModFaceHost({
    root,
    definition: selectFaceDefinition,
    mod,
    selected: true,
    canEdit: true,
    animationFrames: scheduler,
    onGestureChange: (active) => gestures.push(active),
    commit: (next, label) => {
      commits.push({ mod: next, label })
      return true
    },
  })
  return { root, scheduler, commits, gestures, mod, host }
}

function settingsProbe<K extends ModKind>(definition: ModFaceDefinition<K>, events: string[]) {
  const previews: Array<Mod<K> | null> = []
  const contexts: ModFaceSettingsMountContext<K>[] = []
  const probed: ModFaceDefinition<K> = {
    ...definition,
    settings: (context) => {
      contexts.push(context)
      return {
        update: () => { events.push('update') },
        preview: (mod) => {
          previews.push(mod ? structuredClone(mod) as Mod<K> : null)
          events.push(mod ? 'preview' : 'clear')
        },
        dispose: () => {},
      }
    },
  }
  return { definition: probed, previews, contexts }
}

function mountStreamingSelect({ commitResult = true } = {}) {
  const root = document.createElement('div')
  document.body.append(root)
  const scheduler = frameHarness()
  const events: string[] = []
  const commits: Mod<'select'>[] = []
  const gestures: boolean[] = []
  const probe = settingsProbe(selectFaceDefinition, events)
  const host = mountModFaceHost({
    root,
    definition: probe.definition,
    mod: createSeedMod('select', { createId: (_, ordinal) => `option-${ordinal}` }),
    selected: true,
    canEdit: true,
    animationFrames: scheduler,
    onGestureChange: (active) => gestures.push(active),
    commit: (next) => {
      commits.push(next)
      events.push('commit')
      return commitResult
    },
  })
  host.mountSettings(document.createElement('div'))
  const group = root.querySelector<HTMLElement>('[role="radiogroup"]')!
  const cells = [...group.querySelectorAll<HTMLElement>('[role="radio"]')]
  Object.assign(group, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
  cells.forEach((cell, index) => {
    cell.getBoundingClientRect = vi.fn(() => optionRect(30 + index * 48, 40, 48, 32))
  })
  const centre = (index: number) => ({ clientX: 30 + index * 48 + 24, clientY: 56 })
  return { root, group, cells, centre, scheduler, events, commits, gestures, probe, host }
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('the reference select face', () => {
  it('picks by drag-across at two non-1 rendered scales and commits once on release', () => {
    const run = (scale: number) => {
      const mounted = mountSelect()
      const group = mounted.root.querySelector<HTMLElement>('[role="radiogroup"]')!
      const cells = [...group.querySelectorAll<HTMLElement>('[role="radio"]')]
      Object.assign(group, {
        setPointerCapture: vi.fn(),
        releasePointerCapture: vi.fn(),
      })
      cells.forEach((cell, index) => {
        cell.getBoundingClientRect = vi.fn(() => optionRect(
          30 + index * 48 * scale,
          40,
          48 * scale,
          32 * scale,
        ))
      })

      const start = cells[1].getBoundingClientRect()
      const end = cells[3].getBoundingClientRect()
      cells[1].dispatchEvent(pointerEvent('pointerdown', {
        clientX: start.left + start.width / 2,
        clientY: start.top + start.height / 2,
      }))
      group.dispatchEvent(pointerEvent('pointermove', {
        clientX: end.left + end.width / 2,
        clientY: end.top + end.height / 2,
      }))
      mounted.scheduler.flush()

      expect(cells[3]).toHaveAttribute('aria-checked', 'true')
      expect(mounted.commits).toHaveLength(0)

      group.dispatchEvent(pointerEvent('pointerup', {
        clientX: end.left + end.width / 2,
        clientY: end.top + end.height / 2,
      }))

      expect(mounted.commits).toHaveLength(1)
      expect(mounted.commits[0]).toMatchObject({ label: 'Pick option' })
      expect(mounted.gestures).toEqual([true, false])
      const picked = mounted.commits[0].mod.state.picked
      mounted.host.dispose()
      return picked
    }

    expect(run(0.6)).toBe(3)
    expect(run(1.8)).toBe(3)
  })

  it('leaves unselected options inert, then cycles the radio choice without leaking board keys', () => {
    const mounted = mountSelect()
    mounted.host.update({ mod: mounted.mod, selected: false, canEdit: true })
    const first = mounted.root.querySelector<HTMLElement>('[role="radio"]')!
    const boardKey = vi.fn()
    mounted.root.parentElement!.addEventListener('keydown', boardKey)

    first.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    }))
    expect(boardKey).toHaveBeenCalledOnce()
    expect(mounted.commits).toHaveLength(0)
    expect(first).toHaveAttribute('aria-disabled', 'true')
    expect(first.tabIndex).toBe(-1)

    mounted.host.update({ mod: mounted.mod, selected: true, canEdit: true })
    const key = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    })
    first.dispatchEvent(key)

    const radios = [...mounted.root.querySelectorAll<HTMLElement>('[role="radio"]')]
    expect(key.defaultPrevented).toBe(true)
    expect(boardKey).toHaveBeenCalledOnce()
    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0].mod.state.picked).toBe(1)
    expect(radios[0]).toHaveAttribute('aria-checked', 'false')
    expect(radios[1]).toHaveAttribute('aria-checked', 'true')
    expect(radios[1]).toHaveFocus()
    expect(radios[1].tabIndex).toBe(0)
  })

  it('switches to stacked pills at five options and keeps removal inside the face', () => {
    const mounted = mountSelect()
    expect(mounted.root.querySelector('.mod-add-select')).toBeNull()
    expect(mounted.root.querySelector('.i-seg')).toBeInTheDocument()
    expect(mounted.root.querySelector('.i-seg')).toHaveClass('i-seg--grid')

    const grown = structuredClone(mounted.mod)
    grown.state.options.push({ id: 'option-5', label: 'OPTION 5', frame: '' })
    mounted.host.update({ mod: grown, selected: true, canEdit: true })

    expect(mounted.root.querySelector('.i-seg')).not.toBeInTheDocument()
    expect(mounted.root.querySelector('.i-stack')).toBeInTheDocument()
    expect(mounted.root.querySelectorAll('[role="radio"]')).toHaveLength(5)

    for (let remaining = 5; remaining > 2; remaining -= 1) {
      const remove = mounted.root.querySelector<HTMLButtonElement>('.row-x')!
      expect(remove).toHaveAccessibleName(/^Remove /)
      expect(remove.closest('[role="radio"]')).toBeNull()
      remove.click()
      expect(mounted.root.querySelector('[role="radio"]:focus')).toBeInTheDocument()
    }

    expect(mounted.commits.map(({ label }) => label)).toEqual([
      'Remove option',
      'Remove option',
      'Remove option',
    ])
    expect(mounted.root.querySelectorAll('[role="radio"]')).toHaveLength(2)
    expect(mounted.root.querySelector('.row-x')).not.toBeInTheDocument()
    expect(mounted.root.querySelector('.i-seg')).toBeInTheDocument()
    expect(mounted.root.querySelector('.i-seg')).not.toHaveClass('i-seg--grid')
  })

  it('keeps the same option picked when an earlier option is removed', () => {
    const mounted = mountSelect()
    const picked = structuredClone(mounted.mod)
    picked.state.picked = 2
    mounted.host.update({ mod: picked, selected: true, canEdit: true })
    const removes = [...mounted.root.querySelectorAll<HTMLButtonElement>('.row-x')]
    expect(removes.map(modTooltipLabel)).toEqual(['Remove', 'Remove', 'Remove', 'Remove'])

    removes[0].click()
    const after = mounted.commits[0].mod
    expect(after.state.options.map(({ label }) => label)).toEqual(['TEAMMATE', 'CLIENT', 'PUBLIC'])
    expect(after.state.options[after.state.picked].label).toBe('CLIENT')
    expect(modTooltipLabel(removes[0])).toBeNull()
  })

  it('passes the pick to the option that takes the removed one\'s place', () => {
    const mod = createSeedMod('select', { createId: (_, ordinal) => `option-${ordinal}` })
    mod.state.picked = 1
    expect(removeSelectOption(mod, 'option-1')).toBe(true)
    expect(mod.state.options[mod.state.picked].label).toBe('CLIENT')
    mod.state.picked = 2
    expect(removeSelectOption(mod, 'option-3')).toBe(true)
    expect(mod.state.options[mod.state.picked].label).toBe('CLIENT')
    expect(removeSelectOption(mod, 'option-0')).toBe(false)
    expect(removeSelectOption(mod, 'missing')).toBe(false)
  })

  it('keeps removal keyboard activation separate from radio choice and refreshes accessible names', () => {
    const mounted = mountSelect()
    const updated = structuredClone(mounted.mod)
    updated.title = 'AUDIENCE'
    updated.state.options[0].label = 'TEAM'
    mounted.host.update({ mod: updated, selected: true, canEdit: true })

    const group = mounted.root.querySelector<HTMLElement>('[role="radiogroup"]')!
    const remove = mounted.root.querySelector<HTMLButtonElement>('[aria-label="Remove TEAM"]')!
    const boardKey = vi.fn()
    mounted.root.parentElement!.addEventListener('keydown', boardKey)
    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    })
    remove.dispatchEvent(enter)

    expect(group).toHaveAccessibleName('AUDIENCE options')
    expect(remove.closest('[role="radio"]')).toBeNull()
    expect(enter.defaultPrevented).toBe(false)
    expect(boardKey).not.toHaveBeenCalled()
    expect(mounted.commits).toHaveLength(0)

    remove.click()
    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0].label).toBe('Remove option')
    expect(mounted.root.querySelector('[role="radio"]:focus')).toBeInTheDocument()
  })

  it('rolls back a queued drag and releases gesture ownership on teardown', () => {
    const mounted = mountSelect()
    const group = mounted.root.querySelector<HTMLElement>('[role="radiogroup"]')!
    const cells = [...group.querySelectorAll<HTMLElement>('[role="radio"]')]
    const releasePointerCapture = vi.fn()
    Object.assign(group, { setPointerCapture: vi.fn(), releasePointerCapture })
    cells.forEach((cell, index) => {
      cell.getBoundingClientRect = vi.fn(() => optionRect(index * 50, 0, 50, 32))
    })

    cells[1].dispatchEvent(pointerEvent('pointerdown', { clientX: 75, clientY: 16 }))
    group.dispatchEvent(pointerEvent('pointermove', { clientX: 175, clientY: 16 }))
    expect(mounted.scheduler.pending()).toBe(1)

    mounted.host.dispose()

    expect(mounted.gestures).toEqual([true, false])
    expect(mounted.scheduler.pending()).toBe(0)
    expect(mounted.commits).toHaveLength(0)
    expect(releasePointerCapture).toHaveBeenCalledWith(8)
    expect(mounted.root.childElementCount).toBe(0)
  })
})

describe('the select face streaming to open Settings', () => {
  it('moves the Picked marker in Settings before release, then commits once at the release option', () => {
    const mounted = mountStreamingSelect()
    const { cells, group, centre } = mounted

    cells[1].dispatchEvent(pointerEvent('pointerdown', centre(1)))
    expect(mounted.probe.previews.map((mod) => mod?.state.picked)).toEqual([1])
    group.dispatchEvent(pointerEvent('pointermove', centre(3)))
    mounted.scheduler.flush()

    expect(mounted.probe.previews.map((mod) => mod?.state.picked)).toEqual([1, 3])
    expect(mounted.probe.previews[1]!.state.options.map(({ id }) => id)).toEqual([
      'option-0', 'option-1', 'option-2', 'option-3',
    ])
    expect(mounted.commits).toHaveLength(0)
    expect(cells[3]).toHaveAttribute('aria-checked', 'true')

    group.dispatchEvent(pointerEvent('pointerup', centre(2)))
    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0].state.picked).toBe(2)
    expect(mounted.events.slice(-3)).toEqual(['commit', 'update', 'clear'])
    expect(mounted.gestures).toEqual([true, false])
    expect(mounted.probe.contexts).toHaveLength(1)
  })

  it('cancels a held pick from Settings with no commit and restores the picked option', () => {
    const mounted = mountStreamingSelect()
    const { cells, group, centre } = mounted

    cells[1].dispatchEvent(pointerEvent('pointerdown', centre(1)))
    group.dispatchEvent(pointerEvent('pointermove', centre(2)))
    mounted.scheduler.flush()
    expect(cells[2]).toHaveAttribute('aria-checked', 'true')

    mounted.probe.contexts[0]!.cancelFaceGesture!()
    expect(mounted.gestures).toEqual([true, false])
    expect(mounted.probe.previews[mounted.probe.previews.length - 1]).toBeNull()
    expect(cells[0]).toHaveAttribute('aria-checked', 'true')
    expect(cells[2]).toHaveAttribute('aria-checked', 'false')
    group.dispatchEvent(pointerEvent('pointerup', centre(2)))
    expect(mounted.commits).toHaveLength(0)

    const previewCount = mounted.probe.previews.length
    cells[0].dispatchEvent(pointerEvent('pointerdown', centre(0)))
    group.dispatchEvent(pointerEvent('pointerup', centre(0)))
    expect(mounted.commits).toHaveLength(0)
    expect(mounted.probe.previews.slice(previewCount).filter(Boolean)).toEqual([])
  })

  it('restores the picked option and clears Settings when the store refuses the pick', () => {
    const mounted = mountStreamingSelect({ commitResult: false })
    const { cells, group, centre } = mounted

    cells[3].dispatchEvent(pointerEvent('pointerdown', centre(3)))
    group.dispatchEvent(pointerEvent('pointerup', centre(3)))

    expect(mounted.commits).toHaveLength(1)
    expect(cells[0]).toHaveAttribute('aria-checked', 'true')
    const afterCommit = mounted.events.slice(mounted.events.indexOf('commit') + 1)
    expect(afterCommit).not.toContain('update')
    expect(afterCommit[0]).toBe('clear')
  })
})
