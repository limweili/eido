// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../../graph/store'
import type { Card } from '../../graph/types'
import { commitV2Mod } from '../commit'
import type { Mod, ModKind } from '../model'
import { isValidMod, normalizeMod } from '../normalizer'
import { readModContext } from '../prompt'
import { createSeedMod } from '../seeds'
import { cloneDetached, type DeepReadonly } from '../snapshot'
import { modTooltipLabel } from './domTooltip'
import type { AnimationFrameScheduler } from './pointerGesture'
import { mountModSettings } from './settings'
import { sessionFor } from './settingsHistory'
import {
  moveModPart,
  mountSettingsGrip,
  SETTINGS_GRIP_TOOLTIP,
  visualIds,
  type ListKind,
  type SettingsGrip,
} from './settingsReorder'

function seed<K extends ModKind>(kind: K, tweak?: (mod: Mod<K>) => void): Mod<K> {
  const mod = createSeedMod(kind, { createId: (role, ordinal) => `${kind}-${role}-${ordinal}` })
  tweak?.(mod)
  return mod
}

function threeLaneFilter(): Mod<'filter'> {
  return seed('filter', (mod) => {
    mod.state.lanes.push(
      { id: 'filter-lane-x', label: 'DEPTH', mode: 'at-least', lo: 25, hi: 100, frame: '' },
      { id: 'filter-lane-y', label: 'TONE', mode: 'between', lo: 25, hi: 75, frame: 'Stay {value}.' },
    )
  })
}

function unevenPad(): Mod<'pad'> {
  return seed('pad', (mod) => {
    mod.state.axes.x.steps = 4
    mod.state.axes.x.frame = 'Lean {value}.'
    mod.state.axes.y.steps = 2
    mod.state.v = { x: 75, y: 50 }
  })
}

function dialOf(n: number): Mod<'dial'> {
  return seed('dial', (mod) => {
    mod.state.items = Array.from({ length: n }, (_, index) => ({
      id: `dial:${index}`,
      label: `PART ${index}`,
      v: (index * 7) % 101,
      frame: index % 2 ? `Part ${index} at {value}.` : '',
    }))
  })
}

function expectedOrder(ids: readonly string[], from: number, to: number): string[] {
  const next = [...ids]
  const [entry] = next.splice(from, 1)
  next.splice(to, 0, entry!)
  return next
}

type Movable = Readonly<{ name: string; list: ListKind; make: () => Mod }>

const MOVABLE: readonly Movable[] = [
  { name: 'slider items', list: 'parts', make: () => seed('slider') },
  { name: 'dial items', list: 'parts', make: () => seed('dial') },
  { name: 'count items', list: 'parts', make: () => seed('count') },
  { name: 'switch items', list: 'parts', make: () => seed('switch') },
  { name: 'mixer channels', list: 'parts', make: () => seed('mixer') },
  { name: 'filter lanes', list: 'parts', make: threeLaneFilter },
  { name: 'radar axes', list: 'parts', make: () => seed('radar') },
  { name: 'select options', list: 'parts', make: () => seed('select', (mod) => { mod.state.picked = 2 }) },
  { name: 'order items', list: 'parts', make: () => seed('order', (mod) => { mod.state.perm = [2, 0, 1] }) },
  { name: 'matrix rows', list: 'rows', make: () => seed('matrix') },
  { name: 'matrix columns', list: 'cols', make: () => seed('matrix') },
  { name: 'pad axes', list: 'parts', make: () => unevenPad() },
]

function recordsById(mod: Mod, list: ListKind): Map<string, string> {
  const entries: Array<[string, unknown]> = []
  switch (mod.kind) {
    case 'slider':
    case 'dial':
    case 'count':
    case 'switch':
    case 'mixer':
    case 'order':
      mod.state.items.forEach((item) => entries.push([item.id, item]))
      break
    case 'filter':
      mod.state.lanes.forEach((lane) => entries.push([lane.id, lane]))
      break
    case 'radar':
      mod.state.axes.forEach((axis) => entries.push([axis.id, axis]))
      break
    case 'select':
      mod.state.options.forEach((option) => entries.push([option.id, option]))
      break
    case 'matrix': {
      const { rows, cols, cells } = mod.state
      if (list === 'rows') {
        rows.forEach((row, r) => entries.push([row.id, {
          row,
          cells: Object.fromEntries(cols.map((col, c) => [col.id, cells[r]![c]])),
        }]))
      } else {
        cols.forEach((col, c) => entries.push([col.id, {
          col,
          cells: Object.fromEntries(rows.map((row, r) => [row.id, cells[r]![c]])),
        }]))
      }
      break
    }
    case 'pad': {
      const { axes, v } = mod.state
      entries.push([axes.x.id, { axis: axes.x, value: v.x }], [axes.y.id, { axis: axes.y, value: v.y }])
      break
    }
  }
  return new Map(entries.map(([id, value]) => [id, JSON.stringify(value)]))
}

function pickedId(mod: Mod): string | undefined {
  return mod.kind === 'select' ? mod.state.options[mod.state.picked]?.id : undefined
}

describe('moveModPart', () => {
  it.each(MOVABLE)('moves $name for every ordered source and destination pair', ({ list, make }) => {
    const base = make()
    expect(isValidMod(base)).toBe(true)
    const ids = visualIds(base, list)
    expect(ids.length).toBeGreaterThanOrEqual(2)
    expect(new Set(ids).size).toBe(ids.length)
    const records = recordsById(base, list)
    let pairs = 0
    for (let from = 0; from < ids.length; from += 1) {
      for (let to = 0; to < ids.length; to += 1) {
        const next = cloneDetached(base)
        const moved = moveModPart(next, list, ids[from]!, to)
        if (from === to) {
          expect(moved).toBe(false)
          expect(JSON.stringify(next)).toBe(JSON.stringify(base))
          continue
        }
        pairs += 1
        expect(moved).toBe(true)
        const after = visualIds(next, list)
        expect(after).toEqual(expectedOrder(ids, from, to))
        expect(new Set(after).size).toBe(after.length)
        expect(recordsById(next, list)).toEqual(records)
        expect(pickedId(next)).toBe(pickedId(base))
        expect(isValidMod(next)).toBe(true)
        expect(normalizeMod(next)).toBe(next)
        expect(next.title).toBe(base.title)
        expect(next.treatOverride).toBe(base.treatOverride)
      }
    }
    expect(pairs).toBe(ids.length * (ids.length - 1))
  })

  it('walks every pair for Dial lengths 2 through 12 against the reference move', () => {
    let pairs = 0
    for (let n = 2; n <= 12; n += 1) {
      const base = dialOf(n)
      expect(isValidMod(base)).toBe(true)
      const ids = visualIds(base, 'parts')
      for (let from = 0; from < n; from += 1) {
        for (let to = 0; to < n; to += 1) {
          pairs += 1
          const next = cloneDetached(base)
          expect(moveModPart(next, 'parts', ids[from]!, to)).toBe(from !== to)
          expect(visualIds(next, 'parts')).toEqual(expectedOrder(ids, from, to))
          expect(normalizeMod(next)).toBe(next)
        }
      }
    }
    expect(pairs + 1).toBe(650)
  })

  it('treats `to` as the final position, never decrementing a downward move', () => {
    const mod = seed('radar')
    const ids = visualIds(mod, 'parts')
    expect(moveModPart(mod, 'parts', ids[0]!, 3)).toBe(true)
    expect(visualIds(mod, 'parts')).toEqual([ids[1], ids[2], ids[3], ids[0], ids[4]])
  })

  it('moves only the Order permutation, leaving items byte-identical', () => {
    const mod = seed('order', (current) => { current.state.perm = [2, 0, 1] })
    const items = JSON.stringify(mod.state.items)
    const before = readModContext(mod).sentences[0]!.text
    expect(before).toBe('Priorities: brevity, then clarity, then depth.')
    const first = visualIds(mod, 'parts')[0]!
    expect(moveModPart(mod, 'parts', first, 2)).toBe(true)
    expect(mod.state.perm).toEqual([0, 1, 2])
    expect(JSON.stringify(mod.state.items)).toBe(items)
    expect(readModContext(mod).sentences[0]!.text).toBe('Priorities: clarity, then depth, then brevity.')
  })

  it('keeps the picked option by ID when it moves and when a sibling crosses it', () => {
    const mod = seed('select', (current) => { current.state.picked = 1 })
    const [founder, teammate, client, publicId] = visualIds(mod, 'parts') as [string, string, string, string]
    expect(moveModPart(mod, 'parts', teammate, 3)).toBe(true)
    expect(mod.state.options[mod.state.picked]!.id).toBe(teammate)
    expect(mod.state.picked).toBe(3)
    expect(moveModPart(mod, 'parts', publicId, 3)).toBe(true)
    expect(mod.state.options[mod.state.picked]!.id).toBe(teammate)
    expect(mod.state.picked).toBe(2)
    expect(moveModPart(mod, 'parts', founder, 3)).toBe(true)
    expect(mod.state.options[mod.state.picked]!.id).toBe(teammate)
    expect(moveModPart(mod, 'parts', teammate, 0)).toBe(true)
    expect(mod.state.picked).toBe(0)
    expect(visualIds(mod, 'parts')).toEqual([teammate, client, publicId, founder])
  })

  it('moves Matrix rows and columns with their cells, keeping every (row, column) level', () => {
    const mod = seed('matrix')
    expect(mod.state.cells).toEqual([[2, 0, 1], [0, 1, 0]])
    const level = (current: Mod<'matrix'>) => {
      const map = new Map<string, number>()
      current.state.rows.forEach((row, r) => current.state.cols.forEach((col, c) => {
        map.set(`${row.id}|${col.id}`, current.state.cells[r]![c]!)
      }))
      return map
    }
    const before = level(mod)
    expect(moveModPart(mod, 'rows', 'matrix-row-0', 1)).toBe(true)
    expect(moveModPart(mod, 'cols', 'matrix-column-4', 0)).toBe(true)
    expect(mod.state.cells).toEqual([[0, 0, 1], [1, 2, 0]])
    expect(mod.state.rows.map(({ label }) => label)).toEqual(['DETAIL', 'WARMTH'])
    expect(mod.state.cols.map(({ label }) => label)).toEqual(['CLOSE', 'INTRO', 'BODY'])
    expect(level(mod)).toEqual(before)
    expect(normalizeMod(mod)).toBe(mod)
  })

  it('moves fractional Mixer shares as whole records, never rounding or renormalizing', () => {
    const mod = seed('mixer', (current) => {
      current.state.items[0]!.v = 33.3
      current.state.items[1]!.v = 33.3
      current.state.items[2]!.v = 33.4
    })
    const shares = new Map(mod.state.items.map((item) => [item.id, item.v]))
    expect(moveModPart(mod, 'parts', 'mixer-item-2', 0)).toBe(true)
    expect(mod.state.items.map((item) => [item.id, item.v])).toEqual([
      ['mixer-item-2', 33.4],
      ['mixer-item-0', 33.3],
      ['mixer-item-1', 33.3],
    ])
    expect(new Map(mod.state.items.map((item) => [item.id, item.v]))).toEqual(shares)
    expect(normalizeMod(mod)).toBe(mod)
  })

  it.each([
    ['a negative index', (mod: Mod, id: string) => moveModPart(mod, 'parts', id, -1)],
    ['a fractional index', (mod: Mod, id: string) => moveModPart(mod, 'parts', id, 0.5)],
    ['an index past the end', (mod: Mod, id: string) => moveModPart(mod, 'parts', id, 3)],
    ['NaN', (mod: Mod, id: string) => moveModPart(mod, 'parts', id, Number.NaN)],
    ['a missing part', (mod: Mod) => moveModPart(mod, 'parts', 'nope', 1)],
    ['the same slot', (mod: Mod, id: string) => moveModPart(mod, 'parts', id, 0)],
    ['Matrix rows on a Dial', (mod: Mod, id: string) => moveModPart(mod, 'rows', id, 1)],
    ['Matrix columns on a Dial', (mod: Mod, id: string) => moveModPart(mod, 'cols', id, 1)],
  ] as const)('rejects %s without touching the candidate', (_name, attempt) => {
    const mod = seed('dial')
    const before = JSON.stringify(mod)
    expect(attempt(mod, mod.state.items[0]!.id)).toBe(false)
    expect(JSON.stringify(mod)).toBe(before)
  })

  it('swaps Pad axes whole, with their coordinates, keeping X and Y as places', () => {
    const pad = unevenPad()
    const { x, y } = cloneDetached(pad.state.axes)
    expect(visualIds(pad, 'parts')).toEqual([x.id, y.id])
    expect(moveModPart(pad, 'parts', x.id, 1)).toBe(true)
    expect(pad.state.axes).toEqual({ x: y, y: x })
    expect(pad.state.v).toEqual({ x: 50, y: 75 })
    expect(visualIds(pad, 'parts')).toEqual([y.id, x.id])
    expect(isValidMod(pad)).toBe(true)
    expect(moveModPart(pad, 'parts', x.id, 0)).toBe(true)
    expect(pad.state.axes).toEqual({ x, y })
    expect(pad.state.v).toEqual({ x: 75, y: 50 })
  })

  it('rejects a Pad no-op, a singleton list, a duplicate ID and parts on a Matrix', () => {
    const pad = seed('pad')
    const padBefore = JSON.stringify(pad)
    expect(moveModPart(pad, 'parts', pad.state.axes.x.id, 0)).toBe(false)
    expect(moveModPart(pad, 'parts', pad.state.axes.y.id, 1)).toBe(false)
    expect(moveModPart(pad, 'parts', pad.state.axes.x.id, 2)).toBe(false)
    expect(moveModPart(pad, 'rows', pad.state.axes.x.id, 1)).toBe(false)
    expect(JSON.stringify(pad)).toBe(padBefore)

    const single = seed('filter')
    const singleBefore = JSON.stringify(single)
    expect(moveModPart(single, 'parts', single.state.lanes[0]!.id, 0)).toBe(false)
    expect(JSON.stringify(single)).toBe(singleBefore)

    const duplicate = seed('slider', (mod) => { mod.state.items[1]!.id = mod.state.items[0]!.id })
    const duplicateBefore = JSON.stringify(duplicate)
    expect(moveModPart(duplicate, 'parts', duplicate.state.items[0]!.id, 1)).toBe(false)
    expect(JSON.stringify(duplicate)).toBe(duplicateBefore)

    const matrix = seed('matrix')
    const matrixBefore = JSON.stringify(matrix)
    expect(moveModPart(matrix, 'parts', 'matrix-row-0', 1)).toBe(false)
    expect(JSON.stringify(matrix)).toBe(matrixBefore)
  })
})

type FrameHarness = AnimationFrameScheduler & { flush: () => void; pending: () => number }

function frameHarness(): FrameHarness {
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

function pointer(
  type: string,
  { pointerId = 1, button = 0, clientX = 50, clientY = 0 } = {},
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

function rect(top: number, height: number, left = 0, width = 300): DOMRect {
  return {
    top,
    bottom: top + height,
    left,
    right: left + width,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect
}

function scrollOwner(bounds: DOMRect, scrollHeight = 1000, clientHeight = bounds.height) {
  const element = document.createElement('div')
  let top = 0
  Object.defineProperties(element, {
    scrollTop: {
      get: () => top,
      set: (value: number) => { top = Math.max(0, Math.min(value, scrollHeight - clientHeight)) },
      configurable: true,
    },
    scrollHeight: { get: () => scrollHeight, configurable: true },
    clientHeight: { get: () => clientHeight, configurable: true },
  })
  element.getBoundingClientRect = () => bounds
  return element
}

type GripHarnessOptions = {
  ids?: string[]
  heights?: number[]
  interactive?: boolean
  canStart?: () => boolean
  submit?: (id: string, to: number) => boolean
  list?: ListKind
  scrollHeight?: number
}

function gripHarness(options: GripHarnessOptions = {}) {
  let ids = options.ids ?? ['a', 'b', 'c']
  const heights = options.heights ?? [40, 60, 40]
  let interactive = options.interactive ?? true
  const scheduler = frameHarness()
  const scroller = scrollOwner(rect(80, 320), options.scrollHeight ?? 1000)
  const host = document.createElement('div')
  host.getBoundingClientRect = () => rect(100, 400)
  const list = document.createElement('ol')
  host.append(list)
  scroller.append(host)
  document.body.append(scroller)
  const rows = new Map<string, HTMLElement>()
  let top = 100
  ids.forEach((id, index) => {
    const row = document.createElement('li')
    row.dataset.modPartId = id
    const rowTop = top
    const height = heights[index]!
    row.getBoundingClientRect = () => rect(rowTop, height)
    top += height
    rows.set(id, row)
    list.append(row)
  })
  const submit = vi.fn(options.submit ?? (() => true))
  const settle = vi.fn()
  const lifts: boolean[] = []
  const grips = new Map<string, SettingsGrip>()
  for (const id of ids) {
    const grip = mountSettingsGrip({
      list: options.list ?? 'parts',
      currentId: () => id,
      name: () => id.toUpperCase(),
      ids: () => ids,
      rows: () => ids.map((current) => rows.get(current)!).filter(Boolean),
      listElement: () => list,
      scroller: () => scroller,
      interactive: () => interactive,
      canStart: options.canStart ?? (() => true),
      settle,
      submit,
      onLiftChange: (active) => lifts.push(active),
      describedBy: 'hint',
      scheduler,
    })
    rows.get(id)!.prepend(grip.element)
    grips.set(id, grip)
  }
  const center = (id: string) => {
    const box = rows.get(id)!.getBoundingClientRect()
    return box.top + box.height / 2
  }
  return {
    scheduler,
    scroller,
    host,
    list,
    rows,
    grips,
    grip: (id: string) => grips.get(id)!,
    submit,
    settle,
    lifts,
    center,
    setIds: (next: string[]) => { ids = next },
    setInteractive: (next: boolean) => {
      interactive = next
      for (const grip of grips.values()) grip.update()
    },
    dispose: () => {
      for (const grip of grips.values()) grip.dispose()
      scroller.remove()
    },
  }
}

function press(element: HTMLElement, clientY: number, extra: { pointerId?: number; button?: number } = {}) {
  element.dispatchEvent(pointer('pointerdown', { clientY, ...extra }))
}

function moveTo(element: HTMLElement, clientY: number, pointerId = 1) {
  element.dispatchEvent(pointer('pointermove', { clientY, pointerId }))
}

function release(element: HTMLElement, clientY: number, extra: { pointerId?: number; clientX?: number } = {}) {
  element.dispatchEvent(pointer('pointerup', { clientY, ...extra }))
}

describe('settings grip controller', () => {
  let harness: ReturnType<typeof gripHarness> | null = null

  afterEach(() => {
    harness?.dispose()
    harness = null
    document.body.replaceChildren()
  })

  it('names itself, its position and its one instruction', () => {
    harness = gripHarness()
    const grip = harness.grip('b').element
    expect(grip.tagName).toBe('BUTTON')
    expect(grip).toHaveAttribute('type', 'button')
    expect(grip).toHaveAccessibleName('Move B, 2 of 3')
    expect(grip).toHaveAttribute('aria-roledescription', 'reorder handle')
    expect(grip).toHaveAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown')
    expect(grip).toHaveAttribute('aria-describedby', 'hint')
    expect(grip.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(grip.closest('li')).not.toHaveAttribute('draggable')
  })

  it('uses row and column prefixes for Matrix lists', () => {
    harness = gripHarness({ list: 'rows' })
    expect(harness.grip('a').element).toHaveAccessibleName('Move row A, 1 of 3')
    harness.dispose()
    harness = gripHarness({ list: 'cols' })
    expect(harness.grip('c').element).toHaveAccessibleName('Move column C, 3 of 3')
  })

  it('disables itself when locked or alone', () => {
    harness = gripHarness()
    harness.setInteractive(false)
    expect(harness.grip('a').element).toBeDisabled()
    harness.dispose()
    harness = gripHarness({ ids: ['solo'], heights: [40] })
    expect(harness.grip('solo').element).toBeDisabled()
  })

  it('waits for 4px before lifting, then shifts siblings and draws one insertion rule', () => {
    harness = gripHarness()
    const grip = harness.grip('a').element
    const start = harness.center('a')
    press(grip, start)
    expect(harness.settle).toHaveBeenCalledOnce()
    expect(grip).toHaveFocus()
    moveTo(grip, start + 3)
    harness.scheduler.flush()
    expect(harness.rows.get('a')!.dataset.lifted).toBeUndefined()
    expect(harness.lifts).toEqual([])

    moveTo(grip, start + 90)
    harness.scheduler.flush()
    expect(harness.lifts).toEqual([true])
    expect(harness.rows.get('a')!.dataset.lifted).toBe('true')
    expect(harness.rows.get('a')!.style.transform).toBe('translateY(90px)')
    expect(harness.rows.get('b')!.style.transform).toBe('translateY(-40px)')
    expect(harness.rows.get('c')!.style.transform).toBe('')
    const marker = harness.host.querySelector<HTMLElement>('.mod-reorder-marker')!
    expect(marker).toHaveAttribute('aria-hidden', 'true')
    expect(marker.hidden).toBe(false)
    expect(marker.style.top).toBe(`${200 - 40 - 100}px`)
    expect(harness.submit).not.toHaveBeenCalled()

    release(grip, start + 90)
    expect(harness.submit).toHaveBeenCalledExactlyOnceWith('a', 1)
    expect(harness.rows.get('a')!.style.transform).toBe('')
    expect(harness.rows.get('a')!.dataset.lifted).toBeUndefined()
    expect(harness.rows.get('b')!.style.transform).toBe('')
    expect(harness.host.querySelector('.mod-reorder-marker')).toBeNull()
    expect(harness.lifts).toEqual([true, false])
  })

  it('counts other rows by their original centers with variable heights, moving up', () => {
    harness = gripHarness({ heights: [30, 80, 40] })
    const grip = harness.grip('c').element
    const start = harness.center('c')
    press(grip, start)
    moveTo(grip, start - 100)
    harness.scheduler.flush()
    expect(harness.rows.get('a')!.style.transform).toBe('')
    expect(harness.rows.get('b')!.style.transform).toBe('translateY(40px)')
    const marker = harness.host.querySelector<HTMLElement>('.mod-reorder-marker')!
    expect(marker.style.top).toBe(`${130 - 100}px`)
    release(grip, start - 100)
    expect(harness.submit).toHaveBeenCalledExactlyOnceWith('c', 1)
  })

  it('batches moves into one frame and uses only the latest pointer', () => {
    harness = gripHarness()
    const grip = harness.grip('a').element
    const start = harness.center('a')
    press(grip, start)
    moveTo(grip, start + 20)
    moveTo(grip, start + 40)
    moveTo(grip, start + 60)
    harness.scheduler.flush()
    expect(harness.rows.get('a')!.style.transform).toBe('translateY(60px)')
    release(grip, start + 60)
  })

  it('processes the release coordinate even without a final move', () => {
    harness = gripHarness()
    const grip = harness.grip('a').element
    const start = harness.center('a')
    press(grip, start)
    moveTo(grip, start + 10)
    harness.scheduler.flush()
    release(grip, start + 200)
    expect(harness.submit).toHaveBeenCalledExactlyOnceWith('a', 2)
  })

  it('counts scrolled distance and autoscrolls near the edge, proportional and clamped', () => {
    harness = gripHarness({ scrollHeight: 700 })
    const grip = harness.grip('a').element
    const start = harness.center('a')
    press(grip, start)
    moveTo(grip, 395)
    harness.scheduler.flush()
    expect(harness.scroller.scrollTop).toBe(0)
    harness.scheduler.flush()
    expect(harness.scroller.scrollTop).toBeCloseTo(12 * (19 / 24))
    const afterOne = harness.scroller.scrollTop
    harness.scheduler.flush()
    expect(harness.scroller.scrollTop).toBeCloseTo(afterOne * 2)
    const dy = 395 - start + harness.scroller.scrollTop
    expect(harness.rows.get('a')!.style.transform).toBe(`translateY(${dy}px)`)
    harness.scroller.scrollTop = 378
    harness.scheduler.flush()
    expect(harness.scroller.scrollTop).toBe(380)
    harness.scheduler.flush()
    expect(harness.scroller.scrollTop).toBe(380)
    release(grip, 395)
    expect(harness.submit).toHaveBeenCalledExactlyOnceWith('a', 2)
    expect(harness.scheduler.pending()).toBe(0)
  })

  it('does not scroll above the top', () => {
    harness = gripHarness()
    const grip = harness.grip('c').element
    press(grip, harness.center('c'))
    moveTo(grip, 82)
    harness.scheduler.flush()
    harness.scheduler.flush()
    expect(harness.scroller.scrollTop).toBe(0)
    harness.grip('c').cancel()
  })

  it.each([
    ['cancel()', (h: ReturnType<typeof gripHarness>) => expect(h.grip('a').cancel()).toBe(true)],
    ['pointercancel', (h: ReturnType<typeof gripHarness>) => {
      h.grip('a').element.dispatchEvent(pointer('pointercancel'))
    }],
    ['lost pointer capture', (h: ReturnType<typeof gripHarness>) => {
      h.grip('a').element.dispatchEvent(pointer('lostpointercapture'))
    }],
    ['a release on another element', () => {
      document.body.dispatchEvent(pointer('pointerup', { clientY: 300 }))
    }],
    ['window blur', () => {
      window.dispatchEvent(new Event('blur'))
    }],
    ['disposal', (h: ReturnType<typeof gripHarness>) => {
      h.grip('a').dispose()
    }],
  ] as const)('cancels on %s, restoring every row and committing nothing', (_name, cancel) => {
    harness = gripHarness()
    const grip = harness.grip('a').element
    const start = harness.center('a')
    press(grip, start)
    moveTo(grip, start + 90)
    harness.scheduler.flush()
    expect(harness.rows.get('a')!.dataset.lifted).toBe('true')
    cancel(harness)
    for (const row of harness.rows.values()) {
      expect(row.style.transform).toBe('')
      expect(row.dataset.lifted).toBeUndefined()
      expect(row.dataset.shifting).toBeUndefined()
    }
    expect(harness.host.querySelector('.mod-reorder-marker')).toBeNull()
    expect(harness.lifts).toEqual([true, false])
    expect(harness.grip('a').cancel()).toBe(false)
    release(grip, start + 90)
    expect(harness.submit).not.toHaveBeenCalled()
    expect(harness.scheduler.pending()).toBe(0)
  })

  it('takes and releases pointer capture when the platform grants it', () => {
    harness = gripHarness()
    const grip = harness.grip('a').element
    const setPointerCapture = vi.fn()
    const releasePointerCapture = vi.fn()
    Object.assign(grip, { setPointerCapture, releasePointerCapture })
    const start = harness.center('a')
    press(grip, start, { pointerId: 9 })
    expect(setPointerCapture).toHaveBeenCalledExactlyOnceWith(9)
    grip.dispatchEvent(pointer('pointermove', { clientY: start + 90, pointerId: 9 }))
    harness.scheduler.flush()
    grip.dispatchEvent(pointer('pointerup', { clientY: start + 90, pointerId: 9 }))
    expect(releasePointerCapture).toHaveBeenCalledExactlyOnceWith(9)
    expect(harness.submit).toHaveBeenCalledExactlyOnceWith('a', 1)
  })

  it('returns false from cancel() when nothing is lifted', () => {
    harness = gripHarness()
    expect(harness.grip('a').cancel()).toBe(false)
  })

  it('commits nothing for an ordinary click, a non-primary button or an outside release', () => {
    harness = gripHarness()
    const grip = harness.grip('a').element
    const start = harness.center('a')
    press(grip, start)
    release(grip, start)
    press(grip, start, { button: 2 })
    moveTo(grip, start + 90)
    harness.scheduler.flush()
    release(grip, start + 90)
    expect(harness.rows.get('a')!.dataset.lifted).toBeUndefined()
    press(grip, start)
    moveTo(grip, start + 90)
    harness.scheduler.flush()
    release(grip, start + 90, { clientX: 900 })
    expect(harness.submit).not.toHaveBeenCalled()
    expect(harness.rows.get('a')!.style.transform).toBe('')
  })

  it('cancels when the list changes under the drag', () => {
    harness = gripHarness()
    const grip = harness.grip('a').element
    const start = harness.center('a')
    press(grip, start)
    moveTo(grip, start + 90)
    harness.scheduler.flush()
    harness.setIds(['a', 'c', 'b'])
    release(grip, start + 90)
    expect(harness.submit).not.toHaveBeenCalled()
    expect(harness.rows.get('a')!.style.transform).toBe('')
  })

  it('lifts only one list at a time and respects other drags', () => {
    harness = gripHarness()
    const first = harness.grip('a').element
    const second = harness.grip('b').element
    press(first, harness.center('a'))
    moveTo(first, harness.center('a') + 90)
    harness.scheduler.flush()
    press(second, harness.center('b'), { pointerId: 2 })
    expect(harness.rows.get('b')!.dataset.lifted).toBeUndefined()
    release(first, harness.center('a') + 90)
    harness.dispose()

    let other = true
    harness = gripHarness({ canStart: () => !other })
    const grip = harness.grip('a').element
    press(grip, harness.center('a'))
    moveTo(grip, harness.center('a') + 90)
    harness.scheduler.flush()
    expect(harness.rows.get('a')!.dataset.lifted).toBeUndefined()
    other = false
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it('explains itself with a Reorder tooltip that leaves at once when a drag starts', () => {
    vi.useFakeTimers()
    try {
      harness = gripHarness()
      const grip = harness.grip('b').element
      const tip = () => document.querySelector<HTMLElement>('.e-tooltip[role="tooltip"]')
      expect(SETTINGS_GRIP_TOOLTIP).toBe('Reorder')
      expect(modTooltipLabel(grip)).toBe('Reorder')

      grip.dispatchEvent(pointer('pointerenter'))
      vi.advanceTimersByTime(1000)
      expect(tip()).toHaveTextContent('Reorder')

      const start = harness.center('b')
      press(grip, start)
      expect(tip()).toBeNull()
      moveTo(grip, start + 90)
      harness.scheduler.flush()
      expect(harness.rows.get('b')!.dataset.lifted).toBe('true')
      expect(modTooltipLabel(grip)).toBe('')
      grip.dispatchEvent(pointer('pointerenter'))
      vi.advanceTimersByTime(1000)
      expect(tip()).toBeNull()
      release(grip, start + 90)
      expect(modTooltipLabel(grip)).toBe('Reorder')
    } finally {
      vi.useRealTimers()
    }
  })

  it('hides its tooltip at once when a keyboard move starts, and disposes it with the grip', () => {
    vi.useFakeTimers()
    try {
      harness = gripHarness()
      const grip = harness.grip('b').element
      const tip = () => document.querySelector<HTMLElement>('.e-tooltip[role="tooltip"]')
      grip.dispatchEvent(pointer('pointerenter'))
      vi.advanceTimersByTime(1000)
      expect(tip()).toHaveTextContent('Reorder')
      grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
      expect(harness.submit).toHaveBeenLastCalledWith('b', 2)
      expect(tip()).toBeNull()

      harness.grip('b').dispose()
      expect(modTooltipLabel(grip)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('moves one place with ArrowUp and ArrowDown, ignoring boundaries and modifiers', () => {
    harness = gripHarness()
    const board = vi.fn()
    document.body.addEventListener('keydown', board)
    const key = (id: string, init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
      harness!.grip(id).element.dispatchEvent(event)
      return event
    }
    const down = key('b', { key: 'ArrowDown' })
    expect(down.defaultPrevented).toBe(true)
    expect(harness.submit).toHaveBeenLastCalledWith('b', 2)
    key('b', { key: 'ArrowUp' })
    expect(harness.submit).toHaveBeenLastCalledWith('b', 0)
    expect(harness.settle).toHaveBeenCalledTimes(2)
    harness.submit.mockClear()
    key('a', { key: 'ArrowUp' })
    key('c', { key: 'ArrowDown' })
    key('b', { key: 'ArrowDown', shiftKey: true })
    key('b', { key: 'ArrowDown', altKey: true })
    expect(harness.submit).not.toHaveBeenCalled()
    key('b', { key: 'Delete' })
    key('b', { key: ' ' })
    expect(board).not.toHaveBeenCalled()
    key('b', { key: 'z', metaKey: true })
    expect(board).toHaveBeenCalledOnce()
    document.body.removeEventListener('keydown', board)
  })

  it('ignores keys while locked or mid-drag', () => {
    harness = gripHarness()
    harness.setInteractive(false)
    harness.grip('a').element.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    expect(harness.submit).not.toHaveBeenCalled()
  })
})

function mountSheet<K extends ModKind>(mod: Mod<K>, options: { interactive?: boolean; commit?: (next: Mod<K>, label: string) => boolean } = {}) {
  const popover = document.createElement('div')
  popover.className = 'e-popover'
  const dialog = document.createElement('div')
  dialog.className = 'mod-settings-popover'
  const root = document.createElement('div')
  root.className = 'mod-settings-body'
  dialog.append(root)
  popover.append(dialog)
  document.body.append(popover)
  let current = cloneDetached(mod)
  const interactive = options.interactive ?? true
  const commits: Array<{ mod: Mod<K>; label: string }> = []
  const mounted = mountModSettings<K>({
    root,
    mod: cloneDetached(mod) as DeepReadonly<Mod<K>>,
    interactive,
    commit: (next, label) => {
      const accepted = options.commit ? options.commit(next, label) : true
      if (!accepted) return false
      commits.push({ mod: cloneDetached(next), label })
      current = cloneDetached(next)
      mounted.update({ mod: cloneDetached(next) as DeepReadonly<Mod<K>>, interactive })
      return true
    },
  })
  const gripFor = (id: string) => Array.from(root.querySelectorAll<HTMLButtonElement>('.mod-grip'))
    .find((grip) => grip.closest<HTMLElement>('.mod-script-row')?.dataset.modPartId === id)!
  return { root, dialog, mounted, commits, gripFor, current: () => current }
}

function arrow(grip: HTMLElement, key: 'ArrowUp' | 'ArrowDown') {
  grip.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

describe('reordering inside Mod settings', () => {
  let open: Readonly<{ mounted: Readonly<{ dispose: () => void }> }> | null = null

  afterEach(() => {
    open?.mounted.dispose()
    open = null
    document.body.replaceChildren()
    vi.restoreAllMocks()
  })

  it('moves a Slider part by keyboard, keeps focus on the moved grip and announces its rank', () => {
    const sheet = mountSheet(seed('slider'))
    open = sheet
    const warmth = sheet.gripFor('slider-item-0')
    expect(warmth).toHaveAccessibleName('Move Warmth, 1 of 2')
    warmth.focus()
    arrow(warmth, 'ArrowDown')
    expect(sheet.commits).toHaveLength(1)
    expect(sheet.commits[0]!.label).toBe('Reorder Mod parts')
    expect(sheet.commits[0]!.mod.state.items.map(({ id }) => id)).toEqual(['slider-item-1', 'slider-item-0'])
    const moved = sheet.gripFor('slider-item-0')
    expect(moved).toHaveFocus()
    expect(moved).toHaveAccessibleName('Move Warmth, 2 of 2')
    const rows = Array.from(sheet.root.querySelectorAll<HTMLElement>('.mod-script-row'))
    expect(rows.map((row) => row.dataset.modPartId)).toEqual(['slider-item-1', 'slider-item-0'])
    const status = sheet.root.querySelector('.mod-settings-status')!
    expect(status).toHaveAttribute('role', 'status')
    expect(status).toHaveAttribute('aria-live', 'polite')
    expect(status).toHaveAttribute('aria-atomic', 'true')
    expect(status).toHaveTextContent('Moved Warmth to 2 of 2.')
    arrow(moved, 'ArrowDown')
    expect(sheet.commits).toHaveLength(1)
    const hints = sheet.root.querySelectorAll('.mod-settings-visually-hidden')
    expect(hints).toHaveLength(1)
    expect(moved).toHaveAccessibleDescription('Use Up or Down to move. Escape cancels a drag.')
    expect(sheet.root.querySelectorAll('[role="status"].mod-settings-status')).toHaveLength(1)
    expect(sheet.root.querySelector('ol .mod-settings-status')).toBeNull()
  })

  it.each([
    ['order', 'parts', 'Reorder priorities', 'Move Brevity, 1 of 3'],
    ['mixer', 'parts', 'Reorder Mod parts', 'Move Clarity, 1 of 3'],
    ['matrix', 'rows', 'Reorder Matrix rows', 'Move row Warmth, 1 of 2'],
    ['matrix', 'cols', 'Reorder Matrix columns', 'Move column Intro, 1 of 3'],
  ] as const)('labels %s %s moves with one undo label', (kind, list, label, name) => {
    const mod = seed(kind as ModKind, (current) => {
      if (current.kind === 'order') current.state.perm = [2, 0, 1]
    })
    const sheet = mountSheet(mod)
    open = sheet
    const first = visualIds(mod, list)[0]!
    const grip = Array.from(sheet.root.querySelectorAll<HTMLButtonElement>('.mod-grip'))
      .find((candidate) => candidate.getAttribute('aria-label')?.startsWith(name.split(',')[0]!))!
    expect(grip).toHaveAccessibleName(name)
    grip.focus()
    arrow(grip, 'ArrowDown')
    expect(sheet.commits.map((commit) => commit.label)).toEqual([label])
    expect(visualIds(sheet.current(), list)[1]).toBe(first)
  })

  it('shows Order ranks in permutation order and recomputes them after a move', () => {
    const sheet = mountSheet(seed('order', (mod) => { mod.state.perm = [2, 0, 1] }))
    open = sheet
    const ranks = () => Array.from(sheet.root.querySelectorAll('.mod-script-row')).map((row) => (
      `${row.querySelector('.mod-row-rank')?.textContent} ${row.querySelector<HTMLInputElement>('.mod-part-title')!.value}`
    ))
    expect(ranks()).toEqual(['#1 BREVITY', '#2 CLARITY', '#3 DEPTH'])
    const brevity = sheet.gripFor('order-item-2')
    brevity.focus()
    arrow(brevity, 'ArrowDown')
    arrow(sheet.gripFor('order-item-2'), 'ArrowDown')
    const committed = sheet.current() as Mod<'order'>
    expect(committed.state.perm).toEqual([0, 1, 2])
    expect(ranks()).toEqual(['#1 CLARITY', '#2 DEPTH', '#3 BREVITY'])
    expect(sheet.gripFor('order-item-2')).toHaveFocus()
    expect(sheet.root.querySelector('.mod-settings-status')).toHaveTextContent('Moved Brevity to 3 of 3.')
  })

  it('gives each Pad row a grip beside its X or Y tag and swaps axes by keyboard', () => {
    const pad = unevenPad()
    const { x, y } = cloneDetached(pad.state.axes)
    const sheet = mountSheet(pad)
    open = sheet
    const tags = () => Array.from(sheet.root.querySelectorAll('.mod-script-row')).map((row) => (
      `${row.querySelector('.mod-row-tag')?.textContent} ${row.querySelector<HTMLInputElement>('.mod-part-title')!.value}`
    ))
    expect(sheet.root.querySelectorAll('.mod-grip')).toHaveLength(2)
    expect(tags()).toEqual(['X WARMTH', 'Y DEPTH'])
    const warmth = sheet.gripFor(x.id)
    expect(warmth).toHaveAccessibleName('Move Warmth, 1 of 2')
    expect(warmth.closest('.mod-script-row')!.querySelector('.mod-row-lead .mod-grip')).toBe(warmth)
    warmth.focus()
    arrow(warmth, 'ArrowDown')
    expect(sheet.commits).toHaveLength(1)
    expect(sheet.commits[0]!.label).toBe('Swap Pad axes')
    const swapped = sheet.commits[0]!.mod as Mod<'pad'>
    expect(swapped.state.axes).toEqual({ x: y, y: x })
    expect(swapped.state.v).toEqual({ x: 50, y: 75 })
    expect(isValidMod(swapped)).toBe(true)
    expect(tags()).toEqual(['X DEPTH', 'Y WARMTH'])
    expect(sheet.gripFor(x.id)).toHaveFocus()
    expect(sheet.gripFor(x.id)).toHaveAccessibleName('Move Warmth, 2 of 2')
    expect(sheet.root.querySelector('.mod-settings-status')).toHaveTextContent('Moved Warmth to Y.')
    const ends = Array.from(sheet.root.querySelectorAll<HTMLInputElement>('.mod-pad-ends input'))
      .map((field) => `${field.getAttribute('aria-label')}=${field.value}`)
    expect(ends).toEqual([
      `X low end=${y.lo}`, `X high end=${y.hi}`, `Y low end=${x.lo}`, `Y high end=${x.hi}`,
    ])
    arrow(sheet.gripFor(x.id), 'ArrowDown')
    expect(sheet.commits).toHaveLength(1)
    arrow(sheet.gripFor(x.id), 'ArrowUp')
    expect(sheet.commits).toHaveLength(2)
    expect((sheet.current() as Mod<'pad'>).state.axes).toEqual({ x, y })
  })

  it('keeps a typed Pad end with its axis through a swap', () => {
    const pad = seed('pad')
    const { x, y } = cloneDetached(pad.state.axes)
    const sheet = mountSheet(pad)
    open = sheet
    const low = sheet.root.querySelector<HTMLInputElement>(`.mod-script-row[data-mod-part-id="${x.id}"] .mod-pad-ends input`)!
    low.focus()
    low.value = 'chilly'
    low.dispatchEvent(new Event('input', { bubbles: true }))
    arrow(sheet.gripFor(x.id), 'ArrowDown')
    expect(sheet.commits.map((commit) => commit.label)).toEqual(['Rename Pad end', 'Swap Pad axes'])
    const swapped = sheet.current() as Mod<'pad'>
    expect(swapped.state.axes.y).toMatchObject({ id: x.id, lo: 'CHILLY' })
    expect(swapped.state.axes.x).toMatchObject({ id: y.id, lo: y.lo })
  })

  it('disables every grip while locked', () => {
    const locked = mountSheet(seed('radar'), { interactive: false })
    open = locked
    const grips = Array.from(locked.root.querySelectorAll<HTMLButtonElement>('.mod-grip'))
    expect(grips).toHaveLength(5)
    expect(grips.every((grip) => grip.disabled)).toBe(true)
    arrow(grips[0]!, 'ArrowDown')
    expect(locked.commits).toHaveLength(0)
  })

  it('creates no entry when the store refuses a move, and keeps the old order', () => {
    const sheet = mountSheet(seed('dial'), { commit: () => false })
    open = sheet
    const grip = sheet.gripFor('dial-item-0')
    grip.focus()
    arrow(grip, 'ArrowDown')
    expect(sheet.commits).toHaveLength(0)
    const rows = Array.from(sheet.root.querySelectorAll<HTMLElement>('.mod-script-row'))
    expect(rows.map((row) => row.dataset.modPartId)).toEqual(['dial-item-0', 'dial-item-1', 'dial-item-2'])
    expect(sheet.root.querySelector('.mod-settings-status')).not.toHaveTextContent('Moved')
  })

  it('commits a typed title before a move, as two separate entries', () => {
    const sheet = mountSheet(seed('slider'))
    open = sheet
    const title = sheet.root.querySelector<HTMLInputElement>('.mod-script-row[data-mod-part-id="slider-item-0"] .mod-part-title')!
    title.focus()
    title.value = 'tone'
    title.dispatchEvent(new Event('input', { bubbles: true }))
    const grip = sheet.gripFor('slider-item-0')
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    expect(sheet.commits.map((commit) => commit.label)).toEqual(['Rename Mod part', 'Reorder Mod parts'])
    expect(sheet.commits[0]!.mod.state.items[0]!.label).toBe('TONE')
    expect(sheet.commits[1]!.mod.state.items.map(({ label }) => label)).toEqual(['FORMALITY', 'TONE'])
  })

  describe('pointer drags', () => {
    let frames: FrameHarness

    beforeEach(() => {
      frames = frameHarness()
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.request(callback))
      vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((handle) => frames.cancel(handle))
    })

    function layOut(sheet: Readonly<{ root: HTMLElement; dialog: HTMLElement }>, heights: number[]) {
      const rows = Array.from(sheet.root.querySelectorAll<HTMLElement>('.mod-script-row'))
      let top = 100
      rows.forEach((row, index) => {
        const rowTop = top
        const height = heights[index] ?? 56
        row.getBoundingClientRect = () => rect(rowTop, height)
        top += height
      })
      sheet.dialog.getBoundingClientRect = () => rect(40, 600)
      return rows
    }

    it('reorders a Dial by pointer with one commit and focus on the moved grip', () => {
      const sheet = mountSheet(seed('dial'))
      open = sheet
      const rows = layOut(sheet, [56, 72, 56])
      const grip = sheet.gripFor('dial-item-0')
      const start = 128
      press(grip, start)
      moveTo(grip, start + 140)
      frames.flush()
      expect(rows[0]!.dataset.lifted).toBe('true')
      expect(sheet.commits).toHaveLength(0)
      release(grip, start + 140)
      expect(sheet.commits.map((commit) => commit.label)).toEqual(['Reorder Mod parts'])
      expect(sheet.commits[0]!.mod.state.items.map(({ id }) => id)).toEqual(['dial-item-1', 'dial-item-2', 'dial-item-0'])
      expect(sheet.gripFor('dial-item-0')).toHaveFocus()
      for (const row of sheet.root.querySelectorAll<HTMLElement>('.mod-script-row')) {
        expect(row.style.transform).toBe('')
        expect(row.dataset.lifted).toBeUndefined()
      }
    })

    it('swaps Pad axes by pointer in one commit', () => {
      const pad = unevenPad()
      const { x, y } = cloneDetached(pad.state.axes)
      const sheet = mountSheet(pad)
      open = sheet
      layOut(sheet, [120, 120])
      const grip = sheet.gripFor(x.id)
      press(grip, 140)
      moveTo(grip, 280)
      frames.flush()
      expect(sheet.commits).toHaveLength(0)
      release(grip, 280)
      expect(sheet.commits.map((commit) => commit.label)).toEqual(['Swap Pad axes'])
      const swapped = sheet.commits[0]!.mod as Mod<'pad'>
      expect(swapped.state.axes).toEqual({ x: y, y: x })
      expect(swapped.state.v).toEqual({ x: 50, y: 75 })
      expect(isValidMod(swapped)).toBe(true)
      expect(Array.from(sheet.root.querySelectorAll<HTMLElement>('.mod-script-row')).map((row) => row.dataset.modPartId))
        .toEqual([y.id, x.id])
      expect(sheet.gripFor(x.id)).toHaveFocus()
    })

    it('lets Escape cancel only the drag through the session, then reports nothing to consume', () => {
      const sheet = mountSheet(seed('dial'))
      open = sheet
      const rows = layOut(sheet, [56, 56, 56])
      const grip = sheet.gripFor('dial-item-0')
      const session = sessionFor(sheet.root)!
      expect(session.cancelDrag()).toBe(false)
      press(grip, 128)
      moveTo(grip, 228)
      frames.flush()
      expect(rows[0]!.dataset.lifted).toBe('true')
      expect(session.cancelDrag()).toBe(true)
      expect(rows[0]!.dataset.lifted).toBeUndefined()
      expect(rows.every((row) => row.style.transform === '')).toBe(true)
      release(grip, 228)
      expect(sheet.commits).toHaveLength(0)
      expect(session.cancelDrag()).toBe(false)
    })

    it('cancels a drag when an external update removes a row', () => {
      const sheet = mountSheet(seed('dial'))
      open = sheet
      const rows = layOut(sheet, [56, 56, 56])
      const grip = sheet.gripFor('dial-item-0')
      press(grip, 128)
      moveTo(grip, 228)
      frames.flush()
      const shorter = seed('dial', (mod) => { mod.state.items.pop() })
      sheet.mounted.update({ mod: shorter as DeepReadonly<Mod<'dial'>>, interactive: true })
      expect(rows[0]!.dataset.lifted).toBeUndefined()
      release(grip, 228)
      expect(sheet.commits).toHaveLength(0)
      expect(sheet.root.querySelectorAll('.mod-script-row')).toHaveLength(2)
    })

    it('cancels a drag when the sheet is disposed', () => {
      const sheet = mountSheet(seed('dial'))
      const rows = layOut(sheet, [56, 56, 56])
      const grip = sheet.gripFor('dial-item-0')
      press(grip, 128)
      moveTo(grip, 228)
      frames.flush()
      sheet.mounted.dispose()
      expect(rows[0]!.style.transform).toBe('')
      release(grip, 228)
      expect(sheet.commits).toHaveLength(0)
      expect(frames.pending()).toBe(0)
    })
  })

  describe('live Card and history ring round trip', () => {
    const CARD_ID = 'mod-card'

    function resetStore(mod: Mod) {
      const card: Card = {
        id: CARD_ID,
        kind: 'mod',
        title: mod.title,
        blocks: [],
        modV2: cloneDetached(mod),
        position: { x: 0, y: 0 },
      }
      useGraph.setState({
        cards: [card],
        connections: [],
        outputs: [],
        runs: [],
        intentLog: [],
        lastBoardChange: null,
        boardChangeSeq: 0,
        selection: null,
        selectedCardIds: [],
        undoStack: [],
        redoStack: [],
        saveState: 'saved',
        hydrated: false,
        currentIdeaId: null,
        keyPromptOpen: false,
        ideaManagerOpen: false,
      })
    }

    const live = () => useGraph.getState().cards.find((card) => card.id === CARD_ID)!.modV2!

    it.each([
      ['order', 'parts', (mod: Mod) => (mod.kind === 'order' ? mod.state.perm : null)],
      ['mixer', 'parts', (mod: Mod) => (mod.kind === 'mixer' ? mod.state.items.map(({ id }) => id) : null)],
      ['matrix', 'rows', (mod: Mod) => (mod.kind === 'matrix' ? mod.state.cells : null)],
      ['select', 'parts', (mod: Mod) => (mod.kind === 'select' ? [mod.state.picked, mod.state.options.map(({ id }) => id)] : null)],
      ['pad', 'parts', (mod: Mod) => (mod.kind === 'pad' ? [mod.state.axes, mod.state.v] : null)],
    ] as const)('round trips a %s move through the store, Undo and Redo', (kind, list, shape) => {
      const mod = seed(kind as ModKind, (current) => {
        if (current.kind === 'select') current.state.picked = 1
      })
      resetStore(mod)
      const sheet = mountSheet(mod, {
        commit: (next, label) => commitV2Mod(useGraph.getState(), CARD_ID, next, label),
      })
      open = sheet
      const original = JSON.stringify(live())
      const first = visualIds(mod, list)[0]!
      const grip = Array.from(sheet.root.querySelectorAll<HTMLElement>(`[data-settings-key="grip:${list}:${first}"]`))[0]!
      grip.focus()
      arrow(grip, 'ArrowDown')
      const moved = cloneDetached(live())
      expect(JSON.stringify(moved)).not.toBe(original)
      expect(visualIds(moved, list)[1]).toBe(first)
      expect(useGraph.getState().undoStack).toHaveLength(1)
      const movedShape = JSON.stringify(shape(moved))
      const movedContext = readModContext(moved)

      useGraph.getState().undo()
      expect(JSON.stringify(live())).toBe(original)
      sheet.mounted.update({ mod: cloneDetached(live()) as DeepReadonly<Mod>, interactive: true })
      const restoredGrip = sheet.root.querySelector<HTMLElement>(`[data-settings-key="grip:${list}:${first}"]`)!
      expect(restoredGrip).toBe(grip)
      expect(restoredGrip.getAttribute('aria-label')).toMatch(/, 1 of \d+$/)

      useGraph.getState().redo()
      expect(JSON.stringify(shape(live()))).toBe(movedShape)
      expect(readModContext(live())).toEqual(movedContext)
      expect(useGraph.getState().undoStack).toHaveLength(1)
      expect(useGraph.getState().redoStack).toHaveLength(0)
    })
  })
})
