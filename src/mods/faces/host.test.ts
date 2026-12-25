// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Mod } from '../model'
import { createSeedMod } from '../seeds'
import type { DeepReadonly } from '../snapshot'
import { mountModFaceHost } from './host'
import type { AnimationFrameScheduler } from './pointerGesture'
import { sliderFaceDefinition } from './sliderFace'
import type {
  ModFaceDefinition,
  ModFaceMountContext,
  ModFaceRenderState,
  ModFaceSettingsMountContext,
  ModFaceSettingsRenderState,
} from './types'

type SliderMod = Mod<'slider'>

const sliderSeed = () => createSeedMod('slider', { createId: (_, ordinal) => `part-${ordinal}` })

function settingsProbe(log: string[] = []) {
  const previews: Array<DeepReadonly<SliderMod> | null> = []
  const updates: ModFaceSettingsRenderState<'slider'>[] = []
  const contexts: ModFaceSettingsMountContext<'slider'>[] = []
  const dispose = vi.fn()
  const settings: ModFaceDefinition<'slider'>['settings'] = (context) => {
    contexts.push(context)
    return {
      update: (state) => {
        updates.push(state)
        log.push(`update:${state.mod.state.items[0].v}`)
      },
      preview: (mod) => {
        previews.push(mod)
        log.push(`preview:${mod ? mod.state.items[0].v : 'null'}`)
      },
      dispose,
    }
  }
  return { previews, updates, contexts, dispose, settings, log }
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

function pointerEvent(type: string, clientX: number): PointerEvent {
  const event = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent
  Object.defineProperties(event, {
    pointerId: { value: 3 },
    button: { value: 0 },
    clientX: { value: clientX },
    clientY: { value: 0 },
  })
  return event
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('the imperative Mod face host', () => {
  it('gates the face with selection plus canEdit and keeps unselected content draggable', () => {
    const root = document.createElement('div')
    const updates: ModFaceRenderState<'slider'>[] = []
    const definition: ModFaceDefinition<'slider'> = {
      kind: 'slider',
      mount: () => ({
        update: (state) => updates.push(state),
        dispose: vi.fn(),
      }),
    }
    const mod = createSeedMod('slider', { createId: (_, ordinal) => `part-${ordinal}` })
    const host = mountModFaceHost({
      root,
      definition,
      mod,
      selected: false,
      canEdit: true,
      commit: vi.fn(),
    })

    expect(updates[updates.length - 1]?.interactive).toBe(false)
    expect(root.classList.contains('nodrag')).toBe(false)
    expect(root.hasAttribute('inert')).toBe(true)
    expect(root).toHaveAttribute('aria-disabled', 'true')

    host.update({ mod, selected: true, canEdit: false })
    expect(updates[updates.length - 1]?.interactive).toBe(false)
    expect(root.classList.contains('nodrag')).toBe(true)

    host.update({ mod, selected: true, canEdit: true })
    expect(updates[updates.length - 1]?.interactive).toBe(true)
    expect(root.hasAttribute('inert')).toBe(false)
    expect(root).toHaveAttribute('aria-disabled', 'false')
  })

  it('detaches commits and reference-counts simultaneous gesture owners', () => {
    const root = document.createElement('div')
    const gestureStates: boolean[] = []
    const commits: ReturnType<typeof createSeedMod<'slider'>>[] = []
    let context: ModFaceMountContext<'slider'> | undefined
    const definition: ModFaceDefinition<'slider'> = {
      kind: 'slider',
      mount: (nextContext) => {
        context = nextContext
        return { update: vi.fn(), dispose: vi.fn() }
      },
    }
    const mod = createSeedMod('slider', { createId: (_, ordinal) => `part-${ordinal}` })
    mountModFaceHost({
      root,
      definition,
      mod,
      selected: true,
      canEdit: true,
      onGestureChange: (active) => gestureStates.push(active),
      commit: (next) => {
        commits.push(next)
        return true
      },
    })

    const releaseFirst = context!.beginGesture()
    const releaseSecond = context!.beginGesture()
    expect(gestureStates).toEqual([true])
    releaseFirst()
    expect(gestureStates).toEqual([true])
    releaseSecond()
    releaseSecond()
    expect(gestureStates).toEqual([true, false])

    const next = structuredClone(mod)
    next.state.items[0].v = 88
    expect(context!.commit(next, 'Adjust slider')).toBe(true)
    expect(commits).toHaveLength(1)
    expect(commits[0]).not.toBe(next)
    next.state.items[0].v = 1
    expect(commits[0].state.items[0].v).toBe(88)
  })

  it('marks each scroll edge that hides face content and clears the marks on disposal', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const definition: ModFaceDefinition<'slider'> = {
      kind: 'slider',
      mount: () => ({ update: vi.fn(), dispose: vi.fn() }),
    }
    const metrics = { scrollHeight: 120, clientHeight: 120, scrollTop: 0 }
    for (const key of Object.keys(metrics) as Array<keyof typeof metrics>) {
      Object.defineProperty(root, key, { configurable: true, get: () => metrics[key] })
    }
    const mod = createSeedMod('slider', { createId: (_, ordinal) => `part-${ordinal}` })
    const host = mountModFaceHost({ root, definition, mod, selected: true, canEdit: true, commit: vi.fn() })

    expect(root).not.toHaveAttribute('data-scroll-top')
    expect(root).not.toHaveAttribute('data-scroll-bottom')

    metrics.scrollHeight = 200
    host.update({ mod, selected: true, canEdit: true })
    expect(root).toHaveAttribute('data-scroll-bottom', 'true')
    expect(root).not.toHaveAttribute('data-scroll-top')

    metrics.scrollTop = 40
    root.dispatchEvent(new Event('scroll'))
    expect(root).toHaveAttribute('data-scroll-top', 'true')
    expect(root).toHaveAttribute('data-scroll-bottom', 'true')
    metrics.scrollTop = 79
    root.dispatchEvent(new Event('scroll'))
    expect(root).toHaveAttribute('data-scroll-top', 'true')
    expect(root).not.toHaveAttribute('data-scroll-bottom')

    host.dispose()
    expect(root).not.toHaveAttribute('data-scroll-top')
    expect(root).not.toHaveAttribute('data-scroll-bottom')
    metrics.scrollTop = 0
    root.dispatchEvent(new Event('scroll'))
    expect(root).not.toHaveAttribute('data-scroll-bottom')
    root.remove()
  })

  it('forces outstanding gesture ownership and face DOM to retire on disposal', () => {
    const root = document.createElement('div')
    const faceNode = document.createElement('span')
    const gestureStates: boolean[] = []
    let context: ModFaceMountContext<'slider'> | undefined
    const dispose = vi.fn()
    const definition: ModFaceDefinition<'slider'> = {
      kind: 'slider',
      mount: (nextContext) => {
        context = nextContext
        root.append(faceNode)
        return { update: vi.fn(), dispose }
      },
    }
    const mod = createSeedMod('slider', { createId: (_, ordinal) => `part-${ordinal}` })
    const host = mountModFaceHost({
      root,
      definition,
      mod,
      selected: true,
      canEdit: true,
      onGestureChange: (active) => gestureStates.push(active),
      commit: vi.fn(),
    })

    context!.beginGesture()
    host.dispose()

    expect(dispose).toHaveBeenCalledOnce()
    expect(gestureStates).toEqual([true, false])
    expect(root.childElementCount).toBe(0)
    expect(root.classList.contains('mod-face-host')).toBe(false)
    expect(root.classList.contains('nodrag')).toBe(false)
    expect(() => host.update({ mod, selected: true, canEdit: true })).toThrow(/disposed/i)
  })

  it('mounts kind-owned settings with detached state and the host commit boundary', () => {
    const root = document.createElement('div')
    const settingsRoot = document.createElement('div')
    const settingsUpdates: ModFaceSettingsRenderState<'slider'>[] = []
    const commits: Array<{ mod: ReturnType<typeof createSeedMod<'slider'>>; label: string }> = []
    const settingsDispose = vi.fn()
    let settingsContext: ModFaceSettingsMountContext<'slider'> | undefined
    const definition: ModFaceDefinition<'slider'> = {
      kind: 'slider',
      mount: () => ({ update: vi.fn(), dispose: vi.fn() }),
      settings: (context) => {
        settingsContext = context
        context.root.append(document.createElement('label'))
        return {
          update: (state) => settingsUpdates.push(state),
          dispose: settingsDispose,
        }
      },
    }
    const mod = createSeedMod('slider', { createId: (_, ordinal) => `part-${ordinal}` })
    const originalValue = mod.state.items[0].v
    const host = mountModFaceHost({
      root,
      definition,
      mod,
      selected: true,
      canEdit: true,
      commit: (nextMod, label) => {
        commits.push({ mod: nextMod, label })
        return true
      },
    })

    const mountedSettings = host.mountSettings(settingsRoot)
    expect(mountedSettings).toBeDefined()
    expect(settingsContext!.mod).not.toBe(mod)
    expect(settingsContext!.mod.state.items[0].v).toBe(originalValue)
    expect(settingsContext!.interactive).toBe(true)
    mod.state.items[0].v = originalValue + 1
    expect(settingsContext!.mod.state.items[0].v).toBe(originalValue)

    const updatedMod = createSeedMod('slider', { createId: (_, ordinal) => `next-${ordinal}` })
    updatedMod.state.items[0].v = 82
    host.update({ mod: updatedMod, selected: false, canEdit: true })
    expect(settingsUpdates).toHaveLength(1)
    expect(settingsUpdates[0].mod).not.toBe(updatedMod)
    expect(settingsUpdates[0].mod.state.items[0].v).toBe(82)
    expect(settingsUpdates[0].interactive).toBe(false)

    const committedMod = structuredClone(updatedMod)
    committedMod.state.items[0].v = 63
    expect(settingsContext!.commit(committedMod, 'Edit option prompt')).toBe(true)
    expect(commits).toHaveLength(1)
    expect(commits[0]).toEqual({ mod: committedMod, label: 'Edit option prompt' })
    expect(commits[0].mod).not.toBe(committedMod)
    committedMod.state.items[0].v = 2
    expect(commits[0].mod.state.items[0].v).toBe(63)

    mountedSettings!.dispose()
    expect(settingsDispose).toHaveBeenCalledOnce()
    expect(settingsRoot.childElementCount).toBe(0)
    expect(settingsContext!.commit(updatedMod, 'Stale settings commit')).toBe(false)
    expect(commits).toHaveLength(1)
  })

  it('retires an open settings mount with the face host', () => {
    const root = document.createElement('div')
    const settingsRoot = document.createElement('div')
    const settingsDispose = vi.fn()
    const definition: ModFaceDefinition<'slider'> = {
      kind: 'slider',
      mount: () => ({ update: vi.fn(), dispose: vi.fn() }),
      settings: (context) => {
        context.root.append(document.createElement('input'))
        return { update: vi.fn(), dispose: settingsDispose }
      },
    }
    const mod = createSeedMod('slider', { createId: (_, ordinal) => `part-${ordinal}` })
    const host = mountModFaceHost({
      root,
      definition,
      mod,
      selected: true,
      canEdit: true,
      commit: vi.fn(),
    })

    host.mountSettings(settingsRoot)
    host.dispose()

    expect(settingsDispose).toHaveBeenCalledOnce()
    expect(settingsRoot.childElementCount).toBe(0)
  })
  it('streams a detached preview to open Settings only while a face gesture is outstanding', () => {
    const root = document.createElement('div')
    const probe = settingsProbe()
    let faceContext: ModFaceMountContext<'slider'> | undefined
    const definition: ModFaceDefinition<'slider'> = {
      kind: 'slider',
      mount: (context) => {
        faceContext = context
        return { update: vi.fn(), dispose: vi.fn() }
      },
      settings: probe.settings,
    }
    const mod = sliderSeed()
    const host = mountModFaceHost({ root, definition, mod, selected: true, canEdit: true, commit: () => true })
    const preview = faceContext!.previewSettings!

    const release = faceContext!.beginGesture()
    preview(mod)
    release()
    const settings = host.mountSettings(document.createElement('div'))!
    expect(probe.previews).toEqual([])

    preview(mod)
    expect(probe.previews).toEqual([])

    const releaseFirst = faceContext!.beginGesture()
    const releaseSecond = faceContext!.beginGesture()
    const moving = structuredClone(mod)
    moving.state.items[0].v = 71
    preview(moving)
    expect(probe.previews).toHaveLength(1)
    expect(probe.previews[0]).not.toBe(moving)
    expect(probe.previews[0]!.state.items[0].v).toBe(71)
    moving.state.items[0].v = 5
    expect(probe.previews[0]!.state.items[0].v).toBe(71)

    preview(createSeedMod('dial') as unknown as SliderMod)
    expect(probe.previews).toHaveLength(1)

    releaseFirst()
    expect(probe.previews).toHaveLength(1)
    releaseSecond()
    releaseSecond()
    expect(probe.previews).toEqual([probe.previews[0], null])

    host.update({ mod, selected: false, canEdit: true })
    const releaseLocked = faceContext!.beginGesture()
    preview(moving)
    releaseLocked()
    expect(probe.previews.filter(Boolean)).toHaveLength(1)

    host.update({ mod, selected: true, canEdit: true })
    settings.dispose()
    const releaseClosed = faceContext!.beginGesture()
    preview(moving)
    releaseClosed()
    host.dispose()
    preview(moving)
    expect(probe.previews.filter(Boolean)).toHaveLength(1)
  })

  it('hands an accepted face commit to open Settings before release and clears a refused one', () => {
    const root = document.createElement('div')
    const log: string[] = []
    const probe = settingsProbe(log)
    let accept = true
    let faceContext: ModFaceMountContext<'slider'> | undefined
    const definition: ModFaceDefinition<'slider'> = {
      kind: 'slider',
      mount: (context) => {
        faceContext = context
        return { update: vi.fn(), dispose: vi.fn() }
      },
      settings: probe.settings,
    }
    const mod = sliderSeed()
    const host = mountModFaceHost({
      root,
      definition,
      mod,
      selected: true,
      canEdit: true,
      commit: (next) => {
        log.push(`commit:${next.state.items[0].v}`)
        return accept
      },
    })
    const settings = host.mountSettings(document.createElement('div'))!

    const release = faceContext!.beginGesture()
    const moving = structuredClone(mod)
    moving.state.items[0].v = 70
    faceContext!.previewSettings!(moving)
    moving.state.items[0].v = 80
    expect(faceContext!.commit(moving, 'Adjust slider')).toBe(true)
    expect(log).toEqual(['preview:70', 'commit:80', 'update:80'])
    const accepted = probe.updates[probe.updates.length - 1]!
    expect(accepted.mod).not.toBe(moving)
    expect(accepted.interactive).toBe(true)
    moving.state.items[0].v = 1
    expect(accepted.mod.state.items[0].v).toBe(80)
    release()
    expect(log).toEqual(['preview:70', 'commit:80', 'update:80', 'preview:null'])

    settings.dispose()
    host.mountSettings(document.createElement('div'))
    expect(probe.contexts[1]!.mod.state.items[0].v).toBe(80)

    log.length = 0
    accept = false
    const releaseRefused = faceContext!.beginGesture()
    const refused = structuredClone(mod)
    refused.state.items[0].v = 30
    faceContext!.previewSettings!(refused)
    expect(faceContext!.commit(refused, 'Adjust slider')).toBe(false)
    expect(log).toEqual(['preview:30', 'commit:30', 'preview:null'])
    releaseRefused()
    expect(log.filter((entry) => entry.startsWith('update'))).toEqual([])
    expect(log[log.length - 1]).toBe('preview:null')

    log.length = 0
    accept = true
    const edited = structuredClone(mod)
    edited.state.items[0].v = 44
    expect(probe.contexts[1]!.commit(edited, 'Edit Mod prompt')).toBe(true)
    expect(log).toEqual(['commit:44'])
  })

  it('wires Settings cancellation and resync to the face and Card, and drops both once disposed', () => {
    const root = document.createElement('div')
    const probe = settingsProbe()
    const cancelGesture = vi.fn()
    const onSettingsResync = vi.fn()
    const definition: ModFaceDefinition<'slider'> = {
      kind: 'slider',
      mount: () => ({ update: vi.fn(), cancelGesture, dispose: vi.fn() }),
      settings: probe.settings,
    }
    const mod = sliderSeed()
    const host = mountModFaceHost({
      root,
      definition,
      mod,
      selected: true,
      canEdit: true,
      commit: () => true,
      onSettingsResync,
    })

    const first = host.mountSettings(document.createElement('div'))!
    probe.contexts[0]!.cancelFaceGesture!()
    probe.contexts[0]!.resync!()
    expect(cancelGesture).toHaveBeenCalledOnce()
    expect(onSettingsResync).toHaveBeenCalledOnce()

    first.dispose()
    probe.contexts[0]!.cancelFaceGesture!()
    probe.contexts[0]!.resync!()
    expect(probe.contexts[0]!.commit(mod, 'Stale settings commit')).toBe(false)
    expect(cancelGesture).toHaveBeenCalledOnce()
    expect(onSettingsResync).toHaveBeenCalledOnce()

    host.mountSettings(document.createElement('div'))
    host.dispose()
    probe.contexts[1]!.cancelFaceGesture!()
    probe.contexts[1]!.resync!()
    expect(probe.contexts[1]!.commit(mod, 'Stale settings commit')).toBe(false)
    expect(cancelGesture).toHaveBeenCalledOnce()
    expect(onSettingsResync).toHaveBeenCalledOnce()

    const plainHost = mountModFaceHost({
      root: document.createElement('div'),
      definition: { ...definition, mount: () => ({ update: vi.fn(), dispose: vi.fn() }) },
      mod,
      selected: true,
      canEdit: true,
      commit: () => true,
    })
    plainHost.mountSettings(document.createElement('div'))
    expect(() => probe.contexts[2]!.cancelFaceGesture!()).not.toThrow()
    plainHost.dispose()
  })

  it('hands its Card ID to every Settings mount, and none when it has no Card', () => {
    const probe = settingsProbe()
    const definition: ModFaceDefinition<'slider'> = {
      kind: 'slider',
      mount: () => ({ update: vi.fn(), dispose: vi.fn() }),
      settings: probe.settings,
    }
    const base = { definition, mod: sliderSeed(), selected: true, canEdit: true, commit: () => true }
    const host = mountModFaceHost({ ...base, root: document.createElement('div'), cardId: 'card-7' })
    host.mountSettings(document.createElement('div'))!.dispose()
    host.mountSettings(document.createElement('div'))
    expect(probe.contexts.map((context) => context.cardId)).toEqual(['card-7', 'card-7'])
    host.dispose()

    const plain = mountModFaceHost({ ...base, root: document.createElement('div') })
    plain.mountSettings(document.createElement('div'))
    expect(probe.contexts[2]).not.toHaveProperty('cardId')
    plain.dispose()
  })

  it('silences preview forwarding before a face cancels its drag during disposal', () => {
    const root = document.createElement('div')
    const probe = settingsProbe()
    const gestureStates: boolean[] = []
    let faceContext: ModFaceMountContext<'slider'> | undefined
    let releaseDrag: (() => void) | undefined
    const mod = sliderSeed()
    const definition: ModFaceDefinition<'slider'> = {
      kind: 'slider',
      mount: (context) => {
        faceContext = context
        return {
          update: vi.fn(),
          dispose: () => {
            context.previewSettings?.(mod)
            releaseDrag?.()
          },
        }
      },
      settings: probe.settings,
    }
    const host = mountModFaceHost({
      root,
      definition,
      mod,
      selected: true,
      canEdit: true,
      onGestureChange: (active) => gestureStates.push(active),
      commit: () => true,
    })
    host.mountSettings(document.createElement('div'))
    releaseDrag = faceContext!.beginGesture()
    faceContext!.previewSettings!(mod)
    expect(probe.previews).toHaveLength(1)

    host.dispose()

    expect(probe.previews).toHaveLength(1)
    expect(probe.dispose).toHaveBeenCalledOnce()
    expect(gestureStates).toEqual([true, false])
  })

  it('cancels a live slider drag on additive growth or lost eligibility without a commit', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const log: string[] = []
    const probe = settingsProbe(log)
    const scheduler = frameHarness()
    const commits: SliderMod[] = []
    const gestureStates: boolean[] = []
    const mod = sliderSeed()
    const host = mountModFaceHost({
      root,
      definition: { ...sliderFaceDefinition, settings: probe.settings },
      mod,
      selected: true,
      canEdit: true,
      animationFrames: scheduler,
      onGestureChange: (active) => gestureStates.push(active),
      commit: (next) => {
        commits.push(next)
        return true
      },
    })
    host.mountSettings(document.createElement('div'))
    const prepare = () => {
      const track = root.querySelector<HTMLElement>('[role="slider"]')!
      const rail = track.querySelector<HTMLElement>('.i-rail')!
      rail.getBoundingClientRect = () => ({
        x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 24, width: 100, height: 24, toJSON: () => ({}),
      })
      Object.assign(track, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() })
      return track
    }

    const track = prepare()
    track.dispatchEvent(pointerEvent('pointerdown', 30))
    track.dispatchEvent(pointerEvent('pointermove', 90))
    scheduler.flush()
    expect(log).toEqual(['preview:30', 'preview:90'])

    const grown = structuredClone(mod)
    grown.state.items.push({ id: 'part-grown', label: 'DEPTH', v: 50, frame: '' })
    host.update({ mod: grown, selected: true, canEdit: true })
    expect(gestureStates).toEqual([true, false])
    expect(commits).toHaveLength(0)
    expect(probe.previews[probe.previews.length - 1]).toBeNull()
    expect(probe.updates[probe.updates.length - 1]!.mod.state.items).toHaveLength(3)
    track.dispatchEvent(pointerEvent('pointerup', 95))
    expect(commits).toHaveLength(0)

    const grownTrack = prepare()
    grownTrack.dispatchEvent(pointerEvent('pointerdown', 20))
    grownTrack.dispatchEvent(pointerEvent('pointermove', 40))
    scheduler.flush()
    log.length = 0
    host.update({ mod: grown, selected: false, canEdit: true })
    expect(gestureStates).toEqual([true, false, true, false])
    expect(log).toEqual(['preview:null', `update:${grown.state.items[0].v}`])
    expect(probe.updates[probe.updates.length - 1]!.interactive).toBe(false)
    grownTrack.dispatchEvent(pointerEvent('pointerup', 60))
    expect(commits).toHaveLength(0)
    host.dispose()
  })
})
