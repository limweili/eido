// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mod, ModKind } from '../model'
import { createSeedMod } from '../seeds'
import { modTooltipLabel } from './domTooltip'
import { mountModFaceHost } from './host'
import { mixerFaceDefinition } from './mixerFace'
import type { AnimationFrameScheduler } from './pointerGesture'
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

function rect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    left: 0,
    top,
    right: 300,
    bottom: top + height,
    width: 300,
    height,
    toJSON: () => ({}),
  }
}

function mountMixer({ selected = true, commitResult = true } = {}) {
  const root = document.createElement('div')
  document.body.append(root)
  const scheduler = frameHarness()
  const commits: Array<{ mod: Mod<'mixer'>; label: string }> = []
  const gestures: boolean[] = []
  const mod = createSeedMod('mixer', { createId: (_, ordinal) => `mixer-${ordinal}` })
  const host = mountModFaceHost({
    root,
    definition: mixerFaceDefinition,
    mod,
    selected,
    canEdit: true,
    animationFrames: scheduler,
    onGestureChange: (active) => gestures.push(active),
    commit: (next, label) => {
      commits.push({ mod: next, label })
      return commitResult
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

function mountStreamingMixer({ commitResult = true } = {}) {
  const root = document.createElement('div')
  document.body.append(root)
  const scheduler = frameHarness()
  const events: string[] = []
  const commits: Mod<'mixer'>[] = []
  const gestures: boolean[] = []
  const probe = settingsProbe(mixerFaceDefinition, events)
  const host = mountModFaceHost({
    root,
    definition: probe.definition,
    mod: createSeedMod('mixer', { createId: (_, ordinal) => `mixer-${ordinal}` }),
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
  const well = root.querySelector<HTMLElement>('.i-bd')!
  const grip = root.querySelector<HTMLElement>('.bd-grip')!
  well.getBoundingClientRect = vi.fn(() => rect(20, 200))
  Object.assign(grip, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
  return { root, grip, scheduler, events, commits, gestures, probe, host }
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('the reference mixer face', () => {
  it('trades share between two neighbours from the rendered well rect at two non-1 zoom scales', () => {
    const run = (top: number, height: number, pointerDelta: number) => {
      const mounted = mountMixer()
      const well = mounted.root.querySelector<HTMLElement>('.i-bd')!
      const grip = mounted.root.querySelector<HTMLElement>('.bd-grip')!
      well.getBoundingClientRect = vi.fn(() => rect(top, height))
      Object.defineProperty(well, 'clientHeight', {
        configurable: true,
        get: () => { throw new Error('layout pixels are not the gesture seam') },
      })
      Object.assign(grip, {
        setPointerCapture: vi.fn(),
        releasePointerCapture: vi.fn(),
      })

      grip.dispatchEvent(pointerEvent('pointerdown', { clientY: top + height / 2 }))
      grip.dispatchEvent(pointerEvent('pointerup', { clientY: top + height / 2 + pointerDelta }))

      expect(well.getBoundingClientRect).toHaveBeenCalled()
      expect(mounted.commits).toHaveLength(1)
      expect(mounted.commits[0].label).toBe('Adjust mixer')
      const values = mounted.commits[0].mod.state.items.map(({ v }) => v)
      expect(values).toEqual([60, 22, 18])
      expect(values.reduce((sum, value) => sum + value, 0)).toBeCloseTo(100, 10)
      expect(mounted.gestures).toEqual([true, false])
      mounted.host.dispose()
      return values
    }

    expect(run(40, 88, 8.8)).toEqual(run(140, 352, 35.2))
  })

  it('coalesces local seam paint, attempts one atomic commit, and rolls back a rejected gesture', () => {
    const mounted = mountMixer({ commitResult: false })
    const well = mounted.root.querySelector<HTMLElement>('.i-bd')!
    const grip = mounted.root.querySelector<HTMLElement>('.bd-grip')!
    well.getBoundingClientRect = vi.fn(() => rect(20, 200))
    Object.assign(grip, {
      setPointerCapture: vi.fn(),
      releasePointerCapture: vi.fn(),
    })

    grip.dispatchEvent(pointerEvent('pointerdown', { clientY: 100 }))
    grip.dispatchEvent(pointerEvent('pointermove', { clientY: 120 }))
    grip.dispatchEvent(pointerEvent('pointermove', { clientY: 140 }))
    expect(mounted.commits).toHaveLength(0)
    expect(mounted.scheduler.pending()).toBe(1)

    mounted.scheduler.flush()
    expect(grip).toHaveAttribute('aria-valuenow', '70')
    expect(mounted.commits).toHaveLength(0)

    grip.dispatchEvent(pointerEvent('pointerup', { clientY: 130 }))
    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0].mod.state.items.map(({ v }) => v)).toEqual([65, 17, 18])
    expect(grip).toHaveAttribute('aria-valuenow', '50')
    expect(mounted.gestures).toEqual([true, false])
    expect(mounted.scheduler.pending()).toBe(0)
  })

  it('exposes a keyboard seam and keeps shares normalized through in-face removal', () => {
    const mounted = mountMixer()
    const seam = mounted.root.querySelector<HTMLElement>('[role="slider"]')!
    const boardKey = vi.fn()
    mounted.root.parentElement!.addEventListener('keydown', boardKey)

    expect(seam).toHaveAttribute('aria-label', 'Seam between CLARITY and DEPTH')
    expect(seam).toHaveAttribute('aria-valuetext', '50% clarity, 32% depth')
    const key = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    seam.dispatchEvent(key)

    expect(key.defaultPrevented).toBe(true)
    expect(boardKey).not.toHaveBeenCalled()
    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0].mod.state.items.map(({ v }) => v)).toEqual([51, 31, 18])

    expect(mounted.root.querySelector('.mod-add--mixer')).toBeNull()

    mounted.root.querySelector<HTMLButtonElement>('.bd-band .row-x')!.click()
    expect(mounted.commits).toHaveLength(2)
    expect(mounted.commits[1].label).toBe('Remove mixer channel')
    expect(mounted.commits[1].mod.state.items).toHaveLength(2)
    expect(mounted.commits[1].mod.state.items.reduce((sum, item) => sum + item.v, 0)).toBeCloseTo(100, 10)
  })

  it('derives thin-band visibility from the unscaled layout well and retires a live gesture on disposal', () => {
    const mounted = mountMixer()
    const well = mounted.root.querySelector<HTMLElement>('.i-bd')!
    const grip = mounted.root.querySelector<HTMLElement>('.bd-grip')!
    const bands = mounted.root.querySelectorAll<HTMLElement>('.bd-band')
    const thinBands = () => [...bands].filter((band) => band.classList.contains('is-thin'))
    const layoutHeight = (height: number) => Object.defineProperty(well, 'clientHeight', {
      configurable: true,
      get: () => height,
    })

    well.getBoundingClientRect = vi.fn(() => rect(0, 104.4))
    layoutHeight(174)
    mounted.host.update({ mod: mounted.mod, selected: true, canEdit: true })
    expect(thinBands()).toEqual([])

    const small = structuredClone(mounted.mod)
    small.state.items.forEach((mixerItem, index) => { mixerItem.v = [84, 8, 8][index] })
    mounted.host.update({ mod: small, selected: true, canEdit: true })
    expect(thinBands()).toEqual([])

    layoutHeight(60)
    mounted.host.update({ mod: mounted.mod, selected: true, canEdit: true })
    expect(bands[0]).not.toHaveClass('is-thin')
    expect(bands[2]).toHaveClass('is-thin')

    Object.assign(grip, {
      setPointerCapture: vi.fn(),
      releasePointerCapture: vi.fn(),
    })
    grip.dispatchEvent(pointerEvent('pointerdown', { clientY: 20 }))
    grip.dispatchEvent(pointerEvent('pointermove', { clientY: 40 }))
    expect(mounted.scheduler.pending()).toBe(1)

    mounted.host.dispose()
    expect(mounted.gestures).toEqual([true, false])
    expect(mounted.scheduler.pending()).toBe(0)
    expect(mounted.commits).toHaveLength(0)
    expect(grip.releasePointerCapture).toHaveBeenCalledWith(8)
    expect(mounted.root.childElementCount).toBe(0)
  })
})

describe('mixer shares at the edges', () => {
  function mountShares(shares: number[]) {
    const root = document.createElement('div')
    document.body.append(root)
    const commits: Mod<'mixer'>[] = []
    const mod = createSeedMod('mixer', { createId: (_, ordinal) => `mixer-${ordinal}` })
    mod.state.items.forEach((item, index) => { item.v = shares[index] })
    const host = mountModFaceHost({
      root,
      definition: mixerFaceDefinition,
      mod,
      selected: true,
      canEdit: true,
      animationFrames: frameHarness(),
      onGestureChange: () => {},
      commit: (next) => {
        commits.push(next)
        return true
      },
    })
    return { root, commits, host }
  }
  const press = (target: HTMLElement, key: string) => target.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
  )

  it('never pushes a channel below 0% on a seam between two empty channels', () => {
    const mounted = mountShares([100, 0, 0])
    const seams = mounted.root.querySelectorAll<HTMLElement>('.bd-grip')
    const empty = seams[1]
    expect(Number(empty.getAttribute('aria-valuemin'))).toBeLessThanOrEqual(
      Number(empty.getAttribute('aria-valuemax')),
    )
    for (const key of ['ArrowUp', 'ArrowDown', 'Home', 'End']) press(empty, key)
    expect(mounted.commits).toHaveLength(0)

    press(seams[0], 'Home')
    expect(mounted.commits).toHaveLength(1)
    const values = mounted.commits[0].state.items.map(({ v }) => v)
    expect(values).toEqual([3, 97, 0])
    expect(values.every((value) => value >= 0)).toBe(true)
  })

  it('splits a narrow pair evenly instead of inverting its range', () => {
    const mounted = mountShares([96, 0, 4])
    const seam = mounted.root.querySelectorAll<HTMLElement>('.bd-grip')[1]
    expect(seam).toHaveAttribute('aria-valuemin', '2')
    expect(seam).toHaveAttribute('aria-valuemax', '2')
    press(seam, 'ArrowUp')
    expect(mounted.commits[0].state.items.map(({ v }) => v)).toEqual([96, 2, 2])
  })

  it('shows whole shares that add up to 100', () => {
    const mounted = mountShares([100 / 3, 100 / 3, 100 / 3])
    const shown = [...mounted.root.querySelectorAll('.bd-share')].map((share) => share.textContent)
    expect(shown).toEqual(['34%', '33%', '33%'])
    expect(mounted.root.querySelector('.bd-grip')).toHaveAttribute('aria-valuetext', '34% clarity, 33% depth')
  })

  it('labels every remove key and drops the tooltips on removal and dispose', () => {
    const mounted = mountShares([50, 32, 18])
    const removes = [...mounted.root.querySelectorAll<HTMLButtonElement>('.bd-band .row-x')]
    expect(removes.map((button) => modTooltipLabel(button))).toEqual(['Remove', 'Remove', 'Remove'])

    removes[0].click()
    expect(removes.map((button) => modTooltipLabel(button))).toEqual([null, null, null])
    expect(mounted.root.querySelectorAll('.bd-band .row-x')).toHaveLength(0)
    mounted.host.dispose()
  })
})

describe('the mixer face streaming to open Settings', () => {
  it('shows each share frame in Settings before release, then commits once at the release coordinate', () => {
    const mounted = mountStreamingMixer()
    const { grip } = mounted

    grip.dispatchEvent(pointerEvent('pointerdown', { clientY: 100 }))
    grip.dispatchEvent(pointerEvent('pointermove', { clientY: 120 }))
    grip.dispatchEvent(pointerEvent('pointermove', { clientY: 140 }))
    expect(mounted.probe.previews).toEqual([])
    mounted.scheduler.flush()

    expect(mounted.probe.previews.map((mod) => mod?.state.items.map(({ id, v }) => [id, v]))).toEqual([
      [['mixer-0', 70], ['mixer-1', 12], ['mixer-2', 18]],
    ])
    expect(mounted.commits).toHaveLength(0)
    expect(mounted.root.querySelector('.bd-grip')).toBe(grip)

    grip.dispatchEvent(pointerEvent('pointerup', { clientY: 130 }))
    expect(mounted.commits).toHaveLength(1)
    expect(mounted.commits[0].state.items.map(({ v }) => v)).toEqual([65, 17, 18])
    expect(mounted.events.slice(-3)).toEqual(['commit', 'update', 'clear'])
    expect(mounted.gestures).toEqual([true, false])
    expect(mounted.probe.contexts).toHaveLength(1)
  })

  it('cancels a held seam from Settings with no commit and restores the shares', () => {
    const mounted = mountStreamingMixer()
    const { grip } = mounted

    grip.dispatchEvent(pointerEvent('pointerdown', { clientY: 100 }))
    grip.dispatchEvent(pointerEvent('pointermove', { clientY: 140 }))
    mounted.scheduler.flush()
    expect(grip).toHaveAttribute('aria-valuenow', '70')

    mounted.probe.contexts[0]!.cancelFaceGesture!()
    expect(mounted.gestures).toEqual([true, false])
    expect(mounted.probe.previews[mounted.probe.previews.length - 1]).toBeNull()
    expect(grip).toHaveAttribute('aria-valuenow', '50')
    grip.dispatchEvent(pointerEvent('pointerup', { clientY: 130 }))
    expect(mounted.commits).toHaveLength(0)

    grip.dispatchEvent(pointerEvent('pointerdown', { clientY: 100 }))
    grip.dispatchEvent(pointerEvent('pointerup', { clientY: 100 }))
    expect(mounted.commits).toHaveLength(0)
    expect(mounted.gestures).toEqual([true, false, true, false])
  })

  it('restores the shares and clears Settings when the store refuses the seam', () => {
    const mounted = mountStreamingMixer({ commitResult: false })
    const { grip } = mounted

    grip.dispatchEvent(pointerEvent('pointerdown', { clientY: 100 }))
    grip.dispatchEvent(pointerEvent('pointerup', { clientY: 130 }))

    expect(mounted.commits).toHaveLength(1)
    expect(grip).toHaveAttribute('aria-valuenow', '50')
    const afterCommit = mounted.events.slice(mounted.events.indexOf('commit') + 1)
    expect(afterCommit).not.toContain('update')
    expect(afterCommit[0]).toBe('clear')
  })
})
