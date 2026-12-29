import { expect, it, vi } from 'vitest'
import { runFollowUp } from '../src/brain/followUpRunner'
import { researchJobOf } from '../src/brain/researchJobMeta'
import { cancelAiRun, makeVariations, resumeResearchRun, runCard, runGroupCompression } from '../src/brain/runEngine'
import { useGraph } from '../src/graph/store'
import { agentAddsNote, restart, save, store, useLiveEido } from './fixtures/liveEido'
import { request, requests, useStreamedAnswers, writing } from './fixtures/streamedAnswers'

const { refusedSaves } = useLiveEido()

const BOARD = 'first'

useStreamedAnswers()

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
  ['a Group summary', async () => {
    const groupId = addGroup()
    return () => runGroupCompression(groupId)
  }],
]

it.each(kinds.flatMap(([kind, prepare]) => [false, true].map((redo) => ({ kind, prepare, redo }))))(
  'stops the request for $kind that Undo takes back, with Redo before it ended: $redo',
  async ({ prepare, redo }) => {
    const ask = await prepare()
    await save()
    const before = texts()
    const outcome = ask()
    const { signal, send } = await request(0)
    send('Half')
    await writing('Half')
    expect(signal.aborted).toBe(false)

    store().undo()
    expect(signal.aborted).toBe(true)
    if (redo) store().redo()

    expect(await outcome).toMatchObject({ ok: true })
    expect(requests).toHaveLength(1)
    if (!redo) {
      expect(texts()).toEqual(before)
      store().redo()
    }
    expect(JSON.stringify(store().outputs)).toContain('Half')
    expect(JSON.stringify([store().runs, store().outputs])).not.toMatch(/"(running|streaming)"/)
    const shown = store().outputs
    await save()
    await restart()
    expect(store().outputs).toEqual(shown)
    expect(refusedSaves).toEqual([])
  },
)

it.each(kinds)('lets the request for %s end when Undo and Redo change something else', async (_kind, prepare) => {
  const ask = await prepare()
  const outcome = ask()
  const { signal, send, end } = await request(0)
  send('Half')
  await writing('Half')
  store().addCard('note', { x: 0, y: 2000 })
  store().undo()
  store().redo()
  send(' and more')
  end()

  expect(await outcome).toMatchObject({ ok: true, status: 'done' })
  expect(signal.aborted).toBe(false)
  expect(requests).toHaveLength(1)
  expect(JSON.stringify(store().outputs)).toContain('Half and more')
})

it.each(kinds)('does not stop anything when Undo takes back %s that ended', async (_kind, prepare) => {
  const ask = await prepare()
  await save()
  const before = texts()
  const outcome = ask()
  const { send, end } = await request(0)
  send('Whole answer')
  end()
  expect(await outcome).toMatchObject({ ok: true, status: 'done' })
  const abort = vi.spyOn(AbortController.prototype, 'abort')

  store().undo()

  expect(texts()).toEqual(before)
  expect(abort).not.toHaveBeenCalled()
  abort.mockRestore()
})

it('adds no step when a copy of another Board stops a question while it is saved', async () => {
  await answered(addAsk())
  await save()
  const versionId = store().outputs[0]!.versions[0]!.id
  const steps = store().undoStack.length
  const seen: string[] = []
  let copying: Promise<void> | undefined
  const stopWatching = useGraph.subscribe(({ outputs, undoStack, currentIdeaId }) => {
    const reply = outputs[0]?.versions[0]?.followUpThread?.messages[1]
    if (currentIdeaId !== BOARD || !reply) return
    copying ??= store().duplicateIdea('second')
    seen.push(`${reply.status}: ${undoStack.length - steps}`)
  })

  expect(await runFollowUp(versionId, 'Why?')).toMatchObject({ ok: false, reason: 'plan-changed' })
  await copying
  stopWatching()

  expect([...new Set(seen)]).toEqual(['streaming: 1', 'stopped: 1'])
  expect(requests).toEqual([])
})

it('lets an answer end while the person looks at another Board', async () => {
  const outcome = runCard(addAsk())
  const { signal, send, end } = await request(0)
  send('Half')
  await writing('Half')
  await store().loadIdea('second')
  send(' and more')
  end()

  expect(await outcome).toMatchObject({ ok: true, status: 'done' })
  expect(signal.aborted).toBe(false)
  await store().loadIdea(BOARD)
  expect(texts()).toEqual(['Half and more'])
})

it.each(kinds.flatMap(([kind, prepare]) => [BOARD, 'second'].map((edited) => ({ kind, prepare, edited }))))(
  'lets the request for $kind end when an agent edits the Board $edited',
  async ({ prepare, edited }) => {
    const ask = await prepare()
    const outcome = ask()
    const { signal, send, end } = await request(0)
    send('Half')
    await writing('Half')
    await save()
    await agentAddsNote(edited)
    send(' and')
    await writing('Half and')
    send(' more')
    end()

    expect(await outcome).toMatchObject({ ok: true, status: 'done' })
    expect(signal.aborted).toBe(false)
    expect(JSON.stringify(store().outputs)).toContain('Half and more')
    expect(JSON.stringify([store().runs, store().outputs])).not.toMatch(/"(running|streaming|stopped)"/)
  },
)

it('ends the run when the person deletes its Result and presses Stop', async () => {
  const askId = addAsk()
  const outcome = runCard(askId)
  const { signal, send } = await request(0)
  send('Half')
  await writing('Half')
  store().deleteCard(store().outputs[0]!.resultCardId)

  cancelAiRun(askId)

  expect(await outcome).toMatchObject({ ok: true, status: 'canceled' })
  expect(signal.aborted).toBe(true)
  expect(store().runs.map(({ status }) => status)).toEqual(['canceled'])
  store().undo()
  expect(store().outputs[0]!.versions[0]).toMatchObject({ text: 'Half', provisional: true, provisionalReason: 'canceled' })
  await save()
  await restart()
  expect(store().runs.map(({ status }) => status)).toEqual(['canceled'])
  expect(refusedSaves).toEqual([])
})

const cutOff = [{ text: 'Half', provisional: true, provisionalReason: 'failed' }]

it.each(kinds.slice(0, 2))('takes back %s that broke off in one Undo and brings it back incomplete', async (_kind, prepare) => {
  const ask = await prepare()
  await save()
  const { outputs, runs } = store()
  const steps = store().undoStack.length
  const outcome = ask()
  const { send, breakOff } = await request(0)
  send('Half')
  await writing('Half')
  breakOff()
  expect(await outcome).toMatchObject({ ok: false, message: 'errConnectionLost' })
  const kept = store().outputs
  expect(kept[0]!.versions.slice(-1)).toMatchObject(cutOff)
  expect(store().undoStack).toHaveLength(steps + 1)

  for (let round = 0; round < 2; round += 1) {
    store().undo()
    expect(store().outputs).toEqual(outputs)
    expect(store().runs).toEqual(runs)
    store().redo()
    expect(store().outputs).toEqual(kept)
    expect(store().runs.map(({ status }) => status).slice(-1)).toEqual(['failed'])
  }
  await save()
  await restart()
  expect(store().outputs).toEqual(kept)
  expect(refusedSaves).toEqual([])
})

it.each(kinds.flatMap(([kind, prepare]) => (['before', 'after'] as const).map((when) => ({ kind, prepare, when }))))(
  'brings nothing back when $kind breaks off just $when Undo',
  async ({ prepare, when }) => {
    const ask = await prepare()
    await save()
    const { outputs, runs } = store()
    const outcome = ask()
    const { signal, send, breakOff } = await request(0)
    send('Half')
    await writing('Half')

    if (when === 'before') breakOff()
    store().undo()
    if (when === 'after') breakOff()

    expect(signal.aborted).toBe(true)
    await outcome
    expect(store().outputs).toEqual(outputs)
    expect(store().runs).toEqual(runs)
    store().redo()
    expect(JSON.stringify([store().runs, store().outputs])).not.toMatch(/"(running|streaming)"/)
    expect(JSON.stringify(store().outputs)).toContain('Half')
    store().undo()
    await save()
    await restart()
    expect(store().outputs).toEqual(outputs)
    expect(refusedSaves).toEqual([])
  },
)

it.each(kinds.flatMap(([kind, prepare]) => (['Undo', 'Undo and Redo'] as const).map((after) => ({ kind, prepare, after }))))(
  'keeps a new answer clean after $kind broke off and $after',
  async ({ prepare, after }) => {
    const ask = await prepare()
    await save()
    const first = ask()
    const { send, breakOff } = await request(0)
    send('Half')
    await writing('Half')
    store().undo()
    breakOff()
    await first
    if (after === 'Undo and Redo') store().redo()
    const left = JSON.stringify(store().outputs)
    const before = JSON.parse(JSON.stringify([store().outputs, store().runs]))

    const second = ask()
    const next = await request(1)
    next.send('Whole answer')
    next.end()
    expect(await second).toMatchObject({ ok: true })

    const now = JSON.stringify(store().outputs)
    expect(now).toContain('Whole answer')
    expect(now.split('Half')).toHaveLength(left.split('Half').length)
    expect(now.split('"provisional":true')).toHaveLength(left.split('"provisional":true').length)
    expect(JSON.stringify([store().runs, store().outputs])).not.toMatch(/"(running|streaming)"/)
    store().undo()
    expect(JSON.parse(JSON.stringify([store().outputs, store().runs]))).toEqual(before)
    store().redo()
    expect(JSON.stringify(store().outputs)).toBe(now)
    await save()
    await restart()
    expect(store().outputs).toEqual(JSON.parse(now))
    expect(refusedSaves).toEqual([])
  },
)

it('asks for no further variation when Undo takes back the first', async () => {
  const askId = addAsk()
  const outcome = makeVariations(askId, 3)
  const { send } = await request(0)
  send('Half')
  await writing('Half')

  store().undo()
  await outcome

  expect(requests).toHaveLength(1)
  expect(store().runs).toEqual([])
})

it('asks for no answer when Undo takes back the Group summary that it waits for', async () => {
  const groupId = addGroup()
  const askId = addAsk()
  store().addConnection(groupId, askId)
  const connection = store().connections.find(({ to }) => to.cardId === askId)!
  useGraph.setState(({ connections }) => ({
    connections: connections.map((item) => item === connection ? { ...item, meta: { groupMode: 'compress' } } : item),
  }))
  const outcome = runCard(askId)
  const { signal, send } = await request(0)
  send('Half')
  await writing('Half')

  store().undo()

  expect(await outcome).toMatchObject({ ok: true, status: 'canceled' })
  expect(signal.aborted).toBe(true)
  expect(requests).toHaveLength(1)
  expect(store().runs).toEqual([])
})

it('lets an agent run end, because its start is no Undo step of the person', async () => {
  const askId = addAsk()
  const outcome = runCard(askId, { triggeredBy: { kind: 'agent', client: 'codex', sessionId: 'agent-session' } })
  const { signal, send, end } = await request(0)
  send('Half')
  await writing('Half')

  while (store().undoStack.length) store().undo()
  send(' and more')
  end()

  expect(await outcome).toMatchObject({ ok: true, status: 'done' })
  expect(signal.aborted).toBe(false)
  expect(requests).toHaveLength(1)
  expect(texts()).toEqual(['Half and more'])
})

it('stops waiting for a research report when Undo takes back its run, and keeps the job for later', async () => {
  const askId = addAsk()
  await store().recordCardResearchJob(askId, 'job-7')
  useGraph.setState(({ settings }) => ({ settings: { ...settings, linkupKey: 'made-up-key' } }))
  const signals: AbortSignal[] = []
  vi.stubGlobal('fetch', (_input: RequestInfo | URL, init?: RequestInit) => new Promise((_resolve, reject) => {
    const signal = init!.signal!
    signals.push(signal)
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
  }))
  const outcome = resumeResearchRun(askId)
  await vi.waitFor(() => expect(signals).toHaveLength(1))

  store().undo()

  expect(signals[0]!.aborted).toBe(true)
  expect(await outcome).toMatchObject({ ok: true, status: 'canceled' })
  expect(signals).toHaveLength(1)
  expect(researchJobOf(store().cards.find(({ id }) => id === askId))).toMatchObject({ id: 'job-7' })
})
