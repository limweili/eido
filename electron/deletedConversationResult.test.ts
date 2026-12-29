import { expect, it } from 'vitest'
import { runConversation, type ConversationStream } from '../src/brain/conversationRunner'
import type { Connection } from '../src/graph/types'
import { useGraph } from '../src/graph/store'
import { agentEdits, restart, save, store, useLiveEido } from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const resultId = () => store().cards.find(({ kind }) => kind === 'result')!.id

async function talkUntilSecondAnswer(remove: () => void | Promise<void>) {
  useGraph.setState(({ settings }) => ({
    settings: { ...settings, apiKey: 'synthetic-key', model: 'synthetic-model', models: ['synthetic-model'] },
  }))
  const conversation = store().addCard('conversation', { x: 0, y: 500 })
  const speaker = store().addCard('askAi', { x: 500, y: 500 })
  store().setCardTitle(speaker, 'One')
  useGraph.setState({
    connections: [{
      id: 'speaks', from: { cardId: speaker }, to: { cardId: conversation }, strength: 'strong', polarity: 'helps', role: 'feeds',
    } satisfies Connection],
  })
  let answers = 0
  let ended: boolean | undefined
  const stream: ConversationStream = async (_instruction, options) => {
    answers += 1
    options.onChunk(`Answer ${answers}`)
    if (answers === 2) {
      await save()
      await remove()
      ended = options.signal?.aborted
    }
    return `Answer ${answers}`
  }
  expect(await runConversation(conversation, { rounds: 4, stream })).toMatchObject({ ok: true, status: 'canceled' })
  expect({ answers, ended }).toEqual({ answers: 2, ended: true })
}

async function savedAndOpenedAgain() {
  await save()
  await restart()
  expect(refusedSaves).toEqual([])
  return store()
}

it('asks for no more answers after an agent deletes the Result', async () => {
  await talkUntilSecondAnswer(() => agentEdits('card', 'delete', resultId(), '--idea', 'first'))
  const { outputs, runs } = await savedAndOpenedAgain()
  expect(outputs).toEqual([])
  expect(runs.map(({ status }) => status)).toEqual(['canceled'])
})

it('keeps the answers that arrived before the person deleted the Result for Undo', async () => {
  await talkUntilSecondAnswer(() => store().deleteCard(resultId()))
  expect(store().outputs).toEqual([])
  store().undo()
  const { outputs, runs } = await savedAndOpenedAgain()
  expect(outputs[0]!.versions[0]!.transcript).toMatchObject([
    { text: 'Answer 1', streaming: false }, { text: 'Answer 2', streaming: false },
  ])
  expect(runs.map(({ status }) => status)).toEqual(['canceled'])
})
