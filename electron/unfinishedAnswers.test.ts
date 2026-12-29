import { expect, it, vi } from 'vitest'
import { readAskV3State } from '../src/brain/askMode'
import { cancelAskV3Run, runInlineAnswer } from '../src/brain/askV3Runner'
import { runGroupCompression } from '../src/brain/runEngine'
import { agentEdits, hasCard, restart, save, store, useLiveEido, whenChoosingABackup } from './fixtures/liveEido'
import { request, requests, useStreamedAnswers, writing } from './fixtures/streamedAnswers'

const { refusedSaves } = useLiveEido()
useStreamedAnswers()

const NOTE = 'first-note'
const MODEL = 'made-up/model'

function addAsk() {
  const id = store().addCard('askAi', { x: 900, y: 0 })
  store().setCardText(id, 'Name three fruits')
  return id
}

function askWithGroup() {
  const groupId = store().createGroupFromSelection([NOTE, store().addCard('note', { x: 0, y: 900 })])!
  store().setCardText(NOTE, 'A long made-up note about fruit')
  const askId = addAsk()
  store().addConnection(groupId, askId)
  store().setConnectionGroupMode(store().connections.find(({ from }) => from.cardId === groupId)!.id, 'compress')
  return { askId, groupId }
}

async function sendUntilHalf(askId: string) {
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  const next = await request(requests.length)
  next.send('Half')
  return { outcome, ...next }
}

const messages = (askId: string) => readAskV3State(store().graph().cardById(askId)?.meta).versions.flatMap((version) => version.messages)
const answers = (askId: string) => messages(askId).filter(({ role }) => role !== 'user')
  .map(({ text, streaming, provisional }) => ({ text, streaming, provisional }))
const summaries = () => store().outputs.map(({ versions, chosenVersionId }) => versions.map(({ id, text, provisional }) => ({
  text, isChosen: id === chosenVersionId, ...(provisional ? { provisional } : {}),
})))
const runs = () => store().runs.map(({ status }) => status)

async function sameAfterRestart() {
  await save()
  const shown = [summaries(), runs(), store().cards.filter(({ kind }) => kind === 'askAi').map(({ id }) => answers(id))]
  await restart()
  if (store().currentIdeaId !== 'first') await store().loadIdea('first')
  expect([summaries(), runs(), store().cards.filter(({ kind }) => kind === 'askAi').map(({ id }) => answers(id))]).toEqual(shown)
  expect(refusedSaves).toEqual([])
}

it.each(['the Group', 'the Group and the Ask AI Card'])('ends the summary of a Send on Stop after %s was deleted', async (what) => {
  const { askId, groupId } = askWithGroup()
  const { outcome, signal } = await sendUntilHalf(askId)
  await writing('Half')
  if (what === 'the Group') store().deleteCard(groupId)
  else store().deleteCardsAndConnections([groupId, askId], [])
  cancelAskV3Run(askId)
  await outcome
  expect(signal.aborted).toBe(true)
  await vi.waitFor(() => expect(runs()).toEqual(['canceled']))
  store().undo()
  expect(summaries()).toEqual([[{ text: 'Half', isChosen: true, provisional: true }]])
  expect(runs()).toEqual(['canceled'])
  await sameAfterRestart()
})

it.each([false, true])('takes the summary of a Send back when Undo comes just before another Board opens, with an older one: %s', async (older) => {
  const { askId, groupId } = askWithGroup()
  if (older) {
    const compact = runGroupCompression(groupId)
    const { send, end } = await request(0)
    send('Whole')
    end()
    await compact
    store().setCardText(NOTE, 'Another made-up note')
  }
  await save()
  const before = [summaries(), runs()]
  const { outcome } = await sendUntilHalf(askId)
  await writing('Half')
  store().undo()
  await store().loadIdea('second')
  await outcome
  await store().loadIdea('first')
  await vi.waitFor(() => expect([summaries(), runs()]).toEqual(before))
  await sameAfterRestart()
})

it('ends an answer when the user opens another Board and turns back at once', async () => {
  const askId = addAsk()
  await save()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  await vi.waitFor(() => expect(answers(askId)).toMatchObject([{ streaming: true }]))
  const leaving = store().loadIdea('second')
  await store().loadIdea('first')
  await Promise.all([leaving, outcome])
  expect(store().currentIdeaId).toBe('first')
  await vi.waitFor(() => expect(answers(askId)).toEqual([{ text: '', streaming: false, provisional: true }]))
  await sameAfterRestart()
})

async function openRestoreBackup() {
  let cancel!: () => void
  const opened = new Promise<void>((resolve) => {
    whenChoosingABackup(() => new Promise((choose) => {
      cancel = () => choose(undefined)
      resolve()
    }))
  })
  const restored = store().restoreFullBackupFromNative()
  await opened
  return async () => {
    cancel()
    expect(await restored).toBe(false)
  }
}

it.each([
  ['before the AI was asked', false, 0],
  ['before the AI was asked, and stays open', false, 100],
  ['while the AI writes', true, 0],
  ['while the AI writes, and stays open', true, 100],
] as const)('ends an answer when "Restore backup" opens %s and is cancelled', async (_name, isAsked, openMs) => {
  const askId = addAsk()
  await save()
  const outcome = runInlineAnswer(askId, 'Name three fruits', MODEL)
  await vi.waitFor(() => expect(answers(askId)).toMatchObject([{ streaming: true }]))
  if (isAsked) {
    const { send } = await request(0)
    send('Half')
    await vi.waitFor(() => expect(answers(askId)).toMatchObject([{ text: 'Half' }]))
  }
  const cancelRestore = await openRestoreBackup()
  await new Promise((resolve) => setTimeout(resolve, openMs))
  await cancelRestore()
  await outcome
  await vi.waitFor(() => expect(answers(askId)).toEqual([{ text: isAsked ? 'Half' : '', streaming: false, provisional: true }]))
  await sameAfterRestart()
})

it('goes on with an answer when Undo changes something else on its Card', async () => {
  const askId = addAsk()
  const { outcome, send, end } = await sendUntilHalf(askId)
  await vi.waitFor(() => expect(answers(askId)).toMatchObject([{ text: 'Half' }]))
  store().commit('Rename Card', ({ cards }) => { cards.find(({ id }) => id === askId)!.title = 'Fruit' }, [])
  expect(store().graph().cardById(askId)?.title).toBe('Fruit')
  store().undo()
  expect(store().graph().cardById(askId)?.title).toBeUndefined()
  expect(answers(askId)).toMatchObject([{ streaming: true }])
  send(' and whole')
  end()
  expect(await outcome).toBe('done')
  expect(answers(askId)).toMatchObject([{ text: 'Half and whole', streaming: false }])
  await sameAfterRestart()
})

it.each(['the user', 'an agent'])('brings an Ask AI Card that %s deleted back with an answer that has ended', async (who) => {
  const askId = addAsk()
  const { outcome } = await sendUntilHalf(askId)
  await vi.waitFor(() => expect(answers(askId)).toMatchObject([{ text: 'Half' }]))
  if (who === 'the user') store().deleteCard(askId)
  else await agentEdits('card', 'delete', askId, '--idea', 'first')
  await outcome
  expect(hasCard(askId)).toBe(false)
  store().undo()
  expect(answers(askId)).toEqual([{ text: 'Half', streaming: false, provisional: true }])
  store().redo()
  store().undo()
  expect(answers(askId)).toEqual([{ text: 'Half', streaming: false, provisional: true }])
  await sameAfterRestart()
})
