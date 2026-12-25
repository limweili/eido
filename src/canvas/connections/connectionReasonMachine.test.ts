import { describe, expect, it } from 'vitest'
import {
  initialReasonDraft,
  reasonText,
  reasonToCommit,
  reasonTransition,
  type ReasonDraft,
  type ReasonEvent,
} from './connectionReasonMachine'

const clean: ReasonDraft = { kind: 'clean', baseline: 'Old' }
const dirty: ReasonDraft = { kind: 'dirty', baseline: 'Old', text: 'New' }

describe('connection reason draft machine', () => {
  it('starts clean on the store value', () => {
    expect(initialReasonDraft('Old')).toEqual(clean)
  })

  it.each<[string, ReasonDraft, ReasonEvent, ReasonDraft]>([
    ['clean + type new text', clean, { type: 'type', text: 'New' }, dirty],
    ['clean + type the baseline', clean, { type: 'type', text: 'Old' }, clean],
    ['dirty + type more', dirty, { type: 'type', text: 'Newer' }, { kind: 'dirty', baseline: 'Old', text: 'Newer' }],
    ['dirty + type back to the baseline', dirty, { type: 'type', text: 'Old' }, clean],
    ['clean + committed', clean, { type: 'committed', value: 'Old' }, clean],
    ['dirty + committed', dirty, { type: 'committed', value: 'New' }, { kind: 'clean', baseline: 'New' }],
    ['dirty + committed but refused', dirty, { type: 'committed', value: 'Old' }, clean],
    ['clean + storeChanged to same', clean, { type: 'storeChanged', value: 'Old' }, clean],
    ['clean + storeChanged (Undo)', clean, { type: 'storeChanged', value: '' }, { kind: 'clean', baseline: '' }],
    ['dirty + storeChanged to same', dirty, { type: 'storeChanged', value: 'Old' }, dirty],
    ['dirty + storeChanged (Undo) drops the draft', dirty, { type: 'storeChanged', value: '' }, { kind: 'clean', baseline: '' }],
  ])('%s', (_name, state, event, next) => {
    expect(reasonTransition(state, event)).toEqual(next)
  })

  it('shows the draft text while dirty and the store value while clean', () => {
    expect(reasonText(clean)).toBe('Old')
    expect(reasonText(dirty)).toBe('New')
  })

  it('commits only a dirty draft whose baseline still matches the store', () => {
    expect(reasonToCommit(clean, 'Old')).toBeNull()
    expect(reasonToCommit(dirty, 'Old')).toBe('New')
    expect(reasonToCommit(dirty, '')).toBeNull()
  })

  it('a committed reason is not written again after Undo', () => {
    let s = initialReasonDraft('')
    s = reasonTransition(s, { type: 'type', text: 'Too risky' })
    s = reasonTransition(s, { type: 'committed', value: 'Too risky' })
    expect(reasonToCommit(s, '')).toBeNull()
    s = reasonTransition(s, { type: 'storeChanged', value: '' })
    expect(reasonText(s)).toBe('')
    expect(reasonToCommit(s, '')).toBeNull()
  })
})
