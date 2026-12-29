import type { Patch } from 'immer'
import { beforeEach, describe, expect, it } from 'vitest'
import { writeAskV3Meta, type AskRoom } from '../brain/askMode'
import { commitV2Mod } from '../mods/commit'
import { createSeedMod } from '../mods/seeds'
import type { BoardCommitState, PatchUndoEntry } from './commitFunnel'
import { useGraph } from './store'
import { replayStepOnLiveBoard } from './store/stepReplay'
import type { Card, CardAsset, Connection, OutputVersion, RunRecord } from './types'

const LINK = 'https://example.studio/'
const AT = '2026-06-20T00:00:00.000Z'

const store = () => useGraph.getState()
const cardById = (id: string) => store().cards.find((card) => card.id === id)
const textOf = (id: string) => cardById(id)?.blocks[0]?.text

function card(id: string, kind: Card['kind'], x: number, extra: Partial<Card> = {}): Card {
  return {
    id,
    kind,
    blocks: [{ id: `${id}-block`, text: `${id} old` }],
    position: { x, y: 0 },
    size: { width: 200, height: 120 },
    ...extra,
  }
}

function connection(id: string, from: string, to: string, extra: Partial<Connection> = {}): Connection {
  return { id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds', ...extra }
}

function image(id: string): CardAsset {
  return { id, kind: 'image', name: `${id}.png`, mimeType: 'image/png', dataUrl: 'data:image/png;base64,AA==', size: 1, createdAt: AT }
}

function version(id: string, number: number, extra: Partial<OutputVersion> = {}): OutputVersion {
  return { id, number, text: `${id} old`, createdAt: AT, fromRunId: `run-${id}`, ...extra }
}

function run(id: string, producedVersionId: string, askAiCardId: string): RunRecord {
  return {
    id,
    startedAt: AT,
    askAiCardId,
    model: 'made-up/model',
    usedCardIds: [],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
    compiledInstruction: '',
    status: 'running',
    producedVersionId,
    kind: 'ask',
  }
}

function chatMessage(id: string, text: string): AskRoom['versions'][number]['messages'][number] {
  return { id, role: 'user', text, createdAt: AT }
}

function openBoard() {
  useGraph.setState({
    cards: [
      card('note', 'note', 0),
      card('other', 'note', 400),
      card('group', 'group', 800, { size: { width: 900, height: 400 }, compressionPrompt: 'Old prompt' }),
      card('member-a', 'note', 850, { position: { x: 850, y: 100 }, groupId: 'group' }),
      card('member-b', 'note', 1200, { position: { x: 1200, y: 100 }, groupId: 'group' }),
      card('preview', 'note', 2000, {
        linkPreview: { url: LINK, status: 'ready', title: 'Example' },
        localHtmlPreview: { sourceId: 'source', name: 'page.html', status: 'ready', assetId: 'page' },
        assets: [image('page')],
      }),
      card('ask', 'askAi', 2400, {
        meta: writeAskV3Meta(undefined, {
          versions: [{ id: 'chat', number: 1, messages: [chatMessage('question', 'Old question')], createdAt: AT }],
          activeVersionId: 'chat',
          standaloneParticipants: [{ id: 'default', model: 'made-up/model' }],
        }),
      }),
      card('answer', 'result', 2800),
      card('new-ask', 'askAi', 3200),
      card('failing-answer', 'result', 3600),
      card('mod', 'mod', 4000, { modV2: createSeedMod('slider', { createId: (_, part) => `part-${part}` }) }),
    ],
    connections: [
      connection('note-ask', 'note', 'ask', { meta: { contextOrder: 0 } }),
      connection('other-ask', 'other', 'ask', { meta: { contextOrder: 1 } }),
      connection('group-ask', 'group', 'ask', { meta: { contextOrder: 2 } }),
      connection('ask-answer', 'ask', 'answer'),
    ],
    outputs: [
      { id: 'output', resultCardId: 'answer', versions: [version('first', 1), version('second', 2)], chosenVersionId: 'second' },
      { id: 'failing-output', resultCardId: 'failing-answer', versions: [version('failing', 1)], chosenVersionId: 'failing' },
    ],
    runs: [run('run-second', 'second', 'ask'), run('run-failing', 'failing', 'new-ask')],
    highlights: [{ id: 'old-highlight', cardId: 'answer', tagId: 'tag', text: 'old', occurrence: 0, createdAt: AT }],
    highlightTags: [{ id: 'tag', name: 'Old tag', color: 'yellow', createdAt: AT }],
    compactionSummaries: [],
    intentLog: [],
    lastBoardChange: null,
    boardChangeSeq: 0,
    selection: null,
    selectedCardIds: [],
    connectionEditorId: null,
    cardClipboard: null,
    undoStack: [],
    redoStack: [],
    hydrated: false,
    currentIdeaId: null,
  })
}

const holdsImages = (id: string) => ['note', 'other', 'member-a', 'member-b', 'preview'].includes(id)

function writeWithoutUndoSteps(ids: readonly string[], { answers = true } = {}) {
  for (const id of ids) {
    store().setCardText(id, `${id} typed`)
    store().setCardTitle(id, `${id} title`)
    if (holdsImages(id)) store().addCardAssets(id, [image(`${id}-attached`)])
  }
  if (ids.includes('group')) store().setGroupCompressionPrompt('group', 'New prompt')
  if (ids.includes('ask')) {
    store().setCardReach('ask', 'research')
    store().updateAskV3State('ask', (room) => ({
      ...room,
      versions: room.versions.map((chat) => ({ ...chat, messages: [...chat.messages, chatMessage('reply', 'New reply')] })),
    }))
  }
  store().renameHighlightTag('tag', 'New tag')
  if (!answers || !ids.includes('answer')) return
  store().appendVersionText('second', ' streamed')
  store().recordRunToolStep('run-second', { id: 'tool', kind: 'search', label: 'Looked', at: AT } as never)
  store().addHighlight({ cardId: 'answer', text: 'streamed', occurrence: 0 })
}

function board(): BoardCommitState {
  const { cards, connections, outputs, runs, highlights, highlightTags, compactionSummaries } = store()
  return structuredClone({
    cards,
    connections,
    outputs,
    runs,
    highlights: highlights.map((highlight) => ({ ...highlight, id: highlight.text, createdAt: AT })),
    highlightTags,
    compactionSummaries,
  })
}

const recordedDrag = (id: string, position: Card['position']) => {
  const before = store().cards
  store().moveCard(id, position, { recordHistory: false })
  store().recordCardStructuralChange('moveCard', before, store().cards)
}

const compiled = { text: 'Ask', model: 'made-up/model', usedCardIds: [], usedConnectionIds: [], modIds: [], appliedMods: [] }

const steps: Record<string, () => unknown> = {
  'Create card': () => store().addCard('note', { x: 0, y: 900 }),
  'Create card inside a Group': () => store().addCard('note', { x: 900, y: 250 }),
  'Create note with link preview': () => store().addNoteWithLinkPreview({ url: LINK, text: 'Example' }, { x: 0, y: 900 }),
  'Create note with local HTML preview': () => store().addNoteWithLocalHtmlPreview(
    { id: 'new-source', name: 'new.html' } as never,
    { x: 0, y: 900 },
  ),
  'Duplicate cards': () => store().duplicateCards(['note', 'member-a'], { cloneConnections: true }),
  'Paste cards': () => {
    store().copyCards(['note', 'other'])
    store().pasteCards({ x: 0, y: 900 })
  },
  'Delete card': () => store().deleteCard('other'),
  'Delete card with an answer': () => store().deleteCard('failing-answer'),
  'Delete group': () => store().deleteCard('group'),
  'Create group': () => store().createGroupFromSelection(['note', 'other']),
  'Add card to group': () => store().addCardToGroup('other', 'group'),
  'Remove card from group': () => store().removeCardFromGroup('member-a'),
  'Reorder group members': () => store().reorderGroupMembers('group', ['member-b', 'member-a']),
  'Move card': () => store().moveCard('note', { x: 10, y: 900 }),
  'Move cards': () => store().moveCards([
    { id: 'note', position: { x: 10, y: 900 } },
    { id: 'group', position: { x: 900, y: 900 } },
  ]),
  'Resize card': () => store().setCardSize('note', { width: 300, height: 300 }),
  'Drag card': () => recordedDrag('note', { x: 10, y: 900 }),
  'Remove note preview': () => store().removeNotePreview('preview'),
  'Add Mod from library': () => store().addModFromLibrary('builtin-mod-slider', { x: 0, y: 900 }),
  'Adjust Mod': () => {
    const next = structuredClone(cardById('mod')!.modV2!)
    if (next.kind !== 'slider') throw new Error('Expected a slider')
    next.state.items[0]!.v = 11
    commitV2Mod(store(), 'mod', next, 'Adjust slider')
  },
  'Create debate': () => store().createDebateFromSelection(['note', 'other']),
  'Turn into a note': () => store().createNoteFromAskMessage('ask', 'Message'),
  'Create version note': () => store().createVersionNote('second', 'Copied', { x: 0, y: 900 }, 'version'),
  'Connect cards': () => store().addConnection('preview', 'ask'),
  'Route question through Result': () => store().addConnection('new-ask', 'ask'),
  'Change connection strength': () => store().setConnectionStrength('note-ask', 'weak'),
  'Change connection polarity': () => store().setConnectionRole('note-ask', { kind: 'avoid' }),
  'Add AI': () => store().setConnectionRole('note-ask', { kind: 'ai', model: 'made-up/seat' }),
  'Change connection group mode': () => store().setConnectionGroupMode('group-ask', 'compressed' as never),
  'Change connection reason': () => store().setConnectionReason('note-ask', 'Because'),
  'Reorder context items': () => store().reorderContextItems(['other-ask', 'note-ask']),
  'Delete connection': () => store().deleteConnection('note-ask'),
  'Choose version': () => store().chooseVersion('output', 'first'),
  'Keep version': () => store().setVersionAccepted('output', 'first', true),
  'Start run with a new Result': () => store().beginRun('new-ask', compiled),
  'Start run in an existing Result': () => store().beginRun('ask', compiled),
  'Fail run and remove its empty Result': () => {
    void store().failRun('run-failing', 'Made-up failure', undefined, { cleanupEmptyResult: true })
  },
}

function entry(inversePatches: Patch[], forwardPatches: Patch[]): PatchUndoEntry {
  return { kind: 'patches', id: 'hist', commitId: 'commit', label: 'Step', createdAt: AT, inversePatches, forwardPatches }
}

const replaceStep = (path: Patch['path'], before: unknown, after: unknown) => entry(
  [{ op: 'replace', path, value: before }],
  [{ op: 'replace', path, value: after }],
)

function takeStep(label: string) {
  steps[label]!()
  expect(store().undoStack).toHaveLength(1)
}

function withStoppedAnswers(shown: BoardCommitState, runIds: readonly string[]): BoardCommitState {
  const stopped = new Set(shown.runs.filter(({ id }) => runIds.includes(id)).map((run) => run.producedVersionId))
  return {
    ...shown,
    runs: shown.runs.map((run) => (
      runIds.includes(run.id) ? { ...run, status: 'canceled', finishedAt: expect.any(String) as string } : run
    )),
    outputs: shown.outputs.map((output) => ({
      ...output,
      versions: output.versions.map((item) => (
        stopped.has(item.id) ? { ...item, provisional: true, provisionalReason: 'canceled' as const } : item
      )),
    })),
  }
}

function runsChangedBy(step: string, before: BoardCommitState, after: BoardCommitState) {
  const known = new Set(before.runs.map(({ id }) => id))
  return {
    broughtBackByUndo: step.startsWith('Fail run') ? ['run-failing'] : [],
    broughtBackByRedo: after.runs.filter(({ id }) => !known.has(id)).map(({ id }) => id),
  }
}

describe('Undo and Redo change only what their step changed', () => {
  beforeEach(openBoard)

  it('keeps text typed in another Note after a Card was added', () => {
    const added = store().addCard('note', { x: 0, y: 900 })
    store().setCardText('note', 'TYPED')

    store().undo()
    expect(cardById(added)).toBeUndefined()
    expect(textOf('note')).toBe('TYPED')

    store().redo()
    expect(cardById(added)).toBeDefined()
    expect(textOf('note')).toBe('TYPED')
  })

  it('brings an added Card back with the text typed in it', () => {
    const added = store().addCard('note', { x: 0, y: 900 })
    store().setCardText(added, 'Typed in the new Note')

    store().undo()
    store().redo()

    expect(textOf(added)).toBe('Typed in the new Note')
  })

  it('keeps text typed between several steps', () => {
    const first = store().addCard('note', { x: 0, y: 900 })
    store().setCardText(first, 'First')
    const second = store().addCard('note', { x: 400, y: 900 })
    store().setCardText(second, 'Second')
    store().setCardText('note', 'TYPED')
    const written = board()

    store().undo()
    store().undo()
    expect(textOf('note')).toBe('TYPED')
    store().setCardText('other', 'Typed between Undo and Redo')
    store().redo()
    store().redo()

    expect(textOf('other')).toBe('Typed between Undo and Redo')
    store().setCardText('other', 'other old')
    expect(board()).toEqual(written)
  })

  it('brings a Run back with the answer that streamed into it', async () => {
    const { runId, versionId } = store().beginRun('new-ask', compiled)
    store().appendVersionText(versionId, 'Streamed answer')
    await store().finishRun(runId)
    const finished = board()

    store().undo()
    expect(store().runs.some(({ id }) => id === runId)).toBe(false)
    store().redo()

    expect(board()).toEqual(finished)
  })

  it('keeps an answer that streams while a deleted answer is restored', () => {
    store().deleteCard('failing-answer')
    store().appendVersionText('second', ' streamed')

    store().undo()

    expect(store().outputs.map(({ versions }) => versions.map(({ text }) => text))).toEqual([
      ['first old', 'second old streamed'],
      ['failing old'],
    ])
  })

  it('removes a later Highlight with its Card on Redo and restores both on Undo', () => {
    store().deleteCard('answer')
    store().undo()
    store().addHighlight({ cardId: 'answer', text: 'later', occurrence: 0 })

    store().redo()
    expect(store().highlights).toEqual([])
    store().undo()
    expect(store().highlights.map(({ text }) => text)).toEqual(['old', 'later'])
  })

  it('does not bring back a Highlight that was removed after the Card was restored', () => {
    store().deleteCard('answer')
    store().undo()
    store().removeHighlight('old-highlight')

    store().redo()
    store().undo()

    expect(cardById('answer')).toBeDefined()
    expect(store().highlights).toEqual([])
  })

  it('does not bring back another Highlight that was removed after the step', () => {
    store().addHighlight({ cardId: 'note', text: 'on the Note', occurrence: 0 })
    store().deleteCard('answer')
    store().removeHighlight(store().highlights[0]!.id)

    store().undo()

    expect(store().highlights.map(({ id }) => id)).toEqual(['old-highlight'])
  })

  it('restores the recorded list when two entries share an id', () => {
    useGraph.setState((state) => ({
      highlights: [...state.highlights, { ...state.highlights[0]!, text: 'same id' }],
    }))
    store().deleteCard('answer')

    store().undo()

    expect(store().highlights.map(({ text }) => text)).toEqual(['old', 'same id'])
  })

  it('never mixes two Cards when a step swaps their places', () => {
    store().commit('Swap Cards', (draft) => {
      const [first, second] = draft.cards
      draft.cards[0] = { ...second!, blocks: [...second!.blocks] }
      draft.cards[1] = { ...first!, blocks: [...first!.blocks] }
    }, [])
    store().addCardAssets('other', [image('attached')])

    store().undo()

    expect(store().cards.slice(0, 2)).toEqual([
      expect.objectContaining({ id: 'note' }),
      expect.objectContaining({ id: 'other' }),
    ])
    expect(cardById('note')).not.toHaveProperty('assets')
  })

  it('removes the same Connection on a second Undo after an agent Run added one behind it', () => {
    const connectionIds = () => store().connections.map(({ id }) => id)
    store().addConnection('preview', 'ask')
    store().beginRun('new-ask', { ...compiled, triggeredBy: { kind: 'agent', client: 'codex', sessionId: 'session' } })
    const connected = connectionIds()

    store().undo()
    const disconnected = connectionIds()
    expect(disconnected).toHaveLength(connected.length - 1)
    store().redo()
    expect(connectionIds()).toEqual(connected)
    store().undo()
    expect(connectionIds()).toEqual(disconnected)
  })

  it('replays the recorded items when their places no longer match the Board', () => {
    const [first, second] = [connection('first', 'note', 'answer'), connection('second', 'other', 'answer')]
    const step = entry(
      [{ op: 'remove', path: ['connections', 1] }, { op: 'remove', path: ['connections', 0] }],
      [
        { op: 'add', path: ['connections', 0], value: first },
        { op: 'add', path: ['connections', 1], value: second },
      ],
    )

    const replayed = replayStepOnLiveBoard({ ...board(), connections: [second, first] }, step, 'undo')

    expect(replayed).toEqual({ patches: step.inversePatches, entry: step })
  })

  it('replays a recorded change that has no recorded counterpart', () => {
    const step = entry([{ op: 'replace', path: ['connections', 'length'], value: 4 }], [])

    expect(replayStepOnLiveBoard(board(), step, 'undo')).toEqual({ patches: step.inversePatches, entry: step })
  })

  it('never doubles an item that is already back on the Board', () => {
    const [first, second] = [connection('first', 'note', 'answer'), connection('second', 'other', 'answer')]
    const step = replaceStep(['connections'], [first, second], [second])

    const { patches } = replayStepOnLiveBoard({ ...board(), connections: [second, first] }, step, 'undo')

    expect(patches).toEqual([{ op: 'replace', path: ['connections'], value: [first, second] }])
  })

  it('does not bring back an item that was removed after the step', () => {
    const [first, second, third] = ['first', 'second', 'third'].map((id) => connection(id, 'note', 'answer'))
    const step = replaceStep(['connections'], [first, second, third], [second, third])

    const { patches } = replayStepOnLiveBoard({ ...board(), connections: [third!] }, step, 'undo')

    expect(patches[0]!.value).toEqual([first, third])
  })

  it('does not record an item that was already gone when the step was redone', () => {
    const [first, second] = ['first', 'second'].map((id) => connection(id, 'note', 'answer'))
    const step = replaceStep(['connections'], [first, second], [second])

    const { entry: redone } = replayStepOnLiveBoard({ ...board(), connections: [second!] }, step, 'redo')

    expect(redone.inversePatches[0]!.value).toEqual([second])
  })

  it('keeps a later order when the step rewrote a list without reordering it', () => {
    const [first, second] = [connection('first', 'note', 'answer'), connection('second', 'other', 'answer')]
    const step = replaceStep(['connections'], [first, second], [{ ...first, strength: 'weak' }, { ...second }])
    const live = [second, connection('later', 'member-a', 'answer'), { ...first, strength: 'weak' as const }]

    const { patches } = replayStepOnLiveBoard({ ...board(), connections: live }, step, 'undo')

    expect(patches[0]!.value).toEqual([live[0], live[1], first])
  })

  it('keeps a later value that the step rewrote without changing it', () => {
    const [first] = store().runs
    const step = replaceStep(['runs'], [{ ...first, modIds: ['mod'] }], [{ ...first, modIds: ['mod'], status: 'done' }])
    const live = { ...first!, modIds: ['mod', 'later'], status: 'done' as const }

    const { patches } = replayStepOnLiveBoard({ ...board(), runs: [live] }, step, 'undo')

    expect(patches[0]!.value).toEqual([{ ...live, status: 'running' }])
  })

  it('never mixes a recorded value with another one that took its place later', () => {
    const [before, after, later] = [
      { id: 'recorded', name: 'Before' },
      { id: 'recorded', name: 'After' },
      { id: 'later', name: 'After' },
    ]
    const step = replaceStep(['cards', 0, 'modV2'], before, after)
    const live = { ...board(), cards: [{ ...card('mod', 'mod', 0), modV2: later }] } as unknown as BoardCommitState

    const { patches, entry: undone } = replayStepOnLiveBoard(live, step, 'undo')

    expect(patches[0]!.value).toEqual(before)
    expect(undone.forwardPatches[0]!.value).toEqual(later)
  })

  it('keeps the only row of a Matrix a row on Undo and Redo', () => {
    const rows = () => (cardById('mod')!.modV2!.state as { cells: number[][] }).cells
    const edit = (change: (state: { rows: unknown[]; cells: number[][] }) => void) => {
      const next = structuredClone(cardById('mod')!.modV2!)
      change(next.state as never)
      commitV2Mod(store(), 'mod', next, 'Edit Mod')
    }
    useGraph.setState({ cards: [card('mod', 'mod', 0, { modV2: createSeedMod('matrix') })] })
    edit((state) => { state.rows.splice(1); state.cells.splice(1) })
    const before = structuredClone(rows())
    edit((state) => { state.cells[0]![0] = 0 })
    const after = structuredClone(rows())
    expect(after).not.toEqual(before)

    store().undo()
    expect(rows()).toEqual(before)
    store().redo()
    expect(rows()).toEqual(after)
  })

  it.each([
    ['an entry without an id', [], [{ text: 'new' }]],
    ['two ids that read like one', [{ id: 'a,b' }], [{ id: 'a' }, { id: 'b' }]],
  ])('replays a list that gains %s', (_name, before, after) => {
    const step = replaceStep(['highlights'], before, after)
    const live = { ...board(), highlights: before } as unknown as BoardCommitState

    expect(replayStepOnLiveBoard(live, step, 'redo').patches[0]!.value).toEqual(after)
  })

  it('replays a list that holds an empty entry', () => {
    const step = replaceStep(['cards', 0, 'blocks'], [null], [null, null])
    const live = { ...board(), cards: [{ ...card('note', 'note', 0), blocks: [null, null] }] } as unknown as BoardCommitState

    expect(replayStepOnLiveBoard(live, step, 'undo').patches).toEqual(step.inversePatches)
  })

  it('brings an undone Run back with its Highlight after an agent Run changed the Board', () => {
    const { resultCardId } = store().beginRun('new-ask', compiled)
    store().addHighlight({ cardId: resultCardId, text: 'answer', occurrence: 0 })
    store().undo()
    store().beginRun('ask', { ...compiled, triggeredBy: { kind: 'agent', client: 'codex', sessionId: 'session' } })

    store().redo()

    expect(cardById(resultCardId)).toBeDefined()
    expect(store().highlights.map(({ text }) => text)).toEqual(['old', 'answer'])
  })

  it('never reads the content of Cards that the step did not change', () => {
    let reads = 0
    const watched = (id: string): Card => new Proxy(card(id, 'note', 0), {
      get: (target, field) => {
        if (field !== 'id') reads += 1
        return Reflect.get(target, field) as unknown
      },
    })
    const cards = Array.from({ length: 50 }, (_, index) => watched(`card-${index}`))
    const added = card('added', 'note', 0)
    const step = replaceStep(['cards'], cards, [...cards, added])

    const { patches } = replayStepOnLiveBoard({ ...board(), cards: [...cards, added] }, step, 'undo')

    expect((patches[0]!.value as Card[]).map(({ id }) => id)).toEqual(cards.map(({ id }) => id))
    expect(reads).toBe(0)
  })

  it('keeps a Highlight that was added on another Card before a deletion is redone', () => {
    store().deleteCard('answer')
    store().undo()
    store().addHighlight({ cardId: 'note', text: 'on the Note', occurrence: 0 })

    store().redo()

    expect(store().highlights.map(({ text }) => text)).toEqual(['on the Note'])
  })

  it('leaves a Card out of the Group on Redo when it was dragged out before Undo', () => {
    const groupId = store().createGroupFromSelection(['note', 'other'])!
    store().moveCard('other', { x: 5000, y: 5000 }, { recordHistory: false })

    store().undo()
    const [undone] = store().redoStack as PatchUndoEntry[]
    const recorded = undone!.forwardPatches.find(({ path }) => path.join() === 'cards')!.value as Card[]
    expect(recorded.find(({ id }) => id === 'other')).not.toHaveProperty('groupId')
    store().redo()

    expect(cardById('note')!.groupId).toBe(groupId)
    expect(cardById('other')).not.toHaveProperty('groupId')
  })

  it('keeps a later layer change', () => {
    store().addCard('note', { x: 0, y: 900 })
    store().bringCardsToFront(['note'])
    const layer = cardById('note')!.zIndex

    store().undo()

    expect(cardById('note')!.zIndex).toBe(layer)
  })

  it.each(Object.keys(steps))('%s: goes back and forward exactly when nothing else was written', (label) => {
    const before = board()
    takeStep(label)
    const after = board()
    const { broughtBackByUndo, broughtBackByRedo } = runsChangedBy(label, before, after)
    const undone = withStoppedAnswers(before, broughtBackByUndo)

    store().undo()
    expect(board()).toStrictEqual(undone)
    store().redo()
    expect(board()).toStrictEqual(withStoppedAnswers(after, broughtBackByRedo))
    store().undo()
    expect(board()).toStrictEqual(undone)
  })

  it.each(Object.keys(steps))('%s: keeps content written after the step', (label) => {
    const existing = store().cards.map(({ id }) => id)
    takeStep(label)
    const shared = existing.filter((id) => cardById(id))
    const stepChangesAnswers = label.startsWith('Start run in')

    openBoard()
    writeWithoutUndoSteps(shared, { answers: !stepChangesAnswers })
    const writtenWithoutStep = board()

    openBoard()
    takeStep(label)
    writeWithoutUndoSteps(shared, { answers: !stepChangesAnswers })
    const written = board()

    const { broughtBackByUndo, broughtBackByRedo } = runsChangedBy(label, writtenWithoutStep, written)
    const undone = withStoppedAnswers(writtenWithoutStep, broughtBackByUndo)

    store().undo()
    expect(board()).toStrictEqual(undone)
    store().redo()
    expect(board()).toStrictEqual(withStoppedAnswers(written, broughtBackByRedo))
    store().undo()
    expect(board()).toStrictEqual(undone)
  })
})
