import { applyPatches, produceWithPatches, type Patch } from 'immer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardChangeEmission } from './boardChange'
import type { Card, Connection, Highlight, Output } from './types'

const harness = vi.hoisted(() => ({ plainImmer: false, nextId: 0 }))

vi.mock('../shared/ids', () => ({
  newId: (prefix: string) => `${prefix}_${(harness.nextId += 1)}`,
}))

vi.mock('./commitFunnel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./commitFunnel')>()
  return {
    ...actual,
    captureCommitPatches: <T extends object>(base: T, updater: (draft: T) => void) => {
      if (!harness.plainImmer) return actual.captureCommitPatches(base, updater)
      const [next, forwardPatches, inversePatches] = produceWithPatches(base, updater)
      return { next, forwardPatches, inversePatches }
    },
    applyRingPatches: <T extends object>(base: T, patches: Patch[]) => (
      harness.plainImmer ? applyPatches(base, patches) : actual.applyRingPatches(base, patches)
    ),
  }
})

import { applyRingPatches, captureCommitPatches, getActorId } from './commitFunnel'
import { useGraph } from './store'

const COLLECTIONS = [
  'cards',
  'connections',
  'outputs',
  'runs',
  'highlights',
  'highlightTags',
  'compactionSummaries',
] as const

type Random = () => number

function seededRandom(seed: number): Random {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

function resetStore() {
  useGraph.setState({
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    highlights: [],
    highlightTags: [],
    compactionSummaries: [],
    activeHighlightTagId: null,
    intentLog: [],
    lastBoardChange: null,
    boardChangeSeq: 0,
    selection: null,
    selectedCardIds: [],
    connectionEditorId: null,
    undoStack: [],
    redoStack: [],
    saveState: 'saved',
    hydrated: false,
    currentIdeaId: null,
    keyPromptOpen: false,
    ideaManagerOpen: false,
  })
}

function deepFreeze(value: unknown): void {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return
  Object.freeze(value)
  for (const item of Object.values(value)) deepFreeze(item)
}

function boardOfStore() {
  const state = useGraph.getState()
  return Object.fromEntries(COLLECTIONS.map((name) => [name, state[name]])) as
    Pick<typeof state, (typeof COLLECTIONS)[number]>
}

type Step = [name: string, run: (random: Random) => unknown]

function pick<T>(items: readonly T[], random: Random): T | undefined {
  return items[Math.floor(random() * items.length)]
}

function place(random: Random) {
  return { x: Math.floor(random() * 2_000), y: Math.floor(random() * 2_000) }
}

const graph = () => useGraph.getState()
const anyCard = (random: Random, kind?: Card['kind']) => (
  pick(graph().cards.filter((card) => !kind || card.kind === kind), random)
)
const someCardIds = (random: Random) => graph().cards.filter(() => random() < 0.3).map((card) => card.id)

function onCard(kind: Card['kind'] | undefined, run: (card: Card, random: Random) => unknown) {
  return (random: Random) => {
    const card = anyCard(random, kind)
    return card ? run(card, random) : undefined
  }
}

const EDITS: Step[] = [
  ['add note', (random) => graph().addCard('note', place(random))],
  ['add note', (random) => graph().addCard('note', place(random))],
  ['add ask', (random) => graph().addCard('askAi', place(random))],
  ['add title', (random) => graph().addCard('title', place(random))],
  ['add mod', onCard('askAi', (card) => graph().addMod(card.id))],
  ['delete card', onCard(undefined, (card) => graph().deleteCard(card.id))],
  ['delete card', onCard(undefined, (card) => graph().deleteCard(card.id))],
  ['text', onCard('note', (card, random) => graph().setCardText(card.id, `text ${random()}`))],
  ['title', onCard(undefined, (card, random) => graph().setCardTitle(card.id, `title ${random()}`))],
  ['colour', onCard(undefined, (card, random) => graph().setCardHeaderColor(
    card.id,
    random() < 0.3 ? undefined : '#3568c6',
  ))],
  ['font', onCard('note', (card) => graph().setCardFontSize(card.id, 4))],
  ['asset', onCard('note', (card) => graph().addCardAssets(card.id, [{
    id: `asset-${card.id}`,
    kind: 'image',
    name: 'made-up.png',
    mimeType: 'image/png',
    dataUrl: 'data:image/png;base64,AA==',
    size: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
  }]))],
  ['move', onCard(undefined, (card, random) => graph().moveCard(card.id, place(random)))],
  ['move many', (random) => graph().moveCards(someCardIds(random).map((id) => ({ id, position: place(random) })))],
  ['drag', onCard(undefined, (card, random) => {
    const before = graph().cards
    graph().moveCard(card.id, place(random), { recordHistory: false })
    graph().recordCardStructuralChange('moveCard', before, graph().cards)
  })],
  ['resize', onCard(undefined, (card, random) => (
    graph().setCardSize(card.id, { width: 200 + Math.floor(random() * 200), height: 150 })
  ))],
  ['quiet resize', onCard(undefined, (card, random) => (
    graph().setCardSize(card.id, { width: 200 + Math.floor(random() * 200), height: 90 }, { recordHistory: false })
  ))],
  ['duplicate', (random) => graph().duplicateCards(someCardIds(random).slice(0, 3))],
  ['front', (random) => graph().bringCardsToFront(someCardIds(random))],
  ['back', (random) => graph().sendCardsToBack(someCardIds(random))],
  ['connect', (random) => {
    const from = anyCard(random)
    const to = anyCard(random)
    return from && to && from !== to ? graph().addConnection(from.id, to.id) : undefined
  }],
  ['connect', (random) => {
    const from = anyCard(random, 'note')
    const to = anyCard(random, 'askAi')
    return from && to ? graph().addConnection(from.id, to.id) : undefined
  }],
  ['disconnect', (random) => {
    const connection = pick(graph().connections, random)
    return connection && graph().deleteConnection(connection.id)
  }],
  ['strength', (random) => {
    const connection = pick(graph().connections, random)
    return connection && graph().setConnectionStrength(connection.id, random() < 0.5 ? 'weak' : 'strong')
  }],
  ['reason', (random) => {
    const connection = pick(graph().connections, random)
    return connection && graph().setConnectionReason(connection.id, `because ${random()}`)
  }],
  ['group', (random) => graph().createGroupFromSelection(someCardIds(random))],
  ['join group', (random) => {
    const group = anyCard(random, 'group')
    const card = anyCard(random, 'note')
    return group && card && graph().addCardToGroup(card.id, group.id)
  }],
  ['leave group', onCard('note', (card) => graph().removeCardFromGroup(card.id))],
  ['order group', onCard('group', (card) => graph().reorderGroupMembers(
    card.id,
    graph().cards.filter((member) => member.groupId === card.id).map((member) => member.id).reverse(),
  ))],
  ['highlight', onCard('note', (card, random) => graph().addHighlight({
    cardId: card.id,
    text: `words ${Math.floor(random() * 5)}`,
    occurrence: 0,
  }))],
  ['highlight', onCard('note', (card) => graph().addHighlight({ cardId: card.id, text: 'words', occurrence: 0 }))],
  ['erase highlight', (random) => {
    const highlight = pick(graph().highlights, random)
    return highlight && graph().removeHighlight(highlight.id)
  }],
  ['tag', (random) => graph().createHighlightTag(`tag ${Math.floor(random() * 4)}`)],
  ['delete tag', (random) => {
    const tag = pick(graph().highlightTags, random)
    return tag && graph().deleteHighlightTag(tag.id)
  }],
  ['model', onCard('askAi', (card, random) => (
    graph().setCardAiModel(card.id, `model-${Math.floor(random() * 3)}`, 'openrouter')
  ))],
  ['ask', onCard('askAi', async (card, random) => {
    const { runId, versionId } = graph().beginRun(card.id, {
      text: 'Prompt',
      model: 'model',
      usedCardIds: [card.id],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
    })
    graph().appendVersionText(versionId, 'streamed ')
    if (random() < 0.7) await graph().finishRun(runId)
    else await graph().cancelRun(runId)
  })],
  ['accept', (random) => {
    const output = pick(graph().outputs, random)
    const version = output && pick(output.versions, random)
    return output && version && graph().setVersionAccepted(output.id, version.id, random() < 0.5)
  }],
  ['mixed commit', (random) => graph().commit('Mixed', (draft) => {
    const [first, second] = draft.cards
    if (!first || !second) return
    first.title = `mixed ${random()}`
    second.blocks[0]!.text = `mixed ${random()}`
    draft.cards = draft.cards.filter((card) => card.id !== first.id)
    draft.connections = draft.connections.filter((connection) => (
      connection.from.cardId !== first.id && connection.to.cardId !== first.id
    ))
    draft.highlights = draft.highlights.filter((highlight) => highlight.cardId !== first.id)
  }, [])],
]

type Observation = {
  name: string
  before: ReturnType<typeof boardOfStore>
  after: ReturnType<typeof boardOfStore>
  emission: BoardChangeEmission | null
}

async function playSequence(
  seed: number,
  options: { plainImmer?: boolean; freeze?: boolean; onReplay?: (seen: Observation) => void } = {},
): Promise<string[]> {
  harness.plainImmer = options.plainImmer ?? false
  harness.nextId = 0
  vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
  resetStore()
  const random = seededRandom(seed)
  const trace: string[] = []
  const record = (name: string, withHistory: boolean) => {
    const state = useGraph.getState()
    trace.push(`${name} ${JSON.stringify([
      boardOfStore(),
      state.snapshot(),
      state.selection,
      state.selectedCardIds,
      ...(withHistory ? [state.undoStack, state.redoStack] : []),
    ])}`)
  }

  for (let index = 0; index < 160; index += 1) {
    vi.advanceTimersByTime(1_000)
    const roll = random()
    const [name, run] = index < 12
      ? EDITS[Math.floor(random() * 3)]!
      : roll < 0.28
        ? ['undo', () => graph().undo()] as Step
        : roll < 0.45
          ? ['redo', () => graph().redo()] as Step
          : pick(EDITS, random)!
    const before = boardOfStore()
    const seqBefore = graph().boardChangeSeq
    await run(random)
    if (name === 'undo' || name === 'redo') {
      options.onReplay?.({
        name,
        before,
        after: boardOfStore(),
        emission: graph().boardChangeSeq === seqBefore ? null : graph().lastBoardChange,
      })
    }
    if (options.freeze) {
      deepFreeze(boardOfStore())
      deepFreeze([...graph().undoStack])
      deepFreeze([...graph().redoStack])
    }
    record(name, index % 20 === 19)
  }
  for (let index = 0; index < 100; index += 1) graph().undo()
  record('undo all', true)
  for (let index = 0; index < 100; index += 1) graph().redo()
  record('redo all', true)
  return trace
}

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]

describe('undo replay', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    getActorId()
  })

  afterEach(() => {
    harness.plainImmer = false
    vi.useRealTimers()
    resetStore()
  })

  it.each(SEEDS)('gives the state that a full copy gives, in random sequence %i', async (seed) => {
    const expected = await playSequence(seed, { plainImmer: true })
    const actual = await playSequence(seed)
    expect(expected.filter((step) => step.startsWith('undo ')).length).toBeGreaterThan(20)
    for (const [index, step] of expected.entries()) {
      if (actual[index] !== step) expect(actual[index]).toBe(step)
    }
  })

  it.each(SEEDS)('never writes into a value shared by the Board and its history, in random sequence %i', async (seed) => {
    const expected = await playSequence(seed, { plainImmer: true })
    const actual = await playSequence(seed, { freeze: true })
    expect(actual.every((step, index) => step === expected[index])).toBe(true)
  })

  it.each(SEEDS)('reports every changed item so that each one is drawn and saved, in random sequence %i', async (seed) => {
    let replays = 0
    await playSequence(seed, {
      onReplay: ({ before, after, emission }) => {
        for (const name of ['cards', 'connections', 'outputs', 'runs'] as const) {
          const earlier = new Map<string, { id: string }>(before[name].map((item) => [item.id, item]))
          const later = new Map<string, { id: string }>(after[name].map((item) => [item.id, item]))
          const change = emission?.change[name]
          for (const [id, item] of later) {
            const previous = earlier.get(id)
            if (!previous) {
              expect(change?.added).toContain(id)
              continue
            }
            if (JSON.stringify(previous) === JSON.stringify(item)) continue
            replays += 1
            expect(item).not.toBe(previous)
            expect(change?.updated).toContain(id)
            if (name !== 'cards') continue
            const { position: _p, size: _s, groupId: _g, zIndex: _z, ...content } = previous as Card
            const { position, size, groupId: _nextGroup, zIndex: _nextLayer, ...nextContent } = item as Card
            const aspects = emission?.change.cardAspects
            if (JSON.stringify(content) !== JSON.stringify(nextContent)) expect(aspects).toContain('content')
            if (JSON.stringify(_p) !== JSON.stringify(position)) expect(aspects).toContain('position')
            if (JSON.stringify(_s) !== JSON.stringify(size)) expect(aspects).toContain('size')
          }
          for (const id of earlier.keys()) {
            if (!later.has(id)) expect(change?.removed).toContain(id)
          }
        }
      },
    })
    expect(replays).toBeGreaterThan(0)
  })
})

function note(id: string, extra: Partial<Card> = {}): Card {
  return {
    id,
    kind: 'note',
    blocks: [{ id: `${id}-block`, text: id }],
    position: { x: 0, y: 0 },
    size: { width: 260, height: 160 },
    ...extra,
  }
}

describe('undo keeps what did not change', () => {
  const connection: Connection = {
    id: 'connection-1',
    from: { cardId: 'note-1' },
    to: { cardId: 'note-2' },
    strength: 'strong',
    polarity: 'helps',
    role: 'feeds',
  }
  const output: Output = { id: 'output-1', resultCardId: 'result-1', versions: [] }
  const highlight: Highlight = {
    id: 'highlight-1',
    cardId: 'note-1',
    tagId: 'tag-1',
    text: 'note',
    occurrence: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
  }

  beforeEach(() => {
    resetStore()
    useGraph.setState({
      cards: [note('note-1'), note('note-2'), note('note-3'), note('result-1', { kind: 'result' })],
      connections: [connection],
      outputs: [output],
      highlights: [highlight],
      highlightTags: [{ id: 'tag-1', name: 'Tag', color: 'yellow', createdAt: '2026-01-01T00:00:00.000Z' }],
    })
  })

  const cardById = (id: string) => useGraph.getState().cards.find((card) => card.id === id)

  it.each([
    ['create', () => useGraph.getState().addCard('note', { x: 900, y: 900 })],
    ['delete', () => useGraph.getState().deleteCard('note-3')],
    ['duplicate', () => useGraph.getState().duplicateCards(['note-3'])],
  ])('keeps the identity of every other Card when a %s is undone and redone', (_name, edit) => {
    const kept = ['note-1', 'note-2', 'result-1'].map(cardById)
    edit()
    useGraph.getState().undo()
    expect(['note-1', 'note-2', 'result-1'].map(cardById).every((card, index) => card === kept[index])).toBe(true)
    useGraph.getState().redo()
    expect(['note-1', 'note-2', 'result-1'].map(cardById).every((card, index) => card === kept[index])).toBe(true)
    useGraph.getState().undo()
    expect(['note-1', 'note-2', 'result-1'].map(cardById).every((card, index) => card === kept[index])).toBe(true)
  })

  it('keeps every collection that a delete, its undo and its redo do not change', () => {
    const before = boardOfStore()
    const others = COLLECTIONS.filter((name) => name !== 'cards')
    const expectKept = () => {
      for (const name of others) expect(useGraph.getState()[name] === before[name], name).toBe(true)
    }
    useGraph.getState().deleteCard('note-3')
    expectKept()
    useGraph.getState().undo()
    expectKept()
    useGraph.getState().redo()
    expectKept()
  })

  it('still removes and restores the highlights, Connections and outputs of a deleted Card', () => {
    useGraph.getState().deleteCard('note-1')
    expect(useGraph.getState().highlights).toEqual([])
    expect(useGraph.getState().connections).toEqual([])
    useGraph.getState().deleteCard('result-1')
    expect(useGraph.getState().outputs).toEqual([])
    useGraph.getState().undo()
    expect(useGraph.getState().outputs).toEqual([output])
    useGraph.getState().undo()
    expect(useGraph.getState().highlights).toEqual([highlight])
    expect(useGraph.getState().connections).toEqual([connection])
  })

  it('redoes a delete without leaving a highlight on the deleted Card', () => {
    useGraph.getState().deleteCard('note-3')
    useGraph.getState().undo()
    useGraph.getState().addHighlight({ cardId: 'note-3', text: 'note', occurrence: 0 })
    useGraph.getState().redo()
    expect(useGraph.getState().highlights).toEqual([highlight])
  })

  it('keeps the Cards when a Connection is created, undone and redone', () => {
    const { cards } = useGraph.getState()
    useGraph.getState().addConnection('note-2', 'note-3')
    useGraph.getState().undo()
    expect(useGraph.getState().cards === cards).toBe(true)
    useGraph.getState().redo()
    expect(useGraph.getState().cards === cards).toBe(true)
    expect(useGraph.getState().connections).toHaveLength(2)
  })

  it('copies a Card that comes back from history, so that the Board and its history stay apart', () => {
    const deleted = cardById('note-3')
    useGraph.getState().deleteCard('note-3')
    useGraph.getState().undo()
    expect(cardById('note-3')).toEqual(deleted)
    expect(cardById('note-3')).not.toBe(deleted)
    expect(cardById('note-3')!.blocks).not.toBe(deleted!.blocks)
  })

  it('reports a content change on a Card whose place changes in the same undo', () => {
    const { next, forwardPatches, inversePatches } = captureCommitPatches(boardOfStore(), (draft) => {
      const index = draft.cards.findIndex(({ id }) => id === 'note-1')
      draft.cards[index] = {
        ...draft.cards[index]!,
        title: 'resized and named in one step',
        size: { width: 400, height: 300 },
      }
    })
    useGraph.setState({
      ...next,
      undoStack: [{
        kind: 'patches',
        id: 'entry',
        commitId: 'commit',
        label: 'Resize and name',
        createdAt: '2026-01-01T00:00:00.000Z',
        forwardPatches,
        inversePatches,
      }],
    })
    useGraph.getState().undo()
    const { change } = useGraph.getState().lastBoardChange!
    expect(change.cards?.updated).toEqual(['note-1'])
    expect(new Set(change.cardAspects)).toEqual(new Set(['size', 'content']))
  })

  it('applies the patches that come before and after a replaced collection in order', () => {
    const base = { cards: [note('a'), note('b')], connections: [connection] }
    const replacement = [base.cards[1]!, note('c')]
    const patches: Patch[] = [
      { op: 'replace', path: ['cards', 1, 'title'], value: 'lost' },
      { op: 'replace', path: ['connections', 0, 'strength'], value: 'weak' },
      { op: 'replace', path: ['cards'], value: replacement },
      { op: 'replace', path: ['cards', 0, 'title'], value: 'kept' },
      { op: 'add', path: ['cards', 2], value: note('d') },
    ]
    const frozen = structuredClone(base)
    const result = applyRingPatches(base, patches)
    expect(result).toEqual(applyPatches(base, patches))
    expect(base).toEqual(frozen)
    expect(replacement[0]!.title).toBeUndefined()
  })
})

type Item = { id?: string; name?: string; tags?: string[]; place?: { x: number; y: number }; note?: string | undefined }
type Lists = { first: Item[]; second: Item[] }

function objectsIn(value: unknown, found = new Set<object>()): Set<object> {
  if (!value || typeof value !== 'object' || found.has(value)) return found
  found.add(value)
  for (const item of Object.values(value)) objectsIn(item, found)
  return found
}

function randomItem(random: Random, shared: { x: number; y: number }): Item {
  const fields: [keyof Item, unknown][] = [
    ['name', `name ${Math.floor(random() * 3)}`],
    ['tags', random() < 0.5 ? [] : ['a', 'b'].slice(Math.floor(random() * 2))],
    ['place', random() < 0.4 ? shared : { x: Math.floor(random() * 2), y: random() < 0.2 ? -0 : 0 }],
    ['note', random() < 0.5 ? undefined : 'words'],
  ]
  const chosen = fields.filter(() => random() < 0.7)
  if (random() < 0.3) chosen.reverse()
  return {
    ...(random() < 0.1 ? {} : { id: `item-${Math.floor(random() * 6)}` }),
    ...Object.fromEntries(chosen),
  }
}

function randomEdit(draft: Lists, random: Random, shared: { x: number; y: number }) {
  const name = random() < 0.7 ? 'first' : 'second'
  const list = draft[name]
  const index = Math.floor(random() * list.length)
  const item = list[index]
  const roll = random()
  if (roll < 0.15) draft[name] = list.filter((_, position) => position !== index)
  else if (roll < 0.3) draft[name] = [...list].reverse()
  else if (roll < 0.4) draft[name] = [...list]
  else if (roll < 0.5) list.splice(index, 0, randomItem(random, shared))
  else if (roll < 0.6) draft[name] = [...list, randomItem(random, shared)]
  else if (!item) list.push(randomItem(random, shared))
  else if (roll < 0.68) list.push(item)
  else if (roll < 0.76) item.name = `name ${Math.floor(random() * 3)}`
  else if (roll < 0.82) item.place = { ...shared }
  else if (roll < 0.88) (item.tags ??= []).push('c')
  else if (roll < 0.94) delete item.note
  else item.note = undefined
}

const COMPARISONS = 1_000

describe('replayed patches', () => {
  it('match plain Immer in content, order, key order and frozen state, and never share a value with history only', () => {
    const seen = { kept: 0, copied: 0, duplicates: 0, moved: 0, nestedAfterList: 0 }
    for (let seed = 1; seed <= COMPARISONS; seed += 1) {
      const random = seededRandom(seed)
      const shared = { x: 1, y: 1 }
      const list = () => Array.from({ length: Math.floor(random() * 6) }, () => randomItem(random, shared))
      const recordedOn: Lists = { first: list(), second: list() }
      const [, forward, inverse] = produceWithPatches(recordedOn, (draft) => {
        for (let count = 0; count < 3; count += 1) randomEdit(draft, random, shared)
      })
      const [live] = produceWithPatches(recordedOn, (draft) => {
        if (random() < 0.6 && draft.first[0]) draft.first[0].name = 'later'
      })
      const target = random() < 0.5 ? 'first' : 'second'
      const replacement = [...live[target]].sort(() => random() - 0.5)
      if (replacement[0] && random() < 0.5) replacement.push(replacement[0])
      const listThenNested: Patch[] = [
        { op: 'replace', path: [target], value: replacement },
        ...(replacement.length
          ? [{ op: 'replace' as const, path: [target, Math.floor(random() * replacement.length), 'name'], value: 'nested' }]
          : []),
        ...(random() < 0.5 ? [{ op: 'add' as const, path: [target, 0], value: randomItem(random, shared) }] : []),
      ]
      for (const patches of [forward, inverse, listThenNested]) {
        const attempt = (apply: (base: Lists, applied: Patch[]) => Lists) => {
          try {
            return { value: apply(live, patches) }
          } catch (error) {
            return { failure: String(error) }
          }
        }
        const inputs = JSON.stringify([live, patches])
        const expected = attempt(applyPatches)
        const actual = attempt(applyRingPatches)
        expect(JSON.stringify([live, patches])).toBe(inputs)
        expect(actual.failure).toBe(expected.failure)
        if (!actual.value || !expected.value) continue
        expect(actual.value).toStrictEqual(expected.value)
        expect(JSON.stringify(actual.value)).toBe(JSON.stringify(expected.value))
        const liveObjects = objectsIn(live)
        const historyObjects = objectsIn(patches)
        for (const object of objectsIn(actual.value)) {
          expect(Object.isFrozen(object)).toBe(false)
          if (historyObjects.has(object)) expect(liveObjects.has(object)).toBe(true)
        }
        for (const name of ['first', 'second'] as const) {
          const ids = actual.value[name].map((item) => item.id)
          if (new Set(ids).size < ids.length) seen.duplicates += 1
          actual.value[name].forEach((item, index) => {
            const from = live[name].indexOf(item)
            if (from === -1) seen.copied += 1
            else seen.kept += 1
            if (from !== -1 && from !== index) seen.moved += 1
          })
        }
        if (patches === listThenNested && patches.length > 1) seen.nestedAfterList += 1
      }
    }
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(COMPARISONS / 10)
  })

  it('take the value from history when the live value only looks alike', () => {
    class Stamp {
      constructor(readonly at: number) {}
    }
    const base = {
      items: [
        { id: 'a', value: new Map([['k', 1]]) },
        { id: 'b', value: new Stamp(1) },
        { id: 'c', value: new Array(1) },
        { id: 'd', value: {} },
        { id: 'e', value: 0 },
        { id: 'f', value: { left: 1 } },
      ],
    }
    const recorded = [
      { id: 'a', value: new Map([['k', 2]]) },
      { id: 'b', value: new Stamp(2) },
      { id: 'c', value: [] },
      { id: 'd', value: [] },
      { id: 'e', value: -0 },
      { id: 'f', value: { right: 1 } },
    ]
    const patches: Patch[] = [{ op: 'replace', path: ['items'], value: recorded }]
    expect(applyRingPatches(base, patches)).toStrictEqual(applyPatches(base, patches))
  })
})
