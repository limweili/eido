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
import { runGroupCompression, type CompletionStream } from '../src/brain/runEngine'
import { closedBoard, useGraph } from '../src/graph/store'
import { packagedProfilePersistence } from '../src/graph/store/profileSession'
import type { Connection } from '../src/graph/types'
import { words } from '../src/shared/words'
import { restart, save, startAgainAfterRefusedSave, store, useLiveEido } from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()
const { beginConversationRunOnBoard, continueConversationRunOnBoard, setKeyPromptOpen } = store()

afterEach(() => {
  vi.restoreAllMocks()
  useGraph.setState({ beginConversationRunOnBoard, continueConversationRunOnBoard, setKeyPromptOpen })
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
  const compactionStream: CompletionStream = async (instruction, { onChunk }) => {
    const summary = instructions.push(instruction)
    await during(summary)
    onChunk(`SUMMARY ${summary}`)
    return ''
  }
  return { instructions, compactionStream }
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
  ['before the summary is asked for', 2, 0],
  ['while the summary is made', 0, 1],
])('compacts a Group once and uses it when the person leaves %s', async (_when, accessCall, summaryCall) => {
  const { conversation } = addConversation({ group: true })
  whenAccessIsAsked(accessCall, () => open('second'))
  const summary = summaries((made) => made === summaryCall ? open('second') : undefined)
  const answer = answers()
  expect(await runConversation(conversation, { rounds: 1, stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: true, status: 'done' })
  expect(store().currentIdeaId).toBe('second')
  expect(summary.instructions).toHaveLength(1)
  expect(answer.instructions[0]).toContain('SUMMARY 1')
  await openAfterRestart('first')
  expect(statuses('groupDigest')).toEqual(['done'])
  expect(versions()).toEqual([['Answer 1']])
  expect(await runConversation(conversation, { rounds: 1, stream: answer.stream, compactionStream: summary.compactionStream }))
    .toMatchObject({ ok: true, status: 'done' })
  expect(summary.instructions).toHaveLength(1)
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
  useGraph.setState({
    beginConversationRunOnBoard: async (...asked) => {
      const started = beginConversationRunOnBoard(...asked)
      await vi.waitFor(() => expect(closedBoard('first')?.runs).toHaveLength(1))
      closing = stopAllConversations()
      return started
    },
  })
  const answer = answers()
  const ended = runConversation(conversation, { stream: answer.stream })
  await open('second')
  expect(await ended).toMatchObject({ ok: true, status: 'canceled' })
  await closing
  expect(answer.instructions).toEqual([])
  await openAfterRestart('first')
  expect(statuses('conversation')).toEqual(['canceled'])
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
