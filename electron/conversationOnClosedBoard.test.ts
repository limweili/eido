import { afterEach, expect, it, vi } from 'vitest'
import {
  cancelConversation,
  makeConversationVariations,
  runConversation,
  stopAllConversations,
  type ConversationRunOptions,
  type ConversationStream,
} from '../src/brain/conversationRunner'
import { userMessage } from '../src/brain/transcript'
import { useGraph } from '../src/graph/store'
import type { Connection } from '../src/graph/types'
import { words } from '../src/shared/words'
import {
  agentAddsNote,
  agentEdits,
  expectSavedAndKeptAfterRestart,
  onEachProfileMessage,
  restart,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const { closedConversationGoesOn, failRun, finishRun, saveConversationProgress } = store()
afterEach(() => {
  vi.restoreAllMocks()
  useGraph.setState({ closedConversationGoesOn, failRun, finishRun, saveConversationProgress })
})

type Step = (options: Parameters<ConversationStream>[1]) => void | Promise<void>

const open = async (ideaId: string) => {
  await store().loadIdea(ideaId)
  expect(store().currentIdeaId).toBe(ideaId)
}
const result = () => store().outputs[0]?.versions[0]
const texts = () => result()?.transcript?.map(({ text }) => text)
const statuses = () => store().runs.map(({ status }) => status)

function startConversation(steps: Partial<Record<number, Step>>, { title = 'One', ...opts }: ConversationRunOptions & { title?: string } = {}) {
  useGraph.setState(({ settings }) => ({
    settings: { ...settings, apiKey: 'synthetic-key', model: 'synthetic-model', models: ['synthetic-model'] },
  }))
  const conversation = store().addCard('conversation', { x: 0, y: 500 })
  const speaker = store().addCard('askAi', { x: 500, y: 500 })
  if (title) store().setCardTitle(speaker, title)
  useGraph.setState({
    connections: [{
      id: 'speaks', from: { cardId: speaker }, to: { cardId: conversation }, strength: 'strong', polarity: 'helps', role: 'feeds',
    } satisfies Connection],
  })
  const instructions: string[] = []
  const signals: (AbortSignal | undefined)[] = []
  const stream: ConversationStream = async (instruction, options) => {
    const answer = instructions.push(instruction)
    signals.push(options.signal)
    options.onChunk(`Start ${answer}`)
    await steps[answer]?.(options)
    options.onChunk(` end ${answer}`)
    return ''
  }
  return { conversation, speaker, instructions, signals, ended: runConversation(conversation, { rounds: 4, stream, ...opts }) }
}

async function openAfterRestart(ideaId: string) {
  await save()
  await restart()
  expect(refusedSaves).toEqual([])
  if (store().currentIdeaId !== ideaId) await open(ideaId)
}

const ALL_ANSWERS = [1, 2, 3, 4].map((answer) => `Start ${answer} end ${answer}`)

it('goes on and saves every answer in its own Board when another Board is opened', async () => {
  const { ended, instructions } = startConversation({ 2: () => open('second') })
  expect(await ended).toMatchObject({ ok: true, status: 'done' })
  expect(instructions[3]).toContain('Start 1 end 1')
  expect(instructions[3]).toContain('Start 3 end 3')
  expect(store()).toMatchObject({ currentIdeaId: 'second', outputs: [], runs: [] })
  expect(store().cards.map(({ id }) => id)).toEqual(['second-note'])
  await openAfterRestart('first')
  expect(texts()).toEqual(ALL_ANSWERS)
  expect(result()?.text).toContain('Start 4 end 4')
  expect(statuses()).toEqual(['done'])
  expect(store().runs[0]!.conversation!.turns.map(({ currentTurn }) => currentTurn)).toEqual([1, 2, 3, 4])
})

it('shows the whole answer so far when the person comes back during it, and goes on there', async () => {
  let shown: string[] | undefined
  const { ended } = startConversation({
    1: () => open('second'),
    3: async (options) => {
      options.onChunk(' unseen')
      await open('first')
      await expect.poll(texts).toEqual(['Start 1 end 1', 'Start 2 end 2', 'Start 3 unseen'])
      options.onChunk(' seen')
      shown = texts()
      await open('second')
      await open('first')
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  expect(shown).toEqual(['Start 1 end 1', 'Start 2 end 2', 'Start 3 unseen seen'])
  await openAfterRestart('first')
  expect(texts()).toEqual(['Start 1 end 1', 'Start 2 end 2', 'Start 3 unseen seen end 3', 'Start 4 end 4'])
  expect(statuses()).toEqual(['done'])
})

it('can be stopped after the person comes back, and keeps the text so far', async () => {
  const { ended, instructions, signals } = startConversation({
    1: () => open('second'),
    2: async (options) => {
      options.onChunk(' unseen')
      await open('first')
      cancelConversation(store().runs[0]!.askAiCardId)
    },
  })
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(instructions).toHaveLength(2)
  expect(signals[1]?.aborted).toBe(true)
  await openAfterRestart('first')
  expect(texts()).toEqual(['Start 1 end 1', 'Start 2 unseen'])
  expect(result()).toMatchObject({ provisional: true, provisionalReason: 'canceled' })
  expect(statuses()).toEqual(['canceled'])
})

it.each([
  ['its own Board is open', async () => undefined],
  ['another Board is open', () => open('second')],
])('stops when Eido closes while %s, and nothing runs after the next start', async (_where, leave) => {
  const { ended, instructions, signals } = startConversation({
    1: leave,
    2: async (options) => {
      options.onChunk(' so far')
      await stopAllConversations()
    },
  })
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(signals[1]?.aborted).toBe(true)
  await openAfterRestart('first')
  expect(instructions).toHaveLength(2)
  expect(texts()).toEqual(['Start 1 end 1', 'Start 2 so far'])
  expect(result()?.transcript?.some(({ streaming }) => streaming)).toBe(false)
  expect(result()).toMatchObject({ provisional: true, provisionalReason: 'canceled' })
  expect(statuses()).toEqual(['canceled'])
})

it('ends as failed in its own Board when the AI fails while another Board is open', async () => {
  const { ended } = startConversation({
    1: () => open('second'),
    2: () => { throw new Error('Synthetic failure') },
  })
  expect(await ended).toMatchObject({ ok: false, reason: 'failed' })
  await openAfterRestart('first')
  expect(texts()?.[0]).toBe('Start 1 end 1')
  expect(texts()?.[1]).toContain('Start 2')
  expect(statuses()).toEqual(['failed'])
})

it.each([
  ['Result', () => store().cards.find(({ kind }) => kind === 'result')!.id],
  ['Conversation Card', () => store().cards.find(({ kind }) => kind === 'conversation')!.id],
])('asks for no more answers when an agent deletes the %s of a closed Board', async (_card, idOf) => {
  let id = ''
  const { ended, instructions, signals } = startConversation({
    1: async () => { id = idOf(); await open('second') },
    2: async () => {
      await agentEdits('card', 'delete', id, '--idea', 'first')
      await expect.poll(() => signals[1]?.aborted).toBe(true)
    },
  })
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(instructions).toHaveLength(2)
  expect(signals[1]?.aborted).toBe(true)
  await openAfterRestart('first')
  expect(store().cards.some((card) => card.id === id)).toBe(false)
  expect(statuses()).not.toContain('running')
})

it.each(['first', 'second'])('asks for no more answers when its Board is deleted while the %s Board is open', async (openBoard) => {
  const { ended, instructions, signals } = startConversation({
    2: async () => {
      if (openBoard !== 'first') await open(openBoard)
      await store().deleteIdea('first')
    },
  })
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(instructions).toHaveLength(2)
  expect(signals[1]?.aborted).toBe(true)
  expect(store().ideas.map(({ id }) => id)).toEqual(['second'])
  expect(store()).toMatchObject({ currentIdeaId: 'second', outputs: [], runs: [] })
  await save()
  await restart()
  expect(store().ideas.map(({ id }) => id)).toEqual(['second'])
})

it('goes on until its own Board is deleted when the person deletes several Boards quickly', async () => {
  let stoppedBeforeItsDelete: boolean | undefined
  const { ended, instructions, signals } = startConversation({
    2: async () => {
      await store().createIdea('Third')
      await Promise.all(['second', 'first'].map((id) => store().stageIdeaDelete(id)))
      stoppedBeforeItsDelete = signals[1]?.aborted
      await store().commitStagedIdeaDelete()
    },
  })
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(stoppedBeforeItsDelete).toBe(false)
  expect(instructions).toHaveLength(2)
  expect(signals[1]?.aborted).toBe(true)
  await save()
  await restart()
  expect(store().ideas.map(({ name }) => name)).toEqual(['Third'])
})

it('stops and leaves the restored Board alone when deletes still wait during a restore', async () => {
  const third = (await store().createIdea('Third'))!
  await open('first')
  store().addCard('note', { x: 0, y: 900 })
  await expectSavedAndKeptAfterRestart()
  await save()
  const [earlier] = await store().listEarlierCopies()
  const cardsBefore = store().cards.map(({ id }) => id).sort()
  let restored: unknown
  const { ended, instructions, signals } = startConversation({
    2: async () => {
      await open('second')
      let deletes: Promise<unknown> | undefined
      let messages = 0
      onEachProfileMessage(async () => {
        messages += 1
        if (messages === 3) deletes = Promise.all([third, 'first'].map((id) => store().deleteIdea(id)))
        await new Promise((resolve) => { setImmediate(resolve) })
      })
      restored = await store().restoreEarlierCopy(earlier!.id)
      onEachProfileMessage(() => undefined)
      expect(deletes).toBeDefined()
      await deletes
    },
  })
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(restored).toBe(true)
  expect(instructions).toHaveLength(2)
  expect(signals[1]?.aborted).toBe(true)
  expect(store().ideas.map(({ id }) => id).sort()).toEqual(['first', 'second', third].sort())
  await openAfterRestart('first')
  expect(store()).toMatchObject({ outputs: [], runs: [] })
  expect(store().cards.map(({ id }) => id).sort()).toEqual(cardsBefore)
})

it('stops when the person deletes the Conversation Card', async () => {
  const { ended, instructions } = startConversation({
    2: () => store().deleteCard(store().cards.find(({ kind }) => kind === 'conversation')!.id),
  })
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(instructions).toHaveLength(2)
  await openAfterRestart('first')
  expect(texts()).toEqual(['Start 1 end 1', 'Start 2'])
  expect(statuses()).toEqual(['canceled'])
})

it('keeps what an agent adds to the closed Board, and its own answers', async () => {
  const { ended } = startConversation({ 1: () => open('second'), 2: () => agentAddsNote('first') })
  expect(await ended).toMatchObject({ status: 'done' })
  await openAfterRestart('first')
  expect(JSON.stringify(store().cards)).toContain('Synthetic agent Note')
  expect(texts()).toEqual(ALL_ANSWERS)
})

it('goes on in the original when the person copies the Board and stops the copy', async () => {
  let copyId = ''
  const { ended } = startConversation({
    2: async () => {
      await store().duplicateIdea('first', 'Copy')
      copyId = store().ideas.find(({ name }) => name === 'Copy')!.id
      if (store().currentIdeaId !== copyId) await open(copyId)
      expect(statuses()).toEqual(['canceled'])
      cancelConversation(store().runs[0]!.askAiCardId)
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  expect(texts()).toHaveLength(2)
  await openAfterRestart('first')
  expect(texts()).toEqual(ALL_ANSWERS)
  await open(copyId)
  expect(texts()).toHaveLength(2)
  expect(statuses()).toEqual(['canceled'])
})

it('goes on when the person undoes something on the other Board', async () => {
  const { ended } = startConversation({
    1: async () => {
      await open('second')
      store().addCard('note', { x: 0, y: 900 })
      store().undo()
      store().undo()
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  expect(store().cards.map(({ id }) => id)).toEqual(['second-note'])
  await openAfterRestart('first')
  expect(texts()).toEqual(ALL_ANSWERS)
})

it('keeps a message that the person writes after coming back, and tells the next AI', async () => {
  const { ended, instructions } = startConversation({
    1: () => open('second'),
    2: async () => {
      await open('first')
      store().appendTranscriptMessage(result()!.id, userMessage('Synthetic remark'))
      await open('second')
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  expect(instructions[2]).toContain('Synthetic remark')
  await openAfterRestart('first')
  expect(texts()).toEqual([ALL_ANSWERS[0], ALL_ANSWERS[1], 'Synthetic remark', ALL_ANSWERS[2], ALL_ANSWERS[3]])
})

it('gives the Cards of a closed Board their names', async () => {
  const { ended, speaker, instructions } = startConversation({}, {
    title: '',
    generateSpeakerName: async () => { await open('second'); return 'Critic' },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  expect(instructions[0]).toContain('Critic')
  await openAfterRestart('first')
  expect(store().cards.find(({ id }) => id === speaker)?.title).toBe('Critic')
  expect(store().runs[0]!.conversation!.participants[0]!.name).toBe('Critic')
  expect(texts()).toEqual(ALL_ANSWERS)
})

it('puts the text so far of a long answer in a copy of the closed Board', async () => {
  let inCopy: string[] | undefined
  const { ended } = startConversation({
    1: () => open('second'),
    2: async (options) => {
      const now = Date.now()
      vi.spyOn(Date, 'now').mockImplementation(() => now + 6_000)
      options.onChunk(' so far')
      await store().duplicateIdea('first', 'Copy')
      await open(store().ideas.find(({ name }) => name === 'Copy')!.id)
      inCopy = texts()
      await open('second')
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  expect(inCopy).toEqual(['Start 1 end 1', 'Start 2 so far'])
  await openAfterRestart('first')
  expect(texts()).toEqual(['Start 1 end 1', 'Start 2 so far end 2', ALL_ANSWERS[2], ALL_ANSWERS[3]])
})

it('starts no second regular save of a long answer while one is on its way, and waits after its end', async () => {
  let saves = 0
  const { ended } = startConversation({
    1: () => open('second'),
    2: async (options) => {
      let now = Date.now() + 6_000
      vi.spyOn(Date, 'now').mockImplementation(() => now)
      let release!: () => void
      const held = new Promise<void>((resolve) => { release = resolve })
      const endings: Promise<unknown>[] = []
      useGraph.setState({
        saveConversationProgress: (...progress) => {
          saves += 1
          const ending = held.then(() => saveConversationProgress(...progress))
          endings.push(ending)
          return ending
        },
      })
      for (let chunk = 0; chunk < 3; chunk += 1) {
        options.onChunk('.')
        now += 6_000
      }
      expect(saves).toBe(1)
      release()
      await Promise.all(endings)
      await Promise.resolve()
      options.onChunk('.')
      expect(saves).toBe(1)
      now += 6_000
      options.onChunk('.')
      expect(saves).toBe(2)
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  expect(saves).toBeGreaterThan(2)
  await openAfterRestart('first')
  expect(texts()?.[1]).toBe('Start 2..... end 2')
})

it.each([
  { last: 'succeeds', text: 'Start 1 end 1', why: 'conversationNotSaved' },
  { last: 'fails too', text: 'Start 1', why: 'errEidoClosed' },
])('says that its closed Board cannot be saved, and asks for no more answers, when the last save $last', async ({ last, text, why }) => {
  const { conversation, ended, instructions } = startConversation({
    1: async () => {
      useGraph.setState({
        saveConversationProgress: () => Promise.reject(new Error('Synthetic save failure')),
        ...(last === 'fails too' ? { failRun: () => Promise.reject(new Error('Synthetic save failure')) } : {}),
      })
      await open('second')
    },
  })
  const outcome = await ended
  expect(outcome).toMatchObject({ ok: false, reason: 'not-saved', message: 'conversationNotSaved' })
  expect(words.conversationNotSaved).toContain('could not save the Board')
  expect(instructions).toHaveLength(1)
  useGraph.setState({ failRun })
  await openAfterRestart('first')
  expect(texts()?.[0]).toBe(text)
  expect(store().runs).toMatchObject([{ status: 'failed', errorMessage: why }])
  expect(result()).toMatchObject({ provisional: true, provisionalReason: 'failed', provisionalMessage: why })
  cancelConversation(conversation)
  expect(statuses()).toEqual(['failed'])
})

it('does not give a speaker its new name again after the person removed it', async () => {
  const nameOf = (id: string) => store().cards.find((card) => card.id === id)?.title ?? ''
  const { speaker, ended } = startConversation({
    1: async () => {
      await open('first')
      expect(nameOf(speaker)).toBe('Critic')
      store().setCardTitle(speaker, '')
      await open('second')
    },
  }, {
    title: '',
    generateSpeakerName: async () => {
      await open('second')
      return 'Critic'
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  await openAfterRestart('first')
  expect(nameOf(speaker)).toBe('')
  expect(texts()).toEqual(ALL_ANSWERS)
})

it('shows the whole answer when the open Board is deleted and Eido goes back to the Conversation', async () => {
  const { ended } = startConversation({
    1: () => open('second'),
    2: async (options) => {
      options.onChunk(' unseen')
      await store().deleteIdea('second')
      expect(store().currentIdeaId).toBe('first')
      await expect.poll(texts).toEqual(['Start 1 end 1', 'Start 2 unseen'])
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
})

it('asks for no more answers when its run is gone from the closed Board', async () => {
  const { ended, instructions, signals } = startConversation({
    1: async () => {
      useGraph.setState({ saveConversationProgress: async () => 'gone' })
      await open('second')
    },
  })
  expect(await ended).toMatchObject({ status: 'canceled' })
  expect(instructions).toHaveLength(1)
  expect(signals[0]?.aborted).toBe(true)
})

it('does not take its run for deleted before the closed Board has it', async () => {
  const { ended } = startConversation({
    1: async ({ signal }) => {
      useGraph.setState({ saveConversationProgress: async () => 'waiting', closedConversationGoesOn: () => false })
      await open('second')
      useGraph.setState(({ ideas }) => ({ ideas: [...ideas] }))
      await new Promise((resolve) => { setTimeout(resolve, 5) })
      expect(signal?.aborted).toBe(false)
      useGraph.setState({ saveConversationProgress, closedConversationGoesOn })
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
})

it('ends as failed, with every answer, when its end cannot be saved', async () => {
  const { ended } = startConversation({
    1: async () => {
      useGraph.setState({ finishRun: () => Promise.reject(new Error('Synthetic save failure')) })
      await open('second')
    },
  })
  expect(await ended).toMatchObject({ ok: false, reason: 'failed' })
  await openAfterRestart('first')
  expect(texts()).toEqual(ALL_ANSWERS)
  expect(statuses()).toEqual(['failed'])
})

it('goes on when one save of its closed Board fails', async () => {
  let failures = 0
  const { ended } = startConversation({
    1: async () => {
      useGraph.setState({
        saveConversationProgress: (...progress) => failures++ ? saveConversationProgress(...progress) : Promise.reject(new Error('Synthetic save failure')),
      })
      await open('second')
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  await openAfterRestart('first')
  expect(texts()).toEqual(ALL_ANSWERS)
})

it('goes on when more than three saves of its closed Board fail, but never three in a row', async () => {
  let failures = 0
  let saves = 0
  const { ended } = startConversation({
    1: async () => {
      useGraph.setState({
        saveConversationProgress: (...progress) => {
          saves += 1
          if (saves % 2 === 0) return saveConversationProgress(...progress)
          failures += 1
          return Promise.reject(new Error('Synthetic save failure'))
        },
      })
      await open('second')
    },
  })
  expect(await ended).toMatchObject({ status: 'done' })
  expect(failures).toBeGreaterThan(3)
  await openAfterRestart('first')
  expect(texts()).toEqual(ALL_ANSWERS)
  expect(statuses()).toEqual(['done'])
})

it('keeps the earlier rounds when the person continues a Conversation and opens another Board', async () => {
  const { conversation, ended } = startConversation({}, { rounds: 2 })
  expect(await ended).toMatchObject({ status: 'done' })
  let answer = 2
  const continued = runConversation(conversation, {
    rounds: 2,
    continueInVersionId: result()!.id,
    leadingUserMessage: 'Synthetic remark',
    stream: async (_instruction, { onChunk }) => {
      answer += 1
      if (answer === 3) await open('second')
      onChunk(`Start ${answer} end ${answer}`)
      return ''
    },
  })
  expect(await continued).toMatchObject({ status: 'done' })
  await openAfterRestart('first')
  expect(texts()).toEqual([ALL_ANSWERS[0], ALL_ANSWERS[1], 'Synthetic remark', ALL_ANSWERS[2], ALL_ANSWERS[3]])
  expect(store().runs.at(-1)!.conversation!.turns).toHaveLength(4)
  expect(statuses()).not.toContain('running')
})

it('finishes the variation in progress and gives the true reason why the next ones were not made', async () => {
  const { conversation, ended } = startConversation({}, { rounds: 1 })
  expect(await ended).toMatchObject({ status: 'done' })
  let requests = 0
  const outcome = await makeConversationVariations(conversation, 3, {
    stream: async (_instruction, { onChunk }) => {
      requests += 1
      if (requests === 1) await open('second')
      onChunk(`Variation answer ${requests}`)
      return ''
    },
  })
  expect(outcome).toMatchObject({ ok: false, reason: 'board-left' })
  expect(words[(outcome as { message: keyof typeof words }).message])
    .toBe('This stopped because another Board was opened. The versions made so far are kept.')
  await openAfterRestart('first')
  expect(statuses()).toEqual(['done', 'done'])
  expect(store().outputs[0]!.versions.at(-1)!.transcript).toHaveLength(requests)
})

it('gives the true reason when the person opens another Board before the first answer', async () => {
  const { ended, instructions } = startConversation({})
  await open('second')
  expect(await ended).toMatchObject({ ok: false, reason: 'board-left', message: 'conversationBoardLeft' })
  expect(instructions).toEqual([])
  expect(store()).toMatchObject({ outputs: [], runs: [] })
})
