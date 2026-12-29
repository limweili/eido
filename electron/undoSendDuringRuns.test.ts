import { expect, it } from 'vitest'
import { readAskV3State } from '../src/brain/askMode'
import { runInlineAnswer } from '../src/brain/askV3Runner'
import { makeConversationVariations, runConversation } from '../src/brain/conversationRunner'
import { runGroupCompression } from '../src/brain/runEngine'
import { expectSavedAndKeptAfterRestart, save, store, useLiveEido } from './fixtures/liveEido'
import { request, requests, useStreamedAnswers, writing } from './fixtures/streamedAnswers'

const { refusedSaves } = useLiveEido()
useStreamedAnswers()

const MODEL = 'made-up/model'

const texts = (askId: string) => (
  readAskV3State(store().graph().cardById(askId)?.meta).versions.flatMap(({ messages }) => messages.map(({ text }) => text))
)
const steps = () => store().undoStack.length
const answers = () => store().outputs.map(({ versions, chosenVersionId }) => ({
  chosenVersionId, versions: versions.map(({ id, text, transcript }) => ({ id, text, lines: transcript?.map((line) => line.text) })),
}))
const runs = () => store().runs.map(({ id, status }) => ({ id, status }))
const statuses = () => store().runs.map(({ status }) => status)

function addAsk(x: number) {
  const id = store().addCard('askAi', { x, y: 0 })
  store().setCardText(id, 'Name three fruits')
  return id
}

function addWork() {
  const groupId = store().createGroupFromSelection(['first-note', store().addCard('note', { x: 0, y: 900 })])!
  store().setCardText('first-note', 'A long made-up note about fruit')
  const conversation = store().addCard('conversation', { x: 2000, y: 500 })
  const speaker = addAsk(2500)
  store().setCardTitle(speaker, 'One')
  store().addConnection(speaker, conversation)
  return { groupId, conversation }
}

function compact(groupId: string, cardId: string) {
  store().addConnection(groupId, cardId)
  const connection = store().connections.find(({ from, to }) => from.cardId === groupId && to.cardId === cardId)!
  store().setConnectionGroupMode(connection.id, 'compress')
}

type Write = (instruction: string, options: { onChunk: (chunk: string) => void }) => Promise<string>

function stream(isHeld = false) {
  let asked!: () => void
  let release!: () => void
  const isAsked = new Promise<void>((resolve) => { asked = resolve })
  const isReleased = isHeld ? new Promise<void>((resolve) => { release = resolve }) : undefined
  const write: Write = async (_instruction, { onChunk }) => {
    onChunk('Work')
    asked()
    await isReleased
    onChunk(' done')
    return ''
  }
  return { write, isAsked, release: () => release() }
}

type Work = ReturnType<typeof addWork>
type Start = (write: Write) => Promise<unknown>

const STARTS: [string, number, (work: Work) => Promise<Start>][] = [
  ['a Conversation', 1, async ({ conversation }) => (write) => runConversation(conversation, { rounds: 1, stream: write })],
  ['three variations', 3, async ({ conversation }) => (write) => makeConversationVariations(conversation, 3, { stream: write })],
  ['a continued Conversation', 1, async ({ conversation }) => {
    const first = await runConversation(conversation, { rounds: 1, stream: stream().write }) as { versionId: string }
    return (write) => runConversation(conversation, {
      rounds: 1, stream: write, continueInVersionId: first.versionId, leadingUserMessage: 'Synthetic remark',
    })
  }],
  ['a Group summary', 1, async ({ groupId }) => (write) => runGroupCompression(groupId, { stream: write })],
]

async function leaveAndReturn() {
  await store().loadIdea('second')
  await store().loadIdea('first')
  expect(steps()).toBe(0)
}

async function sendAndAnswer(askId: string, during: () => Promise<unknown> = async () => undefined) {
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { send, end } = await request(requests.length)
  send('Pear')
  await during()
  end()
  expect(await outcome).toBe('done')
}

async function expectOneStep(askId: string) {
  const [shownAnswers, shownRuns] = [answers(), runs()]
  expect(statuses()).not.toContain('running')
  store().undo()
  expect(texts(askId)).toEqual([])
  expect([answers(), runs()]).toEqual([shownAnswers, shownRuns])
  store().redo()
  expect(texts(askId)).toEqual(['Name three fruits', 'Pear'])
  expect([answers(), runs()]).toEqual([shownAnswers, shownRuns])
  await save()
  expect(refusedSaves).toEqual([])
  expect(requests).toHaveLength(1)
}

it.each(STARTS)('takes back %s in one step for each run, and brings it back', async (_name, count, prepare) => {
  const start = await prepare(addWork())
  await save()
  const [before, earlier] = [steps(), answers()]
  expect(await start(stream().write)).toMatchObject({ ok: true, status: 'done' })
  const after = answers()
  expect(steps()).toBe(before + count)
  for (let step = 0; step < count; step += 1) store().undo()
  expect(answers()).toEqual(earlier)
  for (let step = 0; step < count; step += 1) store().redo()
  expect(answers()).toEqual(after)
  await save()
  expect(refusedSaves).toEqual([])
})

for (const [place, leave] of [['its Board stays open', false], ['its Board was left and opened again', true]] as const) {
  it.each(STARTS)(`makes one step of a Send while %s goes on and ${place}`, async (_name, count, prepare) => {
    const askId = addAsk(900)
    const start = await prepare(addWork())
    await save()
    const work = stream(true)
    const ended = start(work.write)
    await work.isAsked
    if (leave) await leaveAndReturn()
    const before = steps()
    await sendAndAnswer(askId, async () => {
      work.release()
      expect(await ended).toMatchObject({ ok: true, status: 'done' })
    })
    const laterStarts = count - 1
    expect(steps()).toBe(before + 1 + laterStarts)
    for (let step = 0; step < laterStarts; step += 1) store().undo()
    await expectOneStep(askId)
    await expectSavedAndKeptAfterRestart()
  })
}

it.each([false, true])('keeps the Group summary of a Send for a Conversation that waits for it too, when the person leaves after Undo: %s', async (leaves) => {
  const askId = addAsk(900)
  const { groupId, conversation } = addWork()
  compact(groupId, askId)
  compact(groupId, conversation)
  await save()
  const before = steps()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const { signal, send, end } = await request(0)
  send('Short')
  await writing('Short')
  const talk = runConversation(conversation, { rounds: 1, stream: stream().write })
  await new Promise((resolve) => { setTimeout(resolve, 50) })

  store().undo()
  expect(steps()).toBe(before)
  expect(await outcome).toBe('canceled')
  expect(signal.aborted).toBe(false)
  if (leaves) await store().loadIdea('second')
  send(' fruit note')
  end()
  expect(await talk).toMatchObject({ ok: true, status: 'done' })
  if (leaves) await store().loadIdea('first')
  expect(texts(askId)).toEqual([])
  expect(statuses()).toEqual(['done', 'done'])
  expect(answers()[0]!.versions.map(({ text }) => text)).toEqual(['Short fruit note'])
  expect(requests).toHaveLength(1)
  await expectSavedAndKeptAfterRestart()
})
