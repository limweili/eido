import { expect, it, vi } from 'vitest'
import { readAskV3State } from '../src/brain/askMode'
import { cancelAskV3Run, runInlineAnswer, runInlineChain, runInlineChat } from '../src/brain/askV3Runner'
import { runGroupCompression } from '../src/brain/runEngine'
import { UNDO_RING_LIMIT } from '../src/graph/commitFunnel'
import { chosenVersion } from '../src/graph/graphHelpers'
import { useGraph } from '../src/graph/store'
import { SEND_TAKEN_BACK, newSend } from '../src/graph/store/askSends'
import { shared } from '../src/graph/store/sharedState'
import { agentAddsNote, expectSavedAndKeptAfterRestart, hasCard, restart, save, savedProfile, store, useLiveEido } from './fixtures/liveEido'
import { request, requests, useStreamedAnswers, writing } from './fixtures/streamedAnswers'

const { refusedSaves } = useLiveEido()
useStreamedAnswers()

const NOTE = 'first-note'
const MODEL = 'made-up/model'

function addAsk(text = 'Name three fruits', x = 900) {
  const id = store().addCard('askAi', { x, y: 0 })
  store().setCardText(id, text)
  return id
}

const metaOf = (askId: string) => store().graph().cardById(askId)?.meta
const room = (askId: string) => readAskV3State(metaOf(askId))
const messages = (askId: string) => room(askId).versions.flatMap((version) => version.messages)
const texts = (askId: string) => messages(askId).map(({ text }) => text)
const steps = () => store().undoStack.length

const shown = (askId: string, text: string) => vi.waitFor(() => expect(texts(askId)).toContain(text))

async function answerNext(outcome: Promise<unknown>, text: string) {
  const { send, end } = await request(requests.length)
  send(text)
  end()
  return outcome
}

it('takes back a Send with its question and answer in one step, and Redo brings both back', async () => {
  const askId = addAsk()
  await save()
  const meta = metaOf(askId)
  const before = steps()
  expect(await answerNext(runInlineAnswer(askId, 'Name three fruits', MODEL), 'Pear, plum, fig')).toBe('done')
  expect(steps()).toBe(before + 1)
  const sent = room(askId)
  expect(texts(askId)).toEqual(['Name three fruits', 'Pear, plum, fig'])

  store().undo()
  expect(metaOf(askId)).toEqual(meta)
  expect(store().graph().cardById(askId)?.blocks[0]?.text).toBe('Name three fruits')

  store().redo()
  expect(room(askId)).toEqual(sent)
  expect(requests).toHaveLength(1)
  await save()
  expect(refusedSaves).toEqual([])
  await expectSavedAndKeptAfterRestart()
  expect(texts(askId)).toEqual(['Name three fruits', 'Pear, plum, fig'])
})

it('takes back only the last of two Sends, with the answer details of the first', async () => {
  const askId = addAsk()
  await answerNext(runInlineAnswer(askId, 'Name three fruits', MODEL), 'Pear, plum, fig')
  const first = room(askId)
  store().addConnection(NOTE, askId)
  await answerNext(runInlineChat(askId, 'And a fourth?', MODEL), 'Apple')
  expect(texts(askId)).toEqual(['Name three fruits', 'Pear, plum, fig', 'And a fourth?', 'Apple'])

  store().undo()
  expect(room(askId)).toEqual(first)
  store().redo()
  expect(texts(askId)).toEqual(['Name three fruits', 'Pear, plum, fig', 'And a fourth?', 'Apple'])
})

it('goes back to the Version that was shown before the Send', async () => {
  const askId = addAsk()
  await answerNext(runInlineAnswer(askId, 'Name three fruits', MODEL), 'Pear, plum, fig')
  const first = room(askId)
  await answerNext(runInlineAnswer(askId, 'Name three fruits', MODEL, { newVersion: true }), 'Lime, kiwi, date')
  const second = room(askId)
  expect(second.versions).toHaveLength(2)

  store().undo()
  expect(room(askId).versions).toEqual(first.versions)
  expect(room(askId).activeVersionId).toBe(first.activeVersionId)
  store().redo()
  expect(room(askId)).toEqual(second)
})

it('keeps the order of steps when the answer ends after a later change', async () => {
  const askId = addAsk()
  const before = steps()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { send, end } = await request(0)
  const noteId = store().addCard('note', { x: 0, y: 900 })
  expect(steps()).toBe(before + 2)
  send('Pear')
  end()
  expect(await outcome).toBe('done')
  expect(steps()).toBe(before + 2)

  store().undo()
  expect(store().graph().cardById(noteId)).toBeUndefined()
  expect(texts(askId)).toEqual(['Name three fruits', 'Pear'])
  store().undo()
  expect(texts(askId)).toEqual([])
})

it.each([false, true])('stops the request of a Send that Undo takes back, with Redo before it ended: %s', async (redo) => {
  const askId = addAsk()
  const before = steps()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { signal, send } = await request(0)
  send('Half')
  await shown(askId, 'Half')

  store().undo()
  expect(signal.aborted).toBe(true)
  if (redo) store().redo()
  expect(await outcome).toBe('canceled')
  if (!redo) {
    expect(texts(askId)).toEqual([])
    expect(steps()).toBe(before)
    store().redo()
  }
  expect(messages(askId).slice(-1)[0]).toMatchObject({ text: 'Half', streaming: false, provisional: true })
  expect(steps()).toBe(before + 1)
  await save()
  expect(requests).toHaveLength(1)
  expect(refusedSaves).toEqual([])
})

it('sends nothing when Undo comes before the request', async () => {
  const askId = addAsk()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  await vi.waitFor(() => expect(messages(askId).length).toBeGreaterThan(0))
  store().undo()
  expect(await outcome).toBe('canceled')
  expect(requests).toHaveLength(0)
  expect(texts(askId)).toEqual([])
})

it('can be sent again after Undo', async () => {
  const askId = addAsk()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  await request(0)
  store().undo()
  expect(await outcome).toBe('canceled')
  expect(await answerNext(runInlineAnswer(askId, 'Name three fruits', MODEL), 'Pear')).toBe('done')
  expect(texts(askId)).toEqual(['Name three fruits', 'Pear'])
})

function addChain() {
  const first = addAsk('Name a fruit')
  const last = addAsk('Describe it', 1800)
  store().addConnection(first, last)
  return { first, last }
}

it('takes back a whole Chain in one step', async () => {
  const { first, last } = addChain()
  const before = steps()
  const outcome = runInlineChain(last)
  const one = await request(0)
  one.send('Pear')
  one.end()
  const two = await request(1)
  two.send('Green')
  two.end()
  expect(await outcome).toBe('done')
  expect(steps()).toBe(before + 1)
  const sent = [room(first), room(last)]

  store().undo()
  expect([texts(first), texts(last)]).toEqual([[], []])
  store().redo()
  expect([room(first), room(last)]).toEqual(sent)
  expect(requests).toHaveLength(2)
})

it('starts no later Card of a Chain that Undo takes back', async () => {
  const { first, last } = addChain()
  const outcome = runInlineChain(last)
  const { signal, send } = await request(0)
  send('Pe')
  await shown(first, 'Pe')
  store().undo()
  expect(signal.aborted).toBe(true)
  expect(await outcome).toBe('canceled')
  store().redo()
  await save()
  expect(requests).toHaveLength(1)
  expect(texts(last)).toEqual([])
})

it.each([1, 2])('asks nothing again when Undo comes %i times while a Chain waits for the Card before it', async (times) => {
  const { first, last } = addChain()
  const before = steps()
  const firstOutcome = runInlineChain(first)
  const { signal, send, end } = await request(0)
  send('Pe')
  await shown(first, 'Pe')
  const lastOutcome = runInlineChain(last)
  expect(steps()).toBe(before + 2)

  for (let press = 0; press < times; press += 1) store().undo()
  expect(steps()).toBe(before + 2 - times)
  expect(store().undoNoticeId).toBeNull()
  expect(await lastOutcome).toBe('canceled')
  expect(signal.aborted).toBe(times === 2)
  if (times === 1) end()
  expect(await firstOutcome).toBe(times === 1 ? 'done' : 'canceled')
  expect(texts(first)).toEqual(times === 1 ? ['Name a fruit', 'Pe'] : [])
  expect(texts(last)).toEqual([])
  expect(steps()).toBe(before + 2 - times)
  await save()
  expect(requests).toHaveLength(1)
  expect(refusedSaves).toEqual([])
})

it.each(['Stop', 'Undo'] as const)('leaves no step, and gives Redo back, after %s of a waiting Chain that wrote nothing', async (how) => {
  const { first, last } = addChain()
  const firstOutcome = runInlineChain(first)
  const { end, send } = await request(0)
  store().addCard('note', { x: 0, y: 900 })
  store().undo()
  const { undoStack, redoStack } = store()
  expect(redoStack).toHaveLength(1)
  const lastOutcome = runInlineChain(last)
  expect(store().redoStack).toEqual([])
  if (how === 'Undo') store().undo()
  else cancelAskV3Run(last)
  expect(await lastOutcome).toBe('canceled')
  expect([store().undoStack, store().redoStack]).toEqual([undoStack, redoStack])
  send('Pear')
  end()
  expect(await firstOutcome).toBe('done')
  expect(requests).toHaveLength(1)
})

it('takes back only the last of two Sends that answer at the same time on different Cards', async () => {
  const [one, two] = [addAsk('Name a fruit'), addAsk('Name a tree', 1800)]
  const firstOutcome = runInlineAnswer(one, 'Name a fruit', MODEL)
  const first = await request(0)
  const secondOutcome = runInlineAnswer(two, 'Name a tree', MODEL)
  const second = await request(1)
  store().undo()
  expect([first.signal.aborted, second.signal.aborted]).toEqual([false, true])
  expect(await secondOutcome).toBe('canceled')
  first.send('Pear')
  first.end()
  expect(await firstOutcome).toBe('done')
  expect([texts(one), texts(two)]).toEqual([['Name a fruit', 'Pear'], []])
})

it('keeps a Send that is older than the steps Eido can undo', async () => {
  const askId = addAsk()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { signal, send, end } = await request(0)
  for (let index = 0; index < UNDO_RING_LIMIT; index += 1) store().addCard('note', { x: index * 300, y: 900 })
  send('Pear')
  end()
  expect(await outcome).toBe('done')
  expect(steps()).toBe(UNDO_RING_LIMIT)
  undoTo(0)
  expect(signal.aborted).toBe(false)
  expect(texts(askId)).toEqual(['Name three fruits', 'Pear'])
})

function connectCompacted(groupId: string, askId: string) {
  store().addConnection(groupId, askId)
  const connection = store().connections.find(({ from, to }) => from.cardId === groupId && to.cardId === askId)!
  store().setConnectionGroupMode(connection.id, 'compress')
}

function askWithGroup() {
  const groupId = store().createGroupFromSelection([NOTE, store().addCard('note', { x: 0, y: 900 })])!
  store().setCardText(NOTE, 'A long made-up note about fruit')
  const askId = addAsk()
  connectCompacted(groupId, askId)
  return askId
}

it('makes one step of a Send that first shortens a Group, and keeps the finished summary on Undo', async () => {
  const askId = askWithGroup()
  const before = steps()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const summary = await request(0)
  summary.send('Short fruit note')
  summary.end()
  const answer = await request(1)
  answer.send('Pear')
  answer.end()
  expect(await outcome).toBe('done')
  expect(steps()).toBe(before + 1)

  store().undo()
  expect(texts(askId)).toEqual([])
  expect(JSON.stringify(store().outputs)).toContain('Short fruit note')
  store().redo()
  await save()
  expect(refusedSaves).toEqual([])
  expect(requests).toHaveLength(2)
})

it.each(['Undo', 'Stop'] as const)('ends the Group summary of a Send on %s and asks for no answer', async (how) => {
  const askId = askWithGroup()
  const before = steps()
  const { outputs, runs } = store()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { signal, send } = await request(0)
  send('Half')
  await writing('Half')
  if (how === 'Undo') store().undo()
  else cancelAskV3Run(askId)

  expect(signal.aborted).toBe(true)
  expect(await outcome).toBe('canceled')
  await save()
  expect(requests).toHaveLength(1)
  expect(store().runs.filter(({ status }) => status === 'running')).toEqual([])
  if (how === 'Undo') {
    expect(steps()).toBe(before)
    expect([store().outputs, store().runs]).toEqual([outputs, runs])
  } else {
    expect(steps()).toBe(before + 1)
    expect(JSON.stringify(store().outputs)).toContain('Half')
  }
  expect(refusedSaves).toEqual([])
})

it('says so when there is nothing left to take back', async () => {
  const askId = addAsk()
  await answerNext(runInlineAnswer(askId, 'Name three fruits', MODEL), 'Pear')
  store().updateAskV3State(askId, (state) => ({ ...state, versions: [], activeVersionId: undefined }))
  const before = steps()
  const notice = store().undoNoticeId
  store().undo()
  expect(store().undoNoticeId).not.toBe(notice)
  expect(store().undoNoticeWords).toBe('undoKeptLaterEdit')
  expect(steps()).toBe(before - 1)
  expect(store().redoStack).toEqual([])
})

async function compactedBefore(times: number) {
  const askId = askWithGroup()
  const groupId = store().cards.find(({ kind }) => kind === 'group')!.id
  const counts: number[] = []
  for (let index = 0; index < times; index += 1) {
    store().setCardText(NOTE, `Made-up note about fruit ${index}`)
    counts.push(steps())
    await answerNext(runGroupCompression(groupId), `Summary ${index}`)
  }
  store().setCardText(NOTE, 'The last made-up note about fruit')
  return { askId, stepsBefore: counts.at(-1)! }
}

const summaries = () => store().outputs.map(({ versions, chosenVersionId }) => ({
  texts: versions.map(({ text }) => text),
  chosen: versions.find(({ id }) => id === chosenVersionId)?.text,
}))

const undoTo = (count: number) => { while (steps() > count) store().undo() }
const redoAll = () => { while (store().redoStack.length) store().redo() }

it.each([
  ['the only one', 1, ['New summary']],
  ['one of two', 2, ['Summary 0', 'New summary']],
] as const)('keeps the newer summary of a Send when Undo takes back an older Compact: %s', async (_name, times, left) => {
  const { askId, stepsBefore } = await compactedBefore(times)
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  for (const [index, text] of ['New summary', 'Pear'].entries()) {
    const { send, end } = await request(times + index)
    send(text)
    end()
  }
  expect(await outcome).toBe('done')
  const all = summaries()
  expect(all).toEqual([{ texts: [...Array.from({ length: times }, (_, index) => `Summary ${index}`), 'New summary'], chosen: 'New summary' }])

  for (let round = 0; round < 2; round += 1) {
    undoTo(stepsBefore)
    expect(summaries()).toEqual([{ texts: left, chosen: 'New summary' }])
    redoAll()
    expect(summaries()).toEqual(all)
  }
  await save()
  expect(requests).toHaveLength(times + 2)
  expect(refusedSaves).toEqual([])
})

it('shows the summary from before the Send when Undo stops a new one', async () => {
  const { askId } = await compactedBefore(1)
  const { outputs, runs } = store()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  ;(await request(requests.length)).send('Half')
  await writing('Half')
  store().undo()
  expect(await outcome).toBe('canceled')
  expect([store().outputs, store().runs]).toEqual([outputs, runs])
})

it.each([1, 2])('brings no unfinished summary back after quick Undos past older Compacts: %i', async (times) => {
  const { askId, stepsBefore } = await compactedBefore(times)
  const before = summaries()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { signal, send } = await request(times)
  send('Half')
  await writing('Half')
  undoTo(stepsBefore)
  expect(signal.aborted).toBe(true)
  expect(await outcome).toBe('canceled')
  expect(summaries().flatMap((summary) => summary.texts)).not.toContain('Half')
  await expectSavable()
  await eachStep('redo')
  expect(summaries()).toEqual(before)
  expect(store().runs.filter(({ status }) => status === 'running')).toEqual([])
  expect(requests).toHaveLength(times + 1)
})

it.each([1, 2])('brings no unfinished summary back when Redo comes before the request has ended, older Compacts: %i', async (times) => {
  const { askId } = await compactedBefore(times)
  const before = summaries()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  ;(await request(times)).send('Half')
  await writing('Half')
  undoTo(0)
  redoAll()
  expect(summaries()).toEqual(before)
  await outcome
  expect(summaries()).toEqual(before)
  expect(store().runs.filter(({ status }) => status === 'running')).toEqual([])
  await expectSavable()
})

it.each([1, 2])('goes back to the summary the user chose after quick Undos: %i', async (times) => {
  const { askId } = await compactedBefore(2)
  const [output] = store().outputs
  store().chooseVersion(output!.id, output!.versions[0]!.id)
  store().addCard('note', { x: 0, y: 1800 })
  const before = summaries()
  expect(before).toEqual([{ texts: ['Summary 0', 'Summary 1'], chosen: 'Summary 0' }])
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  ;(await request(2)).send('Half')
  await writing('Half')
  for (let press = 0; press < times; press += 1) store().undo()
  if (times === 2) expect(summaries()).toEqual(before)
  await outcome
  expect(summaries()).toEqual(before)
  await expectSavable()
})

it('brings the summary the user chose back with Redo after two quick Undos', async () => {
  const { askId } = await compactedBefore(2)
  const [output] = store().outputs
  store().chooseVersion(output!.id, output!.versions[0]!.id)
  const before = summaries()
  expect(before).toEqual([{ texts: ['Summary 0', 'Summary 1'], chosen: 'Summary 0' }])
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  ;(await request(2)).send('Half')
  await writing('Half')
  store().undo()
  store().undo()
  expect(summaries()).toEqual([{ texts: ['Summary 0', 'Summary 1'], chosen: 'Summary 1' }])
  await outcome
  store().redo()
  expect(summaries()).toEqual(before)
  await expectSavable()
})

it.each([true, false])('undoes and redoes a Compact that began after the summary of a Send, which Undo took away, at once: %s', async (atOnce) => {
  const askId = askWithGroup()
  const other = store().createGroupFromSelection([0, 300].map((y) => store().addCard('note', { x: 3000, y })))!
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  ;(await request(0)).send('Half')
  await writing('Half')
  await answerNext(runGroupCompression(other), 'Other summary')
  expect(summaries().map(({ texts: [text] }) => text)).toEqual(['Half', 'Other summary'])
  store().undo()
  store().undo()
  if (!atOnce) {
    await outcome
    expect(summaries()).toEqual([])
  }
  for (let round = 0; round < 2; round += 1) {
    redoAll()
    await outcome
    expect(summaries()).toEqual([{ texts: ['Other summary'], chosen: 'Other summary' }])
    expect(store().runs.map(({ status }) => status)).toEqual(['done'])
    await expectSavable()
    while (summaries().length) {
      const before = steps()
      store().undo()
      expect(steps()).toBeLessThan(before)
    }
    expect(store().runs).toEqual([])
    await expectSavable()
  }
})

it('keeps one output for a Group when Redo could return after a Send that could not start', async () => {
  const { stepsBefore } = await compactedBefore(1)
  const groupId = store().cards.find(({ kind }) => kind === 'group')!.id
  undoTo(stepsBefore)
  expect(store().redoStack.length).toBeGreaterThan(0)
  expect(store().outputs).toEqual([])
  const send = newSend()
  store().openSend(send)
  await answerNext(runGroupCompression(groupId, { partOfSend: true }), 'New summary')
  store().closeSend(send)
  expect(steps()).toBe(stepsBefore)
  redoAll()
  expect(summaries()).toEqual([{ texts: ['New summary'], chosen: 'New summary' }])
  await expectSavable()
})

it('leaves no run going when another Board opens right after Undo', async () => {
  const askId = askWithGroup()
  await save()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { signal, send } = await request(0)
  send('Half')
  await writing('Half')
  store().undo()
  await store().loadIdea('second')
  expect(signal.aborted).toBe(true)
  await outcome
  await store().loadIdea('first')
  expect(store().runs.filter(({ status }) => status === 'running')).toEqual([])
  expect(texts(askId)).toEqual([])
  expect(requests).toHaveLength(1)
  expect(refusedSaves).toEqual([])
})

it('takes the summary of a Send back on its own Board when its request stops only after another Board was opened', async () => {
  askWithGroup()
  const groupId = store().cards.find(({ kind }) => kind === 'group')!.id
  await save()
  const controller = new AbortController()
  let stop!: () => void
  const outcome = runGroupCompression(groupId, {
    signal: controller.signal,
    partOfSend: true,
    stream: async (_instruction, { onChunk }) => {
      onChunk('Half')
      await new Promise<void>((resolve) => { stop = resolve })
      return 'Half'
    },
  })
  await writing('Half')
  await save()
  controller.abort(SEND_TAKEN_BACK)
  await store().loadIdea('second')
  await save()
  const { updatedAt } = (await savedProfile()).boards.first!
  stop()
  await outcome
  await save()
  expect((await savedProfile()).boards.first!.updatedAt > updatedAt).toBe(true)
  await restart()
  if (store().currentIdeaId !== 'first') await store().loadIdea('first')
  expect([store().runs, store().outputs]).toEqual([[], []])
  expect(refusedSaves).toEqual([])
})

it('keeps the steps around a Send when an agent changes the Board', async () => {
  const askId = addAsk()
  const noteId = store().addCard('note', { x: 0, y: 900 })
  await answerNext(runInlineAnswer(askId, 'Name three fruits', MODEL), 'Pear')
  await save()
  await agentAddsNote('first')
  store().undo()
  store().undo()
  expect(texts(askId)).toEqual([])
  expect(hasCard(noteId)).toBe(true)
  store().undo()
  expect(hasCard(noteId)).toBe(false)
  redoAll()
  expect(texts(askId)).toEqual(['Name three fruits', 'Pear'])
  expect(requests).toHaveLength(1)
})

async function expectSavable() {
  const cardIds = store().cards.map(({ id }) => id)
  const resultCardIds = store().outputs.map(({ resultCardId }) => resultCardId)
  expect(new Set(resultCardIds).size).toBe(resultCardIds.length)
  for (const { resultCardId, chosenVersionId, versions } of store().outputs) {
    expect(cardIds).toContain(resultCardId)
    if (chosenVersionId !== undefined) expect(versions.map(({ id }) => id)).toContain(chosenVersionId)
  }
  await save()
  expect(refusedSaves).toEqual([])
}

async function eachStep(replay: 'undo' | 'redo') {
  const stack = replay === 'undo' ? 'undoStack' : 'redoStack'
  while (store()[stack].length) {
    store()[replay]()
    await expectSavable()
  }
}

const inCopiedGroup = () => {
  const askId = askWithGroup()
  const groupId = store().cards.find(({ kind }) => kind === 'group')!.id
  store().copyCards([groupId, ...store().cards.filter((card) => card.groupId === groupId).map(({ id }) => id)])
  const copy = store().pasteCards({ x: 3000, y: 0 })
  store().deleteConnections(store().connections.map(({ id }) => id))
  connectCompacted(copy.find((id) => store().graph().cardById(id)?.kind === 'group')!, askId)
  return askId
}

it.each([
  ['made', askWithGroup],
  ['pasted', inCopiedGroup],
] as const)('can save at each Undo past the step that %s the Group, and Redo brings the summary of the Send back', async (_name, prepare) => {
  const askId = prepare()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  for (const [index, text] of ['Short fruit note', 'Pear'].entries()) {
    const { send, end } = await request(index)
    send(text)
    end()
  }
  expect(await outcome).toBe('done')
  const before = summaries()
  expect(before).toEqual([{ texts: ['Short fruit note'], chosen: 'Short fruit note' }])

  for (let round = 0; round < 2; round += 1) {
    await eachStep('undo')
    expect(store().outputs).toEqual([])
    await eachStep('redo')
    expect(summaries()).toEqual(before)
    expect(texts(askId)).toEqual(['Name three fruits', 'Pear'])
  }
  expect(requests).toHaveLength(2)
})

it('keeps the step that made the Group when an agent changes the Board after the Send', async () => {
  const askId = askWithGroup()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  for (const [index, text] of ['Short fruit note', 'Pear'].entries()) {
    const { send, end } = await request(index)
    send(text)
    end()
  }
  await outcome
  await save()
  await agentAddsNote('first')
  await eachStep('undo')
  expect(store().cards.map(({ id }) => id)).toEqual([NOTE])
  await eachStep('redo')
  expect(summaries()).toEqual([{ texts: ['Short fruit note'], chosen: 'Short fruit note' }])
})

it('stops the summary of a Send when Undo removes its Group, and Redo brings no unfinished summary', async () => {
  const askId = askWithGroup()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { signal, send } = await request(0)
  send('Half')
  await writing('Half')
  while (store().undoStack.length) store().undo()
  await vi.waitFor(() => expect(signal.aborted).toBe(true))
  await outcome
  await expectSavable()
  await eachStep('redo')
  expect(store().runs).toEqual([])
  expect(summaries().flatMap((summary) => summary.texts)).toEqual([])
  expect(requests).toHaveLength(1)
})

it('can save after Undo of a choice when the newer summary of the Send failed without text', async () => {
  const { askId } = await compactedBefore(1)
  const [{ id: outputId, versions: [first] }] = store().outputs
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { breakOff } = await request(1)
  await vi.waitFor(() => expect(store().outputs[0]!.versions).toHaveLength(2))
  store().chooseVersion(outputId, first!.id)
  breakOff()
  await outcome
  expect(summaries()).toEqual([{ texts: ['Summary 0'], chosen: 'Summary 0' }])

  store().undo()
  expect(store()).toMatchObject({ undoNoticeId: expect.any(String), undoNoticeWords: 'undoKeptLaterEdit' })
  expect(summaries()).toEqual([{ texts: ['Summary 0'], chosen: 'Summary 0' }])
  await expectSavable()
  await eachStep('undo')
  await eachStep('redo')
})

it('steps safely past a mark on a summary of the Send that failed later', async () => {
  const { askId } = await compactedBefore(1)
  const outputId = store().outputs[0]!.id
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { breakOff } = await request(1)
  await vi.waitFor(() => expect(store().outputs[0]!.versions).toHaveLength(2))
  store().setVersionAccepted(outputId, store().outputs[0]!.versions[1]!.id, true)
  breakOff()
  await outcome
  const marks = () => store().outputs.flatMap(({ versions }) => versions.filter(({ accepted }) => accepted))
  const before = steps()
  store().undo()
  expect(steps()).toBe(before - 1)
  expect(marks()).toEqual([])
  expect(summaries()).toEqual([{ texts: ['Summary 0'], chosen: 'Summary 0' }])
  await eachStep('undo')
  await eachStep('redo')
  expect(marks()).toEqual([])
})

it('keeps the summary of a Send when Undo takes back an older Compact that failed', async () => {
  const askId = askWithGroup()
  const groupId = store().cards.find(({ kind }) => kind === 'group')!.id
  const before = steps()
  const compact = runGroupCompression(groupId).catch(() => undefined)
  ;(await request(0)).breakOff()
  await compact
  expect(steps()).toBe(before + 1)
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  for (const [index, text] of ['Short fruit note', 'Pear'].entries()) {
    const { send, end } = await request(index + 1)
    send(text)
    end()
  }
  expect(await outcome).toBe('done')
  for (let round = 0; round < 2; round += 1) {
    undoTo(before)
    await expectSavable()
    expect(summaries()).toEqual([{ texts: ['Short fruit note'], chosen: 'Short fruit note' }])
    redoAll()
    await expectSavable()
    expect(summaries()).toEqual([{ texts: ['Short fruit note'], chosen: 'Short fruit note' }])
  }
})

const groupOf = () => store().cards.find(({ kind }) => kind === 'group')!.id

it('brings a paid summary back with Redo when the summary of a Send before it failed', async () => {
  const askId = askWithGroup()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  ;(await request(0)).breakOff()
  await outcome
  await answerNext(runGroupCompression(groupOf()), 'Paid summary')
  const paid = [{ texts: ['Paid summary'], chosen: 'Paid summary' }]
  expect(summaries()).toEqual(paid)
  for (let round = 0; round < 2; round += 1) {
    await eachStep('undo')
    expect(store().outputs).toEqual([])
    await eachStep('redo')
    expect(summaries()).toEqual(paid)
    expect(store().runs.at(-1)!.status).toBe('done')
  }
  expect(requests).toHaveLength(2)
})

it('brings two paid summaries of another Group back with Redo after Undo stopped the summary of a Send before them', async () => {
  const askId = askWithGroup()
  const inOther = store().addCard('note', { x: 3000, y: 0 })
  const other = store().createGroupFromSelection([inOther, store().addCard('note', { x: 3000, y: 300 })])!
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  ;(await request(0)).send('Half')
  await writing('Half')
  await answerNext(runGroupCompression(other), 'First')
  store().setCardText(inOther, 'A changed made-up note')
  await answerNext(runGroupCompression(other), 'Second')
  await eachStep('undo')
  await outcome
  await eachStep('redo')
  expect(summaries()).toEqual([{ texts: ['First', 'Second'], chosen: 'Second' }])
})

it.each(['before', 'after'] as const)('brings a paid summary back with Redo when Undo removes the Group while a summary that began %s it is still made', async (when) => {
  askWithGroup()
  const groupId = groupOf()
  const compact = async () => {
    await answerNext(runGroupCompression(groupId), 'Paid summary')
    store().setCardText(NOTE, 'A changed made-up note')
  }
  if (when === 'after') await compact()
  const index = requests.length
  const waitedFor = runGroupCompression(groupId, { partOfSend: true })
  const { signal, send } = await request(index)
  send('Half')
  await writing('Half')
  if (when === 'before') {
    store().setCardText(NOTE, 'Another made-up note')
    await compact()
  }
  await eachStep('undo')
  await waitedFor
  expect(signal.aborted).toBe(true)
  for (let round = 0; round < 2; round += 1) {
    await eachStep('redo')
    expect(store().outputs.map((output) => [output.versions.length, chosenVersion(output)?.text])).toEqual([[1, 'Paid summary']])
    await eachStep('undo')
    expect(store().outputs).toEqual([])
  }
})

it('ends the summary of a Send the normal way when the Board refuses the change', async () => {
  const askId = askWithGroup()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { signal, send } = await request(0)
  send('Half')
  await writing('Half')
  store().undo()
  const { takeRunBack } = store()
  useGraph.setState({ takeRunBack: () => Promise.reject(new Error('Made-up refusal')) })
  try {
    await outcome
  } finally {
    useGraph.setState({ takeRunBack })
  }
  expect(signal.aborted).toBe(true)
  expect(store().runs.filter(({ status }) => status === 'running')).toEqual([])
  await expectSavable()
})

it('fails, and can be tried again, when the Board takes no change while the summary of a Send is taken back', async () => {
  const askId = askWithGroup()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  ;(await request(0)).send('Half')
  await writing('Half')
  const { id } = store().runs[0]!
  shared.profileRendererMutationAdmissionFrozen = true
  try {
    await expect(store().takeRunBack(id, 'first')).rejects.toThrow()
  } finally {
    shared.profileRendererMutationAdmissionFrozen = false
  }
  expect(store().runs.map((run) => run.id)).toEqual([id])
  await store().takeRunBack(id, 'first')
  expect([store().runs, store().outputs]).toEqual([[], []])
  store().undo()
  await outcome
})

it('writes no late text of a Send that was taken back', () => {
  const askId = addAsk()
  const send = newSend()
  const write = (text: string) => store().updateAskV3State(askId, (state) => ({
    ...state,
    versions: [{ id: 'version', number: 1, messages: [{ id: text, role: 'user', text, createdAt: '2026-01-01T00:00:00.000Z' }] }],
  }), { send })
  write('Early')
  expect(texts(askId)).toEqual(['Early'])
  store().undo()
  write('Late')
  expect(texts(askId)).toEqual([])
})

function seededRandom(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

it.each([1, 2, 3, 4, 5, 6, 7, 8])('can save after each of many made-up steps in any order, seed %i', async (seed) => {
  const random = seededRandom(seed)
  const askId = askWithGroup()
  const groupId = store().cards.find(({ kind }) => kind === 'group')!.id
  const chooseAny = () => {
    const output = store().outputs[0]
    const version = output?.versions[Math.floor(random() * output.versions.length)]
    if (version) store().chooseVersion(output!.id, version.id)
  }
  const edits = [
    () => store().undo(),
    () => store().undo(),
    () => store().redo(),
    chooseAny,
    () => store().setCardText(NOTE, `Made-up note ${random()}`),
  ]
  const edit = () => edits[Math.floor(random() * edits.length)]!()

  const answerAll = async (outcome: Promise<unknown>) => {
    let isOver = false
    void outcome.then(() => { isOver = true }, () => { isOver = true })
    let handled = requests.length
    while (!isOver) {
      await vi.waitFor(() => expect(isOver || requests.length > handled).toBe(true))
      if (isOver) return
      const next = requests[handled]!
      handled += 1
      while (random() < 0.5) edit()
      await expectSavable()
      if (next.signal.aborted) continue
      if (random() < 0.3) next.breakOff()
      else {
        next.send(`Made-up answer ${handled}`)
        next.end()
      }
    }
  }

  for (let step = 0; step < 20; step += 1) {
    const roll = random()
    if (roll < 0.2 && hasCard(askId)) await answerAll(runInlineAnswer(askId, 'Name three fruits', MODEL))
    else if (roll < 0.35 && hasCard(groupId)) await answerAll(runGroupCompression(groupId))
    else edit()
    await expectSavable()
    expect(store().runs.filter(({ status }) => status === 'running')).toEqual([])
  }
})
