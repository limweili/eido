import { expect, it, vi } from 'vitest'
import { runConversation } from '../src/brain/conversationRunner'
import { cancelAiRun, runCard } from '../src/brain/runEngine'
import { useGraph } from '../src/graph/store'
import type { ConversationProvenance, FollowUpMessage } from '../src/graph/types'
import { hasCard, restart, save, store, useLiveEido } from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const BOARD = 'first'
const NOTE = 'first-note'

function board() {
  const { cards, connections, outputs, runs, highlights } = store()
  const content = cards.map(({ createdBy: _createdBy, lastModifiedBy: _lastModifiedBy, ...card }) => card)
  return JSON.parse(JSON.stringify({ cards: content, connections, outputs, runs, highlights })) as unknown
}

const answers = () => store().outputs.flatMap(({ versions }) => versions.map(({ text, provisional = false }) => ({ text, provisional })))
const statuses = () => store().runs.map(({ status }) => status)
const replies = () => store().outputs.flatMap(({ versions }) => versions.flatMap(({ followUpThread }) => (
  followUpThread?.messages.filter(({ role }) => role === 'assistant').map(({ text, status }) => ({ text, status })) ?? []
)))

function addAsk(y = 0) {
  const id = store().addCard('askAi', { x: 900, y })
  store().setCardText(id, 'Name three fruits')
  return id
}

const start = (askId: string) => store().beginRun(askId, {
  text: 'Synthetic question', model: 'synthetic-model',
  usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
})

async function answer(askId: string, text: string) {
  const run = start(askId)
  store().appendVersionText(run.versionId, text, BOARD)
  await store().finishRun(run.runId, BOARD)
  return run
}

async function expectSavedAsShown() {
  await save()
  const shown = board()
  await restart()
  expect(board()).toEqual(shown)
  expect(refusedSaves).toEqual([])
}

type Ending = 'finished' | 'stopped' | 'failed'

const askTheAi = (askId: string, end: Ending, text = 'Apple, pear') => runCard(askId, {
  stream: async (_instruction: string, { onChunk }: { onChunk: (chunk: string) => void }) => {
    if (text) onChunk(text)
    if (end === 'failed') throw new Error('made-up failure')
    if (end === 'stopped') cancelAiRun(askId)
    return text
  },
} as never)

function useMadeUpAi() {
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }))
  useGraph.setState(({ settings }) => ({
    settings: { ...settings, provider: 'openrouter', apiKey: 'test-key', model: 'made-up/model' },
  }))
}

it.each<[string, Ending, string]>([
  ['a finished answer', 'finished', 'Apple, pear'],
  ['a stopped answer that kept its text', 'stopped', 'Apple, pear'],
  ['a run that failed before any text', 'failed', ''],
])('takes back %s in one Undo and brings it back in one Redo', async (_name, end, text) => {
  useMadeUpAi()
  const askId = addAsk()
  await save()
  const before = board()
  const steps = store().undoStack.length
  await askTheAi(askId, end, text)
  await save()
  const after = board()
  expect(statuses()).toEqual([{ finished: 'done', stopped: 'canceled', failed: 'failed' }[end]])
  expect(store().undoStack).toHaveLength(steps + 1)

  for (let round = 0; round < 2; round += 1) {
    store().undo()
    expect(board()).toEqual(before)
    await save()
    store().redo()
    expect(board()).toEqual(after)
    await save()
  }
  await expectSavedAsShown()
})

it('brings back the text of a failed run as a stopped answer', async () => {
  useMadeUpAi()
  const askId = addAsk()
  await save()
  const before = board()
  await askTheAi(askId, 'failed')
  const failed = board()
  expect(answers()).toEqual([])

  store().undo()
  expect(statuses()).toEqual(['canceled'])
  expect(answers()).toEqual([{ text: 'Apple, pear', provisional: true }])
  await save()
  store().undo()
  expect(board()).toEqual(before)
  store().redo()
  expect(statuses()).toEqual(['canceled'])
  expect(answers()).toEqual([{ text: 'Apple, pear', provisional: true }])
  store().redo()
  expect(board()).toEqual(failed)
  store().undo()
  await expectSavedAsShown()
})

it('takes back a new version alone and keeps the earlier answer', async () => {
  const askId = addAsk()
  await answer(askId, 'First answer')
  const first = board()
  await answer(askId, 'Second answer')
  const second = board()

  store().undo()
  expect(board()).toEqual(first)
  store().redo()
  expect(board()).toEqual(second)
  await expectSavedAsShown()
})

it('keeps the earlier version when a new version fails before any text', async () => {
  const askId = addAsk()
  await answer(askId, 'First answer')
  const first = board()
  const { runId } = start(askId)
  await store().failRun(runId, 'made-up failure', BOARD)

  store().undo()
  expect(board()).toEqual(first)
  store().redo()
  expect(statuses()).toEqual(['done', 'failed'])
  expect(answers()).toEqual([{ text: 'First answer', provisional: false }])
  await expectSavedAsShown()
})

it.each(['removes', 'keeps'])('takes back a run that failed before any text and %s its Result Card', async (result) => {
  const askId = addAsk()
  await save()
  const before = board()
  const { runId, resultCardId } = start(askId)
  await store().failRun(runId, 'plan-changed', BOARD, { cleanupEmptyResult: result === 'removes' })
  const failed = board()
  expect(hasCard(resultCardId)).toBe(result === 'keeps')

  store().undo()
  expect(board()).toEqual(before)
  store().redo()
  expect(board()).toEqual(failed)
  await expectSavedAsShown()
})

it('stops a run that Undo took back while it was still writing', async () => {
  const askId = addAsk()
  await save()
  const before = board()
  const { runId, versionId } = start(askId)
  store().appendVersionText(versionId, 'Half an', BOARD)

  store().undo()
  expect(board()).toEqual(before)
  store().appendVersionText(versionId, ' answer', BOARD)
  store().redo()
  expect(statuses()).toEqual(['canceled'])
  expect(answers()).toEqual([{ text: 'Half an', provisional: true }])
  await store().finishRun(runId, BOARD).catch(() => undefined)
  expect(statuses()).toEqual(['canceled'])
  await expectSavedAsShown()
})

it('undoes the step that the person made during a run before the run, and never restarts it', async () => {
  const askId = addAsk()
  await save()
  const before = board()
  const { runId, versionId } = start(askId)
  store().moveCard(NOTE, { x: 50, y: 60 })
  store().appendVersionText(versionId, 'Apple', BOARD)
  await store().finishRun(runId, BOARD)
  const after = board()

  store().undo()
  expect(store().cards.find(({ id }) => id === NOTE)!.position).toEqual({ x: 0, y: 0 })
  expect(statuses()).toEqual(['done'])
  store().undo()
  expect(board()).toEqual(before)
  store().redo()
  expect(statuses()).toEqual(['done'])
  store().redo()
  expect(board()).toEqual(after)
  await expectSavedAsShown()
})

it('keeps every later step when a run fails before any text after the person added a Card', async () => {
  const { runId } = start(addAsk())
  const started = store().cards.length
  const noteId = store().addCard('note', { x: 0, y: 900 })
  await store().failRun(runId, 'plan-changed', BOARD, { cleanupEmptyResult: true })

  store().undo()
  expect(statuses()).toEqual(['canceled'])
  store().undo()
  expect(hasCard(noteId)).toBe(false)
  expect(store().cards).toHaveLength(started)
  store().redo()
  store().redo()
  expect(statuses()).toEqual(['failed'])
  expect(hasCard(noteId)).toBe(true)
  await expectSavedAsShown()
})

it('offers no Redo of steps that no longer fit after a failed run removed its Result Card', async () => {
  const { runId } = start(addAsk())
  const noteId = store().addCard('note', { x: 0, y: 900 })
  store().moveCard(noteId, { x: 0, y: 1500 })
  store().undo()
  store().undo()
  await store().failRun(runId, 'plan-changed', BOARD, { cleanupEmptyResult: true })
  const failed = board()

  store().redo()
  store().redo()

  expect(board()).toEqual(failed)
  await expectSavedAsShown()
})

it.each<[Ending, string]>([['stopped', 'canceled'], ['failed', 'failed']])(
  'marks half an answer that Undo of a delete brings back after its run was %s',
  async (end, reason) => {
    const { runId, versionId, resultCardId } = start(addAsk())
    store().appendVersionText(versionId, 'Half', BOARD)
    store().deleteCard(resultCardId)
    await (end === 'stopped' ? store().cancelRun(runId, BOARD) : store().failRun(runId, 'made-up failure', BOARD))
    const deleted = board()

    store().undo()
    expect(statuses()).toEqual([reason])
    expect(store().outputs[0]!.versions[0]).toMatchObject({ text: 'Half', provisional: true, provisionalReason: reason })
    const returned = board()
    store().redo()
    expect(board()).toEqual(deleted)
    store().undo()
    expect(board()).toEqual(returned)
    await expectSavedAsShown()
  },
)

it('never marks an answer that was on the Board before the Undo', async () => {
  const askId = addAsk()
  const { runId } = await answer(askId, 'Good answer')
  useGraph.setState(({ runs }) => ({
    runs: runs.map((run) => run.id === runId ? { ...run, status: 'canceled' as const } : run),
  }))
  const { id: outputId, versions } = store().outputs[0]!
  store().setVersionAccepted(outputId, versions[0]!.id, true)

  store().undo()
  store().redo()

  expect(answers()).toEqual([{ text: 'Good answer', provisional: false }])
})

it('lets a run go on when Undo brings back its deleted Result', async () => {
  const { runId, versionId, resultCardId } = start(addAsk())
  store().appendVersionText(versionId, 'Half', BOARD)
  store().deleteCard(resultCardId)

  store().undo()
  expect(statuses()).toEqual(['running'])
  store().appendVersionText(versionId, ' and more', BOARD)
  await store().finishRun(runId, BOARD)

  expect(answers()).toEqual([{ text: 'Half and more', provisional: false }])
  await expectSavedAsShown()
})

it.each<Ending>(['finished', 'stopped', 'failed'])('adds no step for a run that an agent started and that was %s', async (end) => {
  const askId = addAsk()
  const { runId, versionId } = store().beginRun(askId, {
    text: 'Synthetic question', model: 'synthetic-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
    triggeredBy: { kind: 'agent', client: 'codex', sessionId: 'agent-session' },
  })
  store().appendVersionText(versionId, 'Apple', BOARD)
  store().moveCard(NOTE, { x: 10, y: 20 })
  const steps = store().undoStack.length
  if (end === 'finished') await store().finishRun(runId, BOARD)
  if (end === 'stopped') await store().cancelRun(runId, BOARD)
  if (end === 'failed') await store().failRun(runId, 'made-up failure', BOARD)

  expect(statuses()).toEqual([{ finished: 'done', stopped: 'canceled', failed: 'failed' }[end]])
  expect(store().undoStack.length).toBeLessThanOrEqual(steps)
  expect(store().undoStack.map((step) => 'label' in step && step.label)).not.toContain('Fail run')
})

it('keeps a Redo that was waiting when an answer ends', async () => {
  const { runId, versionId } = start(addAsk())
  store().moveCard(NOTE, { x: 10, y: 20 })
  store().undo()
  store().appendVersionText(versionId, 'Apple', BOARD)
  await store().finishRun(runId, BOARD)

  store().redo()

  expect(store().cards.find(({ id }) => id === NOTE)!.position).toEqual({ x: 10, y: 20 })
  expect(answers()).toEqual([{ text: 'Apple', provisional: false }])
})

it('takes back two runs that went on at the same time one by one', async () => {
  const [left, right] = [addAsk(), addAsk(2000)]
  await save()
  const before = board()
  const [first, second] = [start(left), start(right)]
  store().appendVersionText(second.versionId, 'Second', BOARD)
  store().appendVersionText(first.versionId, 'First', BOARD)
  await store().finishRun(first.runId, BOARD)
  await store().finishRun(second.runId, BOARD)
  const after = board()

  store().undo()
  expect(answers()).toEqual([{ text: 'First', provisional: false }])
  store().undo()
  expect(board()).toEqual(before)
  store().redo()
  store().redo()
  expect(board()).toEqual(after)
  await expectSavedAsShown()
})

const message = (role: FollowUpMessage['role'], id: string, text = ''): FollowUpMessage => ({
  id, role, text, createdAt: '2026-07-19T00:00:00.000Z', status: role === 'user' ? 'complete' : 'streaming',
})

async function askFollowUp(versionId: string, id: string) {
  await store().beginFollowUpTurn(versionId, message('user', `${id}-user`, 'Why?'), message('assistant', id))
}

it('takes back a follow-up with its reply in one Undo', async () => {
  const { versionId } = await answer(addAsk(), 'Apple')
  await save()
  const before = board()
  await askFollowUp(versionId, 'reply')
  store().appendFollowUpChunk(versionId, 'reply', 'Because')
  store().finishFollowUpMessage(versionId, 'reply', 'complete')
  const after = board()

  store().undo()
  expect(board()).toEqual(before)
  store().redo()
  expect(board()).toEqual(after)
  await expectSavedAsShown()
})

it('stops a follow-up that Undo took back while its reply was being written', async () => {
  const { versionId } = await answer(addAsk(), 'Apple')
  await askFollowUp(versionId, 'reply')
  store().appendFollowUpChunk(versionId, 'reply', 'Bec')

  store().undo()
  store().redo()

  expect(replies()).toEqual([{ text: 'Bec', status: 'stopped' }])
  await expectSavedAsShown()
})

it('lets a reply go on when Undo and Redo change something else in its answer', async () => {
  const { versionId, outputId } = await answer(addAsk(), 'Apple')
  await askFollowUp(versionId, 'reply')
  store().setVersionAccepted(outputId, versionId, true)

  store().undo()
  expect(replies()).toEqual([{ text: '', status: 'streaming' }])
  store().redo()
  store().appendFollowUpChunk(versionId, 'reply', 'Because')
  store().finishFollowUpMessage(versionId, 'reply', 'complete')

  expect(replies()).toEqual([{ text: 'Because', status: 'complete' }])
  expect(store().outputs[0]!.versions[0]!.accepted).toBe(true)
})

it('adds no Undo step for a follow-up that was never sent', async () => {
  const { versionId } = await answer(addAsk(), 'Apple')
  const before = board()
  const steps = store().undoStack.length
  await askFollowUp(versionId, 'reply')
  expect(store().undoStack).toHaveLength(steps + 1)
  store().moveCard(NOTE, { x: 10, y: 20 })
  store().undo()
  store().discardUnsentFollowUp(versionId, 'reply-user', 'reply')

  expect(board()).toEqual(before)
  expect(store().undoStack).toHaveLength(steps)
  store().redo()
  expect(store().cards.find(({ id }) => id === NOTE)!.position).toEqual({ x: 10, y: 20 })
  await askFollowUp(versionId, 'later')
  store().moveCard(NOTE, { x: 50, y: 60 })
  store().discardUnsentFollowUp(versionId, 'later-user', 'later')
  store().undo()
  expect(replies()).toEqual([{ text: '', status: 'stopped' }])
})

const conversation: ConversationProvenance = {
  settings: { topic: 'Fruit', style: 'debate', turnsPerParticipant: 1 },
  participants: [], sharedContext: [], topLevelMods: [], turns: [],
}

function startConversation(askId: string) {
  const { runId, versionId } = store().beginConversationRun(askId, {
    model: store().settings.model, provider: store().settings.provider,
    usedCardIds: [], usedConnectionIds: [], conversation,
  })
  return {
    next: () => store().continueConversationRun(askId, versionId, conversation),
    say: (id: string, streaming = false) => {
      store().updateConversationProvenance(runId, {
        sharedContext: [{ cardId: NOTE, label: id, text: id }],
      })
      store().appendTranscriptMessage(versionId, { id, speakerKind: 'participant', speakerName: 'AI', text: id, streaming: true })
      if (!streaming) store().finishTranscriptMessage(versionId, id)
      store().recordConversationTurn(runId, { speakerName: 'AI', participantCardId: askId, currentTurn: 1, totalTurns: 1, instruction: id })
    },
    end: (ending: Ending) => ({
      finished: () => store().finishConversationRun(runId),
      stopped: () => store().cancelConversationRun(runId),
      failed: () => store().failConversationRun(runId, 'made-up failure'),
    })[ending](),
  }
}

const ENDINGS: Ending[] = ['finished', 'stopped', 'failed']

it.each(ENDINGS.flatMap((first) => ENDINGS.map((later) => ({ first, later }))))(
  'takes back each round of a conversation whole, $first and then $later',
  async ({ first, later }) => {
    const askId = addAsk()
    await save()
    const states = [board()]
    const { next, say, end } = startConversation(askId)
    say('one')
    await end(first)
    states.push(board())
    next()
    say('two')
    await end('finished')
    states.push(board())
    next()
    say('three')
    store().moveCard(NOTE, { x: 10, y: 20 })
    say('four')
    await end(later)
    const last = board()
    await save()

    for (let round = 0; round < 2; round += 1) {
      store().undo()
      expect(answers()[0]!.text).toContain('four')
      for (const state of [...states].reverse()) {
        store().undo()
        expect(board()).toEqual(state)
        await save()
      }
      for (const state of states.slice(1)) {
        store().redo()
        expect(board()).toEqual(state)
      }
      store().redo()
      store().redo()
      expect(board()).toEqual(last)
    }
    await expectSavedAsShown()
  },
)

it('stops a round that Undo took back while it was being written, and keeps its text for Redo', async () => {
  const { next, say, end } = startConversation(addAsk())
  say('one')
  await end('finished')
  const first = board()
  next()
  say('two', true)

  store().undo()
  expect(board()).toEqual(first)
  store().redo()

  expect(statuses()).toEqual(['canceled'])
  expect(store().outputs[0]!.versions[0]).toMatchObject({ provisional: true, provisionalReason: 'canceled' })
  expect(store().outputs[0]!.versions[0]!.transcript?.map(({ id, streaming }) => ({ id, streaming })))
    .toEqual([{ id: 'one', streaming: false }, { id: 'two', streaming: false }])
  store().undo()
  expect(board()).toEqual(first)
  store().redo()
  await expectSavedAsShown()
})

it('keeps what the person changed in an answer after the round that Undo takes back', async () => {
  const { next, say, end } = startConversation(addAsk())
  say('one')
  await end('finished')
  next()
  say('two')
  await end('finished')
  const { id: outputId, versions } = store().outputs[0]!
  const versionId = versions[0]!.id
  store().dismissSourceChanges(versionId, 'seen')

  store().undo()

  expect(store().outputs.find(({ id }) => id === outputId)!.versions[0]).toMatchObject({
    sourceChangeDismissedSignature: 'seen', transcript: [{ id: 'one' }],
  })
})

const askAConversation = (askId: string, during: (turn: number) => void, continueInVersionId?: string) => {
  let turn = 0
  return runConversation(askId, {
    rounds: 2,
    ...(continueInVersionId ? { continueInVersionId } : {}),
    stream: async (_instruction, { onChunk }) => {
      turn += 1
      onChunk(`Answer ${turn}`)
      during(turn)
      return `Answer ${turn}`
    },
  })
}

function addConversation() {
  useGraph.setState(({ settings }) => ({
    settings: { ...settings, apiKey: 'synthetic', model: 'synthetic', models: ['synthetic'] },
  }))
  const id = store().addCard('conversation', { x: 0, y: 500 })
  const speaker = store().addCard('askAi', { x: 500, y: 500 })
  store().setCardTitle(speaker, 'One')
  store().addConnection(speaker, id)
  return id
}

it('leaves no run when the person deletes the Result of a conversation and takes back both steps', async () => {
  const id = addConversation()
  await save()
  const before = board()
  await askAConversation(id, (turn) => {
    if (turn === 2) store().deleteCard(store().cards.find(({ kind }) => kind === 'result')!.id)
  })
  expect(statuses()).toEqual(['canceled'])

  store().undo()
  expect(statuses()).toEqual(['canceled'])
  expect(store().outputs[0]!.versions[0]).toMatchObject({ provisional: true, provisionalReason: 'canceled' })
  await save()
  store().undo()

  expect(board()).toEqual(before)
  await expectSavedAsShown()
})

it('leaves an earlier conversation as it was when Undo takes back Continue during an answer', async () => {
  const id = addConversation()
  await askAConversation(id, () => undefined)
  await save()
  const first = board()
  await askAConversation(id, (turn) => {
    if (turn === 2) store().undo()
  }, store().outputs[0]!.versions[0]!.id)

  expect(board()).toEqual(first)
  store().redo()
  expect(statuses()).toEqual(['canceled'])
  expect(store().outputs[0]!.versions[0]).toMatchObject({ provisional: true, provisionalReason: 'canceled' })
  await expectSavedAsShown()
})

it.each([3, 11, 58, 211, 947])('never restarts a run or loses an answer in mixed steps, order %i', async (order) => {
  let state = order * 48_271
  const next = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647
    return state % limit
  }
  const asks = [addAsk(), addAsk(2000)]
  const open: { runId: string; versionId: string }[] = []
  const running = () => store().runs.filter(({ status }) => status === 'running').map(({ id }) => id)
  const startOne = () => {
    const askId = asks[next(2)]!
    if (hasCard(askId)) open.push(start(askId))
  }
  const steps: (() => unknown)[] = [
    startOne,
    startOne,
    () => open.length && store().appendVersionText(open[next(open.length)]!.versionId, `text ${next(1000)} `, BOARD),
    () => open.length && store().finishRun(open.splice(next(open.length), 1)[0]!.runId, BOARD).catch(() => undefined),
    () => open.length && store().cancelRun(open.splice(next(open.length), 1)[0]!.runId, BOARD).catch(() => undefined),
    () => open.length && store().failRun(open.splice(next(open.length), 1)[0]!.runId, 'made-up failure', BOARD, { cleanupEmptyResult: next(2) === 0 }).catch(() => undefined),
    () => store().addCard('note', { x: 0, y: next(4000) }),
    () => store().moveCard(NOTE, { x: next(900), y: next(900) }),
    () => save(),
  ]
  const replay = (direction: 'undo' | 'redo') => {
    const before = new Set(running())
    store()[direction]()
    expect(running().filter((id) => !before.has(id))).toEqual([])
  }
  for (let step = 0; step < 40; step += 1) {
    const choice = next(12)
    if (choice < 2) replay('undo')
    else if (choice < 3) replay('redo')
    else await steps[choice - 3]!()
  }
  for (const { runId } of open.splice(0)) await store().cancelRun(runId, BOARD).catch(() => undefined)
  await save()
  const last = board()
  const count = store().undoStack.length
  for (let step = 0; step < count; step += 1) replay('undo')
  await save()
  for (let step = 0; step < count; step += 1) replay('redo')
  expect(board()).toEqual(last)
  await expectSavedAsShown()
})
