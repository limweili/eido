import { expect, it } from 'vitest'
import {
  captureCurrentProfileRendererCommitState,
  profileRendererCheckpointPersistence,
  waitForActiveProfileTransition,
} from '../src/graph/store'
import { releaseTransferFreezeToken } from '../src/graph/store/profileTransitions'
import { packagedTransferFreezeTokens, waitingTexts } from '../src/graph/store/sharedState'
import {
  agentAddsNote,
  onEachProfileMessage,
  restart,
  save,
  startAgainAfterRefusedSave,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()
const noteText = (id: string) => store().cards.find((card) => card.id === id)?.blocks[0]?.text
const boardIds = () => store().ideas.map(({ id }) => id)

const closeEido = () => profileRendererCheckpointPersistence().runSerializedCheckpoint!(
  captureCurrentProfileRendererCommitState,
  async () => {
    await waitForActiveProfileTransition()
    await store().flushBackgroundIdeaWrites()
  },
)

it.each([
  ['a Board is copied', () => store().duplicateIdea('second', 'Copy')],
  ['an agent edits another Board', () => agentAddsNote('second')],
] as const)('deletes the open Board when Eido closes at once while %s', async (_name, action) => {
  let closed: Promise<unknown> | undefined
  const deleteAndClose = () => {
    if (closed) return
    void store().deleteIdea('first')
    store().setCardText('first-note', 'Typed after the delete')
    closed = closeEido()
  }
  onEachProfileMessage(deleteAndClose)
  await action()
  await closed
  onEachProfileMessage(() => undefined)
  await startAgainAfterRefusedSave()

  expect(boardIds()).not.toContain('first')
  expect(refusedSaves).toEqual([])
})

it('saves the text that waits when Eido closes and no action ends any more', async () => {
  const action = Symbol('synthetic-action')
  packagedTransferFreezeTokens.add(action)
  store().setCardText('first-note', 'Typed text')
  packagedTransferFreezeTokens.delete(action)
  expect(waitingTexts.size).toBe(1)
  await closeEido()
  await startAgainAfterRefusedSave()

  expect(noteText('first-note')).toBe('Typed text')
})

it('keeps the letters that wait for two Boards', async () => {
  const action = Symbol('synthetic-action')
  packagedTransferFreezeTokens.add(action)
  store().setCardText('first-note', 'Typed in the first Board')
  await store().loadIdea('second')
  store().setCardText('second-note', 'Typed in the second Board')
  expect([...waitingTexts.values()].map(({ ideaId }) => ideaId)).toEqual(['first', 'second'])
  releaseTransferFreezeToken(action)
  await store().flushBackgroundIdeaWrites()
  await save()
  await restart()

  expect(noteText('second-note')).toBe('Typed in the second Board')
  await store().loadIdea('first')
  expect(noteText('first-note')).toBe('Typed in the first Board')
  expect(refusedSaves).toEqual([])
})
