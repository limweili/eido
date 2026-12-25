import { describe, expect, it } from 'vitest'
import type { CanvasTool } from '../graph/store'
import {
  chosenTool,
  dockTransition,
  effectiveTool,
  highlighterTrayOpen,
  initialDockState,
  type DockEvent,
  type DockPopup,
  type DockState,
} from './dockMachine'

const set = (tool: CanvasTool, popup: DockPopup = 'none'): DockState => ({ tool: { kind: 'set', tool }, popup })
const held = (resumeTo: CanvasTool, popup: DockPopup = 'none'): DockState => ({ tool: { kind: 'spacePan', resumeTo }, popup })
const run = (state: DockState, ...events: DockEvent[]) => events.reduce(dockTransition, state)

describe('dock machine', () => {
  it('starts on the store tool with no popup', () => {
    expect(initialDockState('pan')).toEqual(set('pan'))
  })

  describe('tool', () => {
    const cases: ReadonlyArray<[string, DockState, DockEvent, DockState]> = [
      ['pickTool sets the tool', set('select'), { type: 'pickTool', tool: 'pan' }, set('pan')],
      ['pickTool while Space is held replaces the resume tool', held('select'), { type: 'pickTool', tool: 'highlight' }, held('highlight')],
      ['spaceDown remembers the tool to resume', set('highlight'), { type: 'spaceDown' }, held('highlight')],
      ['repeat spaceDown keeps the first resume tool', held('highlight'), { type: 'spaceDown' }, held('highlight')],
      ['spaceUp resumes', held('highlight'), { type: 'spaceUp' }, set('highlight')],
      ['spaceUp without Space held is a no-op', set('pan'), { type: 'spaceUp' }, set('pan')],
      ['windowBlur resumes', held('select'), { type: 'windowBlur' }, set('select')],
      ['windowBlur without Space held is a no-op', set('select'), { type: 'windowBlur' }, set('select')],
      ['toolSynced to a new tool sets it', set('highlight'), { type: 'toolSynced', tool: 'select' }, set('select')],
      ['toolSynced to pan while held is a no-op', held('select'), { type: 'toolSynced', tool: 'pan' }, held('select')],
      ['toolSynced to another tool while held replaces the resume tool', held('highlight'), { type: 'toolSynced', tool: 'select' }, held('select')],
    ]
    it.each(cases)('%s', (_label, from, event, to) => {
      expect(dockTransition(from, event)).toEqual(to)
    })

    it('returns the same object when nothing changes', () => {
      const state = set('select')
      expect(dockTransition(state, { type: 'toolSynced', tool: 'select' })).toBe(state)
      expect(dockTransition(state, { type: 'spaceUp' })).toBe(state)
    })

    it('a tool clicked during a held Space survives the release', () => {
      const end = run(set('select'), { type: 'spaceDown' }, { type: 'pickTool', tool: 'highlight' }, { type: 'spaceUp' })
      expect(effectiveTool(end)).toBe('highlight')
    })

    it('a Space press in the same frame as a tool click resumes the clicked tool', () => {
      const end = run(set('select'), { type: 'pickTool', tool: 'highlight' }, { type: 'spaceDown' }, { type: 'spaceUp' })
      expect(effectiveTool(end)).toBe('highlight')
    })
  })

  describe('popup', () => {
    const popups: DockPopup[] = ['none', 'modLibrary', 'groupMenu']
    it.each(popups)('togglePopup from %s leaves exactly one popup or none', (from) => {
      for (const popup of ['modLibrary', 'groupMenu'] as const) {
        const next = dockTransition(set('select', from), { type: 'togglePopup', popup })
        expect(next.popup).toBe(from === popup ? 'none' : popup)
      }
    })

    it.each(popups)('closePopup from %s closes it', (from) => {
      expect(dockTransition(set('select', from), { type: 'closePopup' }).popup).toBe('none')
    })

    it('a stale close for another popup is ignored', () => {
      const state = set('select', 'groupMenu')
      expect(dockTransition(state, { type: 'closePopup', popup: 'modLibrary' })).toBe(state)
      expect(dockTransition(state, { type: 'closePopup', popup: 'groupMenu' }).popup).toBe('none')
    })

    it.each(popups)('selectionChanged from %s retires only the Group menu', (from) => {
      expect(dockTransition(set('select', from), { type: 'selectionChanged' }).popup)
        .toBe(from === 'groupMenu' ? 'none' : from)
    })

    it('picking the Highlighter closes any popup; other tools keep it', () => {
      expect(dockTransition(set('select', 'modLibrary'), { type: 'pickTool', tool: 'highlight' }).popup).toBe('none')
      expect(dockTransition(set('select', 'groupMenu'), { type: 'pickTool', tool: 'highlight' }).popup).toBe('none')
      expect(dockTransition(set('select', 'modLibrary'), { type: 'pickTool', tool: 'pan' }).popup).toBe('modLibrary')
    })

    it('the Group menu replaces an open Mod library', () => {
      const end = run(set('select'), { type: 'togglePopup', popup: 'modLibrary' }, { type: 'togglePopup', popup: 'groupMenu' })
      expect(end.popup).toBe('groupMenu')
    })
  })

  describe('derived', () => {
    it('effectiveTool pans while Space is held', () => {
      expect(effectiveTool(held('highlight'))).toBe('pan')
      expect(effectiveTool(set('highlight'))).toBe('highlight')
    })

    it('chosenTool is the tool Space resumes to', () => {
      expect(chosenTool(held('highlight'))).toBe('highlight')
      expect(chosenTool(set('pan'))).toBe('pan')
    })

    it('shows the Highlighter tray only with the Highlighter and no popup', () => {
      expect(highlighterTrayOpen(set('highlight'))).toBe(true)
      expect(highlighterTrayOpen(set('highlight', 'modLibrary'))).toBe(false)
      expect(highlighterTrayOpen(held('highlight'))).toBe(false)
      expect(highlighterTrayOpen(set('select'))).toBe(false)
    })
  })
})
