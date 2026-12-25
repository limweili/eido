// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mod, ModKind } from '../model'
import { createSeedMod } from '../seeds'
import { dialFaceDefinition } from './dialFace'
import { modTooltipLabel } from './domTooltip'
import { mountModFaceHost } from './host'
import type { AnimationFrameScheduler } from './pointerGesture'
import type { ModFaceDefinition, ModFaceSettingsMountContext } from './types'

function pointerEvent(
  type: string,
  { pointerId = 7, button = 0, clientY = 0, shiftKey = false } = {},
): PointerEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperties(event, {
    pointerId: { value: pointerId },
    button: { value: button },
    clientY: { value: clientY },
    shiftKey: { value: shiftKey },
  })
  return event
}

function dialRect(height: number): DOMRect {
  return {
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: height,
    bottom: height,
    width: height,
    height,
    toJSON: () => ({}),
  }
}

function mountDial() {
  const root = document.createElement('div')
  document.body.append(root)
  const commits: Array<{ mod: Mod<'dial'>; label: string }> = []
  const mod = createSeedMod('dial', { createId: (_, ordinal) => `dial-${ordinal}` })
  const host = mountModFaceHost({
    root,
    definition: dialFaceDefinition,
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

function mountStreamingDial({ commitResult = true } = {}) {
  const root = document.createElement('div')
  document.body.append(root)
  const scheduler = frameHarness()
  const events: string[] = []
  const commits: Mod<'dial'>[] = []
  const gestures: boolean[] = []
  const probe = settingsProbe(dialFaceDefinition, events)
  const mod = createSeedMod('dial', { createId: (_, ordinal) => `dial-${ordinal}` })
  const host = mountModFaceHost({
    root,
    definition: probe.definition,
    mod,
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
  const dial = root.querySelector<HTMLElement>('[role="slider"]')!
  dial.getBoundingClientRect = vi.fn(() => dialRect(40))
  Object.assign(dial, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
  return { root, dial, scheduler, events, commits, gestures, probe, host }
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('the dial face', () => {
  it('derives the same turn from its rendered dial rect at two non-1 zoom scales', () => {
    const run = (height: number) => {
      const mounted = mountDial()
      const dial = mounted.root.querySelector<HTMLElement>('[role="slider"]')!
      dial.getBoundingClientRect = vi.fn(() => dialRect(height))
      Object.assign(dial, {
        setPointerCapture: vi.fn(),
        releasePointerCapture: vi.fn(),
      })

      dial.dispatchEvent(pointerEvent('pointerdown', { clientY: 200 }))
      dial.dispatchEvent(pointerEvent('pointerup', { clientY: 200 - height / 2 }))

      expect(dial.getBoundingClientRect).toHaveBeenCalledOnce()
      expect(mounted.commits).toHaveLength(1)
      expect(mounted.commits[0]).toMatchObject({ label: 'Adjust dial' })
      const value = mounted.commits[0].mod.state.items[0].v
      mounted.host.dispose()
      return value
    }

    expect(run(30)).toBe(60)
    expect(run(120)).toBe(60)
  })

  it('announces and commits keyboard turns without leaking keys to the Board', () => {
    const mounted = mountDial()
    const dial = mounted.root.querySelector<HTMLElement>('[role="slider"]')!
    const boardKey = vi.fn()
    mounted.root.parentElement!.addEventListener('keydown', boardKey)

    const key = new KeyboardEvent('keydown', {
      key: 'ArrowUp',
      bubbles: true,
      cancelable: true,
    })
    dial.dispatchEvent(key)

    expect(key.defaultPrevented).toBe(true)
    expect(boardKey).not.toHaveBeenCalled()
    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0].mod.state.items[0].v).toBe(41)
    expect(dial).toHaveAttribute('aria-valuenow', '41')
    expect(dial).toHaveAttribute('aria-valuetext', '41%')
  })

  it('moves 10 points per Page key when smooth', () => {
    const mounted = mountDial()
    const dial = mounted.root.querySelector<HTMLElement>('[role="slider"]')!
    dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true, cancelable: true }))
    expect(mounted.commits[0].mod.state.items[0].v).toBe(50)
    dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true }))
    expect(mounted.commits[1].mod.state.items[0].v).toBe(40)
  })

  it('drops the Remove tooltip with the dial it removed', () => {
    const mounted = mountDial()
    const removes = [...mounted.root.querySelectorAll<HTMLButtonElement>('.row-x')]
    expect(removes.map(modTooltipLabel)).toEqual(['Remove', 'Remove', 'Remove'])
    removes[0].click()
    expect(modTooltipLabel(removes[0])).toBeNull()
    const remaining = [...mounted.root.querySelectorAll<HTMLButtonElement>('.row-x')]
    expect(remaining.map(modTooltipLabel)).toEqual(['Remove', 'Remove'])
    mounted.host.dispose()
    expect(remaining.map(modTooltipLabel)).toEqual([null, null])
  })

  it('renames and removes dials with one discrete commit per action', () => {
    const mounted = mountDial()
    const label = mounted.root.querySelector<HTMLElement>('.mod-sub')!
    label.focus()
    label.textContent = 'PRECISION'
    label.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    }))

    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0]).toMatchObject({ label: 'Rename dial' })
    expect(mounted.commits[0].mod.state.items[0].label).toBe('PRECISION')

    expect(mounted.root.querySelector('.mod-add')).toBeNull()

    mounted.root.querySelector<HTMLButtonElement>('.row-x')!.click()
    expect(mounted.commits).toHaveLength(2)
    expect(mounted.commits[1]).toMatchObject({ label: 'Remove dial' })
    expect(mounted.root.querySelectorAll('[role="slider"]')).toHaveLength(2)
  })

  it('keeps dial chrome keys inside the Mod and refreshes its removal announcement', () => {
    const mounted = mountDial()
    const boardKey = vi.fn()
    mounted.root.parentElement!.addEventListener('keydown', boardKey)
    const label = mounted.root.querySelector<HTMLElement>('.mod-sub')!
    const remove = mounted.root.querySelector<HTMLButtonElement>('.row-x')!

    label.focus()
    label.textContent = 'PRECISION'
    label.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    }))

    expect(remove).toHaveAttribute('aria-label', 'Remove PRECISION')
    expect(modTooltipLabel(remove)).toBe('Remove')

    remove.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(boardKey).not.toHaveBeenCalled()
  })
})

describe('the dial face streaming to open Settings', () => {
  it('shows each turn frame in Settings before release, then commits once at the release coordinate', () => {
    const mounted = mountStreamingDial()
    const { dial } = mounted

    dial.dispatchEvent(pointerEvent('pointerdown', { clientY: 200 }))
    dial.dispatchEvent(pointerEvent('pointermove', { clientY: 180 }))
    dial.dispatchEvent(pointerEvent('pointermove', { clientY: 170 }))
    expect(mounted.probe.previews).toEqual([])
    mounted.scheduler.flush()

    expect(mounted.probe.previews.map((mod) => mod?.state.items[0].v)).toEqual([70])
    expect(mounted.probe.previews[0]!.state.items.map(({ v }) => v)).toEqual([70, 20, 70])
    expect(mounted.commits).toHaveLength(0)
    expect(mounted.root.querySelector('[role="slider"]')).toBe(dial)

    dial.dispatchEvent(pointerEvent('pointerup', { clientY: 160 }))
    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0].state.items[0].v).toBe(80)
    expect(mounted.events.slice(-3)).toEqual(['commit', 'update', 'clear'])
    expect(mounted.gestures).toEqual([true, false])
    expect(mounted.probe.contexts).toHaveLength(1)
  })

  it('cancels a held turn from Settings with no commit and restores the baseline', () => {
    const mounted = mountStreamingDial()
    const { dial } = mounted

    dial.dispatchEvent(pointerEvent('pointerdown', { clientY: 200 }))
    dial.dispatchEvent(pointerEvent('pointermove', { clientY: 150 }))
    mounted.scheduler.flush()
    expect(dial).toHaveAttribute('aria-valuenow', '90')

    mounted.probe.contexts[0]!.cancelFaceGesture!()
    expect(mounted.gestures).toEqual([true, false])
    expect(mounted.probe.previews[mounted.probe.previews.length - 1]).toBeNull()
    expect(dial).toHaveAttribute('aria-valuenow', '40')
    dial.dispatchEvent(pointerEvent('pointerup', { clientY: 140 }))
    expect(mounted.commits).toHaveLength(0)

    dial.dispatchEvent(pointerEvent('pointerdown', { clientY: 200 }))
    dial.dispatchEvent(pointerEvent('pointerup', { clientY: 200 }))
    expect(mounted.commits).toHaveLength(0)
    expect(mounted.gestures).toEqual([true, false, true, false])
  })

  it('restores the baseline and clears Settings when the store refuses the turn', () => {
    const mounted = mountStreamingDial({ commitResult: false })
    const { dial } = mounted

    dial.dispatchEvent(pointerEvent('pointerdown', { clientY: 200 }))
    dial.dispatchEvent(pointerEvent('pointerup', { clientY: 170 }))

    expect(mounted.commits).toHaveLength(1)
    expect(dial).toHaveAttribute('aria-valuenow', '40')
    const afterCommit = mounted.events.slice(mounted.events.indexOf('commit') + 1)
    expect(afterCommit).not.toContain('update')
    expect(afterCommit[0]).toBe('clear')
  })
})
