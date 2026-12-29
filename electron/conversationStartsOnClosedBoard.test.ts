import { afterEach, expect, it, vi } from 'vitest'
import * as aiAccess from '../src/brain/aiAccess'
import {
  cancelConversation,
  makeConversationVariations,
  runConversation,
  stopAllConversations,
  type ConversationStream,
} from '../src/brain/conversationRunner'
import { conversationStart, startConversation } from '../src/brain/conversationStarts'
import { runCard, runGroupCompression, type CompletionStream } from '../src/brain/runEngine'
import { closedBoard, useGraph } from '../src/graph/store'
import { withPendingBoardReplacement } from '../src/graph/store/profileTransitions'
import { packagedProfilePersistence } from '../src/graph/store/profileSession'
import type { Connection } from '../src/graph/types'
import { words } from '../src/shared/words'
import { agentEdits, agentInCard, onEachProfileMessage, restart, save, startAgainAfterRefusedSave, store, useLiveEido } from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()
const {
  beginConversationRunOnBoard, beginGroupDigestRunOnBoard, continueConversationRunOnBoard, saveConversationProgress,
  setKeyPromptOpen,
} = store()

afterEach(() => {
  vi.restoreAllMocks()
  onEachProfileMessage(() => undefined)
  useGraph.setState({
    beginConversationRunOnBoard, beginGroupDigestRunOnBoard, continueConversationRunOnBoard, saveConversationProgress,
    setKeyPromptOpen,
  })
})

const open = async (ideaId: string) => {
  await store().loadIdea(ideaId)
  expect(store().currentIdeaId).toBe(ideaId)
}
const useModel = (model: string) => useGraph.setState(({ settings }) => ({
  settings: { ...settings, apiKey: 'synthetic-key', model, models: [model], compactionMode: 'eager' },
}))
const link = (from: string, to: string, extra: Partial<Connection> = {}): Connection => ({
  id: `${from}-${to}`, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds', ...extra,
})
const versions = () => store().outputs
  .filter(({ versions: [first] }) => first?.transcript)
  .flatMap((output) => output.versions.map(({ transcript }) => transcript!.map(({ text }) => text)))
const statuses = (kind: string) => store().runs.filter((run) => run.kind === kind).map(({ status }) => status)

function addConversation({ group = false, long = false } = {}) {
  useModel('synthetic-model')
  const conversation = store().addCard('conversation', { x: 0, y: 500 })
  const speaker = store().addCard('askAi', { x: 500, y: 500 })
  store().setCardTitle(speaker, 'One')
  const connections = [link(speaker, conversation)]
  if (group) {
    const facts = store().addCard('group', { x: 900, y: 500 })
    store().setCardTitle(facts, 'Facts')
    const fact = store().addCard('note', { x: 900, y: 520 })
    store().setCardText(fact, 'SYNTHETIC-FACT')
    useGraph.setState(({ cards }) => ({ cards: cards.map((card) => card.id === fact ? { ...card, groupId: facts } : card) }))
    connections.push(link(facts, conversation, { meta: { groupMode: 'compress' } }))
  }
  if (long) {
    const note = store().addCard('note', { x: 1300, y: 500 })
    store().setCardText(note, 'LONG-NOTE '.repeat(2_000))
    connections.push(link(note, speaker, { strength: 'weak' }))
  }
  useGraph.setState({ connections })
  return { conversation, speaker }
}

function answers(during: (answer: number) => void | Promise<void> = () => {}) {
  const instructions: string[] = []
  const models: string[] = []
  const stream: ConversationStream = async (instruction, { model, onChunk }) => {
    const answer = instructions.push(instruction)
    models.push(model)
    await during(answer)
    onChunk(`Answer ${answer}`)
    return ''
  }
  return { instructions, models, stream }
}

function summaries(during: (summary: number) => void | Promise<void> = () => {}) {
  const instructions: string[] = []
  const models: string[] = []
  const compactionStream: CompletionStream = async (instruction, { model, onChunk }) => {
    const summary = instructions.push(instruction)
    models.push(model)
    await during(summary)
    onChunk(`SUMMARY ${summary}`)
    return ''
  }
  return { instructions, models, compactionStream }
}

function whenAccessIsAsked(call: number, during: () => void | Promise<void>) {
  const { resolveEngineAiAccess } = aiAccess
  let calls = 0
  vi.spyOn(aiAccess, 'resolveEngineAiAccess').mockImplementation(async (...asked) => {
    calls += 1
    if (calls === call) await during()
    return resolveEngineAiAccess(...asked)
  })
}

async function openAfterRestart(ideaId: string) {
  await save()
  await restart()
  expect(refusedSaves).toEqual([])
  if (store().currentIdeaId !== ideaId) await open(ideaId)
}

const savedStatuses = () => packagedProfilePersistence()!.getCachedBoards()['first']!.runs.map(({ status }) => status)

async function cutOffWhile(work: (whenAsked: () => Promise<void>) => Promise<unknown>) {
  let asked!: () => void
  let release!: () => void
  const isAsked = new Promise<void>((resolve) => { asked = resolve })
  const isReleased = new Promise<void>((resolve) => { release = resolve })
  const lost = work(() => { asked(); return isReleased }).catch(() => undefined)
  await isAsked
  store().setCardText('first-note', 'Typed while the AI was writing')
  await save()
  await startAgainAfterRefusedSave()
  release()
  await lost
  expect(savedStatuses()).toContain('running')
  expect(store().runs.map(({ status }) => status)).not.toContain('running')
}

it('makes all answers when the person leaves during the first one after a Conversation was cut off and continued', async () => {
  const { conversation } = addConversation()
  await cutOffWhile((whenAsked) => runConversation(conversation, {
    rounds: 2, stream: answers((answer) => answer === 2 ? whenAsked() : undefined).stream,
  }))
  useModel('synthetic-model')
  const { stream, instructions } = answers((answer) => answer === 1 ? open('second') : undefined)
  expect(await runConversation(conversation, {
    rounds: 2, continueInVersionId: store().runs[0]!.producedVersionId!, stream,
  })).toMatchObject({ ok: true, status: 'done' })
  expect(instructions).toHaveLength(2)
  await openAfterRestart('first')
  expect(statuses('conversation')).toEqual(['done'])
})

async function boardThatOnlyAnAgentChanged() {
  const [conversation, speaker] = await agentInCard(
    ['card.create', { kind: 'conversation', topic: 'Topic', conversationStyle: 'debate', conversationTurns: 2, position: { x: 0, y: 500 } }],
    ['card.create', { kind: 'askAi', body: 'You are One', position: { x: 500, y: 500 } }],
  )
  await agentInCard(['connection.create', { from: { cardId: speaker! }, to: { cardId: conversation! } }])
  for (const x of [900, 2_900]) {
    const [group] = await agentInCard(
      ['card.create', { kind: 'group', groupTitle: `Facts ${x}`, compressionPrompt: 'Keep the facts', position: { x, y: 500 } }],
      ['card.create', { kind: 'note', body: `SYNTHETIC-FACT ${x}`, position: { x: x + 20, y: 560 } }],
    )
    await agentInCard(['connection.create', { from: { cardId: group! }, to: { cardId: conversation! }, groupMode: 'compress' }])
  }
  useModel('chosen-model')
  await open('second')
  useModel('other-model')
  await open('first')
  expect(store().settings.model).toBe('chosen-model')
  return conversation!
}

it.each([
  ['at once', 0, 0],
  ['before the first summary is asked for', 2, 0],
  ['before the answers are asked for', 4, 0],
  ['while the first summary is made', 0, 1],
  ['while the second summary is made', 0, 2],
])('asks only the AI that a Board showed when the person leaves it %s and picks another AI', async (when, accessCall, summaryCall) => {
  const conversation = await boardThatOnlyAnAgentChanged()
  const leave = async () => {
    await open('second')
    useModel('other-model')
  }
  if (accessCall) whenAccessIsAsked(accessCall, leave)
  const summary = summaries((made) => made === summaryCall ? leave() : undefined)
  const answer = answers()
  const ended = runConversation(conversation, { rounds: 2, stream: answer.stream, compactionStream: summary.compactionStream })
  if (when === 'at once') await leave()
  expect(await ended).toMatchObject({ ok: true, status: 'done' })
  expect(store().settings.model).toBe('other-model')
  expect(summary.models).toEqual(['chosen-model', 'chosen-model'])
  expect(answer.models).toEqual(['chosen-model', 'chosen-model'])
  expect(closedBoard('first')!.runs.map(({ model }) => model)).toEqual(['chosen-model', 'chosen-model', 'chosen-model'])
  expect([undefined, 'chosen-model']).toContain(closedBoard('first')!.aiSettings?.model)
})

it('goes on with a Conversation that was cut off when Eido closed, when the person leaves before the next answer', async () => {
  const { conversation } = addConversation()
  await cutOffWhile((whenAsked) => runConversation(conversation, {
    rounds: 2, stream: answers((answer) => answer === 2 ? whenAsked() : undefined).stream,
  }))
  const cutOff = store().runs[0]!
  useModel('synthetic-model')
  const { stream, instructions } = answers()
  const ended = runConversation(conversation, { rounds: 1, continueInVersionId: cutOff.producedVersionId!, stream })
  await open('second')
  expect(await ended).toMatchObject({ ok: true, status: 'done' })
  expect(instructions).toHaveLength(1)
  await open('first')
  expect(statuses('conversation')).toEqual(['done'])
  await openAfterRestart('first')
  expect(statuses('conversation')).toEqual(['done'])
  expect(store().runs[0]).toMatchObject({ id: cutOff.id })
  expect(store().runs[0]).not.toHaveProperty('errorMessage')
  expect(versions()[0]!.filter(Boolean)).toEqual(['Answer 1', 'Answer 1'])
  expect(store().outputs[0]!.versions[0]!.transcript!.some(({ streaming }) => streaming)).toBe(false)
})

it('does not use a Group summary that was cut off when Eido closed, when the person leaves before the first answer', async () => {
  const { conversation } = addConversation({ group: true })
  const group = store().cards.find(({ kind }) => kind === 'group')!.id
  await cutOffWhile((whenAsked) => runGroupCompression(group, {
    stream: async (_instruction, { onChunk }) => {
      onChunk('HALF A SUMMARY')
      await expect.poll(() => store().outputs[0]?.versions[0]?.text).toBe('HALF A SUMMARY')
      await whenAsked()
      return ''
    },
  }))
  useModel('synthetic-model')
  const { stream, instructions } = answers()
  const paid = summaries()
  const ended = runConversation(conversation, { rounds: 1, stream, compactionStream: paid.compactionStream })
  await open('second')
  expect(await ended).toMatchObject({ ok: true, status: 'done' })
  expect(paid.instructions).toHaveLength(1)
  expect(instructions[0]).toContain('SUMMARY 1')
  expect(instructions[0]).not.toContain('HALF A SUMMARY')
  expect(savedStatuses()).toEqual(['failed', 'done', 'done'])
  await openAfterRestart('first')
  expect(statuses('groupDigest')).toEqual(['failed', 'done'])
})

it('says after the next start that Eido closed, when it is cut off during a Conversation that started on a closed Board', async () => {
  const { conversation } = addConversation()
  let release!: () => void
  const isReleased = new Promise<void>((resolve) => { release = resolve })
  const { stream, instructions } = answers((answer) => answer === 2 ? isReleased : undefined)
  const lost = runConversation(conversation, { rounds: 2, stream })
  await open('second')
  await expect.poll(() => instructions.length).toBe(2)
  await save()
  await startAgainAfterRefusedSave()
  await open('first')
  expect(store().runs).toMatchObject([{ status: 'failed', errorMessage: 'errEidoClosed' }])
  release()
  await lost
  expect(store().runs).toMatchObject([{ status: 'failed', errorMessage: 'errEidoClosed' }])
  expect(versions()[0]!.filter(Boolean)).toEqual(['Answer 1'])
  await openAfterRestart('first')
  expect(statuses('conversation')).toEqual(['failed'])
})

it('starts on its closed Board when the person leaves before the first answer', async () => {
  const { conversation, speaker } = addConversation()
  const { stream, models } = answers()
  const ended = runConversation(conversation, { rounds: 2, stream })
  await open('second')
  useModel('other-model')
  expect(await ended).toMatchObject({ ok: true, status: 'done' })
  expect(store()).toMatchObject({ currentIdeaId: 'second', outputs: [], runs: [] })
  expect(models).toEqual(['synthetic-model', 'synthetic-model'])
  await openAfterRestart('first')
  expect(versions()).toEqual([['Answer 1', 'Answer 2']])
  const run = store().runs[0]!
  expect(run).toMatchObject({ status: 'done', askAiCardId: conversation, model: 'synthetic-model' })
  expect(run.usedCardIds).toContain(speaker)
  const result = store().cards.find(({ kind }) => kind === 'result')!
  expect(store().connections.some(({ from, to }) => from.cardId === conversation && to.cardId === result.id)).toBe(true)
  const { intentLog } = store()
  expect(intentLog.slice(-4).map(({ type }) => type)).toEqual(['card.created', 'connection.created', 'run.started', 'run.completed'])
  expect(new Set(intentLog.map(({ seq }) => seq)).size).toBe(intentLog.length)
  expect(intentLog.slice(-4).every(({ ideaId }) => ideaId === 'first')).toBe(true)
})

it('writes the same events on a closed Board as on the open one', async () => {
  const { conversation } = addConversation()
  const shape = () => store().intentLog.slice(-4).map(({ type, data }) => [type, Object.keys(data ?? {})])
  expect(await runConversation(conversation, { rounds: 1, stream: answers().stream })).toMatchObject({ status: 'done' })
  const onOpenBoard = shape()
  const twin = store().addCard('conversation', { x: 0, y: 2_000 })
  const speaker = store().addCard('askAi', { x: 500, y: 2_000 })
  store().setCardTitle(speaker, 'Two')
  useGraph.setState(({ connections }) => ({ connections: [...connections, link(speaker, twin)] }))
  const ended = runConversation(twin, { rounds: 1, stream: answers().stream })
  await open('second')
  expect(await ended).toMatchObject({ status: 'done' })
  await open('first')
  expect(shape()).toEqual(onOpenBoard)
})

it.each([
  ['before anything is asked for', 1, 0],
  ['before the summary is asked for', 2, 0],
  ['while the summary is made', 0, 1],
])('compacts a Group once and uses it when the person leaves %s', async (_when, accessCall, summaryCall) => {
  const { conversation } = addConversation({ group: true })
  const leave = async () => {
    await open('second')
    useModel('other-model')
  }
  whenAccessIsAsked(accessCall, leave)
  const summary = summaries((made) => made === summaryCall ? leave() : undefined)
  const answer = answers()
  expect(await runConversation(conversation, { rounds: 1, stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: true, status: 'done' })
  expect(store().currentIdeaId).toBe('second')
  expect(summary.models).toEqual(['synthetic-model'])
  expect(answer.instructions[0]).toContain('SUMMARY 1')
  await openAfterRestart('first')
  expect(statuses('groupDigest')).toEqual(['done'])
  expect(versions()).toEqual([['Answer 1']])
  expect(await runConversation(conversation, { rounds: 1, stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: true, status: 'done' })
  expect(summary.instructions).toHaveLength(1)
})

it('compacts its Groups when another Board began to open just before', async () => {
  const conversation = await boardThatOnlyAnAgentChanged()
  whenAccessIsAsked(1, () => {
    void withPendingBoardReplacement(() => new Promise((opened) => { setTimeout(opened, 50) }))
  })
  const summary = summaries()
  const answer = answers()
  expect(await runConversation(conversation, { rounds: 2, stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: true, status: 'done' })
  expect([summary.instructions.length, answer.models.length]).toEqual([2, 2])
})

it('pays once for a shortened Card when the person leaves meanwhile', async () => {
  const { conversation } = addConversation({ long: true })
  const summary = summaries((made) => made === 1 ? open('second') : undefined)
  const answer = answers()
  expect(await runConversation(conversation, { rounds: 1, stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: true, status: 'done' })
  expect(answer.instructions[0]).toContain('SUMMARY 1')
  await openAfterRestart('first')
  useModel('synthetic-model')
  expect(store().compactionSummaries).toHaveLength(1)
  expect(await runConversation(conversation, { rounds: 1, stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: true, status: 'done' })
  expect(summary.instructions).toHaveLength(1)
})

it('plans each answer once when the person comes back before the first one', async () => {
  const { conversation } = addConversation({ long: true })
  const summary = summaries(async () => {
    await open('second')
    await open('first')
  })
  const answer = answers()
  expect(await runConversation(conversation, { rounds: 2, stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: true, status: 'done' })
  expect(answer.instructions).toHaveLength(2)
  expect(versions()).toEqual([['Answer 1', 'Answer 2']])
})

it('plans each answer once when the person comes back at the moment it starts', async () => {
  const { conversation } = addConversation()
  let opening = Promise.resolve()
  useGraph.setState({
    beginConversationRunOnBoard: (...asked) => {
      opening = open('first')
      return beginConversationRunOnBoard(...asked)
    },
  })
  const answer = answers()
  const ended = runConversation(conversation, { rounds: 2, stream: answer.stream })
  await open('second')
  expect(await ended).toMatchObject({ status: 'done' })
  await opening
  await openAfterRestart('first')
  expect(versions()).toEqual([['Answer 1', 'Answer 2']])
  expect(statuses('conversation')).toEqual(['done'])
})

it('sends nothing when the person changed a Card before leaving again', async () => {
  const { conversation, speaker } = addConversation()
  let first = true
  useGraph.setState({
    beginConversationRunOnBoard: async (...asked) => {
      if (first) {
        first = false
        await open('first')
        store().setCardText(speaker, 'A new synthetic question')
        await open('second')
      }
      return beginConversationRunOnBoard(...asked)
    },
  })
  const answer = answers()
  const ended = runConversation(conversation, { rounds: 1, stream: answer.stream })
  await open('second')
  expect(await ended).toMatchObject({ ok: false, reason: 'plan-changed', message: 'chainPlanChanged' })
  expect(answer.instructions).toEqual([])
  await openAfterRestart('first')
  expect(statuses('conversation')).toEqual([])
})

it('sends nothing when the Conversation was deleted before the person left again', async () => {
  const { conversation } = addConversation({ long: true })
  const summary = summaries(async () => {
    await open('second')
    await open('first')
    store().deleteCard(conversation)
    await open('second')
  })
  const answer = answers()
  expect(await runConversation(conversation, { stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: false, reason: 'plan-changed' })
  expect(answer.instructions).toEqual([])
})

it('sends nothing when its Board is deleted before the first answer', async () => {
  const { conversation } = addConversation({ long: true })
  const summary = summaries(async () => {
    await open('second')
    await store().deleteIdea('first')
  })
  const answer = answers()
  expect(await runConversation(conversation, { stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: true, status: 'canceled' })
  expect(answer.instructions).toEqual([])
  await save()
  expect(refusedSaves).toEqual([])
})

it('makes all variations when the person leaves during the first one', async () => {
  const { conversation } = addConversation({ group: true })
  const summary = summaries()
  const answer = answers((made) => made === 1 ? open('second') : undefined)
  expect(await makeConversationVariations(conversation, 3, { stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: true, status: 'done' })
  expect(summary.instructions).toHaveLength(1)
  await openAfterRestart('first')
  expect(statuses('conversation')).toEqual(['done', 'done', 'done'])
  const turns = answer.instructions.length / 3
  expect(versions().map((lines) => lines.length)).toEqual([turns, turns, turns])
  const [output] = store().outputs.filter(({ versions: [first] }) => first?.transcript)
  expect(output!.versions.map(({ number }) => number)).toEqual([1, 2, 3])
  expect(output!.chosenVersionId).toBe(output!.versions[2]!.id)
})

it('saves a remark and goes on when the person leaves right after sending it', async () => {
  const { conversation } = addConversation()
  const answer = answers()
  const first = await runConversation(conversation, { rounds: 1, stream: answer.stream })
  expect(first).toMatchObject({ status: 'done' })
  const saved = vi.fn()
  const ended = runConversation(conversation, {
    rounds: 1,
    stream: answer.stream,
    continueInVersionId: (first as { versionId: string }).versionId,
    leadingUserMessage: 'Synthetic remark',
    onMessageSaved: saved,
  })
  await open('second')
  expect(await ended).toMatchObject({ status: 'done' })
  expect(saved).toHaveBeenCalledOnce()
  await openAfterRestart('first')
  expect(versions()).toEqual([['Answer 1', 'Synthetic remark', 'Answer 2']])
  expect(statuses('conversation')).toEqual(['done'])
  expect(store().runs[0]!.conversation!.turns).toHaveLength(2)
  expect(store().intentLog.map(({ type }) => type)).toContain('run.continued')
})

it('leaves nothing running when Eido closes while a Conversation starts on a closed Board', async () => {
  const { conversation } = addConversation()
  let closing = Promise.resolve()
  let savedAtClose: string[] = []
  const onMessageSaved = vi.fn()
  useGraph.setState({
    beginConversationRunOnBoard: async (...asked) => {
      const started = beginConversationRunOnBoard(...asked)
      await vi.waitFor(() => expect(closedBoard('first')?.runs).toHaveLength(1))
      closing = stopAllConversations().then(() => { savedAtClose = savedStatuses() })
      return started
    },
  })
  const answer = answers()
  const ended = runConversation(conversation, {
    stream: answer.stream, leadingUserMessage: 'A remark that is not saved', onMessageSaved,
  })
  await open('second')
  expect(await ended).toMatchObject({ ok: true, status: 'canceled' })
  await closing
  expect(savedAtClose).toEqual(['canceled'])
  expect(onMessageSaved).not.toHaveBeenCalled()
  expect(answer.instructions).toEqual([])
  await openAfterRestart('first')
  expect(statuses('conversation')).toEqual(['canceled'])
})

it('starts once when the save of its start fails after the closed Board has it', async () => {
  const { conversation } = addConversation()
  let starts = 0
  useGraph.setState({
    beginConversationRunOnBoard: (...asked) => {
      starts += 1
      onEachProfileMessage(() => {
        if (savedStatuses().length === 0) return
        onEachProfileMessage(() => undefined)
        throw new Error('Synthetic save failure')
      })
      return beginConversationRunOnBoard(...asked)
    },
  })
  const answer = answers()
  const ended = runConversation(conversation, { rounds: 1, stream: answer.stream })
  await open('second')
  await ended
  expect(starts).toBe(1)
  expect(answer.instructions).toHaveLength(1)
  expect(savedStatuses()).toHaveLength(1)
})

it('goes back to the chosen Group summary when a new one fails on a closed Board', async () => {
  addConversation({ group: true })
  const group = store().cards.find(({ kind }) => kind === 'group')!.id
  const fact = store().cards.find(({ groupId }) => groupId === group)!.id
  const { compactionStream } = summaries()
  for (const text of ['FACT ONE', 'FACT TWO', 'FACT THREE']) {
    store().setCardText(fact, text)
    if (text !== 'FACT THREE') expect(await runGroupCompression(group, { stream: compactionStream })).toMatchObject({ status: 'done' })
  }
  const output = store().outputs[0]!
  expect(output.versions).toHaveLength(2)
  store().chooseVersion(output.id, output.versions[0]!.id)
  whenAccessIsAsked(1, () => open('second'))
  expect(await runGroupCompression(group, { stream: async () => { throw new Error('Synthetic failure') } })).toMatchObject({ ok: false })
  expect(savedStatuses()).toEqual(['done', 'done', 'failed'])
  await openAfterRestart('first')
  expect(store().outputs[0]!.chosenVersionId).toBe(output.versions[0]!.id)
})

it.each([['begins', true, 0], ['ends', false, 1]])('asks for no further answer when the person stops while a closed Board saves that an answer %s', async (_when, isWriting, requests) => {
  const { conversation } = addConversation()
  useGraph.setState({
    saveConversationProgress: async (runId, progress, ideaId) => {
      const { messages } = progress()
      const outcome = await saveConversationProgress(runId, progress, ideaId)
      if (messages.length && messages.at(-1)!.streaming === isWriting) cancelConversation(conversation, 'first')
      return outcome
    },
  })
  const answer = answers()
  const ended = runConversation(conversation, { rounds: 2, stream: answer.stream })
  await open('second')
  expect(await ended).toMatchObject({ ok: true, status: 'canceled' })
  expect(answer.instructions).toHaveLength(requests)
  await openAfterRestart('first')
  expect(statuses('conversation')).toEqual(['canceled'])
  expect(store().runs[0]!.conversation!.turns).toHaveLength(1)
})

it('stops during its first answer when an agent deletes the Conversation on the closed Board', async () => {
  const { conversation } = addConversation()
  let signal: AbortSignal | undefined
  const ended = runConversation(conversation, {
    rounds: 2,
    stream: async (_instruction, options) => {
      signal = options.signal
      await agentEdits('card', 'delete', conversation, '--idea', 'first')
      await expect.poll(() => signal?.aborted).toBe(true)
      return ''
    },
  })
  await open('second')
  expect(await ended).toMatchObject({ ok: true, status: 'canceled' })
  expect(signal?.aborted).toBe(true)
})

it('sends nothing when the AI model of its Board changed before the person left', async () => {
  const { conversation } = addConversation()
  await runConversation(conversation, { rounds: 1, stream: answers().stream })
  const answer = answers()
  whenAccessIsAsked(1, async () => {
    useModel('changed-model')
    store().setCardText('first-note', 'Typed after the change')
    await open('second')
  })
  const ended = runConversation(conversation, {
    rounds: 1, stream: answer.stream, continueInVersionId: store().outputs[0]!.versions[0]!.id,
  })
  expect(await ended).toMatchObject({ ok: false, reason: 'plan-changed' })
  expect(answer.instructions).toEqual([])
  await openAfterRestart('first')
  expect(statuses('conversation')).toEqual(['done'])
})

it('makes no Group summary on a closed Board after the person stopped the Conversation', async () => {
  const { conversation } = addConversation({ group: true })
  useGraph.setState({
    beginGroupDigestRunOnBoard: (...asked) => {
      cancelConversation(conversation, 'first')
      return beginGroupDigestRunOnBoard(...asked)
    },
  })
  const summary = summaries()
  whenAccessIsAsked(2, () => open('second'))
  expect(await runConversation(conversation, {
    rounds: 1, stream: answers().stream, compactionStream: summary.compactionStream,
  })).toMatchObject({ ok: true, status: 'canceled' })
  expect(summary.instructions).toEqual([])
  expect(savedStatuses()).toEqual([])
})

it.each([['before', 0], ['during', 1]])('compacts no further Group for a single AI answer when the person leaves %s the first summary', async (when, summariesPaid) => {
  const { speaker } = addConversation()
  const groups = ['One fact', 'Another fact'].map((text, index) => {
    const group = store().addCard('group', { x: 900, y: 500 + index * 900 })
    store().setCardTitle(group, `Facts ${index}`)
    const fact = store().addCard('note', { x: 900, y: 520 + index * 900 })
    store().setCardText(fact, text)
    useGraph.setState(({ cards }) => ({ cards: cards.map((card) => card.id === fact ? { ...card, groupId: group } : card) }))
    return link(group, speaker, { meta: { groupMode: 'compress' } })
  })
  useGraph.setState(({ connections }) => ({ connections: [...connections, ...groups] }))
  if (when === 'before') whenAccessIsAsked(1, () => open('second'))
  let requests = 0
  const outcome = await runCard(speaker, {
    stream: async (_instruction, { onChunk }) => {
      requests += 1
      onChunk('SUMMARY')
      if (when === 'during') await open('second')
      return ''
    },
  })
  expect(outcome.ok && outcome.status === 'done').toBe(false)
  expect(requests).toBe(summariesPaid)
  expect(savedStatuses()).toHaveLength(summariesPaid)
})

it('writes the same history for a Conversation on a closed Board as on the open Board', async () => {
  const historyOf = async (isClosed: boolean) => {
    const { conversation } = addConversation()
    await save()
    const before = store().intentLog
    const ended = runConversation(conversation, { rounds: 1, stream: answers().stream })
    if (isClosed) await open('second')
    expect(await ended).toMatchObject({ ok: true, status: 'done' })
    if (isClosed) await openAfterRestart('first')
    const added = store().intentLog.slice(before.length)
    const last = Math.max(...before.map(({ seq }) => seq ?? 0))
    expect(added.map(({ seq }) => seq)).toEqual(added.map((_event, index) => last + index + 1))
    expect(added.every(({ at, ideaId, actorId, clientTxnId }) => (
      at >= before[before.length - 1]!.at && ideaId === 'first' && actorId === added[0]!.actorId && Boolean(clientTxnId)
    ))).toBe(true)
    const commits = [...new Set(added.map(({ commitId }) => commitId))]
    return added.map(({ type, commitId }) => [type, commits.indexOf(commitId)])
  }
  const onOpenBoard = await historyOf(false)
  expect(onOpenBoard.length).toBeGreaterThan(1)
  expect(await historyOf(true)).toEqual(onOpenBoard)
})

it('never puts the time of a closed Board before its last event', async () => {
  const { conversation } = addConversation()
  const ahead = new Date(Date.now() + 60_000).toISOString()
  useGraph.setState(({ intentLog }) => ({
    intentLog: intentLog.map((event, index) => index === intentLog.length - 1 ? { ...event, at: ahead } : event),
  }))
  let timeAtStart = ''
  const ended = runConversation(conversation, {
    rounds: 1,
    stream: async (...asked) => {
      timeAtStart = closedBoard('first')!.updatedAt
      return answers().stream(...asked)
    },
  })
  await open('second')
  expect(await ended).toMatchObject({ ok: true, status: 'done' })
  expect(timeAtStart >= ahead).toBe(true)
})

it('starts nothing on a closed Board after Eido asked to stop', async () => {
  const { conversation } = addConversation()
  useGraph.setState({
    beginConversationRunOnBoard: async (...asked) => {
      void stopAllConversations()
      return beginConversationRunOnBoard(...asked)
    },
  })
  const ended = runConversation(conversation, { stream: answers().stream })
  await open('second')
  expect(await ended).toEqual({ ok: true, status: 'canceled', artifacts: [] })
  await openAfterRestart('first')
  expect(statuses('conversation')).toEqual([])
})

it.each([[1, { ok: true, status: 'done' }, 1], [3, { ok: false, reason: 'not-saved', message: 'conversationNotSaved' }, 0]])(
  'tries again when %i starts on a closed Board cannot be saved', async (failures, expected, requests) => {
    const { conversation } = addConversation()
    let attempts = 0
    useGraph.setState({
      beginConversationRunOnBoard: (...asked) => (
        ++attempts <= failures ? Promise.reject(new Error('Synthetic save failure')) : beginConversationRunOnBoard(...asked)
      ),
    })
    const answer = answers()
    const ended = runConversation(conversation, { rounds: 1, stream: answer.stream })
    await open('second')
    expect(await ended).toMatchObject(expected)
    expect(answer.instructions).toHaveLength(requests)
  },
)

it('stops a Conversation that is prepared when the person comes back and stops it', async () => {
  const { conversation } = addConversation({ long: true })
  const summary = summaries(async () => {
    await open('second')
    await open('first')
    cancelConversation(conversation)
  })
  const answer = answers()
  expect(await runConversation(conversation, { stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: true, status: 'canceled' })
  expect(answer.instructions).toEqual([])
  expect(statuses('conversation')).toEqual([])
})

it('shows on its Card that it is prepared, and asks for a key only on its own Board', async () => {
  const { conversation } = addConversation()
  const prompt = vi.fn()
  useGraph.setState({ setKeyPromptOpen: prompt })
  const shown: unknown[] = []
  vi.spyOn(aiAccess, 'resolveEngineAiAccess').mockImplementation(async () => {
    await open('second')
    shown.push(conversationStart('second', conversation, conversation), conversationStart('first', conversation, conversation)?.active)
    return { ok: false } as never
  })
  vi.spyOn(aiAccess, 'aiAccessFailure').mockReturnValue({ ok: false, reason: 'no-key', message: 'errNoKey' } as never)
  await startConversation(conversation, conversation)
  expect(shown).toEqual([undefined, true])
  expect(prompt).not.toHaveBeenCalled()
  expect(conversationStart('first', conversation, conversation)).toMatchObject({ active: false, error: words.errNoKey })
})

it('compacts a Group on its closed Board when the person leaves right after asking for it', async () => {
  addConversation({ group: true })
  const group = store().cards.find(({ kind }) => kind === 'group')!.id
  const summary = summaries()
  const ended = runGroupCompression(group, { stream: summary.compactionStream })
  await open('second')
  expect(await ended).toMatchObject({ ok: true, status: 'done' })
  await openAfterRestart('first')
  expect(statuses('groupDigest')).toEqual(['done'])
  expect(store().outputs[0]!.versions.map(({ text }) => text)).toEqual(['SUMMARY 1'])
})
