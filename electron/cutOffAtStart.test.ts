import { expect, it } from 'vitest'
import { cancelAiRun, makeVariations, runCard, runGroupCompression } from '../src/brain/runEngine'
import { isGroupDigestCurrent } from '../src/brain/groupDigestFreshness'
import { boardSnapshotNow } from '../src/canvas/graphSelectors'
import { shared } from '../src/graph/store/sharedState'
import { packagedProfilePersistence } from '../src/graph/store/profileSession'
import { backupFile, restart, save, startAgainAfterRefusedSave, store, useLiveEido, whenChoosingAnExportFile } from './fixtures/liveEido'
import { request, requests, useMadeUpKey, useStreamedAnswers, writing } from './fixtures/streamedAnswers'

const { refusedSaves } = useLiveEido()
useStreamedAnswers()

const NOTE = 'first-note'

function addGroup() {
  const id = store().createGroupFromSelection([NOTE, store().addCard('note', { x: 0, y: 900 })])!
  store().setCardText(NOTE, 'A long made-up note about fruit')
  return id
}

async function answered(ask: () => Promise<unknown>, text = 'Whole') {
  const outcome = ask()
  const { send, end } = await request(requests.length)
  send(text)
  end()
  await outcome
}

async function killedDuring(ask: () => Promise<unknown>, text: string) {
  const lost = ask().catch(() => undefined)
  const { send } = await request(requests.length)
  if (text) {
    send(text)
    await writing(text)
  }
  store().setCardText(store().addCard('note', { x: 3000, y: 0 }), 'Typed while the AI was writing')
  await save()
  await startAgainAfterRefusedSave()
  return { lost }
}

const isCurrent = (groupId: string) => (
  isGroupDigestCurrent(boardSnapshotNow(), store().cards.find(({ id }) => id === groupId)!)
)

const versions = () => store().outputs.flatMap((output) => output.versions.map(({ id, text, provisionalReason }) => (
  { text, provisionalReason, chosen: id === output.chosenVersionId }
)))

it.each([
  ['a half summary', 'Half', [{ text: 'Half', provisionalReason: 'failed', chosen: true }]],
  ['no text yet', '', []],
])('ends a Group summary that was cut off with %s, and compacts again', async (_name, text, left) => {
  const groupId = addGroup()
  const { lost } = await killedDuring(() => runGroupCompression(groupId), text)
  const asked = requests.length

  expect(store().runs).toMatchObject([{ status: 'failed', errorMessage: 'errEidoClosed' }])
  expect(store().runs[0]!.finishedAt).toBeTruthy()
  expect(versions()).toEqual(left)
  expect(isCurrent(groupId)).toBe(false)
  expect(store().undoStack).toEqual([])

  const ended = { runs: store().runs, outputs: store().outputs }
  store().setCardText(store().addCard('note', { x: 3000, y: 900 }), 'Typed after the start')
  await save()
  await restart()
  expect({ runs: store().runs, outputs: store().outputs }).toEqual(ended)
  expect(requests).toHaveLength(asked)

  cancelAiRun(groupId)
  await lost
  expect({ runs: store().runs, outputs: store().outputs }).toEqual(ended)
  useMadeUpKey()
  await answered(() => runGroupCompression(groupId))
  expect(store().runs.map(({ status }) => status)).toEqual(['failed', 'done'])
  expect(versions().at(-1)).toEqual({ text: 'Whole', provisionalReason: undefined, chosen: true })
  expect(isCurrent(groupId)).toBe(true)
  await save()
  expect(refusedSaves).toEqual([])
})

it.each(['Half', ''])('goes back to the earlier whole summary when the new one was cut off with the text "%s"', async (text) => {
  const groupId = addGroup()
  await answered(() => runGroupCompression(groupId))
  store().setCardText(NOTE, 'Another long made-up note about fruit')
  await killedDuring(() => runGroupCompression(groupId), text)

  expect(store().runs.map(({ status }) => status)).toEqual(['done', 'failed'])
  expect(versions()).toEqual([
    { text: 'Whole', provisionalReason: undefined, chosen: true },
    ...(text ? [{ text, provisionalReason: 'failed', chosen: false }] : []),
  ])
  expect(isCurrent(groupId)).toBe(false)
})

it('keeps a cut-off summary chosen that the person kept', async () => {
  const groupId = addGroup()
  await answered(() => runGroupCompression(groupId))
  store().setCardText(NOTE, 'Another long made-up note about fruit')
  void runGroupCompression(groupId).catch(() => undefined)
  ;(await request(requests.length)).send('Half')
  await writing('Half')
  const { id, versions: [, half] } = store().outputs[0]!
  store().setVersionAccepted(id, half!.id, true)
  await save()
  await startAgainAfterRefusedSave()

  expect(store().runs.at(-1)?.status).toBe('failed')
  expect(versions().at(-1)).toEqual({ text: 'Half', provisionalReason: 'failed', chosen: true })
  expect(isCurrent(groupId)).toBe(false)
})

it.each([
  ['an answer', 'Half', false],
  ['an answer', '', false],
  ['a variation', 'Half', true],
  ['a variation', '', true],
])('ends %s that was cut off with the text "%s"', async (_name, text, isVariation) => {
  const askId = store().addCard('askAi', { x: 900, y: 0 })
  store().setCardText(askId, 'Name three fruits')
  if (isVariation) await answered(() => runCard(askId))
  const { lost } = await killedDuring(() => isVariation ? makeVariations(askId, 1) : runCard(askId), text)
  const asked = requests.length

  expect(store().runs.at(-1)).toMatchObject({ status: 'failed', errorMessage: 'errEidoClosed' })
  expect(versions()).toEqual([
    ...(isVariation ? [{ text: 'Whole', provisionalReason: undefined, chosen: true }] : []),
    ...(text ? [{ text, provisionalReason: 'failed', chosen: !isVariation }] : []),
  ])
  expect(requests).toHaveLength(asked)

  cancelAiRun(askId)
  await lost
  useMadeUpKey()
  await answered(() => runCard(askId), 'Asked again')
  expect(versions().at(-1)).toEqual({ text: 'Asked again', provisionalReason: undefined, chosen: true })
})

it('never ends a Group summary that is being written now', async () => {
  const askId = store().addCard('askAi', { x: 900, y: 0 })
  store().setCardText(askId, 'Name three fruits')
  const groupId = addGroup()
  await killedDuring(() => runCard(askId), 'Cut off')
  useMadeUpKey()
  const outcome = runGroupCompression(groupId)
  const { send, end } = await request(requests.length)
  send('Half')
  await writing('Half')
  await save()

  await store().loadIdea('second')
  await store().loadIdea('first')
  expect(store().runs.at(-1)?.status).toBe('running')

  send(' and whole')
  end()
  await outcome
  expect(store().runs.at(-1)?.status).toBe('done')
  expect(versions().at(-1)).toEqual({ text: 'Half and whole', provisionalReason: undefined, chosen: true })
})

it.each([
  ['a Group summary', () => {
    const groupId = store().createGroupFromSelection(['first-note', store().addCard('note', { x: 0, y: 900 })])!
    store().setCardText('first-note', 'A long made-up note about fruit')
    return runGroupCompression(groupId)
  }],
  ['an answer', () => {
    const askId = store().addCard('askAi', { x: 900, y: 0 })
    store().setCardText(askId, 'Made-up question')
    return runCard(askId)
  }],
] as const)('stops the request for %s that a restored backup shows as stopped', async (_name, ask) => {
  whenChoosingAnExportFile(async () => backupFile())
  const outcome = ask().catch(() => undefined)
  const asked = await request(0)
  asked.send('Half')
  await writing('Half')
  expect(await store().exportFullBackup()).toBe(true)
  expect(asked.signal.aborted).toBe(false)
  expect(await store().restoreFullBackupFromNative()).toBe(true)

  expect(store().runs).toMatchObject([{ status: 'canceled' }])
  const { aborted } = asked.signal
  if (!aborted) asked.end()
  await outcome
  expect(aborted).toBe(true)
  expect(requests).toHaveLength(1)
  expect(store().outputs[0]!.versions).toMatchObject([{ text: 'Half', provisional: true }])
})

it('keeps an answer going when Eido only reads the Profile again while a restore fails', async () => {
  const askId = store().addCard('askAi', { x: 900, y: 0 })
  store().setCardText(askId, 'Made-up question')
  const outcome = runCard(askId)
  const { signal, send, end } = await request(0)
  send('Half')
  await writing('Half')
  store().setCardText(NOTE, 'Typed while the AI was writing')
  await save()

  const readsBefore = shared.packagedHydrationApplySeq
  const reading = packagedProfilePersistence()!.hydrate()
  expect(await store().restoreEarlierCopy('no-such-copy')).toBe(false)
  await reading
  expect(shared.packagedHydrationApplySeq).toBe(readsBefore + 1)
  expect(signal.aborted).toBe(false)
  expect(store().runs).toMatchObject([{ status: 'running' }])

  send(' and whole')
  end()
  await outcome
  expect(store().runs).toMatchObject([{ status: 'done' }])
  expect(versions()).toEqual([{ text: 'Half and whole', provisionalReason: undefined, chosen: true }])
})
