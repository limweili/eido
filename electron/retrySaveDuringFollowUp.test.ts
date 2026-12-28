import { expect, it } from 'vitest'
import {
  expectSavedAndKeptAfterRestart,
  onEachProfileMessage,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const message = (id: string, role: 'user' | 'assistant', status: 'complete' | 'streaming') => (
  { id, role, text: `Synthetic ${role}`, createdAt: new Date().toISOString(), status }
)

it.each([1, 2, 3, 4])('saves when the user retries at step %i of a follow-up save', async (step) => {
  const askAiCardId = store().addCard('askAi', { x: 900, y: 0 }) as string
  const { runId, versionId } = store().beginRun(askAiCardId, {
    text: 'Synthetic instruction',
    model: 'synthetic/model',
    usedCardIds: [askAiCardId],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
  })!
  store().appendVersionText(versionId, 'Synthetic answer', 'first')
  await store().finishRun(runId, 'first')
  await save()
  let retried: Promise<void> | undefined
  let messages = 0
  onEachProfileMessage(async () => {
    await new Promise((resolve) => { setImmediate(resolve) })
    messages += 1
    if (messages !== step) return
    store().setCardText('first-note', 'Typed during the follow-up')
    retried = store().retrySave()
  })

  await store().beginFollowUpTurn(
    versionId,
    message('question', 'user', 'complete'),
    message('reply', 'assistant', 'streaming'),
  )
  await retried
  onEachProfileMessage(() => undefined)
  store().finishFollowUpMessage(versionId, 'reply', 'complete')

  expect(retried).toBeDefined()
  expect(refusedSaves).toEqual([])
  expect(store().saveState).not.toBe('failed')
  await expectSavedAndKeptAfterRestart()
})
