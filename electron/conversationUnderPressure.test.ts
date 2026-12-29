import { expect, it } from 'vitest'
import {
  cancelConversation,
  runConversation,
  stopAllConversations,
  type ConversationRunOptions,
  type ConversationStream,
} from '../src/brain/conversationRunner'
import { runCard } from '../src/brain/runEngine'
import { isProfileMutationAdmitted, useGraph } from '../src/graph/store'
import type { Connection } from '../src/graph/types'
import { agentAddsNote, agentEdits, onEachProfileMessage, restart, save, store, useLiveEido } from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

type Step = () => void | Promise<unknown>

const open = async (ideaId: string) => {
  await store().loadIdea(ideaId)
  expect(store().currentIdeaId).toBe(ideaId)
}
const texts = () => store().outputs[0]?.versions[0]?.transcript?.map(({ text }) => text)
const answers = (count: number) => Array.from({ length: count }, (_, index) => `Start ${index + 1} end ${index + 1}`)
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

function startConversation(
  steps: Partial<Record<number, Step>>, rounds = 3, generateSpeakerName?: ConversationRunOptions['generateSpeakerName'],
) {
  useGraph.setState(({ settings }) => ({
    settings: { ...settings, apiKey: 'synthetic-key', model: 'synthetic-model', models: ['synthetic-model'] },
  }))
  const conversation = store().addCard('conversation', { x: 0, y: 500 })
  const speaker = store().addCard('askAi', { x: 500, y: 500 })
  if (!generateSpeakerName) store().setCardTitle(speaker, 'One')
  useGraph.setState({
    connections: [{
      id: `speaks-${conversation}`, from: { cardId: speaker }, to: { cardId: conversation },
      strength: 'strong', polarity: 'helps', role: 'feeds',
    } satisfies Connection],
  })
  const count = { started: 0, stopped: 0 }
  const stream: ConversationStream = async (_instruction, { signal, onChunk }) => {
    const answer = count.started += 1
    onChunk(`Start ${answer}`)
    await steps[answer]?.()
    if (signal!.aborted) count.stopped += 1
    onChunk(` end ${answer}`)
    return ''
  }
  return {
    conversation,
    speaker,
    requests: () => ({ ...count }),
    ended: runConversation(conversation, { rounds, stream, generateSpeakerName }),
  }
}

async function agentAddsNoteAgainAfterConflict() {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await agentAddsNote('first')
    } catch (error) {
      if (attempt === 5 || !String(error).includes('conflict')) throw error
    }
  }
}

async function openAfterRestart(ideaId: string) {
  await save()
  await restart()
  expect(refusedSaves).toEqual([])
  if (store().currentIdeaId !== ideaId) await open(ideaId)
}

it.each<[string, () => Promise<unknown>]>([
  ['its Board is copied', () => store().duplicateIdea('first', 'Copy')],
  ['another Board is copied', () => store().duplicateIdea('second', 'Copy')],
  ['a Board is created', () => store().createIdea('New')],
  ['an agent edits its Board', agentAddsNoteAgainAfterConflict],
  ['an agent edits its Board while the person copies it', () => Promise.all([
    agentAddsNoteAgainAfterConflict(), store().duplicateIdea('first', 'Copy'),
  ])],
])('saves an answer that ends while %s', async (_name, start) => {
  let busy: Promise<unknown> | undefined
  const { ended, requests } = startConversation({
    1: () => open('second'),
    2: async () => {
      onEachProfileMessage(() => pause(15))
      busy = start()
      await pause(5)
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  await busy
  onEachProfileMessage(() => undefined)
  expect(requests()).toEqual({ started: 3, stopped: 0 })
  await openAfterRestart('first')
  expect(texts()).toEqual(answers(3))
  expect(store().runs.map(({ status }) => status)).toEqual(['done'])
})

it.each<[string, Partial<Record<number, Step>>, { started: number; stopped: number }]>([
  ['leaves the Board', { 1: () => open('second') }, { started: 3, stopped: 0 }],
  ['leaves and comes back', { 1: () => open('second'), 2: () => open('first') }, { started: 3, stopped: 0 }],
  ['leaves twice in one answer', {
    2: async () => { for (const id of ['second', 'first', 'second']) await open(id) },
  }, { started: 3, stopped: 0 }],
  ['leaves and closes Eido', { 1: () => open('second'), 2: stopAllConversations }, { started: 2, stopped: 1 }],
  ['deletes the Board after leaving', {
    1: () => open('second'), 2: () => store().deleteIdea('first'),
  }, { started: 2, stopped: 1 }],
  ['deletes the Result', {
    2: () => store().deleteCard(store().cards.find(({ kind }) => kind === 'result')!.id),
  }, { started: 2, stopped: 1 }],
  ['deletes the Result from outside', {
    1: async () => {
      const { id } = store().cards.find(({ kind }) => kind === 'result')!
      await open('second')
      await agentEdits('card', 'delete', id, '--idea', 'first')
      await pause(20)
    },
  }, { started: 1, stopped: 1 }],
])('asks for no answer twice or in vain when the person %s', async (_name, steps, expected) => {
  const { ended, requests } = startConversation(steps)
  await ended
  await pause(20)
  expect(requests()).toEqual(expected)
})

it('runs one Conversation on each of two Boards, and Stop ends only the one of the open Board', async () => {
  let letFirstGoOn!: () => void
  const held = new Promise<void>((resolve) => { letFirstGoOn = resolve })
  const first = startConversation({ 1: () => held })
  await expect.poll(first.requests).toEqual({ started: 1, stopped: 0 })
  await open('second')
  let stop = () => {}
  const second = startConversation({ 2: () => stop() })
  stop = () => cancelConversation(second.conversation)

  expect(await second.ended).toMatchObject({ status: 'canceled' })
  letFirstGoOn()
  expect(await first.ended).toMatchObject({ status: 'done' })
  expect(second.requests()).toEqual({ started: 2, stopped: 1 })
  expect(first.requests()).toEqual({ started: 3, stopped: 0 })
  expect(texts()).toEqual(['Start 1 end 1', 'Start 2'])
  await openAfterRestart('first')
  expect(texts()).toEqual(answers(3))
})

it('saves the last text together with the end when the Board is open again by then', async () => {
  const { ended } = startConversation({
    1: async () => {
      const [run] = store().runs
      const [message] = store().outputs[0]!.versions[0]!.transcript!
      await store().cancelRun(run!.id, 'first', {
        conversation: {
          messages: [{ ...message!, text: 'Start 1 and unseen' }], turns: [], turnsBefore: 0, titles: new Map(),
        },
      })
    },
  })
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(texts()).toEqual(['Start 1 and unseen'])
  await openAfterRestart('first')
  expect(texts()).toEqual(['Start 1 and unseen'])
})

it('leaves a normal AI answer alone when all Conversations stop', async () => {
  useGraph.setState(({ settings }) => ({
    settings: { ...settings, apiKey: 'synthetic-key', model: 'synthetic-model', models: ['synthetic-model'] },
  }))
  const ask = store().addCard('askAi', { x: 0, y: 500 })
  store().setCardText(ask, 'Synthetic question')
  let stopped: boolean | undefined
  await runCard(ask, {
    stream: async (_instruction, { signal, onChunk }) => {
      onChunk('Start')
      await stopAllConversations()
      stopped = signal?.aborted
      onChunk(' end')
      return 'Start end'
    },
  })
  expect(stopped).toBe(false)
  expect(store().runs).toMatchObject([{ status: 'done' }])
  expect(store().outputs[0]!.versions[0]!.text).toBe('Start end')
})

it('keeps a title that the person typed while the AI was making a name', async () => {
  const { ended, speaker } = startConversation({}, 1, async () => {
    await open('second')
    await open('first')
    store().setCardTitle(speaker, 'Mine')
    await open('second')
    return 'Critic'
  })
  expect(await ended).toMatchObject({ status: 'done' })
  await openAfterRestart('first')
  expect(store().cards.find(({ id }) => id === speaker)?.title).toBe('Mine')
})

it('does not stop the Conversation or take back older work when the person undoes after coming back', async () => {
  let undoSteps = -1
  const { ended, requests } = startConversation({
    1: async () => {
      await open('second')
      await open('first')
      undoSteps = store().undoStack.length
      store().undo()
      store().undo()
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  expect(undoSteps).toBe(0)
  expect(requests()).toEqual({ started: 3, stopped: 0 })
  expect(store().cards.map(({ kind }) => kind)).toEqual(['note', 'conversation', 'askAi', 'result'])
  await openAfterRestart('first')
  expect(texts()).toEqual(answers(3))
})

it.each([1, 3, 5, 7, 8, 9, 10, 11, 12])('asks for no more answers when Eido closes at step %i of saving an answer', async (stopAt) => {
  let messages = 0
  let startedAtStop: number | undefined
  const { ended, requests } = startConversation({
    1: async () => {
      await open('second')
      onEachProfileMessage(async () => {
        messages += 1
        if (messages !== stopAt) return
        startedAtStop = requests().started
        void stopAllConversations()
        await pause(5)
      })
    },
  }, 6)
  expect(await ended).toMatchObject({ status: 'canceled' })
  onEachProfileMessage(() => undefined)
  expect(requests().started).toBe(startedAtStop)
  await openAfterRestart('first')
  expect(store().runs.map(({ status }) => status)).toEqual(['canceled'])
  expect(texts()?.[0]).toBe('Start 1 end 1')
})

it.each(['first', 'second'])('saves the text so far at close without waiting for the AI, while the %s Board is open', async (openBoard) => {
  let answer!: () => void
  const { ended, requests } = startConversation({
    1: async () => {
      if (openBoard !== 'first') await open(openBoard)
      await new Promise<void>((resolve) => { answer = resolve })
    },
  })
  await expect.poll(() => store().currentIdeaId === openBoard && typeof answer).toBe('function')
  await stopAllConversations()
  await openAfterRestart('first')
  expect(texts()).toEqual(['Start 1'])
  expect(store().runs.map(({ status }) => status)).toEqual(['canceled'])

  answer()
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(requests()).toEqual({ started: 1, stopped: 1 })
  expect(texts()).toEqual(['Start 1'])
})

it.each([1, 2, 3, 4, 5, 6, 7, 8])('keeps every answer when the person comes back at step %i of saving the last ones', async (backAt) => {
  let messages = 0
  let back: Promise<unknown> | undefined
  const { ended, requests } = startConversation({
    1: () => open('second'),
    2: () => {
      onEachProfileMessage(async () => {
        messages += 1
        if (messages === backAt) back = store().loadIdea('first')
        await pause(2)
      })
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  await back
  onEachProfileMessage(() => undefined)
  expect(requests()).toEqual({ started: 3, stopped: 0 })
  if (back) expect(texts()).toEqual(answers(3))
  await openAfterRestart('first')
  expect(texts()).toEqual(answers(3))
  expect(store().runs.map(({ status }) => status)).toEqual(['done'])
})

it.each(['first', 'second'])('waits again for the text so far when Eido stops twice during an agent edit, while the %s Board is open', async (openBoard) => {
  let answer!: () => void
  const { ended, requests } = startConversation({
    1: async () => {
      if (openBoard !== 'first') await open(openBoard)
      await new Promise<void>((resolve) => { answer = resolve })
    },
  })
  await expect.poll(() => store().currentIdeaId === openBoard && typeof answer).toBe('function')
  let letAgentGoOn!: () => void
  const held = new Promise<void>((resolve) => { letAgentGoOn = resolve })
  let isHeld = false
  onEachProfileMessage(() => { isHeld = true; return held })
  const edit = agentAddsNoteAgainAfterConflict()
  await expect.poll(() => isHeld).toBe(true)

  const ends: string[] = []
  void stopAllConversations().then(() => ends.push('first'))
  await pause(20)
  const secondStop = stopAllConversations().then(() => ends.push('second'))
  await pause(20)
  expect(ends).toHaveLength(openBoard === 'first' ? 2 : 0)
  letAgentGoOn()
  await secondStop
  expect(ends).toEqual(['first', 'second'])
  await edit
  answer()
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(requests()).toEqual({ started: 1, stopped: 1 })
  onEachProfileMessage(() => undefined)
  await stopAllConversations()
  await openAfterRestart('first')
  expect(texts()).toEqual(['Start 1'])
  expect(store().runs.map(({ status }) => status)).toEqual(['canceled'])
  expect(JSON.stringify(store().cards)).toContain('Synthetic agent Note')
})

it('keeps the unseen text when the person stops at the moment the Board can be used again', async () => {
  const { ended, conversation } = startConversation({
    1: () => open('second'),
    2: async () => {
      const stopWatching = useGraph.subscribe(({ currentIdeaId }) => {
        if (currentIdeaId !== 'first' || !isProfileMutationAdmitted()) return
        stopWatching()
        cancelConversation(conversation)
      })
      await open('first')
    },
  })
  expect(await ended).toMatchObject({ status: 'canceled' })
  await openAfterRestart('first')
  expect(texts()).toEqual(['Start 1 end 1', 'Start 2'])
})

it.each([1, 2, 3, 4])('keeps the unseen text when Eido closes at step %i of coming back', async (stopAt) => {
  let messages = 0
  let stopping: Promise<void> | undefined
  const { ended } = startConversation({
    1: () => open('second'),
    2: async () => {
      onEachProfileMessage(async () => {
        messages += 1
        if (messages === stopAt) stopping = stopAllConversations()
        await pause(2)
      })
      await store().loadIdea('first')
    },
  })
  expect(await ended).toMatchObject({ status: 'canceled' })
  await stopping
  onEachProfileMessage(() => undefined)
  await openAfterRestart('first')
  expect(texts()).toEqual(['Start 1 end 1', 'Start 2'])
  expect(store().runs.map(({ status }) => status)).toEqual(['canceled'])
})
