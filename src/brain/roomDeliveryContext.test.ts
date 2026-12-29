import { describe, expect, it } from 'vitest'
import { membersOf } from '../graph/graphHelpers'
import type { Card, CardAsset, Connection, SavedBoard } from '../graph/types'
import { unavailableAssetUrl } from '../graph/unreadable'
import { createSeedMod } from '../mods/seeds'
import { stableContentHash } from '../shared/stableHash'
import {
  activeVersion, readAskV3State, remapAskV3MetaCardIds, writeAskV3Meta,
  type DebateParticipant, type RoomMessage,
} from './askMode'
import { askInlineOutputText } from './askOutput'
import { chatPrompt, compileChatContext, compileDebateSharedContext, composeMessage, debateSeatBoard, debateSpeakerBrief, debateSpeakerPrompt, DEBATE_TURN_DIRECTIVE } from './askV3Prompt'
import { gatherConnectedThought } from './compiler'
import { groupDigestCacheKey } from './groupDigestFreshness'
import { roomDeliveryContext, type RoomContextPrompt, type RoomContextReceipt } from './roomDeliveryContext'

const text = (prompt: RoomContextPrompt) => composeMessage(prompt)

const createdAt = '2026-01-01T00:00:00.000Z'
const budget = { budgetTokens: 1_000_000, mode: 'when-needed' as const }
const primary: DebateParticipant = { id: 'default', provider: 'codex', model: 'default' }

function card(id: string, text: string, extra: Partial<Card> = {}): Card {
  return { id, kind: 'note', title: id, blocks: [{ id: id + '-block', text }], position: { x: 0, y: 0 }, ...extra }
}

function feed(id: string, to = 'ask', extra: Partial<Connection> = {}): Connection {
  return {
    id: 'w-' + id, from: { cardId: id }, to: { cardId: to },
    role: 'feeds', strength: 'strong', polarity: 'helps', ...extra,
  }
}

function image(name: string): CardAsset {
  return {
    id: name, name, kind: 'image', mimeType: 'image/png',
    dataUrl: 'data:image/png;base64,AAAA', size: 3, createdAt,
  }
}

function scene(cards: Card[], connections = cards.map(c => feed(c.id))): SavedBoard {
  return {
    version: 1, cards: [card('ask', '', { kind: 'askAi' }), ...cards], connections,
    updatedAt: createdAt, outputs: [], runs: [],
  }
}

function answer(receipt: RoomContextReceipt, speaker = primary): RoomMessage {
  return {
    id: speaker.id + '-reply', role: speaker.noteId ? 'speaker' : 'assistant',
    participantId: speaker.id, provider: speaker.provider, model: speaker.model, text: 'Public reply',
    createdAt, delivery: { historyHash: 'history', checkpoint: 'checkpoint', receipt },
  }
}

function turn(board: SavedBoard, history: RoomMessage[] = [],
  participants = [primary], speaker = participants[0]) {
  const compiled = participants.length === 1
    ? compileChatContext(board, 'ask', budget)
    : compileDebateSharedContext(board, 'ask', participants, budget)
  return roomDeliveryContext({ board, cardId: 'ask', participants, speaker, history, compiled })
}

describe('Context delivered to a native AI', () => {
  it('matches Strong, Light, Avoid, Mods and attachments, without persisting content', () => {
    const board = scene([
      card('strong', 'Alpha', { assets: [image('one.png')] }), card('light', 'Beta'),
      card('avoid', 'Gamma'), card('tone', '', { kind: 'mod', modV2: createSeedMod('switch') }),
      card('empty', ''),
    ], [
      feed('strong'), feed('light', 'ask', { strength: 'weak' }),
      feed('avoid', 'ask', { polarity: 'pushesAgainst', reason: 'Already tested' }),
      feed('tone', 'ask', { role: 'modifies' }), feed('empty'),
    ])
    const compiled = compileChatContext(board, 'ask', budget)
    const first = turn(board)
    expect(text(first.current)).toBe(chatPrompt(compiled, [], '').instruction)
    expect(text(first.current)).toContain('Already tested')
    expect(first.current.assets.map(a => a.name)).toEqual(['one.png'])
    expect(first.delta).toEqual(first.current)
    expect(first.receipt.version).toBe(2)
    expect(first.changedIds).toEqual(['tone', 'strong', 'light', 'avoid'])
    expect(JSON.stringify(first.receipt)).not.toMatch(/Alpha|Already tested|one.png|data:image/)
    const next = turn(board, [answer(first.receipt)])
    expect(next.reset).toBe(false)
    expect(next.changedIds).toEqual([])
    expect(next.delta).toEqual({ lead: '', cards: '', mods: first.current.mods!.replace('## MODS', '## MODS\nThese replace all earlier Mods.'), assets: [] })
    expect(next.current).toEqual(first.current)
  })

  it('repeats current Mods every turn and says so once none are set', () => {
    const tone = card('tone', '', { kind: 'mod', modV2: createSeedMod('switch') })
    const board = scene([card('strong', 'Alpha'), tone])
    const first = turn(board)
    const history = [answer(first.receipt)]
    expect(text(turn(board, history).delta)).toBe(first.current.mods!.replace('## MODS', '## MODS\nThese replace all earlier Mods.'))
    expect(first.current.mods).toContain('- CITE SOURCES.')

    const muted = { ...tone.modV2!, state: { items: (tone.modV2!.state as { items: { on: boolean }[] }).items.map(item => ({ ...item, on: false })) } }
    const off = scene([card('strong', 'Alpha'), { ...tone, modV2: muted as never }])
    expect(text(turn(off, history).delta)).toBe('## MODS\nNone are set now. Earlier Mods no longer apply.')
    expect(turn(off).current.mods).toBe('')
  })

  for (const groupMode of ['full', 'compress'] as const) {
    it(`restarts the session when a ${groupMode} Group with a Mod becomes Avoid, so the Mod stops applying`, () => {
      const board = scene([
        card('pack', '', { kind: 'group' }), card('fact', 'Fact', { groupId: 'pack' }),
        card('tone', '', { kind: 'mod', groupId: 'pack', modV2: createSeedMod('switch') }),
      ], [feed('pack', 'ask', { meta: { groupMode } })])
      const first = turn(board)
      expect(first.current.mods).toContain('- CITE SOURCES.')
      expect(first.receipt.sourceIds).toContain('tone')
      expect(turn(board, [answer(first.receipt)]).reset).toBe(false)
      const avoided = { ...board, connections: [feed('pack', 'ask', { polarity: 'pushesAgainst', meta: { groupMode } })] }
      const next = turn(avoided, [answer(first.receipt)])
      expect(next.reset).toBe(true)
      expect(next.delta.mods).toBe('')
      expect(next.receipt.sourceIds).toContain('fact')
      expect(next.receipt.sourceIds).not.toContain('tone')
    })
  }

  it('says the Mods it sends replace the earlier ones, so a Mod that went quiet stops applying', () => {
    const tone = (id: string, on: boolean) => {
      const seed = createSeedMod('switch')
      const items = (seed.state as { items: { on: boolean }[] }).items.map(item => ({ ...item, on }))
      return card(id, '', { kind: 'mod', modV2: { ...seed, title: id, state: { items } } as never })
    }
    const first = turn(scene([tone('VOICE', true), tone('RULES', true)]))
    const next = turn(scene([tone('VOICE', false), tone('RULES', true)]), [answer(first.receipt)])
    expect(next.reset).toBe(false)
    expect(next.delta.mods).toMatch(/^## MODS\nThese replace all earlier Mods\.\n\n### RULES\n/)
    expect(next.delta.mods).not.toContain('VOICE')
    expect(next.current.mods).not.toContain('These replace')
  })

  it('names Cards left out for space only in a message that carries Cards', () => {
    const board = scene([card('long', 'Source '.repeat(300)), card('short', 'Kept')],
      [feed('long', 'ask', { strength: 'weak' }), feed('short')])
    const compiled = gatherConnectedThought(board, 'ask', { budgetTokens: 60, mode: 'never', summaries: new Map() })
    expect(compiled.sections.omitted).toEqual(['long'])
    const input = { board, cardId: 'ask', speaker: primary, participants: [primary], compiled }
    const first = roomDeliveryContext({ ...input, history: [answer(turn(scene([])).receipt)] })
    expect(first.delta.cards).toContain('(Left out to save space: "long".)')
    expect(roomDeliveryContext({ ...input, history: [answer(first.receipt)] }).delta.cards).toBe('')
  })

  it('does not list a Compacted Group that holds only Mods as a Card', () => {
    const board = scene([card('pack', '', { kind: 'group' }), card('tone', '', { kind: 'mod', groupId: 'pack', modV2: createSeedMod('switch') })],
      [feed('pack', 'ask', { meta: { groupMode: 'compress' } })])
    const first = turn(board)
    expect(first.changedIds).toEqual(['tone'])
    expect(first.current.cards).toBe('')
    expect(first.current.mods).toContain('CITE SOURCES')
  })

  it('delivers new and edited material once, drops removals, and includes reconnected material', () => {
    const a = card('a', 'Teal', { assets: [image('a.png')] })
    const b = card('b', 'Otter', { assets: [image('b.png')] })
    const first = turn(scene([a]))
    const history = [answer(first.receipt)]
    const added = turn(scene([a, b]), history)
    expect(text(added.delta)).toContain('Otter')
    expect(text(added.delta)).not.toContain('Teal')
    expect(added.delta.assets.map(a => a.name)).toEqual(['b.png'])
    history.push(answer(added.receipt))
    const revised = card('b', 'Coral')
    const edited = turn(scene([a, revised]), history)
    expect(edited.changedIds).toEqual(['b'])
    expect(text(edited.current)).not.toContain('Otter')
    expect(text(edited.delta)).toContain('Coral')
    expect(edited.delta.assets).toEqual([])
    history.push(answer(edited.receipt))
    expect(text(turn(scene([a, revised]), history).delta)).toBe('')
    const removed = turn(scene([revised]), history)
    expect(removed.reset).toBe(true)
    expect(text(removed.current)).not.toContain('Teal')
    expect(removed.current.assets).toEqual([])
    history.push(answer(removed.receipt))
    const connected = turn(scene([a, revised]), history)
    expect(connected.reset).toBe(false)
    expect(connected.changedIds).toEqual(['a'])
    expect(text(connected.delta)).not.toContain('Coral')
  })

  it('never advances the inventory for an unsuccessful turn', () => {
    const first = answer(turn(scene([])).receipt)
    const board = scene([card('a', 'Pending copy')])
    const pending = answer(turn(board, [first]).receipt)
    for (const status of [{ streaming: true }, { error: 'failed' }, { provisional: true }, { text: '' }]) {
      const result = turn(board, [first, { ...pending, ...status }])
      expect(text(result.delta)).toContain('Pending copy')
    }
  })

  it('omits budget-dropped assets and compares the original material across summarization', () => {
    const board = scene([card('long', 'Source '.repeat(300), { assets: [image('long.png')] })],
      [feed('long', 'ask', { strength: 'weak' })])
    const input = { board, cardId: 'ask', speaker: primary, participants: [primary], history: [answer(turn(scene([])).receipt)] }
    const dropped = gatherConnectedThought(board, 'ask', { budgetTokens: 1, mode: 'never', summaries: new Map() })
    const omitted = roomDeliveryContext({ ...input, compiled: dropped })
    expect(omitted.changedIds).toEqual([])
    expect(omitted.current.assets).toEqual([])
    const compact = (summaries = new Map<string, string>()) =>
      gatherConnectedThought(board, 'ask', { budgetTokens: 100_000, mode: 'eager', summaries })
    const pending = roomDeliveryContext({ ...input, compiled: compact() })
    const compiled = compact(new Map([['long', 'Short summary']]))
    const update = roomDeliveryContext({ ...input, compiled })
    expect(update.receipt).toEqual(pending.receipt)
    expect(text(update.delta)).toContain('Short summary')
    expect(text(update.current)).not.toContain('Source')
  })

  it('compares the permitted members of a Group, and resets when a member leaves', () => {
    const group = card('collection', '', { kind: 'group' })
    const board = scene([group, card('member', 'Original', { groupId: group.id })],
      [feed(group.id, 'ask', { meta: { groupMode: 'compress' } })])
    const pending = turn(board)
    const digestKey = groupDigestCacheKey(board, group, membersOf(board, group.id), '')
    board.outputs.push({
      id: 'out', resultCardId: group.id, chosenVersionId: 'digest',
      versions: [{ id: 'digest', number: 1, text: 'Summary', digestKey, fromRunId: 'run', createdAt }],
    })
    const settled = turn(board)
    expect(text(settled.delta)).toContain('Summary')
    expect(settled.receipt).toEqual(pending.receipt)
    const history = [answer(settled.receipt)]
    const changed = board.cards.map(c => c.id === 'member' ? card('member', 'Changed', { groupId: group.id }) : c)
    expect(turn({ ...board, cards: changed }, history).changedIds).toEqual(['collection'])
    const removed = turn({ ...board, cards: board.cards.filter(c => c.id !== 'member') }, history)
    expect(removed.reset).toBe(true)
    expect(text(removed.delta)).not.toContain('Summary')
  })
})

describe('Native room privacy', () => {
  const left = { ...primary, id: 'wire:w-left', noteId: 'left' }
  const right = { ...primary, id: 'wire:w-right', noteId: 'right' }
  const seats = [left, right]
  const board = scene([
    card('left', 'Left only'), card('right', 'Right only'),
    card('upstream', 'Left detail'), card('common', 'Shared facts'),
  ], [feed('left'), feed('right'), feed('upstream', 'left'), feed('common')])

  it('keeps same-model AIs separate, including a private edit', () => {
    const first = turn(board, [], seats)
    const shared = compileDebateSharedContext(board, 'ask', seats, budget)
    const full = debateSpeakerPrompt({ board, participants: seats, participant: left, shared, messages: [], pending: '' })
    expect(composeMessage({ ...first.current, task: DEBATE_TURN_DIRECTIVE })).toBe(full.instruction)
    const other = turn(board, [answer(first.receipt, left)], seats, right)
    expect(text(other.current)).toContain('Right only')
    expect(text(other.current)).not.toContain('Left')
    const history = [answer(first.receipt, left), answer(other.receipt, right)]
    const changed = { ...board, cards: board.cards.map(c => c.id === 'upstream' ? card('upstream', 'Revised') : c) }
    const later = turn(changed, history, seats)
    expect(later.changedIds).toEqual(['left'])
    expect(text(later.delta)).toContain('Revised')
    expect(text(later.delta)).not.toContain('Shared facts')
    expect(turn(changed, history, seats, right).changedIds).toEqual([])
  })

  it('hears a Mod once, whatever its wire strength, and keeps it private when a Note beside it is shared', () => {
    const tone = (id: string) => ({ ...card(id, '', { kind: 'mod' as const, modV2: { ...createSeedMod('switch'), title: id } }) })
    const group = card('pack', '', { kind: 'group' })
    const tuned = scene([...board.cards.filter(c => c.id !== 'ask'), group, card('inside', 'Inside', { groupId: 'pack' }),
      tone('light-mod'), tone('inside-mod'), tone('both-mod'), tone('split-mod'), tone('off-mod')], [
      ...board.connections, feed('pack'),
      feed('light-mod', 'common', { role: 'modifies', strength: 'weak' }), feed('inside-mod', 'inside', { role: 'modifies' }),
      feed('both-mod', 'left', { role: 'modifies' }), { ...feed('both-mod', 'ask', { role: 'modifies' }), id: 'w-both-ask' },
      feed('split-mod', 'left', { role: 'modifies' }), { ...feed('split-mod', 'common', { role: 'modifies' }), id: 'w-split-common' },
      feed('off-mod', 'left', { role: 'modifies', polarity: 'pushesAgainst' }),
    ])
    const heard = (speaker: DebateParticipant) => {
      const instruction = text(turn(tuned, [], seats, speaker).current)
      return ['light-mod', 'inside-mod', 'both-mod', 'split-mod', 'off-mod'].map(name => instruction.split(name).length - 1)
    }
    const once = (sent: string) => sent.split('light-mod').length - 1
    const unit = once(text(turn(tuned, [], seats, right).current))
    expect(unit).toBeGreaterThan(0)
    expect(heard(left)).toEqual([unit, unit, unit, unit, 0])
    expect(heard(right)).toEqual([unit, unit, unit, 0, 0])
  })

  it('ties a Mod to the private supporting Card it sits on, not to the whole answer', () => {
    const tone = (id: string) => ({ ...card(id, '', { kind: 'mod' as const, modV2: { ...createSeedMod('switch'), title: id } }) })
    const tuned = scene([...board.cards.filter(c => c.id !== 'ask'), tone('own-mod'), tone('detail-mod'), tone('both-mod')], [
      ...board.connections, feed('own-mod', 'left', { role: 'modifies' }), feed('detail-mod', 'upstream', { role: 'modifies' }),
      feed('both-mod', 'left', { role: 'modifies' }), { ...feed('both-mod', 'upstream', { role: 'modifies' }), id: 'w-both-upstream' },
    ])
    const { mods } = turn(tuned, [], seats, left).current
    expect(mods?.match(/^### .*$/gm)).toEqual(['### own-mod', '### detail-mod (only for how you use "upstream")', '### both-mod'])
  })

  it('keeps a Mod inside a private Group with its owner, and frees it when that Group is the perspective', () => {
    const tone = (id: string, groupId: string) => ({ ...card(id, '', { kind: 'mod' as const, groupId, modV2: { ...createSeedMod('switch'), title: id } }) })
    const lead = { ...left, id: 'group-seat', noteId: 'crew' }
    const people = [lead, right]
    const tuned = scene([...board.cards.filter(c => c.id !== 'ask' && c.id !== 'left'),
      card('crew', '', { kind: 'group' }), card('member', 'Crew fact', { groupId: 'crew' }), tone('crew-mod', 'crew'),
      card('notes', '', { kind: 'group' }), card('detail', 'Crew detail', { groupId: 'notes' }), tone('notes-mod', 'notes'),
    ], [feed('crew'), feed('right'), feed('common'), feed('notes', 'crew')])
    const own = turn(tuned, [], people, lead).current
    expect(own.mods?.match(/^### .*$/gm)).toEqual(['### crew-mod', '### notes-mod (only for how you use "notes")'])
    expect(own.lead).not.toContain('crew-mod')
    expect(text(turn(tuned, [], people, right).current)).not.toMatch(/crew-mod|notes-mod|Crew/)
  })

  describe('a Mod or Card that belongs to someone else', () => {
    const tone = (id: string, groupId?: string) => ({ ...card(id, '', { kind: 'mod' as const, ...(groupId ? { groupId } : {}), modV2: { ...createSeedMod('switch'), title: id } }) })
    const files = card('files', '', { kind: 'group' })
    const base = board.cards.filter(c => c.id !== 'ask' && c.id !== 'right')
    const headings = (cards: Card[], wires: Connection[], speaker: DebateParticipant) =>
      turn(scene([...base, ...cards], [...board.connections, ...wires]), [], seats, speaker).current.mods?.match(/^### .*$/gm) ?? []
    const rightIn = card('right', 'Right only', { groupId: 'files', title: 'SECRET PERSONA' })

    it('keeps a Mod tuned to another AI away from an AI that reads its Group', () => {
      const cards = [files, rightIn, tone('right-tuning', 'files')]
      const wires = [feed('files', 'left'), feed('right-tuning', 'right', { role: 'modifies' })]
      expect(headings(cards, wires, left)).toEqual([])
      expect(headings(cards, wires, right)).toEqual(['### right-tuning'])
    })

    it('never names another AI\'s private Cards in a Mod', () => {
      const evidence = card('evidence', 'Private proof', { title: 'SECRET EVIDENCE' })
      const wires = [feed('files', 'left'), feed('evidence', 'right'), feed('split', 'right', { role: 'modifies' }),
        { ...feed('split', 'open', { role: 'modifies' }), id: 'w-split-open' }, { ...feed('split', 'evidence', { role: 'modifies' }), id: 'w-split-evidence' }]
      const cards = [files, rightIn, evidence, card('open', 'Open', { groupId: 'files' }), tone('split')]
      expect(headings(cards, wires, left)).toEqual(['### split (only for how you use "open")'])
      expect(text(turn(scene([...base, ...cards], [...board.connections, ...wires]), [], seats, left).current)).not.toContain('SECRET')
    })

    it('shares a Mod in a shared Compacted Group with everyone, and leaves the Group Compacted', () => {
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), tone('pack-mod', 'files'), card('right', 'Right only')]
      const wires = [{ ...feed('files', 'ask', { meta: { groupMode: 'compress' } }), id: 'w-files-ask' }, feed('files', 'left')]
      for (const speaker of seats) expect(headings(cards, wires, speaker)).toEqual(['### pack-mod (only for how you use "files")'])
      const shared = compileDebateSharedContext(scene([...base, ...cards], [...board.connections, ...wires]), 'ask', seats, budget)
      expect(shared.preview.context.find(entry => entry.cardId === 'files')?.groupMode).toBe('compress')
    })

    it('gives a Mod in a Group both AIs read to both of them', () => {
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), tone('pack-mod', 'files'), tone('fact-mod'), card('right', 'Right only')]
      const wires = [feed('files', 'left'), { ...feed('files', 'right'), id: 'w-files-right' }, feed('fact-mod', 'fact', { role: 'modifies' })]
      for (const speaker of seats) {
        expect(headings(cards, wires, speaker)).toEqual(['### pack-mod (only for how you use "files")', '### fact-mod (only for how you use "fact")'])
      }
    })

    it('sends the content of a Group both AIs read, but not a Card in it that only one of them owns', () => {
      const cards = [files, card('fact', 'Shared proof', { groupId: 'files' }), card('own', 'Right proof', { groupId: 'files' }), card('right', 'Right only'),
        card('reply', 'Earlier answer', { groupId: 'files', kind: 'result' })]
      const wires = [feed('files', 'left'), { ...feed('files', 'right'), id: 'w-files-right' }, feed('own', 'right')]
      const brief = (speaker: DebateParticipant) => turn(scene([...base, ...cards], [...board.connections, ...wires]), [], seats, speaker).current.lead
      expect(brief(left)).toContain('Shared proof')
      expect(brief(left)).not.toContain('Right proof')
      expect(brief(right)).toContain('Shared proof')
      expect(brief(right)).toContain('Right proof')
    })

    it('leaves a shared Group Compacted when only a Mod inside it is private', () => {
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), tone('left-tuning', 'files'), card('right', 'Right only')]
      const wires = [{ ...feed('files', 'ask', { meta: { groupMode: 'compress' } }), id: 'w-files-ask' }, feed('left-tuning', 'left', { role: 'modifies' })]
      const shared = compileDebateSharedContext(scene([...base, ...cards], [...board.connections, ...wires]), 'ask', seats, budget)
      expect(shared.preview.context.find(entry => entry.cardId === 'files')?.groupMode).toBe('compress')
      expect(headings(cards, wires, left)).toEqual(['### left-tuning'])
      expect(headings(cards, wires, right)).toEqual([])
    })

    it('gives everyone a Mod on a shared Card, even when that Card also supports one AI', () => {
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), tone('pack-mod'), tone('fact-mod', 'files'), card('right', 'Right only')]
      const wires = [{ ...feed('files'), id: 'w-files-ask' }, feed('files', 'left'),
        feed('pack-mod', 'files', { role: 'modifies' }), feed('fact-mod', 'fact', { role: 'modifies' })]
      for (const speaker of seats) {
        expect(headings(cards, wires, speaker).sort()).toEqual(['### fact-mod (only for how you use "fact")', '### pack-mod (only for how you use "files")'])
      }
    })

    it('keeps a Mod with the AI that owns its Group, even when the Mod is wired to a shared Card', () => {
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), tone('pack-mod', 'files'), card('right', 'Right only')]
      const wires = [feed('files', 'left'), feed('pack-mod', 'common', { role: 'modifies' })]
      expect(headings(cards, wires, left)).toEqual(['### pack-mod (only for how you use "common")'])
      expect(headings(cards, wires, right)).toEqual([])
    })

    it('still gives an AI the Mod in its Group when the Group is an Avoid for everyone else', () => {
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), tone('pack-mod', 'files'), tone('split', 'files'), card('right', 'Right only')]
      const wires = [{ ...feed('files', 'ask', { polarity: 'pushesAgainst' as const }), id: 'w-files-ask' }, feed('files', 'left'),
        feed('split', 'files', { role: 'modifies' }), { ...feed('split', 'common', { role: 'modifies' }), id: 'w-split-common' }]
      expect(headings(cards, wires, left)).toEqual(['### pack-mod (only for how you use "files")', '### split (only for how you use "files" and "common")'])
      expect(headings(cards, wires, right)).toEqual([])
    })

    it('names a shared Card that reaches the Ask AI Card through another Card', () => {
      const cards = [card('right', 'Right only'), card('deep', 'Deep facts'), tone('two')]
      const wires = [feed('deep', 'common'), feed('two', 'upstream', { role: 'modifies' }), { ...feed('two', 'deep', { role: 'modifies' }), id: 'w-two-deep' }]
      expect(headings(cards, wires, left)).toEqual(['### two (only for how you use "upstream" and "deep")'])
    })

    it('keeps a Mod away when it sits on another AI that is itself an Ask AI Card', () => {
      const cards = [files, card('right', 'Right only', { kind: 'askAi' }), tone('pack-mod', 'files')]
      const wires = [feed('files', 'left'), feed('pack-mod', 'right', { role: 'modifies' })]
      expect(headings(cards, wires, left)).toEqual([])
    })

    it('keeps a Mod away when it sits on a Card inside a Group only another AI reads', () => {
      const cards = [files, card('vault', '', { kind: 'group' }), card('secret', 'Secret', { groupId: 'vault', title: 'SECRET CARD' }),
        tone('pack-mod', 'files'), card('right', 'Right only')]
      const wires = [feed('files', 'left'), feed('vault', 'right'), feed('pack-mod', 'secret', { role: 'modifies' })]
      expect(headings(cards, wires, left)).toEqual([])
    })

    it('does not record a Mod tuned to another AI as something this AI received', () => {
      const lead = { ...left, id: 'group-seat', noteId: 'files' }
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), tone('right-tuning', 'files'), card('right', 'Right only')]
      const { receipt } = turn(scene([...base, ...cards], [...board.connections, feed('files'), feed('right-tuning', 'right', { role: 'modifies' })]), [], [lead, right], lead)
      expect(receipt.sourceIds).toContain('fact')
      expect(receipt.sourceIds).not.toContain('right-tuning')
    })

    it('restarts the session when a Card in a Group this AI reads becomes private to another AI', () => {
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), card('proof', 'Proof', { groupId: 'files' }), card('right', 'Right only')]
      const before = scene([...base, ...cards], [...board.connections, feed('files', 'left'), { ...feed('files', 'right'), id: 'w-files-right' }])
      const first = turn(before, [], seats, left)
      expect(first.current.lead).toContain('Proof')
      const next = turn({ ...before, connections: [...before.connections, feed('proof', 'right')] }, [answer(first.receipt, left)], seats, left)
      expect(next.reset).toBe(true)
      expect(text(next.current)).not.toContain('Proof')
      expect(turn(before, [answer(first.receipt, left)], seats, left).reset).toBe(false)
    })

    for (const kind of ['result', 'askAi'] as const) {
      it(`keeps a Mod with the AI it sits on when that AI speaks from a ${kind} Card`, () => {
        const cards = [files, card('fact', 'Fact', { groupId: 'files' }), card('right', 'Right only', { kind }),
          tone('pack-mod', 'files'), tone('split'), tone('alone')]
        const wires = [{ ...feed('files'), id: 'w-files-ask' }, feed('pack-mod', 'right', { role: 'modifies' }),
          feed('split', 'right', { role: 'modifies' }), { ...feed('split', 'common', { role: 'modifies' }), id: 'w-split-common' },
          feed('alone', 'right', { role: 'modifies' })]
        expect(headings(cards, wires, left)).toEqual([])
        expect(headings(cards, wires, right)).toEqual(['### pack-mod', '### split'])
      })
    }

    it('keeps a Mod with the AI whose private Result Card it sits on', () => {
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), card('right', 'Right only'),
        card('reply', 'Private answer', { kind: 'result', title: 'SECRET ANSWER' }), tone('pack-mod', 'files')]
      const wires = [{ ...feed('files'), id: 'w-files-ask' }, feed('reply', 'right'), feed('pack-mod', 'reply', { role: 'modifies' })]
      expect(headings(cards, wires, left)).toEqual([])
      expect(headings(cards, wires, right)).toEqual(['### pack-mod (only for how you use "files")'])
    })

    it('names a shared Card that another AI also reads', () => {
      const cards = [card('right', 'Right only'), tone('two')]
      const wires = [{ ...feed('common', 'right'), id: 'w-common-right' }, feed('two', 'upstream', { role: 'modifies' }),
        { ...feed('two', 'common', { role: 'modifies' }), id: 'w-two-common' }]
      expect(headings(cards, wires, left)).toEqual(['### two (only for how you use "upstream" and "common")'])
    })

    it('names both the private and the shared Card a Mod is wired to', () => {
      const cards = [card('right', 'Right only'), tone('two')]
      const wires = [feed('two', 'upstream', { role: 'modifies' }), { ...feed('two', 'common', { role: 'modifies' }), id: 'w-two-common' }]
      expect(headings(cards, wires, left)).toEqual(['### two (only for how you use "upstream" and "common")'])
    })

    it('sends a Mod in a private Group once when it is also wired to the Ask AI Card', () => {
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), tone('pack-mod', 'files'), card('right', 'Right only')]
      const wires = [feed('files', 'left'), feed('pack-mod', 'ask', { role: 'modifies' })]
      for (const speaker of seats) expect(headings(cards, wires, speaker)).toEqual(['### pack-mod'])
    })

    it('keeps a Mod with the AI that owns its Group when it sits on a Card in a shared Group another AI also reads', () => {
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), card('notes', '', { kind: 'group' }), tone('notes-mod', 'notes'), card('right', 'Right only')]
      const wires = [{ ...feed('files'), id: 'w-files-ask' }, feed('files', 'right'), feed('notes', 'left'), feed('notes-mod', 'fact', { role: 'modifies' })]
      expect(headings(cards, wires, left)).toEqual(['### notes-mod (only for how you use "fact")'])
      expect(headings(cards, wires, right)).toEqual([])
    })

    it('gives a Mod in another AI\'s Group to the AI whose own Group holds the Card it sits on', () => {
      const cards = [files, card('fact', 'Fact', { groupId: 'files' }), card('notes', '', { kind: 'group' }), tone('notes-mod', 'notes'), card('right', 'Right only')]
      const wires = [feed('files', 'right'), feed('notes', 'left'), feed('notes-mod', 'fact', { role: 'modifies' })]
      expect(headings(cards, wires, right)).toEqual(['### notes-mod (only for how you use "fact")'])
      expect(headings(cards, wires, left)).toEqual([])
      const open = [...wires, { ...feed('fact'), id: 'w-fact-ask' }]
      expect(headings(cards, open, right)).toEqual([])
      expect(headings(cards, open, left)).toEqual(['### notes-mod (only for how you use "fact")'])
    })

    it('keeps a Mod away from an AI that reads the Group but not the Card in it that only the other AI owns, even when it also sits on a shared Card', () => {
      const cards = [files, card('own', 'Left proof', { groupId: 'files' }), card('notes', '', { kind: 'group' }), tone('notes-mod', 'notes'), card('right', 'Right only')]
      const wires = [feed('files', 'right'), { ...feed('files', 'left'), id: 'w-files-left' }, feed('own', 'left'), feed('notes', 'left'), feed('notes-mod', 'own', { role: 'modifies' }),
        { ...feed('notes-mod', 'common', { role: 'modifies' }), id: 'w-notes-common' }]
      expect(headings(cards, wires, right)).toEqual([])
      expect(headings(cards, wires, left)).toEqual(['### notes-mod (only for how you use "own" and "common")'])
    })

    it('keeps a Mod with the AI that owns the Card it sits on, inside a shared Group or feeding a shared Card', () => {
      const cards = [files, card('own', 'Right proof', { groupId: 'files' }), card('fact', 'Fact', { groupId: 'files' }), tone('own-mod'), card('right', 'Right only')]
      const sharedGroup = [{ ...feed('files'), id: 'w-files-ask' }, feed('own', 'right'), feed('own-mod', 'own', { role: 'modifies' })]
      expect(headings(cards, sharedGroup, right)).toEqual(['### own-mod (only for how you use "own")'])
      expect(headings(cards, sharedGroup, left)).toEqual([])
      const feedsShared = [feed('files', 'right'), feed('own', 'common'), feed('own-mod', 'own', { role: 'modifies' })]
      expect(headings(cards, feedsShared, right)).toEqual(['### own-mod (only for how you use "own")'])
      expect(headings(cards, feedsShared, left)).toEqual([])
    })

    for (const kind of ['note', 'result'] as const) {
      it(`keeps a Mod with the AI it sits on when it also sits on a Card that reaches everyone through another Card, from a ${kind} Card`, () => {
        const cards = [card('right', 'Right only', { kind }), card('deep', 'Deep facts'), tone('two')]
        const wires = [feed('deep', 'common'), feed('two', 'right', { role: 'modifies' }), { ...feed('two', 'deep', { role: 'modifies' }), id: 'w-two-deep' }]
        expect(headings(cards, wires, left)).toEqual([])
        expect(headings(cards, wires, right)).toEqual(['### two'])
      })
    }

    it('does not lose or name a Card that only reaches a shared Card over a Light Connection', () => {
      const cards = [card('right', 'Right only'), card('faint', 'Faint facts', { title: 'FAINT TITLE' }), tone('two'), tone('alone')]
      const wires = [feed('faint', 'common', { strength: 'weak' }), feed('two', 'upstream', { role: 'modifies' }),
        { ...feed('two', 'faint', { role: 'modifies' }), id: 'w-two-faint' }, feed('alone', 'faint', { role: 'modifies' })]
      expect(headings(cards, wires, left)).toEqual(['### two (only for how you use "upstream")'])
      expect(headings(cards, wires, right)).toEqual([])
    })

    for (const seat of ['left', 'files'] as const) {
      it(`gives everyone a Mod on a Card sent to everyone from a Group that ${seat === 'files' ? 'is' : 'supports'} one AI's perspective`, () => {
        const lead = seat === 'files' ? { ...left, id: 'wire:w-files', noteId: 'files' } : left
        const cards = [files, card('fact', 'Fact', { groupId: 'files' }), tone('fact-mod'), tone('pack-mod', 'files'), card('right', 'Right only')]
        const wires = [seat === 'files' ? feed('files') : feed('files', 'left'), { ...feed('fact'), id: 'w-fact-ask' },
          feed('fact-mod', 'fact', { role: 'modifies' }), feed('pack-mod', 'fact', { role: 'modifies' })]
        const people = [lead, right]
        const heard = (speaker: DebateParticipant) =>
          turn(scene([...base, ...cards], [...board.connections, ...wires]), [], people, speaker).current.mods?.match(/^### .*$/gm)
        expect(heard(lead)).toEqual(['### fact-mod (only for how you use "fact")',
          seat === 'files' ? '### pack-mod' : '### pack-mod (only for how you use "fact")'])
        expect(heard(right)).toEqual(['### fact-mod (only for how you use "fact")'])
      })
    }

    it('keeps the answer of an Ask AI Card with the AI that speaks from it when its Result Card feeds another AI', () => {
      const cards = [card('right', 'Right only', { kind: 'askAi' }), card('reply', '', { kind: 'result', title: 'REPLY TITLE' }), card('third', 'Third only')]
      const third = { ...primary, id: 'wire:w-third', noteId: 'third' }
      const people = [left, right, third]
      const answered: SavedBoard = { ...scene([...base, ...cards], [...board.connections, feed('third'), { ...feed('right', 'reply'), id: 'w-right-reply' }]),
        outputs: [{ id: 'out', resultCardId: 'reply', chosenVersionId: 'v', versions: [{ id: 'v', number: 1, text: 'Earlier answer', fromRunId: 'run', createdAt }] }] }
      const first = turn(answered, [], people, right)
      expect(first.current.lead).toContain('Earlier answer')
      const feeding = { ...answered, connections: [...answered.connections, feed('reply', 'left')] }
      const next = turn(feeding, [answer(first.receipt, right)], people, right)
      expect(next.current).toEqual(first.current)
      expect(next.changedIds).toEqual([])
      expect(text(turn(feeding, [], people, left).current)).toContain('Earlier answer')
      expect(text(turn(feeding, [], people, third).current)).not.toMatch(/Earlier answer|REPLY TITLE/)
      const cut = turn(answered, [answer(first.receipt, right)], [...people, { ...primary, id: 'seat-reply', noteId: 'reply' }], right)
      expect(cut.reset).toBe(true)
      expect(text(cut.current)).not.toContain('Earlier answer')
    })

    it('restarts the session when a private Mod is taken away', () => {
      const cards = [card('right', 'Right only'), tone('mine')]
      const withMod = scene([...base, ...cards], [...board.connections, feed('mine', 'left', { role: 'modifies' })])
      const first = turn(withMod, [], seats, left)
      expect(first.receipt.sourceIds).toContain('mine')
      expect(turn({ ...withMod, connections: board.connections }, [answer(first.receipt, left)], seats, left).reset).toBe(true)
    })
  })

  describe('a Card in one AI\'s own Group that also feeds another AI', () => {
    const lead: DebateParticipant = { ...primary, id: 'wire:w-crew', noteId: 'crew' }
    const third: DebateParticipant = { ...primary, id: 'wire:w-third', noteId: 'third' }
    const people = [lead, right, third]
    const lost = { ...image('lost.png'), dataUrl: unavailableAssetUrl('a'.repeat(64)) }
    const tone = (id: string, extra: Partial<Card> = {}) =>
      card(id, '', { kind: 'mod', modV2: { ...createSeedMod('switch'), title: id }, ...extra })
    const proof = card('proof', 'Proof body', { groupId: 'crew', title: 'PROOF TITLE' })
    const crewBoard = (cards: Card[] = [], wires: Connection[] = [], mode: 'full' | 'compress' = 'full') => scene([
      card('crew', '', { kind: 'group', title: 'Crew' }), card('fact', 'Crew fact', { groupId: 'crew' }),
      card('right', 'Right only', { title: 'RIGHT TITLE' }), card('third', 'Third only'), card('common', 'Shared facts'),
      card('detail', 'Crew detail', { title: 'DETAIL TITLE' }), ...(cards.some(c => c.id === 'proof') ? [] : [proof]), ...cards,
    ], [feed('crew', 'ask', { meta: { groupMode: mode } }), feed('right'), feed('third'), feed('common'), feed('proof', 'right'), feed('detail', 'crew'), ...wires])
    const sent = (scenario: SavedBoard, speaker: DebateParticipant) => text(turn(scenario, [], people, speaker).current)
    const headings = (scenario: SavedBoard, speaker: DebateParticipant) =>
      turn(scenario, [], people, speaker).current.mods?.match(/^### .*$/gm) ?? []
    const summarized = (scenario: SavedBoard): SavedBoard => {
      const own = debateSeatBoard(scenario, people, lead, 'ask')
      const crew = own.cards.find(c => c.id === 'crew')!
      return { ...scenario, outputs: [{
        id: 'out', resultCardId: 'crew', chosenVersionId: 'digest',
        versions: [{ id: 'digest', number: 1, text: 'SUMMARY of Proof body', fromRunId: 'run', createdAt,
          digestKey: groupDigestCacheKey(own, crew, membersOf(own, 'crew'), '') }],
      }] }
    }

    it('reaches both AIs in Full mode, and no one else', () => {
      const scenario = crewBoard()
      for (const speaker of [lead, right]) {
        expect(sent(scenario, speaker).split('Proof body')).toHaveLength(2)
        expect(sent(scenario, speaker)).toContain('PROOF TITLE')
      }
      expect(sent(scenario, lead)).toContain('Crew fact')
      expect(sent(scenario, lead)).not.toMatch(/Right only|RIGHT TITLE/)
      expect(sent(scenario, right)).not.toContain('Crew')
      expect(sent(scenario, third)).not.toMatch(/Proof body|PROOF TITLE|Crew/)
    })

    it('reaches both AIs when it is a Result Card', () => {
      const scenario: SavedBoard = { ...crewBoard([{ ...proof, kind: 'result', blocks: [] }]), outputs: [{
        id: 'out', resultCardId: 'proof', chosenVersionId: 'v',
        versions: [{ id: 'v', number: 1, text: 'Proof body', fromRunId: 'run', createdAt }],
      }] }
      for (const speaker of [lead, right]) expect(sent(scenario, speaker)).toContain('Proof body')
      expect(sent(scenario, third)).not.toMatch(/Proof body|PROOF TITLE/)
    })

    describe('an Ask AI Card whose Result Card feeds another AI', () => {
      const ask = (extra: Partial<Card> = {}) => card('asked', '', { kind: 'askAi', title: 'ASKED TITLE', ...extra })
      const answered = (asked: Card, wires: Connection[] = []): SavedBoard => ({
        ...crewBoard([asked, card('reply', '', { kind: 'result', title: 'REPLY TITLE' })], [feed('asked', 'reply'), feed('reply', 'right'), ...wires]),
        outputs: [{ id: 'out', resultCardId: 'reply', chosenVersionId: 'v', versions: [{ id: 'v', number: 1, text: 'Earlier answer', fromRunId: 'run', createdAt }] }],
      })

      it('keeps its answer for the AI that has it in its Group or connected to it', () => {
        for (const scenario of [answered(ask({ groupId: 'crew' })), answered(ask(), [{ ...feed('asked', 'crew'), id: 'w-asked-crew' }])]) {
          expect(sent(scenario, lead)).toContain('Earlier answer')
          expect(sent(scenario, right)).toContain('Earlier answer')
          expect(sent(scenario, third)).not.toMatch(/Earlier answer|ASKED TITLE|REPLY TITLE/)
        }
      })

      it('stays in the Group when it feeds another AI itself', () => {
        const scenario = answered(ask({ groupId: 'crew' }), [{ ...feed('asked', 'right'), id: 'w-asked-right' }])
        const own = debateSeatBoard(scenario, people, lead, 'ask')
        expect(membersOf(own, 'crew').map(c => c.id)).toContain('asked')
        expect(sent(scenario, lead)).toContain('ASKED TITLE')
        expect(sent(scenario, third)).not.toMatch(/Earlier answer|ASKED TITLE|REPLY TITLE/)
      })

      it('starts over for the AI that read its answer once the Result Card becomes another AI\'s perspective', () => {
        for (const scenario of [answered(ask({ groupId: 'crew' })), answered(ask(), [{ ...feed('asked', 'crew'), id: 'w-asked-crew' }])]) {
          const first = turn(scenario, [], people, lead)
          expect(turn(scenario, [answer(first.receipt, lead)], people, lead).reset).toBe(false)
          const seated = { ...primary, id: 'seat-reply', noteId: 'reply' }
          const next = turn(scenario, [answer(first.receipt, lead)], [...people, seated], lead)
          expect(next.reset).toBe(true)
          expect(text(next.current)).not.toContain('Earlier answer')
        }
      })

      it('starts over when an AI loses a shared Result Card, even while it reads the chat of the Ask AI Card behind it', () => {
        const chat = writeAskV3Meta(undefined, { standaloneParticipants: [], versions: [{ id: 'v', number: 1, messages: [
          { id: 'q', role: 'user', text: 'Asked', createdAt }, { id: 'a', role: 'assistant', text: 'Chat reply', createdAt },
          { id: 'q2', role: 'user', text: 'Asked more', createdAt }, { id: 'a2', role: 'assistant', text: 'Chat reply again', createdAt },
        ] }] })
        const base = answered(ask({ meta: chat }), [{ ...feed('asked', 'right'), id: 'w-asked-right' }])
        const cut = { ...base, cards: base.cards.map(c => c.id === 'reply' ? { ...c, groupId: 'crew' } : c), connections: base.connections.filter(c => c.id !== 'w-reply') }
        const open = { ...cut, connections: [...cut.connections, { ...feed('reply'), id: 'w-reply-ask' }] }
        const first = turn(open, [], people, right)
        expect(text(first.current)).toContain('Earlier answer')
        expect(text(first.current)).toContain('Chat reply again')
        const next = turn(cut, [answer(first.receipt, right)], people, right)
        expect(text(next.current)).not.toContain('Earlier answer')
        expect(text(next.current)).toContain('Chat reply again')
        expect(next.reset).toBe(true)
      })

      it('does not record an empty second Result Card once the answer belongs to another AI', () => {
        const base = answered(ask({ groupId: 'crew' }), [{ ...feed('asked', 'spare'), id: 'w-asked-spare' }])
        const scenario = { ...base, cards: [...base.cards, card('spare', '', { kind: 'result' })] }
        const { receipt, current } = turn(scenario, [], [...people, { ...primary, id: 'seat-reply', noteId: 'reply' }], lead)
        expect(text(current)).not.toContain('Earlier answer')
        expect(receipt.sourceIds).toContain('asked')
        expect(receipt.sourceIds).not.toContain('spare')
      })

      it('does not open its Result Card to the AI whose Group holds it once it is another AI\'s perspective', () => {
        const scenario = answered(ask({ groupId: 'crew' }), [{ ...feed('asked'), id: 'w-asked-ask' }])
        const seated = [...people, { ...primary, id: 'wire:w-asked-ask', noteId: 'asked' }]
        expect(debateSeatBoard(scenario, seated, lead, 'ask').cards.map(c => c.id)).not.toContain('reply')
        expect(text(turn(scenario, [], seated, lead).current)).not.toMatch(/Earlier answer|ASKED TITLE|REPLY TITLE/)
      })
    })

    it('is part of the summary its own AI reads, and that summary reaches no one else', () => {
      const scenario = summarized(crewBoard([], [], 'compress'))
      expect(debateSeatBoard(scenario, people, lead, 'ask').connections.find(c => c.id === 'w-crew')?.meta?.groupMode).toBe('compress')
      expect(sent(scenario, lead)).toContain('SUMMARY of Proof body')
      expect(sent(scenario, right)).toContain('Proof body')
      for (const speaker of [right, third]) expect(sent(scenario, speaker)).not.toContain('SUMMARY')
      expect(sent(scenario, third)).not.toMatch(/Proof body|PROOF TITLE/)
    })

    it('stays out of the shared Group, with its summary withdrawn, once that Group is no longer a perspective', () => {
      const scenario = summarized(crewBoard([], [], 'compress'))
      const rest = [right, third]
      for (const speaker of rest) {
        const prompt = text(turn(scenario, [], rest, speaker).current)
        expect(prompt).toContain('Crew fact')
        expect(prompt).not.toContain('SUMMARY')
        expect(prompt.includes('Proof body')).toBe(speaker === right)
        expect(prompt.includes('PROOF TITLE')).toBe(speaker === right)
      }
    })

    for (const mode of ['full', 'compress'] as const) {
      it(`stays hidden in ${mode} mode when it is itself another AI's perspective`, () => {
        const seated = card('right', 'Right only', { groupId: 'crew', title: 'RIGHT TITLE' })
        const base = crewBoard([], [feed('split', 'right', { role: 'modifies' }), { ...feed('split', 'detail', { role: 'modifies' }), id: 'w-split-detail' }], mode)
        const scenario = { ...base, cards: [...base.cards.map(c => c.id === 'right' ? seated : c), tone('split')] }
        const own = debateSeatBoard(scenario, people, lead, 'ask')
        expect(membersOf(own, 'crew').map(c => c.id)).toEqual(['fact', 'proof'])
        expect(sent(scenario, lead)).not.toMatch(/Right only|RIGHT TITLE/)
        expect(headings(scenario, lead)).toEqual(['### split (only for how you use "DETAIL TITLE")'])
        expect(sent(scenario, third)).not.toMatch(/Right only|RIGHT TITLE|Proof body/)
      })
    }

    it('brings its Mods to each AI that reads it, once, naming only Cards that AI reads', () => {
      const scenario = crewBoard([tone('proof-mod'), tone('split'), tone('crew-mod', { groupId: 'crew' })], [
        feed('proof-mod', 'proof', { role: 'modifies' }), feed('split', 'proof', { role: 'modifies' }),
        { ...feed('split', 'right', { role: 'modifies' }), id: 'w-split-right' }, feed('crew-mod', 'proof', { role: 'modifies' }),
      ])
      expect(headings(scenario, lead)).toEqual(['### proof-mod', '### split', '### crew-mod'])
      expect(headings(scenario, right)).toEqual([
        '### proof-mod (only for how you use "PROOF TITLE")', '### split',
        '### crew-mod (only for how you use "PROOF TITLE")',
      ])
      expect(headings(scenario, third)).toEqual([])
      expect(sent(scenario, lead)).not.toContain('RIGHT TITLE')
      expect(sent(scenario, third)).not.toMatch(/PROOF TITLE|proof-mod|split|crew-mod/)
    })

    it('does not name a Group nested in that Group, which its AI never reads', () => {
      const vault = card('vault', '', { kind: 'group', groupId: 'crew', title: 'VAULT TITLE' })
      const inner = card('inner', 'Inner body', { groupId: 'vault', title: 'INNER TITLE' })
      const scenario = crewBoard([vault, inner, tone('split'), tone('inner-mod')], [feed('vault', 'right'),
        feed('split', 'detail', { role: 'modifies' }), { ...feed('split', 'vault', { role: 'modifies' }), id: 'w-split-vault' },
        feed('inner-mod', 'inner', { role: 'modifies' })])
      expect(headings(scenario, lead)).toEqual(['### split (only for how you use "DETAIL TITLE")'])
      expect(sent(scenario, lead)).not.toMatch(/VAULT TITLE|INNER TITLE|Inner body/)
      expect(sent(scenario, right)).toContain('Inner body')
    })

    it('sends an edit to a supporting Group or Result Card in Compacted mode too', () => {
      const outputs = (value: string) => [{
        id: 'res-out', resultCardId: 'res', chosenVersionId: 'v',
        versions: [{ id: 'v', number: 1, text: value, fromRunId: 'run', createdAt }],
      }]
      const build = (book: string, result: string): SavedBoard => ({
        ...crewBoard([card('lib', '', { kind: 'group' }), card('book', book, { groupId: 'lib' }), card('res', '', { kind: 'result' })],
          [feed('lib', 'crew'), feed('res', 'crew')], 'compress'), outputs: outputs(result),
      })
      const first = turn(build('Old book', 'Old result'), [], people, lead)
      const history = [answer(first.receipt, lead)]
      expect(turn(build('Old book', 'Old result'), history, people, lead).changedIds).toEqual([])
      for (const [scenario, added] of [[build('New book', 'Old result'), 'New book'], [build('Old book', 'New result'), 'New result']] as const) {
        const next = turn(scenario, history, people, lead)
        expect(next.changedIds).toEqual(['crew'])
        expect(text(next.delta)).toContain(added)
      }
    })

    for (const kind of ['note', 'askAi', 'result'] as const) {
      it(`gives a Mod in this Group to the AI that alone reads the ${kind} Card it sits on, also when it sits on a shared Card`, () => {
        const scenario = crewBoard([card('lib', '', { kind: 'group' }), card('chat', 'Chat', { kind, groupId: 'lib', title: 'CHAT TITLE' }),
          card('open', 'Open', { groupId: 'lib' }), tone('own-mod', { groupId: 'crew' })], [feed('lib', 'right'), feed('open'),
          feed('own-mod', 'open', { role: 'modifies' }), { ...feed('own-mod', 'chat', { role: 'modifies' }), id: 'w-own-chat' }])
        expect(headings(scenario, right)).toEqual([`### own-mod (only for how you use ${kind === 'note' ? '"open" and "CHAT TITLE"' : '"open"'})`])
        expect(headings(scenario, lead)).toEqual([])
      })
    }

    it('keeps the shared Cards for everyone when the Ask AI Card itself sits in that Group', () => {
      const base = crewBoard()
      const scenario = { ...base, cards: base.cards.map(c => c.id === 'ask' ? { ...c, groupId: 'crew' } : c) }
      for (const speaker of people) expect(sent(scenario, speaker)).toContain('Shared facts')
      expect(sent(scenario, third)).not.toMatch(/Proof body|PROOF TITLE|Crew/)
    })

    it('sends its AI the Card once when it joins the Group, and starts over when it leaves', () => {
      const outside = crewBoard([card('proof', 'Proof body', { title: 'PROOF TITLE' })])
      const inside = crewBoard()
      const first = turn(outside, [], people, lead)
      expect(text(first.current)).not.toContain('Proof body')
      const gained = turn(inside, [answer(first.receipt, lead)], people, lead)
      expect(gained.reset).toBe(false)
      expect(gained.changedIds).toEqual(['crew'])
      expect(text(gained.delta)).toContain('Proof body')
      expect(gained.receipt.sourceIds).toContain('proof')
      const settled = turn(inside, [answer(gained.receipt, lead)], people, lead)
      expect(settled.reset).toBe(false)
      expect(settled.changedIds).toEqual([])
      const removed = turn(outside, [answer(gained.receipt, lead)], people, lead)
      expect(removed.reset).toBe(true)
      expect(text(removed.delta)).not.toContain('Proof body')
    })

    it('keeps the session when the Card starts to feed another AI, and starts over when it becomes that AI', () => {
      const linked = crewBoard()
      const alone = { ...linked, connections: linked.connections.filter(c => c.id !== 'w-proof') }
      const first = turn(alone, [], people, lead)
      const next = turn(linked, [answer(first.receipt, lead)], people, lead)
      expect(next.reset).toBe(false)
      expect(next.changedIds).toEqual([])
      const seated = { ...primary, id: 'seat-proof', noteId: 'proof' }
      const taken = turn(linked, [answer(next.receipt, lead)], [...people, seated], lead)
      expect(taken.reset).toBe(true)
      expect(text(taken.delta)).not.toMatch(/Proof body|PROOF TITLE/)
    })

    it('records the Card for each AI that reads it in Compacted mode, and for no one else', () => {
      const scenario = summarized(crewBoard([], [], 'compress'))
      const recorded = people.map(speaker => turn(scenario, [], people, speaker).receipt.sourceIds.includes('proof'))
      expect(recorded).toEqual([true, true, false])
      const edited = { ...scenario, cards: scenario.cards.map(c => c.id === 'proof' ? { ...proof, blocks: [{ id: 'proof-block', text: 'Edited' }] } : c) }
      const history = people.map(speaker => answer(turn(scenario, [], people, speaker).receipt, speaker))
      expect(people.map(speaker => turn(edited, history, people, speaker).changedIds)).toEqual([['crew'], ['right'], []])
    })

    it('sends its images and files to each AI that reads it, and to no one else', () => {
      const scenario = crewBoard([{ ...proof, assets: [image('proof.png'), lost] }])
      for (const speaker of people) {
        const { current } = turn(scenario, [], people, speaker)
        expect(current.assets.map(a => a.name)).toEqual(speaker === third ? [] : ['proof.png'])
        expect(text(current).includes('lost.png')).toBe(speaker !== third)
      }
      const open = { ...scenario, connections: [...scenario.connections, { ...feed('proof'), id: 'w-proof-ask' }] }
      for (const speaker of people) {
        expect(turn(open, [], people, speaker).current.assets.map(a => a.name)).toEqual(['proof.png'])
      }
    })
  })

  describe('a Card in a Group that supports one AI and also feeds another AI', () => {
    const third: DebateParticipant = { ...primary, id: 'wire:w-third', noteId: 'third' }
    const people = [left, right, third]
    const packBoard = (cards: Card[] = [], wires: Connection[] = [], mode: 'full' | 'compress' = 'full') => scene([
      card('left', 'Left only'), card('right', 'Right only', { title: 'RIGHT TITLE' }), card('third', 'Third only'),
      card('pack', '', { kind: 'group', title: 'PACK TITLE' }), card('fact', 'Pack fact', { groupId: 'pack' }),
      card('proof', 'Proof body', { groupId: 'pack', title: 'PROOF TITLE' }), ...cards,
    ], [feed('left'), feed('right'), feed('third'), feed('pack', 'left', { meta: { groupMode: mode } }), ...wires])
    const feeding = {
      directly: packBoard([], [feed('proof', 'right')]),
      'through another Card': packBoard([card('step', 'Step')], [feed('proof', 'step'), feed('step', 'right')]),
      'from a Compacted Group': packBoard([], [feed('proof', 'right')], 'compress'),
    }
    const sent = (scenario: SavedBoard, speaker: DebateParticipant, roster = people) => text(turn(scenario, [], roster, speaker).current)

    for (const [how, scenario] of Object.entries(feeding)) {
      it(`reaches both AIs, and no one else, when it feeds the other AI ${how}`, () => {
        for (const speaker of [left, right]) {
          expect(sent(scenario, speaker).split('Proof body')).toHaveLength(2)
          expect(sent(scenario, speaker)).toContain('PROOF TITLE')
        }
        expect(sent(scenario, left)).not.toMatch(/Right only|RIGHT TITLE/)
        expect(sent(scenario, right)).not.toMatch(/Pack fact|PACK TITLE|Left only/)
        expect(sent(scenario, third)).not.toMatch(/Proof body|PROOF TITLE|Pack fact|PACK TITLE/)
      })
    }

    it('keeps the session when the Card starts to feed the other AI, and starts over when it becomes that AI', () => {
      const first = turn(packBoard(), [], people, left)
      const next = turn(feeding.directly, [answer(first.receipt, left)], people, left)
      expect(next.reset).toBe(false)
      expect(next.changedIds).toEqual([])
      const seated = { ...primary, id: 'seat-proof', noteId: 'proof' }
      const taken = turn(feeding.directly, [answer(next.receipt, left)], [...people, seated], left)
      expect(taken.reset).toBe(true)
      expect(text(taken.current)).not.toMatch(/Proof body|PROOF TITLE/)
    })

    it('keeps the answer of an Ask AI Card in that Group when its Result Card feeds the other AI', () => {
      const scenario: SavedBoard = {
        ...packBoard([card('asked', '', { kind: 'askAi', groupId: 'pack' }), card('reply', '', { kind: 'result', title: 'REPLY TITLE' })],
          [feed('asked', 'reply'), feed('reply', 'right')]),
        outputs: [{ id: 'out', resultCardId: 'reply', chosenVersionId: 'v', versions: [{ id: 'v', number: 1, text: 'Earlier answer', fromRunId: 'run', createdAt }] }],
      }
      const vaulted = { ...scenario, cards: [...scenario.cards.map(c => c.id === 'reply' ? { ...c, groupId: 'vault' } : c), card('vault', '', { kind: 'group' })],
        connections: [...scenario.connections, feed('vault', 'right')] }
      for (const layout of [scenario, vaulted]) {
        for (const speaker of [left, right]) expect(sent(layout, speaker)).toContain('Earlier answer')
        expect(sent(layout, third)).not.toMatch(/Earlier answer|REPLY TITLE/)
        expect(turn(layout, [], people, left).receipt.sourceIds).toContain('reply')
      }
    })

    it('brings its Mods to both AIs, naming only Cards that each one reads', () => {
      const tone = (id: string, extra: Partial<Card> = {}) => card(id, '', { kind: 'mod', modV2: { ...createSeedMod('switch'), title: id }, ...extra })
      const scenario = packBoard([tone('proof-mod'), tone('split'), tone('pack-mod', { groupId: 'pack' })], [feed('proof', 'right'),
        feed('proof-mod', 'proof', { role: 'modifies' }), feed('split', 'proof', { role: 'modifies' }), { ...feed('split', 'fact', { role: 'modifies' }), id: 'w-split-fact' }])
      const headings = (speaker: DebateParticipant) => turn(scenario, [], people, speaker).current.mods?.match(/^### .*$/gm) ?? []
      expect(headings(left)).toEqual(['### proof-mod (only for how you use "PROOF TITLE")', '### split (only for how you use "PROOF TITLE" and "fact")', '### pack-mod (only for how you use "PACK TITLE")'])
      expect(headings(right)).toEqual(['### proof-mod (only for how you use "PROOF TITLE")', '### split (only for how you use "PROOF TITLE")'])
      expect(headings(third)).toEqual([])
    })

    it('keeps a Result Card with its owner when the other AI reads the Group that holds it and its Ask AI Card', () => {
      const open: SavedBoard = {
        ...packBoard([card('asked', '', { kind: 'askAi', groupId: 'pack', title: 'ASKED TITLE' }), card('reply', '', { kind: 'result', groupId: 'pack', title: 'REPLY TITLE' })],
          [feed('asked', 'reply'), { ...feed('pack', 'right'), id: 'w-pack-right' }]),
        outputs: [{ id: 'out', resultCardId: 'reply', chosenVersionId: 'v', versions: [{ id: 'v', number: 1, text: 'Earlier answer', fromRunId: 'run', createdAt }] }],
      }
      const scenario = { ...open, connections: [...open.connections, feed('reply', 'right')] }
      expect(sent(scenario, left)).toContain('ASKED TITLE')
      expect(sent(scenario, right)).toContain('Earlier answer')
      for (const speaker of [left, third]) expect(sent(scenario, speaker)).not.toMatch(/Earlier answer|REPLY TITLE/)
      const first = turn(open, [], people, left)
      expect(text(first.current)).toContain('Earlier answer')
      expect(turn(scenario, [answer(first.receipt, left)], people, left).reset).toBe(true)
    })

    it('stays with its owner alone when the other AI reads the whole Group too', () => {
      const scenario = packBoard([], [feed('proof', 'right'), { ...feed('pack', 'right'), id: 'w-pack-right' }])
      expect(sent(scenario, left)).toContain('Pack fact')
      expect(sent(scenario, left)).not.toMatch(/Proof body|PROOF TITLE/)
      expect(sent(scenario, right)).toContain('Proof body')
    })

    it('reaches every AI that reads the Group when only a further AI reads the Card itself', () => {
      const fourth: DebateParticipant = { ...primary, id: 'wire:w-fourth', noteId: 'fourth' }
      const all = [...people, fourth]
      const outside = packBoard([card('fourth', 'Fourth only')], [feed('fourth'), feed('proof', 'right')])
      const both = { ...outside, connections: [...outside.connections, { ...feed('pack', 'third'), id: 'w-pack-third' }] }
      for (const speaker of [left, right, third]) expect(sent(both, speaker, all).split('Proof body')).toHaveLength(2)
      expect(sent(both, right, all)).not.toMatch(/Pack fact|PACK TITLE/)
      expect(sent(both, fourth, all)).not.toMatch(/Proof body|PROOF TITLE|Pack fact|PACK TITLE/)
      const next = turn(both, [answer(turn(outside, [], all, left).receipt, left)], all, left)
      expect(next.reset).toBe(false)
      expect(next.changedIds).toEqual([])
    })

    it('stays away from everyone else when the Group is shared too', () => {
      for (const mode of ['full', 'compress'] as const) {
        const scenario = packBoard([], [feed('proof', 'right'), { ...feed('pack', 'ask', { meta: { groupMode: mode } }), id: 'w-pack-ask' }])
        for (const speaker of people) expect(sent(scenario, speaker)).toContain('Pack fact')
        for (const speaker of [left, right]) expect(sent(scenario, speaker)).toContain('Proof body')
        expect(sent(scenario, third)).not.toMatch(/Proof body|PROOF TITLE/)
      }
    })
  })

  describe('an image on a Card that only one AI reads', () => {
    const picture = (id: string, bytes = 'AAAA'): CardAsset => ({ ...image(id + '.png'), dataUrl: 'data:image/png;base64,' + bytes })
    const names = (assets: readonly { name: string }[]) => assets.map(a => a.name)
    const room = (edit: (item: Card) => Partial<Card> = () => ({}), wires: Connection[] = []) => ({
      ...board, cards: board.cards.map(item => ({ ...item, ...edit(item) })), connections: [...board.connections, ...wires],
    })
    const on = (...ids: string[]) => (item: Card) => ids.includes(item.id) ? { assets: [picture(item.id)] } : {}

    it('reaches that AI alone, from its own Card and from a Card connected to it', () => {
      const scenario = room(on('left', 'upstream', 'common'))
      expect(names(turn(scenario, [], seats, left).current.assets)).toEqual(['left.png', 'upstream.png', 'common.png'])
      expect(names(turn(scenario, [], seats, right).current.assets)).toEqual(['common.png'])
      expect(turn(scenario, [], seats, left).current.assets.find(a => a.name === 'left.png')).toMatchObject({ cardId: 'left', cardLabel: 'left' })
    })

    it('is named in the text of that AI alone, also when the Card has no text', () => {
      const scenario = room(item => item.id === 'upstream' ? { blocks: [], assets: [picture('upstream')] } : {})
      expect(text(turn(scenario, [], seats, left).current)).toContain('<card title="upstream">\n[image: upstream.png]\n</card>')
      expect(text(turn(scenario, [], seats, right).current)).not.toContain('upstream.png')
    })

    it('comes in the order in which the text names the Cards', () => {
      const scenario = room(on('left', 'upstream', 'common', 'faint'))
      const light = { ...scenario, cards: [...scenario.cards, card('faint', 'Faint', { assets: [picture('faint')] })],
        connections: [...scenario.connections, feed('faint', 'ask', { strength: 'weak' })] }
      const { current } = turn(light, [], seats, left)
      expect([...text(current).matchAll(/\[image: ([^\]]+)\]/g)].map(match => match[1])).toEqual(names(current.assets))
      expect(current.assets).toHaveLength(4)
    })

    it('keeps the order of the names when a Card is both own and shared, and still comes when only the shared part is sent', () => {
      const scenario = scene([card('left', 'Left only'), card('right', 'Right only'),
        ...['chart', 'photo', 'logo'].map(id => card(id, id, { assets: [picture(id)] }))],
      [feed('left'), feed('right'), feed('chart', 'left'), feed('photo', 'left'), { ...feed('chart'), id: 'w-chart-ask' }, feed('logo')])
      const named = (prompt: RoomContextPrompt) => [...new Set([...text(prompt).matchAll(/\[image: ([^\]]+)\]/g)].map(match => match[1]))]
      const first = turn(scenario, [], seats, left)
      expect(names(first.current.assets)).toEqual(['chart.png', 'photo.png', 'logo.png'])
      expect(named(first.current)).toEqual(names(first.current.assets))
      expect(names(turn(scenario, [], seats, right).current.assets)).toEqual(['chart.png', 'logo.png'])
      const opened = { ...scenario, connections: [...scenario.connections, { ...feed('photo'), id: 'w-photo-ask' }] }
      const { delta } = turn(opened, [answer(first.receipt, left)], seats, left)
      expect(names(delta.assets)).toEqual(['photo.png'])
      expect(named(delta)).toEqual(['photo.png'])
    })

    it('is sent once when the Card is shared too', () => {
      const scenario = room(on('upstream'), [{ ...feed('upstream'), id: 'w-upstream-ask' }])
      for (const speaker of seats) expect(names(turn(scenario, [], seats, speaker).current.assets)).toEqual(['upstream.png'])
    })

    it('comes once in a session, again when it changes, and is never repeated', () => {
      const plain = turn(board, [], seats, left)
      const added = turn(room(on('upstream')), [answer(plain.receipt, left)], seats, left)
      expect(added.reset).toBe(false)
      expect(names(added.delta.assets)).toEqual(['upstream.png'])
      const settled = turn(room(on('upstream')), [answer(added.receipt, left)], seats, left)
      expect(settled.changedIds).toEqual([])
      expect(settled.delta.assets).toEqual([])
      const swapped = room(item => item.id === 'upstream' ? { assets: [picture('upstream', 'BBBB')] } : {})
      expect(turn(swapped, [answer(added.receipt, left)], seats, left).delta.assets[0]?.dataUrl).toBe('data:image/png;base64,BBBB')
      const removed = turn(board, [answer(added.receipt, left)], seats, left)
      expect(removed.changedIds).toEqual(['left'])
      expect(removed.delta.assets).toEqual([])
      expect(turn(room(on('upstream')), [answer(turn(board, [], seats, right).receipt, right)], seats, right).changedIds).toEqual([])
    })

    it('stays out of a Group that sends its summary, and comes with a Group sent in full', () => {
      const lead = { ...primary, id: 'wire:w-crew', noteId: 'crew' }
      const crew = (mode: 'full' | 'compress') => scene([card('crew', '', { kind: 'group' }), card('fact', 'Fact', { groupId: 'crew', assets: [picture('fact')] }), card('right', 'Right only')],
        [feed('crew', 'ask', { meta: { groupMode: mode } }), feed('right')])
      expect(names(turn(crew('full'), [], [lead, right], lead).current.assets)).toEqual(['fact.png'])
      expect(names(turn(crew('compress'), [], [lead, right], lead).current.assets)).toEqual([])
      for (const mode of ['full', 'compress'] as const) expect(turn(crew(mode), [], [lead, right], right).current.assets).toEqual([])
    })

    it('comes again when it changes on a Card connected to a Group that sends its summary', () => {
      const lead = { ...primary, id: 'wire:w-crew', noteId: 'crew' }
      const crew = (bytes?: string) => scene([card('crew', '', { kind: 'group' }), card('fact', 'Fact', { groupId: 'crew' }), card('right', 'Right only'),
        card('upstream', 'Upstream', bytes ? { assets: [picture('upstream', bytes)] } : {})],
        [feed('crew', 'ask', { meta: { groupMode: 'compress' } }), feed('right'), feed('upstream', 'crew')])
      const plain = turn(crew(), [], [lead, right], lead)
      const added = turn(crew('AAAA'), [answer(plain.receipt, lead)], [lead, right], lead)
      expect(names(added.delta.assets)).toEqual(['upstream.png'])
      expect(turn(crew('BBBB'), [answer(added.receipt, lead)], [lead, right], lead).delta.assets[0]?.dataUrl).toBe('data:image/png;base64,BBBB')
      expect(turn(crew('AAAA'), [answer(added.receipt, lead)], [lead, right], lead).delta.assets).toEqual([])
    })

    it('is sent again when its bytes change under the same id, even next to a shared copy', () => {
      const scenario = room(item => item.id === 'common' ? { assets: [picture('same')] } : item.id === 'left' ? { assets: [picture('same', 'BBBB')] } : {})
      expect(turn(scenario, [], seats, left).current.assets.map(a => a.dataUrl.slice(-4))).toEqual(['BBBB', 'AAAA'])
    })

    it('carries no text of an answer that this AI does not get, and is not sent again when that answer changes', () => {
      const scenario = (reply: string): SavedBoard => ({
        ...scene([card('left', 'Left only'), card('right', 'Right only'), card('pack', '', { kind: 'group' }),
          card('question', '', { kind: 'askAi', title: undefined, assets: [picture('question')] }),
          card('reply', '', { kind: 'result', title: undefined, groupId: 'pack' })],
        [feed('left'), feed('right'), feed('pack', 'left'), { ...feed('pack', 'right'), id: 'w-pack-right' }, feed('question', 'left'),
          { ...feed('question', 'reply'), id: 'w-question-reply' }, feed('reply', 'right')]),
        outputs: [{ id: 'out', resultCardId: 'reply', chosenVersionId: 'v', versions: [{ id: 'v', number: 1, text: reply, createdAt, fromRunId: 'run' }] }],
      })
      const first = turn(scenario('HIDDEN-ONE'), [], seats, left)
      expect(names(first.current.assets)).toEqual(['question.png'])
      expect(JSON.stringify(first.current)).not.toContain('HIDDEN-ONE')
      expect(turn(scenario('HIDDEN-TWO'), [answer(first.receipt, left)], seats, left).changedIds).toEqual([])
    })

    it('adds nothing to a chat with one AI', () => {
      const scenario = room(on('left', 'upstream', 'common'))
      const { current } = turn(scenario, [], [left], left)
      expect(current.assets).toEqual(compileChatContext(scenario, 'ask', budget).assets)
      const compiled = gatherConnectedThought(scenario, 'ask', { budgetTokens: 1, mode: 'never', summaries: new Map() })
      const tight = roomDeliveryContext({ board: scenario, cardId: 'ask', participants: [left], speaker: left, history: [], compiled })
      expect(tight.current.assets).toEqual(compiled.assets)
    })

    it('leaves a session from before this rule alone when no own Card has an image', () => {
      const brief = debateSpeakerBrief({ board, participants: seats, participant: left, addressed: false })
      const { receipt } = turn(board, [], seats, left)
      expect(receipt.parts.find(part => part.cardId === 'left')?.fingerprint).toBe(stableContentHash(['brief', brief]))
    })

    it('stays with its owner when the other AI reads the Group that holds the Card', () => {
      const scenario = scene([card('left', 'Left only'), card('right', 'Right only'), card('pack', '', { kind: 'group' }),
        card('fact', 'Fact', { groupId: 'pack', assets: [picture('fact')] }), card('proof', 'Proof', { groupId: 'pack', assets: [picture('proof')] })],
        [feed('left'), feed('right'), feed('pack', 'left'), { ...feed('pack', 'right'), id: 'w-pack-right' }, feed('proof', 'right')])
      expect(names(turn(scenario, [], seats, left).current.assets)).toEqual(['fact.png'])
      expect(names(turn(scenario, [], seats, right).current.assets).sort()).toEqual(['fact.png', 'proof.png'])
    })
  })

  it('gives a Mod on an AI Card to that AI alone, and a Mod on a shared Note to everyone', () => {
    const tone = (id: string) => ({ ...card(id, '', { kind: 'mod' as const, modV2: { ...createSeedMod('switch'), title: id } }) })
    const tuned = scene([...board.cards.filter(c => c.id !== 'ask'), tone('left-mod'), tone('upstream-mod'), tone('common-mod')], [
      ...board.connections, feed('left-mod', 'left', { role: 'modifies' }),
      feed('upstream-mod', 'upstream', { role: 'modifies' }), feed('common-mod', 'common', { role: 'modifies' }),
    ])
    const heard = (speaker: DebateParticipant) => {
      const instruction = text(turn(tuned, [], seats, speaker).current)
      return ['left-mod', 'upstream-mod', 'common-mod'].filter(name => instruction.includes(name))
    }
    expect(heard(left)).toEqual(['left-mod', 'upstream-mod', 'common-mod'])
    expect(heard(right)).toEqual(['common-mod'])
    const history = [answer(turn(tuned, [], seats).receipt, left), answer(turn(tuned, [], seats, right).receipt, right)]
    const changed = { ...tuned, cards: tuned.cards.map(c => c.id === 'left-mod' ? { ...tone('left-mod-new'), id: 'left-mod' } : c) }
    expect(text(turn(changed, history, seats).delta)).toContain('left-mod-new')
    expect(turn(changed, history, seats, right).changedIds).toEqual([])
  })

  it('excludes formerly shared Cards when another AI takes ownership', () => {
    const first = turn(board, [], seats, right)
    const privateNow = { ...board, connections: board.connections.map(c => c.from.cardId === 'common'
      ? feed('common', 'left') : c) }
    const next = turn(privateNow, [answer(first.receipt, right)], seats, right)
    expect(next.reset).toBe(true)
    expect(text(next.current)).not.toContain('Shared facts')
    expect(text(next.current)).not.toContain('Left detail')
    expect(next.delta).toEqual(next.current)
  })

  it('remaps the inventory and stores no private copies in public output', () => {
    const first = turn(board, [], seats)
    const meta = JSON.parse(JSON.stringify(writeAskV3Meta(undefined, {
      standaloneParticipants: [], versions: [{ id: 'v', number: 1, messages: [answer(first.receipt, left)] }],
      names: [{ name: 'Claude', owner: 'left', card: true, untitled: true }, { name: 'Codex', owner: 'default' }],
    })))
    expect(activeVersion(readAskV3State(meta))!.messages[0].delivery?.receipt).toEqual(first.receipt)
    expect(JSON.stringify(meta)).not.toContain('Left detail')
    const output = askInlineOutputText(board, { ...board.cards[0], meta })
    expect(output).toContain('Public reply')
    expect(output).not.toContain('Left detail')
    const copy = (id: string) => 'copy-' + id
    const copied = activeVersion(readAskV3State(remapAskV3MetaCardIds(meta, copy, copy)))!.messages[0]
    expect(copied.participantId).toBe('wire:copy-w-left')
    expect(readAskV3State(remapAskV3MetaCardIds(meta, copy, copy)).names).toEqual([
      { name: 'Claude', owner: 'copy-left', card: true, untitled: true }, { name: 'Codex', owner: 'default' },
    ])
    expect(copied.delivery!.receipt).toMatchObject({
      seat: 'copy-left', sourceIds: ['copy-upstream', 'copy-left', 'copy-common'],
      parts: [{ cardId: 'copy-left' }, { cardId: 'copy-common' }],
    })
  })

  it('starts safely from current sources when receipts are malformed or from an older version', () => {
    const receipt = turn(board, [], seats).receipt
    for (const broken of [{ ...receipt, version: 1, parts: [{ text: 'Retired' }] }, { ...receipt, parts: [null] }]) {
      const current = turn(board, [answer(broken as unknown as RoomContextReceipt, left)], seats)
      expect(current.reset).toBe(true)
      expect(text(current.current)).not.toMatch(/Right only|Retired/)
    }
  })
})
