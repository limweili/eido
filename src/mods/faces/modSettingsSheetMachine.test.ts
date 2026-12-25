// @vitest-environment jsdom

import { describe, expect, it } from 'vitest'
import {
  focusReturnTarget,
  SAVE_CLEAN,
  saveTransition,
  SHEET_CLOSED,
  sheetIsLive,
  sheetTransition,
  type Refusal,
  type SaveEvent,
  type SaveState,
  type SheetEvent,
  type SheetState,
} from './modSettingsSheetMachine'

const open: SheetState = { kind: 'open', focusTreatment: false, dirty: false, remount: false }
const openDirty: SheetState = { ...open, dirty: true }
const openRemount: SheetState = { ...open, remount: true }
const refused: SheetState = { kind: 'refused', focusTreatment: true }
const closingFlush: SheetState = { kind: 'closing', reason: 'flush' }
const closingDiscard: SheetState = { kind: 'closing', reason: 'discard' }

const sheetEvents: Record<SheetEvent['type'], SheetEvent> = {
  open: { type: 'open', focusTreatment: true },
  edited: { type: 'edited' },
  saved: { type: 'saved' },
  refused: { type: 'refused' },
  resolved: { type: 'resolved' },
  escape: { type: 'escape' },
  closeRequested: { type: 'closeRequested' },
  exited: { type: 'exited' },
  mounted: { type: 'mounted' },
}

const sheetTable: Array<[string, SheetState, Record<SheetEvent['type'], SheetState | 'same'>]> = [
  ['closed', SHEET_CLOSED, {
    open: { kind: 'open', focusTreatment: true, dirty: false, remount: false },
    edited: 'same', saved: 'same', refused: 'same', resolved: 'same',
    escape: 'same', closeRequested: 'same', exited: 'same', mounted: 'same',
  }],
  ['open', open, {
    open: 'same',
    edited: openDirty,
    saved: 'same',
    refused: { kind: 'refused', focusTreatment: false },
    resolved: 'same',
    escape: closingDiscard,
    closeRequested: closingFlush,
    exited: 'same',
    mounted: 'same',
  }],
  ['open dirty', openDirty, {
    open: 'same', edited: 'same', saved: open,
    refused: { kind: 'refused', focusTreatment: false },
    resolved: 'same', escape: closingDiscard, closeRequested: closingFlush, exited: 'same', mounted: 'same',
  }],
  ['open awaiting remount', openRemount, {
    open: 'same', edited: { ...openRemount, dirty: true }, saved: 'same',
    refused: { kind: 'refused', focusTreatment: false },
    resolved: 'same', escape: closingDiscard, closeRequested: closingFlush, exited: 'same', mounted: open,
  }],
  ['refused', refused, {
    open: 'same', edited: 'same', saved: 'same', refused: 'same',
    resolved: { kind: 'open', focusTreatment: true, dirty: false, remount: false },
    escape: 'same', closeRequested: 'same', exited: 'same', mounted: 'same',
  }],
  ['closing', closingFlush, {
    open: { kind: 'open', focusTreatment: true, dirty: false, remount: true },
    edited: 'same', saved: 'same', refused: 'same', resolved: 'same',
    escape: 'same', closeRequested: 'same', exited: SHEET_CLOSED, mounted: 'same',
  }],
]

describe('the Mod settings sheet lifecycle', () => {
  for (const [name, state, row] of sheetTable) {
    for (const [type, expected] of Object.entries(row) as Array<[SheetEvent['type'], SheetState | 'same']>) {
      it(`${name} + ${type}`, () => {
        const next = sheetTransition(state, sheetEvents[type])
        if (expected === 'same') expect(next).toBe(state)
        else expect(next).toEqual(expected)
      })
    }
  }

  it('is live, and so eligible for Board history, only while open or refused', () => {
    expect([SHEET_CLOSED, open, refused, closingFlush, closingDiscard].map(sheetIsLive))
      .toEqual([false, true, true, false, false])
  })

  it('never leaves an Escape intent armed: Escape is the close itself', () => {
    const escaped = sheetTransition(open, { type: 'escape' })
    expect(escaped).toEqual(closingDiscard)
    expect(sheetTransition(escaped, { type: 'closeRequested' })).toBe(escaped)
    const reopened = sheetTransition(escaped, { type: 'open', focusTreatment: false })
    expect(sheetTransition(reopened, { type: 'closeRequested' })).toEqual(closingFlush)
  })
})

const text: Refusal = { key: 'text', label: 'Edit Mod prompt', fieldKey: 'frame:a' }
const stops: Refusal = { key: 'edit:Set Mod stops', label: 'Set Mod stops', replay: () => true }
const move: Refusal = { key: 'edit:Move item', label: 'Move item', replay: () => true }
const dirty: SaveState = { kind: 'dirty' }
const refusedText: SaveState = { kind: 'refused', pending: [text] }
const refusedBoth: SaveState = { kind: 'refused', pending: [stops, text] }

const saveEvents: Record<SaveEvent['type'], SaveEvent> = {
  edit: { type: 'edit' },
  saved: { type: 'saved' },
  refused: { type: 'refused', refusal: stops },
  resolved: { type: 'resolved', key: 'text' },
  retry: { type: 'retry', saved: ['edit:Set Mod stops', 'text'] },
  discard: { type: 'discard' },
  historyRequested: { type: 'historyRequested' },
}

const saveTable: Array<[string, SaveState, Record<SaveEvent['type'], SaveState | 'same'>]> = [
  ['clean', SAVE_CLEAN, {
    edit: dirty, saved: 'same', refused: { kind: 'refused', pending: [stops] },
    resolved: 'same', retry: 'same', discard: SAVE_CLEAN, historyRequested: 'same',
  }],
  ['dirty', dirty, {
    edit: 'same', saved: SAVE_CLEAN, refused: { kind: 'refused', pending: [stops] },
    resolved: 'same', retry: 'same', discard: SAVE_CLEAN, historyRequested: 'same',
  }],
  ['refused text', refusedText, {
    edit: 'same', saved: 'same', refused: { kind: 'refused', pending: [text, stops] },
    resolved: SAVE_CLEAN, retry: SAVE_CLEAN, discard: SAVE_CLEAN, historyRequested: 'same',
  }],
  ['refused stops and text', refusedBoth, {
    edit: 'same', saved: 'same', refused: { kind: 'refused', pending: [stops, text] },
    resolved: { kind: 'refused', pending: [stops] }, retry: SAVE_CLEAN, discard: SAVE_CLEAN,
    historyRequested: 'same',
  }],
]

describe('the Mod settings save queue', () => {
  for (const [name, state, row] of saveTable) {
    for (const [type, expected] of Object.entries(row) as Array<[SaveEvent['type'], SaveState | 'same']>) {
      it(`${name} + ${type}`, () => {
        const next = saveTransition(state, saveEvents[type])
        if (expected === 'same') expect(next).toBe(state)
        else expect(next).toEqual(expected)
      })
    }
  }

  it('a second refusal joins the queue instead of overwriting the first', () => {
    let state = saveTransition(SAVE_CLEAN, { type: 'refused', refusal: stops })
    state = saveTransition(state, { type: 'refused', refusal: text })
    expect(state).toEqual({ kind: 'refused', pending: [stops, text] })
    state = saveTransition(state, { type: 'resolved', key: 'text' })
    expect(state).toEqual({ kind: 'refused', pending: [stops] })
  })

  it('the same edit refused twice is one entry, the newest attempt', () => {
    const later: Refusal = { ...stops, label: 'Set Mod stops again' }
    const state = saveTransition(refusedBoth, { type: 'refused', refusal: later })
    expect(state).toEqual({ kind: 'refused', pending: [later, text] })
  })

  it('Retry keeps exactly the entries it did not save, in order, matched by key', () => {
    const three: SaveState = { kind: 'refused', pending: [stops, move, text] }
    expect(saveTransition(three, { type: 'retry', saved: ['edit:Set Mod stops'] }))
      .toEqual({ kind: 'refused', pending: [move, text] })
    expect(saveTransition(three, { type: 'retry', saved: ['edit:Set Mod stops', 'edit:Move item', 'text'] }))
      .toBe(SAVE_CLEAN)
    const shrunk: SaveState = { kind: 'refused', pending: [stops] }
    expect(saveTransition(shrunk, { type: 'retry', saved: ['text'] })).toEqual(shrunk)
  })

  it('Board history waits while a refused save is pending', () => {
    expect(saveTransition(refusedText, { type: 'historyRequested' })).toBe(refusedText)
  })
})

describe('focus return after Retry or Discard', () => {
  const sheet = () => {
    const scope = document.createElement('div')
    const field = document.createElement('input')
    const hiddenWrap = document.createElement('div')
    hiddenWrap.hidden = true
    const hiddenField = document.createElement('textarea')
    hiddenWrap.append(hiddenField)
    const disabled = document.createElement('button')
    disabled.disabled = true
    const heading = document.createElement('div')
    heading.tabIndex = -1
    scope.append(hiddenWrap, disabled, field, heading)
    document.body.append(scope)
    return { scope, field, hiddenField, disabled, heading }
  }

  it('returns to the remembered field when it is still usable', () => {
    const { scope, field, heading } = sheet()
    expect(focusReturnTarget(field, scope, () => [], () => heading)).toBe(field)
  })

  it('skips a remembered field inside a collapsed section, a disabled control, and a detached node', () => {
    const { scope, field, hiddenField, disabled, heading } = sheet()
    expect(focusReturnTarget(hiddenField, scope, () => [hiddenField, disabled, field], () => heading)).toBe(field)
    const detached = document.createElement('input')
    expect(focusReturnTarget(detached, scope, () => [disabled], () => heading)).toBe(heading)
  })

  it('falls back to the sheet, never the body, when nothing usable remains', () => {
    const { scope, hiddenField, heading } = sheet()
    const target = focusReturnTarget(hiddenField, scope, () => [hiddenField], () => heading)
    expect(target).toBe(heading)
    expect(target).not.toBe(document.body)
  })
})
