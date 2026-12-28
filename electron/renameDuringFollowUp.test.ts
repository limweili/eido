import { expect, it } from 'vitest'
import {
  expectSavedAndKeptAfterRestart,
  onEachProfileMessage,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

function startAnswer() {
  const askAiCardId = store().addCard('askAi', { x: 900, y: 0 }) as string
  return store().beginRun(askAiCardId, {
    text: 'Synthetic instruction',
    model: 'synthetic/model',
    usedCardIds: [askAiCardId],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
  })!
}

const message = (id: string, role: 'user' | 'assistant', status: 'complete' | 'streaming') => (
  { id, role, text: `Synthetic ${role}`, createdAt: new Date().toISOString(), status }
)

const endings = [
  ['fails', (runId: string) => store().failRun(runId, 'Synthetic failure', 'first')],
  ['ends', (runId: string) => store().finishRun(runId, 'first')],
] as const

it.each(endings.flatMap(([name, end]) => (
  [1, 2, 3, 4].map((step) => [name, step, end] as const)
)))('saves when an answer %s after a rename at step %i of a follow-up save', async (_name, step, end) => {
  const answered = startAnswer()
  store().appendVersionText(answered.versionId, 'Synthetic answer', 'first')
  await store().finishRun(answered.runId, 'first')
  const { runId } = startAnswer()
  await save()
  const work: Promise<unknown>[] = []
  let messages = 0
  onEachProfileMessage(async () => {
    await new Promise((resolve) => { setImmediate(resolve) })
    messages += 1
    if (messages === step) work.push(store().renameIdea('first', 'Renamed'))
    if (messages === step + 1) work.push(Promise.resolve(end(runId)))
  })

  await store().beginFollowUpTurn(
    answered.versionId,
    message('question', 'user', 'complete'),
    message('reply', 'assistant', 'streaming'),
  )
  while (work.length < 2) await new Promise((resolve) => { setImmediate(resolve) })
  await Promise.all(work)
  onEachProfileMessage(() => undefined)
  store().finishFollowUpMessage(answered.versionId, 'reply', 'complete')

  expect(refusedSaves).toEqual([])
  expect(store().ideas.find(({ id }) => id === 'first')?.name).toBe('Renamed')
  expect(store().runs.find(({ id }) => id === runId)?.status).not.toBe('running')
  await expectSavedAndKeptAfterRestart()
})
