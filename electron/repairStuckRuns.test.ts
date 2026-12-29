import { expect, it } from 'vitest'
import { researchJobOf } from '../src/brain/researchJobMeta'
import { createSourceContextSnapshot, sourceChangeStatus } from '../src/brain/sourceContext'
import { sanitizeDuplicateExecutionState } from '../src/graph/duplicateBoardSanitize'
import { useGraph } from '../src/graph/store'
import { packagedProfilePersistence } from '../src/graph/store/profileSession'
import type { ConversationProvenance, OutputVersion } from '../src/graph/types'
import {
  agentAddsNote,
  backupFile,
  boardFile,
  restart,
  save,
  store,
  useLiveEido,
  whenChoosingAnExportFile,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const BOARD = 'first'
const BOARD_NOTE = 'first-note'

const talk: ConversationProvenance = {
  settings: { topic: 'Fruit', style: 'debate', turnsPerParticipant: 1 },
  participants: [], sharedContext: [], topLevelMods: [], turns: [],
}

function start() {
  const askId = store().addCard('askAi', { x: 900, y: 0 })
  return store().beginRun(askId, {
    text: 'Made-up question', model: 'made-up-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
}

const run = (id: string) => store().runs.find((item) => item.id === id)
const version = (id: string) => store().outputs.flatMap(({ versions }) => versions).find((item) => item.id === id)

async function leaveRunning(runId: string, change: (version: OutputVersion) => OutputVersion = (item) => item) {
  useGraph.setState(({ runs, outputs }) => ({
    runs: runs.map((item) => {
      if (item.id !== runId) return item
      const { finishedAt: _finishedAt, errorMessage: _errorMessage, ...left } = item
      return { ...left, status: 'running' }
    }),
    outputs: outputs.map((output) => ({ ...output, versions: output.versions.map(change) })),
  }))
  store().setCardText('first-note', `Typed while ${runId} was left running`)
  await save()
}

async function answered(text = 'Apple, pear') {
  const begun = start()
  store().appendVersionText(begun.versionId, text, BOARD)
  await store().finishRun(begun.runId, BOARD)
  return begun
}

it('gives a run that was left running its recorded end when Eido starts, and saves it', async () => {
  const { runId, versionId } = await answered()
  const [ended, answer] = [run(runId), version(versionId)]
  await leaveRunning(runId)
  await restart()

  expect(run(runId)).toEqual(ended)
  expect(version(versionId)).toEqual(answer)
  expect(store().undoStack).toEqual([])

  const events = store().intentLog.length
  store().setCardText('first-note', 'Typed after the repair')
  await save()
  await restart()
  expect(run(runId)).toEqual(ended)
  expect(store().intentLog.filter(({ type }) => type === 'run.completed')).toHaveLength(1)
  expect(store().intentLog.length).toBeGreaterThanOrEqual(events)
  expect(refusedSaves).toEqual([])
})

it('marks a stopped answer as stopped and keeps its text', async () => {
  const { runId, versionId } = start()
  store().appendVersionText(versionId, 'Half', BOARD)
  await store().cancelRun(runId, BOARD)
  const ended = run(runId)
  await leaveRunning(runId, ({ provisional: _provisional, provisionalReason: _reason, ...item }) => item)
  await restart()

  expect(run(runId)).toEqual(ended)
  expect(version(versionId)).toMatchObject({ text: 'Half', provisional: true, provisionalReason: 'canceled' })
})

it('gives a failed run its message back', async () => {
  const { runId } = start()
  await store().failRun(runId, 'Made-up failure', BOARD)
  const ended = run(runId)
  expect(ended?.errorMessage).toBeTruthy()
  await leaveRunning(runId)
  await restart()

  expect(run(runId)).toEqual(ended)
})

it('gives each of two stuck runs its own end', async () => {
  const done = await answered()
  const stopped = start()
  store().appendVersionText(stopped.versionId, 'Half', BOARD)
  await store().cancelRun(stopped.runId, BOARD)
  const ended = store().runs
  await leaveRunning(done.runId)
  await leaveRunning(stopped.runId)
  await restart()

  expect(store().runs).toEqual(ended)
  expect(version(done.versionId)?.provisional).toBeUndefined()
  expect(version(stopped.versionId)?.provisionalReason).toBe('canceled')
})

it.each([
  ['goes back to the whole answer', false], ['stays with a broken-off answer that is kept', true],
] as const)('%s when a variation broke off', async (_name, accepted) => {
  const whole = await answered()
  const askId = store().cards.find(({ kind }) => kind === 'askAi')!.id
  const { runId, versionId } = store().beginRun(askId, {
    text: 'Made-up question', model: 'made-up-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
  await store().failRun(runId, 'errConnectionLost', BOARD, { keptText: 'Half' })
  const broken = version(versionId)
  expect(store().outputs[0]!.chosenVersionId).toBe(whole.versionId)
  useGraph.setState(({ outputs }) => ({ outputs: outputs.map((output) => ({ ...output, chosenVersionId: versionId })) }))
  await leaveRunning(runId, ({ provisional: _provisional, provisionalReason: _reason, ...item }) => (
    accepted && item.id === versionId ? { ...item, accepted } : item
  ))
  await restart()

  expect(version(versionId)).toEqual(accepted ? { ...broken, accepted } : broken)
  expect(store().outputs[0]!.chosenVersionId).toBe(accepted ? versionId : whole.versionId)
})

it.each([
  ['a stopped answer', async (runId: string) => { await store().cancelRun(runId, BOARD, { finalText: 'Half' }) }, 0],
  ['another broken-off answer', async (runId: string) => { await store().failRun(runId, 'errConnectionLost', BOARD, { keptText: 'Half' }) }, 1],
] as const)('keeps %s chosen that the person chose before', async (_name, end, stuck) => {
  const first = start()
  await end(first.runId)
  const askId = store().cards.find(({ kind }) => kind === 'askAi')!.id
  const second = store().beginRun(askId, {
    text: 'Made-up question', model: 'made-up-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
  store().appendVersionText(second.versionId, 'Whole', BOARD)
  await store().finishRun(second.runId, BOARD)
  const third = store().beginRun(askId, {
    text: 'Made-up question', model: 'made-up-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
  await store().cancelRun(third.runId, BOARD, { finalText: 'Third' })
  store().chooseVersion(store().outputs[0]!.id, first.versionId)
  await leaveRunning([first, third][stuck]!.runId)
  await restart()

  expect(run([first, third][stuck]!.runId)?.status).not.toBe('running')
  expect(store().outputs[0]!.chosenVersionId).toBe(first.versionId)
})

it('says again why a Conversation failed', async () => {
  const conversation: ConversationProvenance = {
    settings: { topic: 'Fruit', style: 'debate', turnsPerParticipant: 1 },
    participants: [], sharedContext: [], topLevelMods: [], turns: [],
  }
  const cardId = store().addCard('askAi', { x: 900, y: 0 })
  const { runId, versionId } = store().beginConversationRun(cardId, {
    model: store().settings.model, provider: store().settings.provider, usedCardIds: [], usedConnectionIds: [], conversation,
  })
  store().appendTranscriptMessage(versionId, {
    id: 'message-1', speakerKind: 'participant', speakerName: 'One', text: 'First turn', streaming: true,
  })
  store().finishTranscriptMessage(versionId, 'message-1')
  await store().failRun(runId, 'errConnectionLost', BOARD)
  const failed = version(versionId)
  expect(failed?.provisionalMessage).toBe('errConnectionLost')
  await leaveRunning(runId, ({ provisional: _provisional, provisionalReason: _reason, provisionalMessage: _message, ...item }) => item)
  await restart()

  expect(version(versionId)).toEqual(failed)
})

it.each<[string, readonly string[], () => Promise<string>]>([
  ['never ended', ['Half'], async () => {
    const { runId, versionId } = start()
    store().appendVersionText(versionId, 'Half', BOARD)
    return runId
  }],
  ['finished, but its text is gone', [], async () => {
    const { runId } = await answered()
    await leaveRunning(runId, (item) => ({ ...item, text: ' ' }))
    return runId
  }],
  ['finished, but its Result is gone', [], async () => {
    const { runId } = await answered()
    store().deleteCard(store().outputs[0]!.resultCardId)
    await leaveRunning(runId)
    return runId
  }],
])('ends a run as cut off that %s', async (_name, texts, prepare) => {
  const runId = await prepare()
  await save()
  const cardIds = store().cards.map(({ id }) => id)
  await restart()

  expect(run(runId)).toMatchObject({ status: 'failed', errorMessage: 'errEidoClosed' })
  expect(store().outputs.flatMap(({ versions }) => versions.map(({ text }) => text))).toEqual(texts)
  expect(store().cards.map(({ id }) => id)).toEqual(cardIds)
})

it('repairs another Board when the person opens it', async () => {
  const { runId } = await answered()
  const ended = run(runId)
  await leaveRunning(runId)
  await save()
  await store().loadIdea('second')
  await restart()
  expect(store().currentIdeaId).toBe('second')

  await store().loadIdea(BOARD)
  expect(run(runId)).toEqual(ended)
})

it('ends a Conversation as cut off that was continued after its end', async () => {
  const conversation: ConversationProvenance = {
    settings: { topic: 'Fruit', style: 'debate', turnsPerParticipant: 1 },
    participants: [], sharedContext: [], topLevelMods: [], turns: [],
  }
  const cardId = store().addCard('askAi', { x: 900, y: 0 })
  const { runId, versionId } = store().beginConversationRun(cardId, {
    model: store().settings.model, provider: store().settings.provider, usedCardIds: [], usedConnectionIds: [], conversation,
  })
  store().appendTranscriptMessage(versionId, {
    id: 'message-1', speakerKind: 'participant', speakerName: 'One', text: 'First turn', streaming: true,
  })
  store().finishTranscriptMessage(versionId, 'message-1')
  store().finishConversationRun(runId)
  store().continueConversationRun(cardId, versionId, conversation)
  store().appendTranscriptMessage(versionId, {
    id: 'message-2', speakerKind: 'participant', speakerName: 'Two', text: 'Half a turn', streaming: true,
  })
  const shown = version(versionId)!
  await save()
  await restart()

  expect(run(runId)).toMatchObject({ status: 'failed', errorMessage: 'errEidoClosed' })
  expect(version(versionId)).toEqual({
    ...shown, provisional: true, provisionalReason: 'failed', provisionalMessage: 'errEidoClosed',
    transcript: shown.transcript!.map((message) => ({ ...message, streaming: false })),
  })
  expect(store().outputs[0]!.chosenVersionId).toBe(versionId)
})

it('keeps the turns of a Conversation that was cut off before its first word', async () => {
  const cardId = store().addCard('askAi', { x: 900, y: 0 })
  const { runId, versionId } = store().beginConversationRun(cardId, {
    model: store().settings.model, provider: store().settings.provider, usedCardIds: [], usedConnectionIds: [],
    conversation: {
      settings: { topic: 'Fruit', style: 'debate', turnsPerParticipant: 1 },
      participants: [], sharedContext: [], topLevelMods: [], turns: [],
    },
  })
  await save()
  await restart()

  expect(run(runId)?.status).toBe('failed')
  expect(version(versionId)).toMatchObject({ provisionalReason: 'failed', provisionalMessage: 'errEidoClosed' })
  expect(store().outputs[0]!.chosenVersionId).toBe(versionId)
})

it('lets a Research answer that was cut off be resumed', async () => {
  const { runId } = start()
  const askId = run(runId)!.askAiCardId
  await store().recordCardResearchJob(askId, 'made-up-job', BOARD)
  await save()
  await restart()

  expect(run(runId)?.status).toBe('failed')
  expect(researchJobOf(store().cards.find(({ id }) => id === askId))?.id).toBe('made-up-job')
})

it('leaves a later end alone when the person opens the Board again', async () => {
  const { runId } = await answered()
  await leaveRunning(runId)
  await restart()
  useGraph.setState(({ runs }) => ({ runs: runs.map((item) => ({ ...item, status: 'canceled' as const })) }))
  store().setCardText('first-note', 'Typed later')
  await save()

  await store().loadIdea('second')
  await store().loadIdea(BOARD)

  expect(run(runId)?.status).toBe('canceled')
})

it('changes no run after the start of Eido', async () => {
  await leaveRunning((await answered()).runId)
  await restart()
  const { runId } = await answered()
  await leaveRunning(runId)
  await save()

  await packagedProfilePersistence()!.hydrate()
  await store().loadIdea('second')
  await store().loadIdea(BOARD)
  await agentAddsNote(BOARD)

  expect(run(runId)?.status).toBe('running')
})

it('keeps the repaired end when an agent edits the Board before it is saved', async () => {
  const { runId } = await answered()
  const ended = run(runId)
  await leaveRunning(runId)
  await restart()
  const cards = store().cards.length

  await expect(agentAddsNote(BOARD)).rejects.toThrow('conflict')
  await agentAddsNote(BOARD)

  expect(store().cards).toHaveLength(cards + 1)
  expect(run(runId)).toEqual(ended)
  await save()
  await restart()
  expect(run(runId)).toEqual(ended)
  expect(refusedSaves).toEqual([])
})

it('never ends a Conversation that the person continues after the start', async () => {
  const cardId = store().addCard('askAi', { x: 900, y: 0 })
  const { runId, versionId } = store().beginConversationRun(cardId, {
    model: store().settings.model, provider: store().settings.provider, usedCardIds: [], usedConnectionIds: [], conversation: talk,
  })
  store().appendTranscriptMessage(versionId, {
    id: 'message-1', speakerKind: 'participant', speakerName: 'One', text: 'First turn', streaming: true,
  })
  store().finishTranscriptMessage(versionId, 'message-1')
  await save()
  await restart()
  expect(run(runId)?.status).toBe('failed')

  store().continueConversationRun(cardId, versionId, talk)
  await save()
  await agentAddsNote(BOARD)
  await store().loadIdea('second')
  await store().loadIdea(BOARD)

  expect(run(runId)?.status).toBe('running')
  store().finishConversationRun(runId)
  expect(run(runId)?.status).toBe('done')
  expect(version(versionId)?.text).toContain('First turn')
  await save()
  expect(refusedSaves).toEqual([])
})

it('imports a Board with a run in it as stopped, and leaves the run that is going alone', async () => {
  whenChoosingAnExportFile(async () => boardFile())
  const { runId, versionId } = start()
  store().appendVersionText(versionId, 'Half', BOARD)
  expect(await store().exportIdea(BOARD)).toBe(true)
  expect(await store().importIdeaFromNative()).toBe(true)

  expect(store().currentIdeaId).not.toBe(BOARD)
  expect(store().runs).toMatchObject([{ status: 'canceled' }])
  expect(store().outputs[0]!.versions).toMatchObject([{ text: 'Half', provisional: true, provisionalReason: 'canceled' }])
  await store().loadIdea(BOARD)
  expect(run(runId)?.status).toBe('running')
  await store().finishRun(runId, BOARD, { finalText: 'Whole' })
  expect(version(versionId)?.text).toBe('Whole')
  expect(refusedSaves).toEqual([])
})

it('imports a finished answer that was left running as finished', async () => {
  whenChoosingAnExportFile(async () => boardFile())
  const { runId } = await answered()
  await leaveRunning(runId)
  expect(await store().exportIdea(BOARD)).toBe(true)
  expect(await store().importIdeaFromNative()).toBe(true)

  expect(store().currentIdeaId).not.toBe(BOARD)
  expect(store().runs).toMatchObject([{ status: 'done' }])
  expect(store().outputs[0]!.versions[0]!.provisional).toBeUndefined()
})

it('shows a run in a restored backup as stopped and keeps its text', async () => {
  whenChoosingAnExportFile(async () => backupFile())
  const { runId, versionId } = start()
  store().appendVersionText(versionId, 'Half', BOARD)
  expect(await store().exportFullBackup()).toBe(true)
  expect(await store().restoreFullBackupFromNative()).toBe(true)

  expect(run(runId)).toMatchObject({ status: 'canceled' })
  expect(run(runId)?.errorMessage).toBeUndefined()
  expect(version(versionId)).toMatchObject({ text: 'Half', provisional: true, provisionalReason: 'canceled' })
  await expect(store().finishRun(runId, BOARD, { finalText: 'Late' })).rejects.toThrow('restored')
  expect(version(versionId)?.text).toBe('Half')
  store().setCardText(BOARD_NOTE, 'Typed after the restore')
  await save()
  await restart()
  expect(run(runId)?.status).toBe('canceled')
  expect(refusedSaves).toEqual([])
})

it.each([
  ['has no text', undefined, 1],
  ['failed with half its text', 'Half', 2],
] as const)('goes back to the whole answer in an imported Board when the variation in it %s', async (_name, keptText, count) => {
  whenChoosingAnExportFile(async () => boardFile())
  await answered()
  const askId = store().cards.find(({ kind }) => kind === 'askAi')!.id
  const { runId } = store().beginRun(askId, {
    text: 'Made-up question', model: 'made-up-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
  if (keptText) {
    await store().failRun(runId, 'errConnectionLost', BOARD, { keptText })
    const [output] = store().outputs
    store().chooseVersion(output!.id, output!.versions[1]!.id)
    await leaveRunning(runId)
  }
  expect(await store().exportIdea(BOARD)).toBe(true)
  expect(await store().importIdeaFromNative()).toBe(true)

  expect(store().currentIdeaId).not.toBe(BOARD)
  const [output] = store().outputs
  expect(output!.versions).toHaveLength(count)
  expect(output!.chosenVersionId).toBe(output!.versions[0]!.id)
  expect(store().runs.map(({ status }) => status)).toEqual(['done', keptText ? 'failed' : 'canceled'])
})

const copies = [
  ['a duplicated Board', () => store().duplicateCurrentIdea()],
  ['an imported Board', async () => {
    whenChoosingAnExportFile(async () => boardFile())
    expect(await store().exportIdea(BOARD)).toBe(true)
    expect(await store().importIdeaFromNative()).toBe(true)
  }],
] as const

it.each([
  ...copies,
  ['a restored backup', async () => {
    whenChoosingAnExportFile(async () => backupFile())
    expect(await store().exportFullBackup()).toBe(true)
    expect(await store().restoreFullBackupFromNative()).toBe(true)
  }],
  ['the next start of Eido', async () => {
    await save()
    await restart()
  }],
] as const)('goes back to the whole answer in %s when a variation is half written', async (_name, copy) => {
  await answered('Whole')
  const askId = store().cards.find(({ kind }) => kind === 'askAi')!.id
  const { versionId } = store().beginRun(askId, {
    text: 'Made-up question', model: 'made-up-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
  store().appendVersionText(versionId, 'Half', BOARD)
  await copy()

  const [output] = store().outputs
  expect(output!.versions.map(({ text }) => text)).toEqual(['Whole', 'Half'])
  expect(output!.versions[1]!.provisional).toBe(true)
  expect(output!.chosenVersionId).toBe(output!.versions[0]!.id)
})

it.each(copies)('makes %s while a Group summary has no text yet', async (_name, copy) => {
  const groupId = store().createGroupFromSelection([BOARD_NOTE, store().addCard('note', { x: 900, y: 0 })])!
  const { runId } = store().beginGroupDigestRun(groupId, {
    text: 'Made-up summary', model: 'made-up-model', provider: store().settings.provider,
    usedCardIds: [BOARD_NOTE], usedConnectionIds: [], digestKey: 'made-up-key',
  })
  await copy()

  expect(store().currentIdeaId).not.toBe(BOARD)
  expect(store().cards.filter(({ kind }) => kind === 'group')).toHaveLength(1)
  expect(store().runs).toMatchObject([{ status: 'canceled' }])
  expect(store().outputs.flatMap(({ versions }) => versions)).toEqual([])
  await store().loadIdea(BOARD)
  expect(run(runId)?.status).toBe('running')
  expect(refusedSaves).toEqual([])
})

it.each(copies)('keeps an answer up to date in %s when a variation of its source has no text yet', async (_name, copy) => {
  await answered()
  const askId = store().cards.find(({ kind }) => kind === 'askAi')!.id
  const sourceId = store().outputs[0]!.resultCardId
  const nextId = store().addCard('askAi', { x: 1800, y: 0 })
  const next = store().beginRun(nextId, {
    text: 'Made-up follow-up', model: 'made-up-model',
    usedCardIds: [sourceId], usedConnectionIds: [], modIds: [], appliedMods: [],
    sourceContext: createSourceContextSnapshot(store().snapshot(), [{ cardId: sourceId }], { ownerCardId: nextId }),
  })
  await store().finishRun(next.runId, BOARD, { finalText: 'Pear' })
  const isUpToDate = () => {
    const pear = store().outputs.flatMap(({ versions }) => versions).find(({ text }) => text === 'Pear')!
    return sourceChangeStatus(store().snapshot(), pear) === null
  }
  expect(isUpToDate()).toBe(true)
  store().beginRun(askId, {
    text: 'Made-up question', model: 'made-up-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
  expect(isUpToDate()).toBe(false)
  await copy()

  expect(store().currentIdeaId).not.toBe(BOARD)
  expect(isUpToDate()).toBe(true)
  expect(refusedSaves).toEqual([])
})

it('says in an imported Board why a Conversation failed', async () => {
  whenChoosingAnExportFile(async () => boardFile())
  const cardId = store().addCard('askAi', { x: 900, y: 0 })
  const { runId, versionId } = store().beginConversationRun(cardId, {
    model: store().settings.model, provider: store().settings.provider, usedCardIds: [], usedConnectionIds: [], conversation: talk,
  })
  store().appendTranscriptMessage(versionId, {
    id: 'message-1', speakerKind: 'participant', speakerName: 'One', text: 'First turn', streaming: true,
  })
  store().finishTranscriptMessage(versionId, 'message-1')
  await store().failRun(runId, 'errConnectionLost', BOARD)
  await leaveRunning(runId, ({ provisional: _provisional, provisionalReason: _reason, provisionalMessage: _message, ...item }) => item)
  expect(await store().exportIdea(BOARD)).toBe(true)
  expect(await store().importIdeaFromNative()).toBe(true)

  expect(store().currentIdeaId).not.toBe(BOARD)
  expect(store().outputs[0]!.versions[0]).toMatchObject({
    provisional: true, provisionalReason: 'failed', provisionalMessage: 'errConnectionLost',
  })
})

it('shows no empty answer for a run without text in a restored backup', async () => {
  whenChoosingAnExportFile(async () => backupFile())
  const whole = await answered()
  const askId = store().cards.find(({ kind }) => kind === 'askAi')!.id
  const { runId } = store().beginRun(askId, {
    text: 'Made-up question', model: 'made-up-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
  expect(await store().exportFullBackup()).toBe(true)
  expect(await store().restoreFullBackupFromNative()).toBe(true)

  expect(run(runId)).toMatchObject({ status: 'canceled' })
  expect(store().outputs[0]).toMatchObject({ chosenVersionId: whole.versionId, versions: [{ id: whole.versionId }] })
  expect(store().outputs[0]!.versions).toHaveLength(1)
})

it('goes back to a kept broken-off answer when the later variation is half written and none is whole', async () => {
  const first = start()
  await store().failRun(first.runId, 'errConnectionLost', BOARD, { keptText: 'Kept half' })
  store().setVersionAccepted(store().outputs[0]!.id, first.versionId, true)
  const askId = store().cards.find(({ kind }) => kind === 'askAi')!.id
  const { versionId } = store().beginRun(askId, {
    text: 'Made-up question', model: 'made-up-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
  store().appendVersionText(versionId, 'Broken', BOARD)
  await save()
  await restart()

  expect(store().outputs[0]!.versions.map(({ text }) => text)).toEqual(['Kept half', 'Broken'])
  expect(store().outputs[0]!.chosenVersionId).toBe(first.versionId)
})

it('goes back to the whole answer, not to a later one that failed before, when the newest is half written', async () => {
  const whole = await answered('Whole')
  const askId = store().cards.find(({ kind }) => kind === 'askAi')!.id
  const again = () => store().beginRun(askId, {
    text: 'Made-up question', model: 'made-up-model',
    usedCardIds: [askId], usedConnectionIds: [], modIds: [], appliedMods: [],
  })
  await store().failRun(again().runId, 'errConnectionLost', BOARD, { keptText: 'Failed before' })
  store().appendVersionText(again().versionId, 'Broken', BOARD)
  await save()
  await restart()

  expect(store().outputs[0]!.versions.map(({ text }) => text)).toEqual(['Whole', 'Failed before', 'Broken'])
  expect(store().outputs[0]!.chosenVersionId).toBe(whole.versionId)
})

it('keeps an answer that was stopped before its first word when its run was left running', async () => {
  const { runId, versionId } = start()
  await store().cancelRun(runId, BOARD)
  const [ended, answer] = [run(runId), version(versionId)]
  expect(answer).toMatchObject({ text: '', provisionalReason: 'canceled' })
  await leaveRunning(runId)
  await restart()

  expect(run(runId)).toEqual(ended)
  expect(version(versionId)).toEqual(answer)
})

it('copies runs that had ended as they are when no end is recorded for them', async () => {
  await answered('Whole')
  await store().cancelRun(start().runId, BOARD)
  const board = { ...store().snapshot(), intentLog: [] }
  expect(board.outputs.map(({ versions }) => versions.map(({ text }) => text))).toEqual([['Whole'], ['']])

  const { runs, outputs } = sanitizeDuplicateExecutionState(board)
  expect(runs).toEqual(board.runs)
  expect(outputs).toEqual(board.outputs)
})
