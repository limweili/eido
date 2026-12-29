import { expect, it } from 'vitest'
import { followUpImagesNotSent } from '../src/brain/followUpImagesNotSent'
import { runFollowUp } from '../src/brain/followUpRunner'
import { makeVariations, runCard, runGroupCompression } from '../src/brain/runEngine'
import { isAgentUndoEntry } from '../src/graph/commitFunnel'
import { useGraph } from '../src/graph/store'
import { agentInCard, hasCard, restart, save, store, useLiveEido } from './fixtures/liveEido'
import { request, requests, useStreamedAnswers, writing } from './fixtures/streamedAnswers'

const { refusedSaves } = useLiveEido()

useStreamedAnswers()

function board() {
  const { cards, connections, outputs, runs } = store()
  const content = cards.map(({ createdBy: _createdBy, lastModifiedBy: _lastModifiedBy, ...card }) => card)
  return JSON.parse(JSON.stringify({ cards: content, connections, outputs, runs })) as unknown
}

async function expectSavedAsShown() {
  await save()
  const shown = board()
  await restart()
  expect(board()).toEqual(shown)
  expect(refusedSaves).toEqual([])
}

const note = (body: string, x = 4000) => ['card.create', { kind: 'note', body, position: { x, y: 0 } }] as const
const stillWriting = () => /"(running|streaming)"/.test(JSON.stringify([store().runs, store().outputs]))

const texts = () => store().outputs.flatMap(({ versions }) => versions.map(({ text }) => text))

function addAsk() {
  const id = store().addCard('askAi', { x: 900, y: 0 })
  store().setCardText(id, 'Name three fruits')
  return id
}

async function answered(askId: string, text = 'First answer') {
  const outcome = runCard(askId)
  const { send, end } = await request(0)
  send(text)
  end()
  await outcome
  requests.length = 0
}

function addGroup() {
  const id = store().createGroupFromSelection(['first-note', store().addCard('note', { x: 0, y: 900 })])!
  store().setCardText('first-note', 'A long made-up note about fruit')
  return id
}

const kinds: [string, () => Promise<() => Promise<unknown>>][] = [
  ['an answer', async () => {
    const askId = addAsk()
    return () => runCard(askId)
  }],
  ['a variation', async () => {
    const askId = addAsk()
    await answered(askId)
    return () => makeVariations(askId, 1)
  }],
  ['a follow-up', async () => {
    await answered(addAsk())
    const versionId = store().outputs[0]!.versions[0]!.id
    return () => runFollowUp(versionId, 'Why?')
  }],
  ['a second follow-up', async () => {
    await answered(addAsk())
    const versionId = store().outputs[0]!.versions[0]!.id
    const first = runFollowUp(versionId, 'Why?')
    const { send, end } = await request(0)
    send('First reply')
    end()
    await first
    requests.length = 0
    return () => runFollowUp(versionId, 'And then?')
  }],
  ['a Group summary', async () => {
    const groupId = addGroup()
    return () => runGroupCompression(groupId)
  }],
]

it.each(kinds)('takes back only the agent edit while %s is being written, and then the answer', async (_kind, prepare) => {
  const ask = await prepare()
  await save()
  const before = board()
  const outcome = ask()
  const { signal, send } = await request(0)
  send('Half')
  await writing('Half')
  const [added] = await agentInCard(note('Agent Note'))
  send(' and')
  await writing('Half and')

  store().undo()
  expect(hasCard(added!)).toBe(false)
  expect(signal.aborted).toBe(false)
  store().redo()
  expect(hasCard(added!)).toBe(true)
  store().undo()
  send(' more')
  await writing('Half and more')
  expect(signal.aborted).toBe(false)

  store().undo()
  expect(signal.aborted).toBe(true)
  await outcome
  expect(requests).toHaveLength(1)
  expect(board()).toEqual(before)

  store().redo()
  store().redo()
  expect(hasCard(added!)).toBe(true)
  expect(JSON.stringify(store().outputs)).toContain('Half and more')
  expect(stillWriting()).toBe(false)
  await expectSavedAsShown()
})

it.each([
  ['an answer', false], ['a variation', false], ['a Group summary', true],
] as const)('deletes the Card again with Redo when %s was taken back too', async (kind, deletesGroup) => {
  const ask = await kinds.find(([name]) => name === kind)![1]()
  await save()
  const before = board()
  const outcome = ask()
  const { send } = await request(0)
  send('Half')
  await writing('Half')
  const cardId = deletesGroup ? store().cards.find((card) => card.kind === 'group')!.id : store().outputs[0]!.resultCardId
  await agentInCard(['card.delete', { cardId }])

  for (let round = 0; round < 2; round += 1) {
    store().undo()
    store().undo()
    expect(board()).toEqual(before)
    store().redo()
    expect(hasCard(cardId)).toBe(true)
    store().redo()
    expect(hasCard(cardId)).toBe(false)
  }
  await outcome
  expect(stillWriting()).toBe(false)
  await expectSavedAsShown()
})

it('keeps a Card on Redo of an agent delete when its answer got more text after Undo', async () => {
  const outcome = runCard(addAsk())
  const { send, end } = await request(0)
  send('Half')
  await writing('Half')
  const { resultCardId } = store().outputs[0]!
  await agentInCard(['card.delete', { cardId: resultCardId }])
  store().undo()
  send(' and more')
  end()
  expect(await outcome).toMatchObject({ ok: true, status: 'done' })

  store().redo()

  expect(hasCard(resultCardId)).toBe(true)
  expect(texts()).toEqual(['Half and more'])
  await expectSavedAsShown()
})

it.each(['id', 'text', 'status'] as const)('stops a second follow-up when the %s of an earlier message changes', async (field) => {
  const outcome = (await kinds.find(([name]) => name === 'a second follow-up')![1]())()
  const { send, signal } = await request(0)
  send('Half')
  await writing('Half')
  useGraph.setState(({ outputs }) => ({
    outputs: outputs.map((output) => ({
      ...output,
      versions: output.versions.map((version) => ({
        ...version,
        followUpThread: {
          ...version.followUpThread!,
          messages: version.followUpThread!.messages.map((message, index) => (
            index === 1 ? { ...message, [field]: field === 'status' ? 'stopped' : 'changed' } : message
          )),
        },
      })),
    })),
  }))
  send(' and more')

  await outcome
  expect(signal.aborted).toBe(true)
  expect(JSON.stringify(store().outputs)).not.toContain('Half and more')
})

it.each(kinds)('takes back agent edits before and after the end of %s, and the answer between them', async (_kind, prepare) => {
  const ask = await prepare()
  await save()
  const states = [board()]
  const outcome = ask()
  const { send, end } = await request(0)
  send('Half')
  await writing('Half')
  await agentInCard(note('First agent Note'))
  send(' and more')
  end()
  expect(await outcome).toMatchObject({ ok: true, status: 'done' })
  await agentInCard(note('Second agent Note', 4500))
  const last = board()

  for (let round = 0; round < 2; round += 1) {
    store().undo()
    store().undo()
    expect(JSON.stringify(store().outputs)).toContain('Half and more')
    expect(stillWriting()).toBe(false)
    store().undo()
    expect(board()).toEqual(states[0])
    store().redo()
    store().redo()
    store().redo()
    expect(board()).toEqual(last)
  }
  await expectSavedAsShown()
})

it.each([
  ['Result', false], ['Result', true], ['Ask AI', false], ['Ask AI', true],
] as const)('keeps the answer when an agent deletes its %s Card, with the answer ended before Undo: %s', async (which, ended) => {
  const askId = addAsk()
  await save()
  const before = board()
  const outcome = runCard(askId)
  const { signal, send, end } = await request(0)
  send('Half')
  await writing('Half')
  const cardId = which === 'Result' ? store().outputs[0]!.resultCardId : askId
  await agentInCard(['card.delete', { cardId }])
  expect(hasCard(cardId)).toBe(false)
  if (ended) {
    send(' and more')
    end()
    await outcome
  }

  store().undo()
  expect(hasCard(cardId)).toBe(true)
  expect(stillWriting()).toBe(!ended)
  store().redo()
  expect(hasCard(cardId)).toBe(false)
  store().undo()
  expect(hasCard(cardId)).toBe(true)
  expect(signal.aborted).toBe(false)
  if (!ended) {
    send(' and more')
    end()
    expect(await outcome).toMatchObject({ ok: true, status: 'done' })
  }
  expect(requests).toHaveLength(1)
  expect(stillWriting()).toBe(false)
  expect(store().outputs[0]!.versions).toMatchObject(ended && which === 'Result'
    ? [{ text: 'Half', provisional: true, provisionalReason: 'failed' }]
    : [{ text: 'Half and more' }])

  store().undo()
  expect(board()).toEqual(before)
  store().redo()
  await expectSavedAsShown()
})

it('takes back the edits of an agent, and never the answer that it started', async () => {
  const askId = addAsk()
  await save()
  const outcome = runCard(askId, { triggeredBy: { kind: 'agent', client: 'codex', sessionId: 'agent-session' } })
  const { signal, send, end } = await request(0)
  send('Half')
  await writing('Half')
  const [first] = await agentInCard(note('First agent Note'))
  send(' and more')
  end()
  expect(await outcome).toMatchObject({ ok: true, status: 'done' })
  const [second] = await agentInCard(note('Second agent Note', 4500))
  expect(store().undoStack.filter(isAgentUndoEntry)).toHaveLength(2)

  store().undo()
  store().undo()
  expect([hasCard(first!), hasCard(second!), hasCard(askId)]).toEqual([false, false, true])
  expect(signal.aborted).toBe(false)
  expect(texts()).toEqual(['Half and more'])
  store().redo()
  store().redo()
  expect([hasCard(first!), hasCard(second!)]).toEqual([true, true])
  expect(texts()).toEqual(['Half and more'])
  await expectSavedAsShown()
})

it('takes back the new Card of the person after the agent edit, and lets the answer go on', async () => {
  const askId = addAsk()
  const outcome = runCard(askId)
  const { signal, send, end } = await request(0)
  send('Half')
  await writing('Half')
  const mine = store().addCard('note', { x: 0, y: 2000 })
  const [added] = await agentInCard(note('Agent Note'))

  store().undo()
  expect([hasCard(added!), hasCard(mine)]).toEqual([false, true])
  store().undo()
  expect(hasCard(mine)).toBe(false)
  expect(signal.aborted).toBe(false)
  send(' and more')
  end()

  expect(await outcome).toMatchObject({ ok: true, status: 'done' })
  expect(texts()).toEqual(['Half and more'])
  await expectSavedAsShown()
})

it('keeps the names of images that were not sent with their question', async () => {
  await answered(addAsk())
  const { resultCardId, versions } = store().outputs[0]!
  const question = { id: 'question', role: 'user' as const, text: 'What is on it?', createdAt: '2026-01-01T00:00:00.000Z', status: 'complete' as const }
  const names = () => followUpImagesNotSent(store().cards.find(({ id }) => id === resultCardId), question)
  const replies = () => store().outputs[0]!.versions[0]!.followUpThread?.messages.map(({ status }) => status)
  await store().beginFollowUpTurn(
    versions[0]!.id, question, { ...question, id: 'reply', role: 'assistant', text: '', status: 'streaming' }, ['photo.png'],
  )
  store().appendFollowUpChunk(versions[0]!.id, 'reply', 'Half')
  await save()
  const [added] = await agentInCard(note('Agent Note'))
  expect(names()).toEqual(['photo.png'])

  for (let round = 0; round < 2; round += 1) {
    store().undo()
    expect(hasCard(added!)).toBe(false)
    expect(names()).toEqual(['photo.png'])
    store().undo()
    expect([names(), replies()]).toEqual([undefined, undefined])
    store().redo()
    expect([names(), replies()]).toEqual([['photo.png'], ['complete', 'stopped']])
    store().redo()
    expect(hasCard(added!)).toBe(true)
  }
  await expectSavedAsShown()
})

it('drops the image names of a question that was never sent, and no others', async () => {
  await answered(addAsk())
  const { resultCardId, versions } = store().outputs[0]!
  const versionId = versions[0]!.id
  const steps = store().undoStack.length
  const ask = async (id: string, createdAt: string) => {
    const question = { id, role: 'user' as const, text: 'What is on it?', createdAt, status: 'complete' as const }
    await store().beginFollowUpTurn(
      versionId, question, { ...question, id: `${id}-reply`, role: 'assistant', text: '', status: 'streaming' }, [`${id}.png`],
    )
    return () => followUpImagesNotSent(store().cards.find((card) => card.id === resultCardId), question)
  }
  const first = await ask('first-question', '2026-01-01T00:00:00.000Z')
  store().appendFollowUpChunk(versionId, 'first-question-reply', 'A reply')
  store().finishFollowUpMessage(versionId, 'first-question-reply', 'complete')
  const second = await ask('second-question', '2026-01-01T00:01:00.000Z')

  store().discardUnsentFollowUp(versionId, 'second-question', 'second-question-reply')

  expect([first(), second()]).toEqual([['first-question.png'], undefined])
  expect(store().undoStack).toHaveLength(steps + 1)
  store().undo()
  expect(first()).toBeUndefined()
  const third = await ask('third-question', '2026-01-01T00:02:00.000Z')
  store().discardUnsentFollowUp(versionId, 'third-question', 'third-question-reply')
  expect(third()).toBeUndefined()
  expect(store().cards.find((card) => card.id === resultCardId)).not.toHaveProperty('meta')
  await expectSavedAsShown()
})
