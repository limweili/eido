import { expect, it } from 'vitest'
import { isAgentUndoEntry } from '../src/graph/commitFunnel'
import { useGraph } from '../src/graph/store'
import {
  agentAddsNote,
  agentEdits,
  agentInCard,
  agentStampsMod,
  expectSavedAndKeptAfterRestart,
  hasCard,
  modInstances,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

useLiveEido()

const NOTE = 'first-note'

const cardById = (id: string) => store().cards.find((card) => card.id === id)
const textOf = (id: string) => cardById(id)?.blocks[0]?.text
const undoLabels = () => store().undoStack.map((entry) => 'label' in entry ? entry.label : entry.action.type)

function board() {
  const { cards, connections, outputs, runs, highlights, highlightTags } = store()
  const content = cards.map(({ createdBy: _createdBy, lastModifiedBy: _lastModifiedBy, ...card }) => card)
  return JSON.parse(JSON.stringify({ cards: content, connections, outputs, runs, highlights, highlightTags })) as unknown
}

const note = (body: string, x = 4000) => ['card.create', { kind: 'note', body, position: { x, y: 0 } }] as const

async function twoNotes() {
  const other = store().addCard('note', { x: 1500, y: 0 })
  store().setCardText(other, 'Synthetic other Note')
  return other
}

async function answered() {
  const askId = store().addCard('askAi', { x: 0, y: 1200 })
  const run = store().beginRun(askId, {
    text: 'Synthetic question', model: 'synthetic-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
  store().appendVersionText(run.versionId, 'Synthetic answer', 'first')
  await store().finishRun(run.runId, 'first')
  store().addHighlight({ cardId: run.resultCardId, text: 'answer', occurrence: 0 })
  return { askId, resultId: run.resultCardId }
}

const CHANGES: [string, () => Promise<() => Promise<unknown>>][] = [
  ['an added Card', async () => () => agentInCard(note('Synthetic agent Note'))],
  ['an edited Card', async () => () => agentInCard(['card.update-content', { cardId: NOTE, body: 'Agent text' }])],
  ['a moved and resized Card', async () => () => agentInCard(['cards.arrange', {
    frames: [{ card: { cardId: NOTE }, position: { x: 700, y: 800 }, size: { width: 500, height: 400 } }],
  }])],
  ['a coloured Card', async () => () => agentInCard(['card.set-identity', {
    card: { cardId: NOTE }, identity: { preset: 'mint', fill: 'soft' },
  }])],
  ['a new Connection', async () => {
    const other = await twoNotes()
    const { askId } = await answered()
    return () => agentInCard(
      ['connection.create', { from: { cardId: NOTE }, to: { cardId: askId } }],
      ['connection.create', { from: { cardId: other }, to: { cardId: askId } }],
    )
  }],
  ['a changed and a deleted Connection', async () => {
    const other = await twoNotes()
    const { askId } = await answered()
    store().addConnection(NOTE, askId)
    store().addConnection(other, askId)
    const [first, second] = store().connections.filter(({ to }) => to.cardId === askId).map(({ id }) => id)
    return () => agentInCard(
      ['connection.update-meaning', { connectionId: first!, strength: 'weak', reason: 'Agent reason' }],
      ['connection.delete', { connectionId: second! }],
    )
  }],
  ['a deleted Card with its Connection', async () => {
    const other = await twoNotes()
    const { askId } = await answered()
    store().addConnection(NOTE, askId)
    store().addConnection(other, askId)
    return () => agentInCard(['card.delete', { cardId: NOTE }])
  }],
  ['a deleted Result with its answer and highlight', async () => {
    const { resultId } = await answered()
    await twoNotes()
    return () => agentInCard(['card.delete', { cardId: resultId }])
  }],
  ['a new Group around a Card', async () => () => agentInCard(
    ['card.create', { kind: 'group', groupTitle: 'Agent Group', compressionPrompt: 'Synthetic instruction', position: { x: -100, y: -100 } }],
  )],
  ['a changed stacking order', async () => {
    await twoNotes()
    return () => agentInCard(['cards.reorder-layer', { cards: [{ cardId: NOTE }], direction: 'front' }])
  }],
  ['several changes in one call', async () => {
    const other = await twoNotes()
    return () => agentInCard(
      note('Synthetic agent Note'),
      ['card.update-content', { cardId: NOTE, body: 'Agent text' }],
      ['card.delete', { cardId: other }],
    )
  }],
  ['a stamped Mod', async () => () => agentStampsMod('first', 900)],
  ['a deleted Mod', async () => {
    const id = store().addModFromLibrary('builtin-mod-slider', { x: 0, y: 900 })!
    return () => agentEdits('mod', 'delete', id, '--idea', 'first')
  }],
  ['a Card added with the eido command', async () => () => agentAddsNote('first')],
]

it.each(CHANGES)('undoes and redoes %s in one step', async (_name, prepare) => {
  const change = await prepare()
  await save()
  const before = board()
  const mods = await modInstances()
  const steps = store().undoStack.length
  await change()
  const after = board()
  const modsAfter = await modInstances()
  expect(after).not.toEqual(before)
  expect(store().undoStack).toHaveLength(steps + 1)

  store().undo()
  expect(board()).toEqual(before)
  await save()
  expect(await modInstances()).toEqual(mods)

  store().redo()
  expect(board()).toEqual(after)
  await save()
  expect(await modInstances()).toEqual(modsAfter)

  store().undo()
  expect(board()).toEqual(before)
  if (hasCard(NOTE)) await expectSavedAndKeptAfterRestart()
})

const agentCreatesLibraryMod = (id: string) => agentEdits('mod', 'template', 'create', id, '--spec', JSON.stringify({
  version: 1, kind: 'switch', title: 'SYNTHETIC LENS', identity: 'mint', treatment: null,
  state: { items: [{ label: 'SKEPTICAL', on: true, frame: 'Challenge every claim.' }] },
}))

it('adds no step when an agent changes another Board or only a Mod Template', async () => {
  store().setCardHeaderColor(NOTE, '#aabbcc')
  store().setCardText(NOTE, 'Typed')
  await save()

  await agentAddsNote('second')
  await agentCreatesLibraryMod('template-1')

  expect(store().undoStack).toEqual([])
})

it.each<[string, () => Promise<unknown>]>([
  ['adds a Card to another Board', () => agentAddsNote('second')],
  ['adds a library Mod', () => agentCreatesLibraryMod('template-2')],
  ['deletes the library Mod that a Card came from', () => (
    agentEdits('mod', 'template', 'delete', 'template-1', '--template-version', '1')
  )],
])('undoes and redoes every new Card of the person after an agent %s', async (_name, change) => {
  await agentCreatesLibraryMod('template-1')
  const boards = [board()]
  for (const step of [
    () => store().addModFromLibrary('template-1', { x: 0, y: 900 }),
    () => store().addCard('note', { x: 0, y: 1800 }),
    () => store().duplicateCard(NOTE),
    () => store().moveCard(NOTE, { x: 50, y: 60 }),
  ]) {
    step()
    boards.push(board())
  }
  await save()
  store().undo()
  store().undo()
  await save()

  await change()

  expect(board()).toEqual(boards[2])
  store().redo()
  store().redo()
  expect(board()).toEqual(boards[4])
  for (const earlier of boards.slice(0, -1).reverse()) {
    store().undo()
    expect(board()).toEqual(earlier)
    await save()
  }
  for (const later of boards.slice(1)) {
    store().redo()
    expect(board()).toEqual(later)
    await save()
  }
  await expectSavedAndKeptAfterRestart()
})

it('undoes the last change first when the person and an agent take turns', async () => {
  const start = board()
  store().moveCard(NOTE, { x: 50, y: 60 })
  await agentInCard(['cards.arrange', { frames: [{ card: { cardId: NOTE }, position: { x: 700, y: 800 } }] }])
  store().moveCard(NOTE, { x: 90, y: 95 })
  await agentInCard(['card.delete', { cardId: NOTE }])
  expect(undoLabels()).toEqual(['Move card', 'Agent change', 'Move card', 'Agent change'])

  const positions = store().undoStack.map(() => {
    store().undo()
    return cardById(NOTE)?.position
  })
  expect(positions).toEqual([{ x: 90, y: 95 }, { x: 700, y: 800 }, { x: 50, y: 60 }, { x: 0, y: 0 }])
  expect(board()).toEqual(start)

  store().redo()
  store().redo()
  store().redo()
  expect(cardById(NOTE)?.position).toEqual({ x: 90, y: 95 })
  store().redo()
  expect(hasCard(NOTE)).toBe(false)
})

it('keeps an agent Card that the person typed in, with its Connection, and removes the rest', async () => {
  const askId = store().addCard('askAi', { x: 0, y: 1200 })
  const [typedIn, untouched] = await agentInCard(
    note('Agent one'),
    note('Agent two', 6000),
    ['connection.create', { from: { createdByCommandId: 'call-0' }, to: { cardId: askId } }],
  )
  store().setCardText(typedIn!, 'Agent one, and what I added')

  store().undo()

  expect(textOf(typedIn!)).toBe('Agent one, and what I added')
  expect(store().connections.map(({ from }) => from.cardId)).toEqual([typedIn])
  expect(hasCard(untouched!)).toBe(false)
  store().redo()
  expect(textOf(typedIn!)).toBe('Agent one, and what I added')
  expect(hasCard(untouched!)).toBe(true)
  store().undo()
  expect(textOf(typedIn!)).toBe('Agent one, and what I added')
  expect(hasCard(untouched!)).toBe(false)
  await expectSavedAndKeptAfterRestart()
})

it('keeps text the person typed over an agent edit and reverses the other edits of that step', async () => {
  const other = await twoNotes()
  await agentInCard(
    ['card.update-content', { cardId: NOTE, body: 'Agent text' }],
    ['card.set-identity', { card: { cardId: NOTE }, identity: { preset: 'mint', fill: 'soft' } }],
    ['card.update-content', { cardId: other, body: 'Agent other text' }],
  )
  store().setCardText(NOTE, 'Agent text, corrected by me')

  store().undo()
  expect(textOf(NOTE)).toBe('Agent text, corrected by me')
  expect(cardById(NOTE)?.headerColor).toBeUndefined()
  expect(textOf(other)).toBe('Synthetic other Note')

  store().redo()
  store().undo()
  expect(textOf(NOTE)).toBe('Agent text, corrected by me')
  await expectSavedAndKeptAfterRestart()
})

it('uses the press only for the agent step when the person typed over all of it', async () => {
  const added = store().addCard('note', { x: 1500, y: 0 })
  await agentInCard(['card.update-content', { cardId: added, body: 'Agent text' }])
  store().setCardText(added, 'Mine')

  store().undo()

  expect(textOf(added)).toBe('Mine')
  expect(undoLabels()).toEqual(['Create card'])
  expect(store().redoStack).toEqual([])
})

it.each<[string, (cardId: string) => void]>([
  ['typed in', (cardId) => store().setCardText(cardId, 'Mine')],
  ['highlighted', (cardId) => { store().addHighlight({ cardId, text: 'agent', occurrence: 0 }) }],
])('says why Undo changes nothing when the person %s the agent Card, until the next press', async (_name, change) => {
  store().addCard('note', { x: 1500, y: 0 })
  const [first] = await agentInCard(note('Synthetic agent Note'))
  change(first!)

  store().undo()
  const said = store().undoNoticeId
  expect(said).toBeTruthy()

  store().undo()
  expect(store().undoNoticeId).toBeNull()
  store().redo()
  expect(store().undoNoticeId).toBeNull()

  const [second] = await agentInCard(note('Synthetic agent Note', 6000))
  change(second!)
  store().undo()
  expect(store().undoNoticeId).toBeTruthy()
  expect(store().undoNoticeId).not.toBe(said)
  store().redo()
  expect(store().undoNoticeId).toBeNull()
})

it('says why Redo changes nothing, and nothing on another Board', async () => {
  await agentInCard(['card.delete', { cardId: NOTE }])
  store().undo()
  expect(store().undoNoticeId).toBeNull()
  store().setCardText(NOTE, 'Typed after Undo')

  store().redo()
  expect(store().undoNoticeId).toBeTruthy()

  await store().loadIdea('second')
  expect(store().undoNoticeId).toBeNull()
})

it('says nothing when Undo keeps one Card of the agent and removes another', async () => {
  const [typedIn] = await agentInCard(note('Agent one'), note('Agent two', 6000))
  store().setCardText(typedIn!, 'Mine')

  store().undo()

  expect(store().undoNoticeId).toBeNull()
})

it('still brings back a Card the person deleted before the agent step that they typed over', async () => {
  const deleted = await twoNotes()
  store().deleteCard(deleted)
  const [added] = await agentInCard(note('Synthetic agent Note'))
  store().setCardText(added!, 'Mine')

  store().undo()
  store().undo()

  expect(textOf(added!)).toBe('Mine')
  expect(textOf(deleted)).toBe('Synthetic other Note')
  await expectSavedAndKeptAfterRestart()
})

it('keeps an agent Card that the person highlighted', async () => {
  const [added] = await agentInCard(note('Synthetic agent Note'))
  store().addHighlight({ cardId: added!, text: 'agent', occurrence: 0 })

  store().undo()

  expect(hasCard(added!)).toBe(true)
  expect(store().highlights).toHaveLength(1)
})

it('removes an agent Card that the app only measured, previewed or moved', async () => {
  const link = 'https://example.studio/'
  const [added] = await agentInCard(note(`See ${link}`))
  store().ensureNoteLinkPreview(added!, link)
  store().setLinkPreview(added!, { url: link, status: 'ready', title: 'Example' })
  store().growCardForAttachmentPanels(added!, ['previews'])
  store().bringCardsToFront([added!])
  store().moveCard(added!, { x: 4100, y: 50 })
  store().undo()
  store().select({ kind: 'card', id: added! })
  const shown = cardById(added!)

  store().undo()

  expect(hasCard(added!)).toBe(false)
  expect(store().selection).toBeNull()
  store().redo()
  expect(cardById(added!)).toEqual(shown)
})

it('does not bring back a Card on Redo with text the person never saw, or delete one they typed in', async () => {
  await agentInCard(['card.delete', { cardId: NOTE }])
  store().undo()
  store().setCardText(NOTE, 'Typed after Undo')

  store().redo()

  expect(textOf(NOTE)).toBe('Typed after Undo')
})

it('keeps what the person changes while an agent change is on its way', async () => {
  const change = agentInCard(note('Synthetic agent Note'), ['card.update-content', { cardId: NOTE, body: 'Agent text' }])
  const mine = store().addCard('note', { x: 1500, y: 0 })
  store().setCardText(mine, 'Mine')
  const [added] = await change
  expect(textOf(NOTE)).toBe('Agent text')

  store().undo()

  expect(hasCard(added!)).toBe(false)
  expect(textOf(NOTE)).toBe('Synthetic first-note')
  expect(textOf(mine)).toBe('Mine')
  await expectSavedAndKeptAfterRestart()
})

it('keeps an agent step after another tool starts an answer on the Board', async () => {
  const askId = store().addCard('askAi', { x: 0, y: 1200 })
  const [added] = await agentInCard(note('Synthetic agent Note'))
  store().beginRun(askId, {
    text: 'Synthetic question', model: 'synthetic-model', usedCardIds: [askId], usedConnectionIds: [], modIds: [],
    appliedMods: [], triggeredBy: { kind: 'agent', client: 'codex', sessionId: 'agent-session' },
  })

  store().undo()

  expect(hasCard(added!)).toBe(false)
  expect(store().outputs).toHaveLength(1)
})

it('keeps an agent step when an answer that another tool started fails', async () => {
  const askId = store().addCard('askAi', { x: 0, y: 1200 })
  const start = (by: object) => store().beginRun(askId, {
    text: 'Synthetic question', model: 'synthetic-model', usedCardIds: [askId], usedConnectionIds: [], modIds: [],
    appliedMods: [], ...by,
  })
  const first = start({})
  store().appendVersionText(first.versionId, 'Synthetic answer', 'first')
  await store().finishRun(first.runId, 'first')
  const second = start({ triggeredBy: { kind: 'agent', client: 'codex', sessionId: 'agent-session' } })
  store().appendVersionText(second.versionId, 'Synthetic second answer', 'first')
  const [added] = await agentInCard(
    note('Synthetic agent Note'),
    ['output.choose-version', { outputId: first.outputId, versionId: first.versionId }],
  )
  await store().failRun(second.runId, 'Synthetic failure', 'first')

  store().undo()

  expect(hasCard(added!)).toBe(false)
  expect(store().outputs[0]).toMatchObject({ chosenVersionId: first.versionId, versions: [{ id: first.versionId }] })
  await expectSavedAndKeptAfterRestart()
})

it('redoes a move on the same Card when Redo of an earlier agent delete keeps a Card', async () => {
  const other = await twoNotes()
  await agentInCard(['card.delete', { cardId: NOTE }])
  store().moveCard(other, { x: 1700, y: 0 })
  store().undo()
  store().undo()
  store().setCardText(NOTE, 'Typed after Undo')

  store().redo()
  store().redo()

  expect(textOf(NOTE)).toBe('Typed after Undo')
  expect(cardById(NOTE)?.position).toEqual({ x: 0, y: 0 })
  expect(cardById(other)?.position).toEqual({ x: 1700, y: 0 })
})

it.each(['note', 'group'] as const)('redoes a move on the same Card after Undo kept an agent %s', async (kind) => {
  store().deleteCard(store().addCard('note', { x: -900, y: 0 }))
  const [first] = await agentInCard(kind === 'note'
    ? note('Synthetic first', 600)
    : ['card.create', { kind, groupTitle: 'Agent Group', compressionPrompt: 'Synthetic', position: { x: 3000, y: 3000 } }])
  const [second] = await agentInCard(note('Synthetic second', 1600))
  store().moveCard(second!, { x: 3100, y: 3100 })
  for (const id of [first!, second!]) store().setCardTitle(id, 'Mine')
  const before = board()

  while (store().undoStack.length) store().undo()
  while (store().redoStack.length) store().redo()

  expect(board()).toEqual(before)
  await expectSavedAndKeptAfterRestart()
})

it.each([5, 17, 29])('returns to the same Board after Undo and Redo of everything, with typing and highlights, order %i', async (order) => {
  let state = order * 48_271
  const next = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647
    return state % limit
  }
  const agentCards: string[] = []
  for (let step = 1; step <= 24; step += 1) {
    const cards = store().cards
    const card = cards[next(cards.length)] ?? cards[0]
    const position = { x: next(3000), y: next(3000) }
    const choice = next(10)
    if (choice < 1 || !card) store().addCard('note', position)
    else if (choice < 2) store().deleteCard(card.id)
    else if (choice < 4) store().moveCard(card.id, position)
    else if (choice < 6) agentCards.push(...await agentInCard(note(`Agent ${step}`, position.x)))
    else if (choice < 7) agentCards.push(...await agentInCard(
      ['card.create', { kind: 'group', groupTitle: `Group ${step}`, compressionPrompt: 'Synthetic', position }],
    ))
    else if (choice < 8) await agentInCard(['cards.arrange', { frames: [{ card: { cardId: card.id }, position }] }])
    else if (choice < 9) store().addHighlight({ cardId: card.id, text: 'Agent', occurrence: 0 })
    else store().setCardTitle(card.id, `Mine ${step}`)
  }
  for (const id of agentCards.filter((_id, index) => index % 2)) {
    if (hasCard(id)) store().setCardTitle(id, 'Mine')
  }
  const places = () => Object.fromEntries(store().cards.map(({ id, title, position, groupId }) => (
    [id, { title, position, groupId }]
  )))
  const before = places()

  while (store().undoStack.length) store().undo()
  await save()
  while (store().redoStack.length) store().redo()

  expect(places()).toEqual(before)
  await save()
  await expectSavedAndKeptAfterRestart()
})

type Places = Record<'alone' | 'other' | 'member' | 'group', string>

const STEPS_BEFORE_AN_AGENT: [string, (cards: Places) => unknown][] = [
  ['deletes a Card', ({ alone }) => store().deleteCard(alone)],
  ['deletes a Group', ({ group }) => store().deleteCard(group)],
  ['creates a Group', ({ alone, other }) => store().createGroupFromSelection([alone, other])],
  ['takes a Card out of a Group', ({ member }) => store().removeCardFromGroup(member)],
  ['puts a Card in a Group', ({ alone, group }) => store().addCardToGroup(alone, group)],
]

it.each(STEPS_BEFORE_AN_AGENT)('undoes and redoes each step in order when the person %s before agent changes', async (_name, change) => {
  const [alone, other, member, second] = [3000, 3400, 0, 400].map((x) => (
    store().addCard('note', { x, y: 1000 })
  )) as [string, string, string, string]
  const group = store().createGroupFromSelection([member, second])!
  expect(group).toBeDefined()
  await save()
  const boards = [board()]
  const step = async (edit: () => unknown) => {
    await edit()
    await save()
    boards.push(board())
  }

  await step(() => store().setCardSize(NOTE, { width: 500, height: 300 }))
  await step(() => change({ alone, other, member, group }))
  await step(() => agentInCard(note('Synthetic agent Note', 6000)))
  await step(() => agentInCard(['cards.arrange', {
    frames: [{ card: { cardId: hasCard(group) ? group : NOTE }, position: { x: 0, y: 9000 } }],
  }]))

  for (const before of boards.slice(0, -1).reverse()) {
    store().undo()
    expect(board()).toEqual(before)
  }
  for (const after of boards.slice(1)) {
    store().redo()
    expect(board()).toEqual(after)
  }
  await expectSavedAndKeptAfterRestart()
})

it('tells the canvas what Undo changed and closes the Connection editor', async () => {
  const [added] = await agentInCard(note('Synthetic agent Note'))
  useGraph.setState({ connectionEditorId: 'synthetic-connection' })

  store().undo()

  expect(store().lastBoardChange).toMatchObject({ source: 'undo', change: { cards: { removed: [added] } } })
  expect(store().connectionEditorId).toBeNull()
})

it('keeps the last 100 steps', async () => {
  for (let step = 0; step < 100; step += 1) store().moveCard(NOTE, { x: step + 1, y: 0 })
  await agentInCard(note('Synthetic agent Note'))
  expect(undoLabels()).toHaveLength(100)
  expect(undoLabels().at(-1)).toBe('Agent change')

  useGraph.setState({ redoStack: store().undoStack.slice(0, -1).concat(store().undoStack.slice(0, 1)) })
  store().undo()
  expect(store().redoStack).toHaveLength(100)
  expect(isAgentUndoEntry(store().redoStack.at(-1)!)).toBe(true)
})

it.each([3, 58, 211, 947])('returns to every earlier Board with Undo and Redo after mixed changes, order %i', async (order) => {
  let state = order * 48_271
  const next = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647
    return state % limit
  }
  const boards = [board()]
  for (let step = 1; step <= 14; step += 1) {
    const others = store().cards.filter(({ id }) => id !== NOTE)
    const card = others[next(Math.max(1, others.length))]
    const position = { x: next(3000), y: next(3000) }
    const choice = next(9)
    if (choice < 2 || !card) store().addCard(choice ? 'note' : 'group', position)
    else if (choice < 3) store().deleteCard(card.id)
    else if (choice < 4) store().moveCard(card.id, position)
    else if (choice < 6) await agentInCard(note(`Agent ${step}`, position.x))
    else if (choice < 7) await agentInCard(['card.delete', { cardId: card.id }])
    else if (choice < 8) await agentInCard(['cards.arrange', { frames: [{ card: { cardId: card.id }, position }] }])
    else await agentInCard(['card.update-content', card.kind === 'group'
      ? { cardId: card.id, groupTitle: `Agent title ${step}` }
      : { cardId: card.id, body: `Agent text ${step}` }])
    if (store().undoStack.length === boards.length) boards.push(board())
    else boards[boards.length - 1] = board()
  }
  expect(store().undoStack).toHaveLength(boards.length - 1)

  for (const expected of boards.slice(0, -1).reverse()) {
    store().undo()
    expect(board()).toEqual(expected)
  }
  for (const expected of boards.slice(1)) {
    store().redo()
    expect(board()).toEqual(expected)
  }
  store().undo()
  store().undo()
  await expectSavedAndKeptAfterRestart()
})
