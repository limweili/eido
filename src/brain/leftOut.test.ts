import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Card, CardAsset, Connection, Output, SavedBoard } from '../graph/types'
import { UNREADABLE_KEY, unavailableAssetUrl } from '../graph/unreadable'
import { localProviderCompletions } from './aiProvider'
import { roomParticipants } from './askMode'
import { composeMessage, privateBriefText } from './askV3Prompt'
import { resolveConversation } from './conversationCompiler'
import { roomDeliveryContext } from './roomDeliveryContext'
import { gatherConnectedThought } from './compiler'
import { buildGroupDigestInstruction, groupDigestCacheKey } from './groupDigestFreshness'
import { leftOutLine, sendableAssets, withoutUnavailableAssets } from './leftOut'
import { createSourceContextSnapshot, sourceRefsForCompiled } from './sourceContext'

const SECRET = 'ORIGINAL-RECORD-TEXT'
const GONE = unavailableAssetUrl('b'.repeat(64))

function card(id: string, extra: Partial<Card> = {}): Card {
  return { id, kind: 'note', title: id, blocks: [{ id: `${id}-b`, text: `${id} text` }], position: { x: 0, y: 0 }, ...extra }
}

function lost(id: string, extra: Partial<Card> = {}, reason = 'damaged'): Card {
  return card(id, {
    blocks: [],
    meta: { [UNREADABLE_KEY]: { reason, records: [{
      recordId: id, kind: 'card', ownerId: id, parentId: null, ordinal: 0, recordVersion: 1, payload: { text: SECRET },
    }] } },
    ...extra,
  })
}

function asset(name: string, dataUrl = 'data:image/png;base64,AAAA', kind: CardAsset['kind'] = 'image'): CardAsset {
  return { id: name, kind, name, mimeType: 'image/png', dataUrl, size: 3, createdAt: '' }
}

function wire(from: string, meta?: Connection['meta']): Connection {
  return { id: `c-${from}`, from: { cardId: from }, to: { cardId: 'ask' }, strength: 'strong', polarity: 'helps', role: 'feeds', ...(meta ? { meta } : {}) }
}

function board(cards: Card[], connections: Connection[], outputs: Output[] = []): SavedBoard {
  return { version: 1, cards: [card('ask', { kind: 'askAi' }), ...cards], connections, outputs, runs: [], updatedAt: '' }
}

afterEach(() => vi.unstubAllGlobals())

describe('what AI is told when Eido could not read something', () => {
  it('says nothing about a card that can be read', () => {
    const fine = card('fine', { assets: [asset('a.png')] })
    expect(leftOutLine(fine)).toBe('')
    expect(sendableAssets(fine)).toBe(fine.assets)
  })

  it.each([
    ['damaged', "this card's saved data is damaged"],
    ['unsupported', 'this card is no longer supported'],
  ])('names a %s card, and sends none of it', (reason, words) => {
    const compiled = gatherConnectedThought(board([lost('plan', { assets: [asset('kept.png')] }, reason)], [wire('plan')]), 'ask')
    expect(compiled.text).toContain(words)
    expect(compiled.text).not.toContain(SECRET)
    expect(compiled.assets).toEqual([])
    expect(compiled.preview.context[0].leftOut).toContain(words)
  })

  it('names a missing picture and still sends the rest of the card', () => {
    const source = card('plan', { assets: [asset('ok.png'), asset('gone.png', GONE), asset('gone.pdf', GONE, 'file')] })
    const compiled = gatherConnectedThought(board([source], [wire('plan')]), 'ask')
    expect(compiled.text).toContain('plan text')
    expect(compiled.text).toContain('(Left out because they are no longer available: picture "gone.png", file "gone.pdf".)')
    expect(compiled.assets.map((sent) => sent.name)).toEqual(['ok.png'])
    expect(JSON.stringify(compiled.assets)).not.toContain('eido-unavailable')
  })

  it('keeps the line when a long card is shortened', () => {
    const source = card('plan', {
      blocks: [{ id: 'long', text: 'word '.repeat(20_000) }], assets: [asset('gone.png', GONE)],
    })
    const compiled = gatherConnectedThought(board([source], [wire('plan')]), 'ask', {
      budgetTokens: 2_000, mode: 'auto', summaries: new Map([['plan', 'Short version.']]),
    } as never)
    expect(compiled.text).toContain('Short version.')
    expect(compiled.text).toContain('picture "gone.png"')
  })

  describe('groups', () => {
    const inGroup = { groupId: 'group' }
    const healthy = card('healthy', inGroup)

    it('sends the readable members of a group and names the others', () => {
      const compiled = gatherConnectedThought(board(
        [card('group', { kind: 'group', blocks: [] }), healthy, lost('plan', inGroup)], [wire('group')]), 'ask')
      expect(compiled.text).toContain('healthy text')
      expect(compiled.text).toContain("this card's saved data is damaged")
      expect(compiled.text).not.toContain(SECRET)
    })

    it('still sends the members of a group that could not be read itself', () => {
      const compiled = gatherConnectedThought(board([lost('group', { kind: 'group' }), healthy], [wire('group')]), 'ask')
      expect(compiled.text).toContain('healthy text')
      expect(compiled.text).toContain('The cards in it are included.')
      expect(compiled.text).not.toContain(SECRET)
    })

    it('states the gap beside a compressed group, whose digest may not mention it', () => {
      const digest: Output = {
        id: 'o', resultCardId: 'group', chosenVersionId: 'v',
        versions: [{ id: 'v', number: 1, text: 'The digest.', createdAt: '', fromRunId: 'r' }],
      }
      const compiled = gatherConnectedThought(board(
        [card('group', { kind: 'group', blocks: [] }), healthy, lost('plan', inGroup)],
        [wire('group', { groupMode: 'compress' })], [digest]), 'ask')
      expect(compiled.text).toContain('The digest.')
      expect(compiled.text).toContain("plan: (Left out: this card's saved data is damaged")
    })

    it('tells the digest about the gap, and makes a new one when it closes', () => {
      const group = card('group', { kind: 'group', blocks: [] })
      const members = [healthy, lost('plan', inGroup), card('pics', { ...inGroup, assets: [asset('gone.png', GONE)] })]
      const before = board([group, ...members], [])
      const instruction = buildGroupDigestInstruction(before, group, members)
      expect(instruction).toContain("this card's saved data is damaged")
      expect(instruction).toContain('picture "gone.png"')
      expect(instruction).not.toContain(SECRET)
      expect(instruction).not.toContain('eido-unavailable')
      const mended = [healthy, card('plan', inGroup), members[2]]
      expect(groupDigestCacheKey(board([group, ...mended], []), group, mended, 'm'))
        .not.toBe(groupDigestCacheKey(before, group, members, 'm'))
    })
  })

  it('marks an answer as out of date when a source could no longer be read', () => {
    const readable = board([card('plan', { blocks: [] })], [wire('plan')])
    const broken = board([lost('plan')], [wire('plan')])
    const snapshot = (value: SavedBoard) => createSourceContextSnapshot(
      value, sourceRefsForCompiled('ask', gatherConnectedThought(value, 'ask')))
    expect(JSON.stringify(snapshot(broken))).not.toBe(JSON.stringify(snapshot(readable)))
    expect(JSON.stringify(snapshot(broken))).not.toContain(SECRET)
  })

  describe('connections', () => {
    const kept = (payload: object | undefined, unparsed?: string) => ({
      recordId: 'lost', kind: 'connection', ownerId: 'b', parentId: null, ordinal: 0, recordVersion: 1,
      ...(payload ? { payload } : {}), ...(unparsed ? { unparsed } : {}),
    })
    const into = (id: string) => kept({ from: { cardId: 'far' }, to: { cardId: id }, reason: SECRET })
    const withKept = (records: object[], extra: Card[] = [], wires: Connection[] = []): SavedBoard => ({
      ...board([card('plan'), card('far'), ...extra], [wire('plan'), ...wires]),
      settings: { [UNREADABLE_KEY]: { reason: 'damaged', records } },
    } as SavedBoard)
    const ONE = '1 connection could not be read'

    it.each([
      ['the Ask', into('ask')],
      ['a card the Ask uses', into('plan')],
      ['the Ask, when only its text is left', kept(undefined, `{"to":{"cardId":"ask"}, ${SECRET}`)],
    ])('says so for %s', (_where, record) => {
      const compiled = gatherConnectedThought(withKept([record]), 'ask')
      expect(compiled.text).toContain(ONE)
      expect(compiled.text).not.toContain(SECRET)
    })

    it('counts them, and stays quiet about any that lead elsewhere', () => {
      expect(gatherConnectedThought(withKept([into('ask'), into('plan')]), 'ask').text).toContain('2 connections could not be read')
      expect(gatherConnectedThought(withKept([into('far')]), 'ask').text).not.toContain('could not be read')
    })

    it('says so in a chat, and again when a source changes', () => {
      const speaker = { id: 'default', provider: 'codex' as const, model: 'default' }
      const deliver = (value: SavedBoard, history: never[] = []) => roomDeliveryContext({
        board: value, cardId: 'ask', participants: [speaker], speaker, history, compiled: gatherConnectedThought(value, 'ask'),
      } as never)
      const value = withKept([into('ask')])
      const first = deliver(value)
      expect(composeMessage(first.current)).toContain(ONE)
      const history = [{
        id: 'reply', role: 'assistant', participantId: 'default', text: 'Reply', createdAt: '',
        delivery: { historyHash: 'h', checkpoint: 'c', receipt: first.receipt },
      }] as never[]
      expect(composeMessage(deliver(value, history).delta)).toBe('')
      const revised = { ...value, cards: value.cards.map((item) => (
        item.id === 'plan' ? { ...item, blocks: [{ id: 'plan-b', text: 'revised' }] } : item)) }
      expect(composeMessage(deliver(revised, history).delta)).toContain('revised')
      expect(composeMessage(deliver(revised, history).delta)).toContain(ONE)
    })

    it('says so to everyone in a Conversation', () => {
      const value = withKept([into('talk')], [card('talk', { kind: 'conversation' })],
        [{ ...wire('plan'), id: 'c-talk', to: { cardId: 'talk' } }])
      expect(resolveConversation(value, 'talk').sharedContext.map(({ text }) => text).join()).toContain(ONE)
    })
  })

  it('does not let an unreadable card speak in a chat it was chosen for', () => {
    const chosen = { ...wire('plan'), meta: { aiParticipant: { model: 'm' } } }
    const people = (value: SavedBoard) => roomParticipants(value, value.cards[0], undefined, 'm').map((person) => person.noteId)
    expect(people(board([card('plan')], [chosen]))).toContain('plan')
    expect(people(board([lost('plan')], [chosen]))).not.toContain('plan')
  })

  it('names the gap inside a private brief', () => {
    const value = board([], [])
    const seat = { id: 'wire:c-plan', model: 'm' }
    expect(privateBriefText(value, lost('plan'), [], seat)).toContain("this card's saved data is damaged")
    expect(privateBriefText(value, card('plan', { assets: [asset('gone.png', GONE)] }), [], seat))
      .toBe('plan text\n(Left out because it is no longer available: picture "gone.png".)')
  })

  it('stops missing files at the last step, even in an earlier message', async () => {
    expect(withoutUnavailableAssets('Hi', undefined)).toEqual({ text: 'Hi', assets: undefined })
    const run = vi.fn(async (_request: unknown) => ({ ok: true as const, text: 'answer' }))
    vi.stubGlobal('window', { eidoAiHarness: { run, cancel: vi.fn() } })
    await localProviderCompletions({}).codex!('Look at these', {
      provider: 'codex', model: 'default', reasoningEffort: 'medium', systemPrompt: '', onChunk: vi.fn(),
      assets: [asset('ok.png'), asset('gone.png', GONE)],
    })
    const request = JSON.stringify(run.mock.calls[0]![0])
    expect(request).toContain('ok.png')
    expect(request).toContain('no longer available: picture \\"gone.png\\"')
    expect(request).not.toContain('eido-unavailable')
  })
})
