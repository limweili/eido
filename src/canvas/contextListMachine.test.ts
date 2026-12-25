import { describe, expect, it } from 'vitest'
import {
  DRAG_IDLE,
  dragDisplayOrder,
  dragOrigin,
  dragTransition,
  placeId,
  resolveStrengthFocus,
  type DragEvent,
  type DragState,
} from './contextListMachine'

const origin = { key: 'wire:a', id: 'a', band: 'strong' as const, ids: ['a', 'b', 'c'] }
const overlay = { offsetX: 4, offsetY: 6, x: 10, y: 20, width: 300 }

const idle: DragState = DRAG_IDLE
const pressed: DragState = { kind: 'pressed', origin, overlay }
const dragging: DragState = { kind: 'dragging', origin, order: ['b', 'a', 'c'], overlay }
const committing: DragState = { kind: 'committing', origin, order: ['b', 'a', 'c'] }

const otherOrigin = { ...origin, key: 'wire:b', id: 'b' }
const events: Record<DragEvent['type'], DragEvent> = {
  press: { type: 'press', origin: otherOrigin, overlay },
  move: { type: 'move', x: 50, y: 80 },
  preview: { type: 'preview', order: ['b', 'c', 'a'] },
  drop: { type: 'drop' },
  cancel: { type: 'cancel' },
  committed: { type: 'committed' },
}

const table: Record<DragState['kind'], Record<DragEvent['type'], DragState['kind']>> = {
  idle: { press: 'pressed', move: 'idle', preview: 'idle', drop: 'idle', cancel: 'idle', committed: 'idle' },
  pressed: { press: 'pressed', move: 'pressed', preview: 'dragging', drop: 'idle', cancel: 'idle', committed: 'pressed' },
  dragging: { press: 'dragging', move: 'dragging', preview: 'dragging', drop: 'committing', cancel: 'idle', committed: 'dragging' },
  committing: { press: 'committing', move: 'committing', preview: 'committing', drop: 'committing', cancel: 'committing', committed: 'idle' },
}

const states: Record<DragState['kind'], DragState> = { idle, pressed, dragging, committing }

describe('dragTransition', () => {
  for (const [kind, row] of Object.entries(table) as [DragState['kind'], Record<DragEvent['type'], DragState['kind']>][]) {
    for (const [type, expected] of Object.entries(row) as [DragEvent['type'], DragState['kind']][]) {
      it(`${kind} + ${type} -> ${expected}`, () => {
        expect(dragTransition(states[kind], events[type]).kind).toBe(expected)
      })
    }
  }

  it('keeps the first pickup while a drag is in flight', () => {
    expect(dragTransition(pressed, events.press)).toBe(pressed)
    expect(dragTransition(dragging, events.press)).toBe(dragging)
  })

  it('moves the overlay with the pointer offset and keeps the same state for a still pointer', () => {
    const moved = dragTransition(pressed, { type: 'move', x: 50, y: 80 })
    expect(moved.kind === 'pressed' && moved.overlay).toEqual({ ...overlay, x: 46, y: 74 })
    expect(dragTransition(moved, { type: 'move', x: 50, y: 80 })).toBe(moved)
  })

  it('returns to pressed when the preview order goes back to the pickup order, so a drop commits nothing', () => {
    const back = dragTransition(dragging, { type: 'preview', order: ['a', 'b', 'c'] })
    expect(back.kind).toBe('pressed')
    expect(dragTransition(back, { type: 'drop' })).toEqual(idle)
  })

  it('ignores a preview that repeats the current order', () => {
    expect(dragTransition(dragging, { type: 'preview', order: ['b', 'a', 'c'] })).toBe(dragging)
    expect(dragTransition(pressed, { type: 'preview', order: ['a', 'b', 'c'] })).toBe(pressed)
  })

  it('commits once: dragend after drop does not reset the committed order, a second drop does nothing', () => {
    const dropped = dragTransition(dragging, { type: 'drop' })
    expect(dropped).toEqual(committing)
    expect(dragTransition(dropped, { type: 'cancel' })).toBe(dropped)
    expect(dragTransition(dropped, { type: 'drop' })).toBe(dropped)
    expect(dragTransition(dropped, { type: 'committed' })).toEqual(idle)
  })

  it('derives the display order and origin from one value', () => {
    expect(dragDisplayOrder(idle)).toBeNull()
    expect(dragDisplayOrder(pressed)).toBeNull()
    expect(dragDisplayOrder(dragging)).toEqual(['b', 'a', 'c'])
    expect(dragDisplayOrder(committing)).toEqual(['b', 'a', 'c'])
    expect(dragOrigin(idle)).toBeNull()
    expect(dragOrigin(committing)).toBe(origin)
  })
})

describe('placeId', () => {
  it('places before or after the target and returns the same array when nothing changes', () => {
    const ids = ['a', 'b', 'c']
    expect(placeId(ids, 'a', 'c', 'after')).toEqual(['b', 'c', 'a'])
    expect(placeId(ids, 'c', 'a', 'before')).toEqual(['c', 'a', 'b'])
    expect(placeId(ids, 'a', 'b', 'before')).toBe(ids)
    expect(placeId(ids, 'a', 'a', 'after')).toBe(ids)
    expect(placeId(ids, 'x', 'a', 'after')).toBe(ids)
    expect(placeId(ids, 'a', 'x', 'after')).toBe(ids)
  })
})

describe('resolveStrengthFocus', () => {
  const intent = { kind: 'strength' as const, connectionId: 'w1', expect: 'strong' as const }

  it('focuses once the store and the row both show the requested strength', () => {
    expect(resolveStrengthFocus(intent, 'strong', 'strong')).toBe('focus')
  })

  it('waits while the row still shows the old value but the store took the write', () => {
    expect(resolveStrengthFocus(intent, 'strong', 'weak')).toBe('wait')
  })

  it('drops a write the store did not take, so a later change cannot steal focus', () => {
    expect(resolveStrengthFocus(intent, 'weak', 'weak')).toBe('drop')
    expect(resolveStrengthFocus(intent, undefined, undefined)).toBe('drop')
  })

  it('drops when the row left the list', () => {
    expect(resolveStrengthFocus(intent, 'strong', undefined)).toBe('drop')
  })
})
