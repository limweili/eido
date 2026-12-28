import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { followUpImagesNotSent } from '../src/brain/followUpImagesNotSent'
import { createProfileRendererPersistence } from '../src/graph/profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../src/graph/store'
import { captureCurrentProfileRendererCommitState } from '../src/graph/store/profileCapture'
import type { Card, Connection, SavedBoard } from '../src/graph/types'
import { GUI_PROFILE_PROJECTION_VERSION } from '../src/persistence/profileGuiProjection'
import { PROFILE_CONTRACT_VERSIONS, type ProfileSnapshot } from '../src/persistence/profileServiceContract'
import type { InstalledProfileBridge, RendererProfileProjection } from './profileBridgeContract'
import { acquireSqliteProfileOwner, type SqliteProfileOwnerCoordinator } from './sqliteProfileOwnerCoordinator'

const AT = '2026-07-19T00:00:00.000Z'
const PROFILE_ID = 'profile-undo-after-agent'

let root: string
let owner: SqliteProfileOwnerCoordinator
let generation = 0
let revision = 1

const store = () => useGraph.getState()

function cardOf(id: string, kind: Card['kind'], x: number): Card {
  return { id, kind, position: { x, y: 0 }, blocks: [{ id: `${id}-block`, text: `Synthetic ${id}` }] }
}

function boardOf(): SavedBoard {
  return {
    version: 1,
    cards: [
      cardOf('ask', 'askAi', 0),
      cardOf('note', 'note', 900),
      cardOf('other-ask', 'askAi', 1800),
      cardOf('other-note', 'note', 2700),
    ],
    connections: [],
    outputs: [],
    runs: [],
    intentLog: [],
    updatedAt: AT,
  }
}

function emptyProfile(): ProfileSnapshot {
  return {
    profileId: PROFILE_ID,
    revision: 1,
    versions: PROFILE_CONTRACT_VERSIONS,
    activeIdeaId: 'first',
    ideas: [{ id: 'first', name: 'first', createdAt: AT, updatedAt: AT, lastOpenedAt: AT }],
    boards: { first: boardOf() },
    modTemplates: [],
    modInstances: [],
    profileSettings: [],
    migrationLedger: [],
    recoveryPoints: [],
    compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
  } as ProfileSnapshot
}

async function savedProfile(): Promise<ProfileSnapshot> {
  const snapshot = await owner.snapshot()
  if (!snapshot.ok) throw new Error(snapshot.message)
  return snapshot.value
}

const savedBoard = async () => (await savedProfile()).boards.first!

function bridgeTo(profileOwner: SqliteProfileOwnerCoordinator): InstalledProfileBridge {
  return {
    hydrate: async () => {
      const snapshot = await savedProfile()
      revision = snapshot.revision
      return {
        ok: true,
        value: { intentActorId: 'actor-owner', snapshot, acknowledgement: { epoch: `epoch-${revision}`, revision } },
      }
    },
    ackHydration: async (epoch: string, acknowledged: number) => (
      { ok: true, value: { acknowledged: true, epoch, revision: acknowledged } }
    ),
    commitGuiProjection: async (projection: RendererProfileProjection) => {
      generation += 1
      const committed = await profileOwner.commitGuiProjection({
        generation,
        expectedRevision: revision,
        clientTxnId: `txn-${generation}`,
        idempotencyKey: `key-${generation}`,
        committedAt: new Date().toISOString(),
        context: { trustedActorId: 'actor-owner', ordinaryNewIdeas: [] },
        projection: { ...structuredClone(projection), profileId: PROFILE_ID, profileSettings: [] },
      })
      if (!committed.ok) return committed
      revision = committed.value.revision
      return { ok: true, value: { generation, revision, durable: true, dirty: false } }
    },
    flush: async () => ({ ok: true, value: { generation, revision } }),
  } as unknown as InstalledProfileBridge
}

let persistence: ReturnType<typeof createProfileRendererPersistence>

async function openProfile() {
  resetGraphPersistenceForTests()
  persistence = createProfileRendererPersistence(bridgeTo(owner))
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await store().hydrate()
  expect(store().profileStartupState).toBe('ready')
}

beforeEach(async () => {
  resetGraphPersistenceForTests()
  root = mkdtempSync(path.join(tmpdir(), 'eido-undo-after-agent-'))
  const acquired = acquireSqliteProfileOwner({
    databasePath: path.join(root, 'profile.sqlite'),
    seed: emptyProfile(),
    automaticRecoveryPoints: false,
  })
  if (!acquired.ok) throw new Error(acquired.message)
  owner = acquired.value
  await openProfile()
})

afterEach(async () => {
  resetGraphPersistenceForTests()
  await owner.close()
  rmSync(root, { recursive: true, force: true })
})

const cardIds = () => store().cards.map(({ id }) => id)
const connectionIds = () => store().connections.map(({ id }) => id)
const cardById = (id: string) => store().cards.find((card) => card.id === id)

function startRun(by: 'user' | 'agent', askId = 'ask') {
  return store().beginRun(askId, {
    text: 'Synthetic instruction',
    model: 'synthetic-model',
    usedCardIds: [askId],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
    ...(by === 'agent'
      ? { triggeredBy: { kind: 'agent' as const, client: 'codex', sessionId: 'agent-session' } }
      : {}),
  })
}

async function ask(by: 'user' | 'agent', askId = 'ask') {
  const run = startRun(by, askId)
  store().appendVersionText(run.versionId, `Answer for the ${by}`, 'first')
  await store().finishRun(run.runId, 'first')
  return run
}

async function agentEdits(edit: (board: SavedBoard) => Partial<SavedBoard>) {
  await persistence.beginAuthoritativeMutation(captureCurrentProfileRendererCommitState())
  const { revision: expectedRevision, ideas, boards } = await savedProfile()
  const board = boards.first!
  generation += 1
  const committed = await owner.commitGuiProjection({
    generation,
    expectedRevision,
    clientTxnId: `agent-txn-${generation}`,
    idempotencyKey: `agent-key-${generation}`,
    committedAt: new Date().toISOString(),
    context: { trustedActorId: 'actor-owner', ordinaryNewIdeas: [] },
    projection: {
      projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
      profileId: PROFILE_ID,
      activeIdeaId: 'first',
      ideas,
      boardReplacements: { first: { ...board, ...edit(board) } },
      userModTemplates: [],
      profileSettings: [],
      newModOrigins: {},
    },
  })
  if (!committed.ok) throw new Error(committed.message)
  revision = committed.value.revision
  expect(persistence.applyAuthoritativeSnapshot(await savedProfile()).status).toBe('applied')
  await persistence.finishAuthoritativeMutation()
}

const agentAddsNote = () => agentEdits(({ cards }) => ({
  cards: [...cards, cardOf('agent-note', 'note', 4000)],
}))

const agentDeletes = (...ids: string[]) => agentEdits(({ cards, connections, outputs }) => ({
  cards: cards.filter(({ id }) => !ids.includes(id)).map(({ groupId, ...card }) => (
    groupId === undefined || ids.includes(groupId) ? card : { ...card, groupId }
  )),
  connections: connections.filter(({ from, to }) => !ids.includes(from.cardId) && !ids.includes(to.cardId)),
  outputs: outputs.filter(({ resultCardId }) => !ids.includes(resultCardId)),
}))

function drag(...moves: { id: string; position: Card['position'] }[]) {
  const beforeDrag = store().cards
  store().moveCards(moves, { recordHistory: false })
  store().recordCardStructuralChange('moveCard', beforeDrag, store().cards)
}

const group: Card = {
  ...cardOf('group', 'group', 800), title: 'Group', position: { x: 800, y: 2900 }, size: { width: 900, height: 700 },
}

const layoutOf = (id: string) => {
  const { position, size, groupId } = cardById(id)!
  return { position, size, groupId }
}

async function expectBoardToReachDisk() {
  await persistence.flush()
  store().setCardHeaderColor('ask', '#aabbcc')
  await persistence.flush()
  const saved = await savedBoard()
  expect(saved.cards.find(({ id }) => id === 'ask')?.headerColor).toBe('#aabbcc')
  expect(saved.cards.map(({ id }) => id)).toEqual(cardIds())
  expect(saved.connections.map(({ id }) => id)).toEqual(connectionIds())
  expect(store().saveState).toBe('saved')
}

function connect(from: string, to: string) {
  const before = new Set(connectionIds())
  expect(store().addConnection(from, to)).toBe(true)
  return connectionIds().filter((id) => !before.has(id))
}

function undoAll() {
  while (store().undoStack.length) store().undo()
}

it('keeps the Result and every answer when an agent asked again and the user presses Undo twice', async () => {
  const mine = await ask('user')
  const agents = await ask('agent')
  expect(agents.resultCardId).toBe(mine.resultCardId)

  store().undo()
  store().undo()

  expect(cardIds()).toContain(mine.resultCardId)
  expect(store().outputs[0]).toMatchObject({
    chosenVersionId: agents.versionId,
    versions: [{ id: mine.versionId }, { id: agents.versionId }],
  })
  await expectBoardToReachDisk()
})

it('removes only the Result of the undone Ask when Cards moved in the list before an agent Run', async () => {
  const mine = startRun('user')
  store().deleteCard('note')
  const kept = store().addCard('note', { x: 6000, y: 0 })
  startRun('agent', 'other-ask')

  undoAll()

  expect(cardIds()).toContain(kept)
  expect(cardIds()).not.toContain(mine.resultCardId)
  await expectBoardToReachDisk()
})

it('undoes a move on the same Card after an agent deleted an earlier Card', async () => {
  store().moveCard('other-note', { x: 3300, y: 500 })
  await agentDeletes('note')

  store().undo()
  expect(cardIds()).toEqual(['ask', 'note', 'other-ask', 'other-note'])
  expect(cardById('other-note')?.position).toEqual({ x: 3300, y: 500 })
  store().undo()

  expect(cardById('other-note')?.position).toEqual({ x: 2700, y: 0 })
  await expectBoardToReachDisk()
})

it('keeps Undo working after an agent deletes a Result that has several answers', async () => {
  await ask('user', 'other-ask')
  const first = await ask('user')
  await ask('user')
  await agentDeletes(first.resultCardId)

  undoAll()

  expect(cardIds()).toEqual(['ask', 'note', 'other-ask', 'other-note'])
  await expectBoardToReachDisk()
})

it('does not redo a Connection to a Card that an agent deleted', async () => {
  connect('note', 'ask')
  store().undo()
  await agentDeletes('note')

  store().redo()

  expect(store().connections).toEqual([])
  await expectBoardToReachDisk()
})

it('does not put a Card back into a Group that an agent deleted', async () => {
  await agentEdits(({ cards }) => ({
    cards: [
      ...cards.map((card) => card.id === 'note' ? { ...card, groupId: 'group' } : card),
      { ...cardOf('group', 'group', 800), title: 'Group', size: { width: 600, height: 600 } },
    ],
  }))
  store().removeCardFromGroup('note')
  await agentDeletes('group')

  store().undo()

  expect(cardById('note')?.groupId).toBeUndefined()
  await expectBoardToReachDisk()
})

it('does not redo half of a drag when one of its Cards cannot come back', async () => {
  const added = store().addCard('note', { x: 6000, y: 0 })
  drag(
    { id: added, position: { x: 6000, y: 900 } },
    { id: 'note', position: { x: 900, y: 900 } },
  )
  store().undo()
  store().undo()
  await agentAddsNote()

  store().redo()
  store().redo()

  expect(cardIds()).not.toContain(added)
  expect(cardById('note')?.position).toEqual({ x: 900, y: 0 })
  await expectBoardToReachDisk()
})

it('removes the same Connection on a second Undo after an agent changed the list around it', async () => {
  const link = (id: string, from: string, to: string): Connection => ({
    id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds',
  })
  await agentEdits(() => ({ connections: [link('agent-first', 'note', 'other-ask')] }))
  const [mine] = connect('note', 'ask')
  await agentEdits(({ connections }) => ({
    connections: [...connections.slice(1), link('agent-last', 'other-note', 'ask')],
  }))

  const steps = [[mine, 'agent-last'], ['agent-first', mine], ['agent-first'], []]
  expect(connectionIds()).toEqual(steps[0])
  for (const ids of steps.slice(1)) {
    store().undo()
    expect(connectionIds()).toEqual(ids)
  }
  for (const ids of steps.slice(0, -1).reverse()) {
    store().redo()
    expect(connectionIds()).toEqual(ids)
  }
  store().undo()
  store().undo()
  expect(connectionIds()).toEqual(['agent-first'])
  await expectBoardToReachDisk()
})

it('undoes and redoes a drag after an agent changed another Card', async () => {
  drag({ id: 'note', position: { x: 900, y: 3000 } })
  await agentEdits(({ cards }) => ({
    cards: cards.map((card) => card.id === 'other-note' ? { ...card, position: { x: 8000, y: 0 } } : card),
  }))

  store().undo()
  expect(cardById('note')?.position).toEqual({ x: 900, y: 3000 })
  expect(cardById('other-note')?.position).toEqual({ x: 2700, y: 0 })
  store().undo()
  expect(cardById('note')?.position).toEqual({ x: 900, y: 0 })
  store().redo()
  expect(cardById('note')?.position).toEqual({ x: 900, y: 3000 })
  store().redo()
  expect(cardById('other-note')?.position).toEqual({ x: 8000, y: 0 })
  await expectBoardToReachDisk()
})

it('keeps a dragged Card in the Group the user added it to after an agent moved that Group', async () => {
  await agentEdits(({ cards }) => ({ cards: [...cards, { ...group, position: { x: 5000, y: 5000 } }] }))
  drag({ id: 'note', position: { x: 900, y: 3000 } })
  store().addCardToGroup('note', 'group')
  const grouped = layoutOf('note')
  expect(grouped).toMatchObject({ position: { x: 900, y: 3000 }, groupId: 'group' })
  const groupLayout = layoutOf('group')
  await agentEdits(({ cards }) => ({
    cards: cards.map((card) => card.id === 'group'
      ? { ...card, position: { x: 4000, y: 2500 }, size: { width: 6000, height: 6000 } }
      : card),
  }))

  store().undo()
  expect(layoutOf('note')).toEqual(grouped)
  expect(layoutOf('group')).toEqual(groupLayout)
  store().redo()
  expect(layoutOf('note')).toEqual(grouped)
  await expectBoardToReachDisk()
})

it.each<[string, Partial<Card>]>([
  ['put the Card in a Group', { groupId: 'group' }],
  ['resized the Card', { size: { width: 700, height: 500 } }],
])('undoes a drag after the agent step that %s', async (_change, layout) => {
  drag({ id: 'note', position: { x: 900, y: 3000 } })
  await agentEdits(({ cards }) => ({
    cards: [...cards.map((card) => card.id === 'note' ? { ...card, ...layout } : card), group],
  }))
  const fromAgent = layoutOf('note')
  expect(fromAgent).toMatchObject({ position: { x: 900, y: 3000 }, ...layout })

  store().undo()
  expect(layoutOf('note')).toEqual({ position: { x: 900, y: 3000 }, size: undefined, groupId: undefined })
  store().undo()
  expect(layoutOf('note')).toEqual({ position: { x: 900, y: 0 }, size: undefined, groupId: undefined })
  store().redo()
  store().redo()
  expect(layoutOf('note')).toEqual(fromAgent)
  await expectBoardToReachDisk()
})

it('undoes the agent step before a later move of the user', async () => {
  drag({ id: 'note', position: { x: 900, y: 3000 } })
  store().moveCards([
    { id: 'note', position: { x: 910, y: 3000 } },
    { id: 'other-note', position: { x: 2710, y: 0 } },
  ])
  await agentEdits(({ cards }) => ({
    cards: cards.map((card) => card.id === 'other-note' ? { ...card, position: { x: 8000, y: 0 } } : card),
  }))

  store().undo()
  expect(cardById('note')?.position).toEqual({ x: 910, y: 3000 })
  expect(cardById('other-note')?.position).toEqual({ x: 2710, y: 0 })
  store().undo()

  expect(cardById('note')?.position).toEqual({ x: 900, y: 3000 })
  expect(cardById('other-note')?.position).toEqual({ x: 2700, y: 0 })
  await expectBoardToReachDisk()
})

it('redoes every undone Connection after an agent Run started in the open app', async () => {
  const first = connect('note', 'ask')
  const second = connect('other-note', 'ask')
  store().undo()
  store().undo()
  startRun('agent', 'other-ask')

  store().redo()
  store().redo()

  expect(connectionIds()).toEqual(expect.arrayContaining([...first, ...second]))
  await expectBoardToReachDisk()
})

it('keeps the images not sent of each question apart, and forgets those of a question that was not sent', async () => {
  const { versionId } = await ask('user')
  const resultId = store().outputs[0]!.resultCardId
  const message = { text: 'What is on it?', createdAt: AT, status: 'complete' as const }
  const question = (id: string, names: string[]) => store().beginFollowUpTurn(
    versionId, { ...message, id, role: 'user' }, { ...message, id: `${id}-answer`, text: '', role: 'assistant', status: 'streaming' }, names,
  )
  const names = (id: string) => followUpImagesNotSent(cardById(resultId), { id })
  await question('declined', ['zero.png'])
  store().discardUnsentFollowUp(versionId, 'declined', 'declined-answer')
  expect(cardById(resultId)).not.toHaveProperty('meta')
  await question('question-1', ['one.png'])
  store().finishFollowUpMessage(versionId, 'question-1-answer', 'complete')
  await question('question-2', [])
  store().finishFollowUpMessage(versionId, 'question-2-answer', 'complete')
  await question('question-3', ['three.png'])
  store().discardUnsentFollowUp(versionId, 'question-3', 'question-3-answer')
  expect(['question-1', 'question-2', 'question-3'].map(names)).toEqual([['one.png'], undefined, undefined])
  expect(JSON.stringify(cardById(resultId))).not.toContain('three.png')
  await expectBoardToReachDisk()
})

it.each([[[]], [['photo.png']]])('takes back a follow-up question, and moves no Card, after an agent edit when the images not sent are %j', async (names) => {
  const { versionId } = await ask('user')
  const resultId = store().outputs[0]!.resultCardId
  drag({ id: resultId, position: { x: 300, y: 600 } })
  const message = { text: 'What is on it?', createdAt: AT, status: 'complete' as const }
  await store().beginFollowUpTurn(
    versionId, { ...message, id: 'question', role: 'user' }, { ...message, id: 'answer', role: 'assistant', status: 'streaming' }, names,
  )
  store().finishFollowUpMessage(versionId, 'answer', 'complete')
  expect(followUpImagesNotSent(cardById(resultId), { id: 'question' })).toEqual(names.length ? names : undefined)
  await persistence.flush()
  await agentAddsNote()

  store().undo()
  store().undo()
  store().undo()
  expect(store().outputs[0]!.versions[0]!.followUpThread).toBeUndefined()
  expect(cardById(resultId)!.position).toEqual({ x: 300, y: 600 })
  expect(cardById(resultId)).not.toHaveProperty('meta')
  await expectBoardToReachDisk()
})

it('keeps a broken-off follow-up answer and the names of its images not sent after a restart', async () => {
  const { versionId } = await ask('user')
  const resultId = store().outputs[0]!.resultCardId
  const message = { text: 'What is on it?', createdAt: AT, status: 'complete' as const }
  const question = { ...message, id: 'question', role: 'user' as const }
  await store().beginFollowUpTurn(
    versionId, question,
    { ...message, id: 'answer', role: 'assistant', text: 'Half an ', status: 'streaming' }, ['photo.png'],
  )
  store().finishFollowUpMessage(versionId, 'answer', 'failed')
  await persistence.flush()
  await openProfile()

  expect(store().outputs[0]!.versions[0]!.followUpThread!.messages).toMatchObject([
    { id: 'question', status: 'complete' }, { id: 'answer', text: 'Half an ', status: 'failed' },
  ])
  expect(followUpImagesNotSent(cardById(resultId), question)).toEqual(['photo.png'])
})
