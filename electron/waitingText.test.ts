import { expect, it } from 'vitest'
import { readAskV3State } from '../src/brain/askMode'
import { runInlineAnswer } from '../src/brain/askV3Runner'
import {
  captureCurrentProfileRendererCommitState,
  isProfileMutationAdmitted,
  profileRendererCheckpointPersistence,
  useGraph,
} from '../src/graph/store'
import {
  freezeProfileRendererMutationAdmissionForUpdate,
  releaseTransferFreezeToken,
} from '../src/graph/store/profileTransitions'
import {
  boardOperationLocks,
  packagedTransferFreezeTokens,
  shared,
  waitingTexts,
} from '../src/graph/store/sharedState'
import {
  agentAddsNote,
  backupFile,
  onEachProfileMessage,
  restart,
  save,
  startAgainAfterRefusedSave,
  store,
  useLiveEido,
  whenChoosingAnExportFile,
} from './fixtures/liveEido'
import { request, useStreamedAnswers } from './fixtures/streamedAnswers'

const { refusedSaves, submittedSaves } = useLiveEido()
useStreamedAnswers()
const cardOf = (cardId: string) => store().cards.find(({ id }) => id === cardId)
const noteText = (cardId = 'first-note') => cardOf(cardId)?.blocks.map(({ text }) => text).join('')

const typed = () => ({ text: noteText(), title: cardOf('first-note')?.title })

function startAction() {
  const action = Symbol('synthetic-action')
  packagedTransferFreezeTokens.add(action)
  return () => releaseTransferFreezeToken(action)
}

async function typeWhileBusy(type: () => void, action: () => Promise<unknown>) {
  let typed = 0
  onEachProfileMessage(() => {
    if (isProfileMutationAdmitted() || typed > 0) return
    typed += 1
    type()
  })
  await action()
  onEachProfileMessage(() => undefined)
  expect(typed).toBe(1)
}

it('puts no text from the old Board into a restored Board while the restore still runs', async () => {
  whenChoosingAnExportFile(async () => backupFile())
  expect(await store().exportFullBackup()).toBe(true)
  store().setCardText('first-note', 'Written after the backup')
  await save()
  let lateLetters = 0
  const typeLate = () => {
    if (isProfileMutationAdmitted()) return
    if (noteText() === 'Synthetic first-note') lateLetters += 1
    store().setCardText('first-note', 'Written after the backup and more')
  }
  onEachProfileMessage(typeLate)
  const stopWatching = useGraph.subscribe(({ cards }, before) => { if (cards !== before.cards) queueMicrotask(typeLate) })

  expect(await store().restoreFullBackupFromNative()).toBe(true)
  stopWatching()
  onEachProfileMessage(() => undefined)

  expect(lateLetters).toBeGreaterThan(0)
  expect(noteText()).toBe('Synthetic first-note')
  expect(store().waitingText).toEqual({})
  const endAction = startAction()
  store().setCardText('first-note', 'Typed after the restore')
  expect(store().waitingText['first-note']?.blocks?.[0]?.text).toBe('Typed after the restore')
  endAction()
  await save()
  await restart()
  expect(noteText()).toBe('Typed after the restore')
  expect(refusedSaves).toEqual([])
})

it('writes no letters into a restored Board that were typed in two fields during a copy before the restore', async () => {
  whenChoosingAnExportFile(async () => backupFile())
  expect(await store().exportFullBackup()).toBe(true)
  store().setCardText('first-note', 'Written after the backup')
  await save()
  let typedLetters = 0
  const type = () => {
    if (isProfileMutationAdmitted() || store().currentIdeaId !== 'first' || noteText() !== 'Written after the backup') return
    typedLetters += 1
    store().setCardTitle('first-note', `Title ${typedLetters}`)
    store().setCardText('first-note', `Text ${typedLetters}`)
  }
  let copied: Promise<unknown> | undefined
  let restored: Promise<unknown> | undefined
  onEachProfileMessage(async () => {
    if (!copied) {
      copied = store().duplicateIdea('first', 'Copy')
      restored = store().restoreFullBackupFromNative()
    }
    await new Promise((resolve) => { setImmediate(resolve) })
    type()
  })
  await agentAddsNote('second')
  await copied
  expect(await restored).toBe(true)
  onEachProfileMessage(() => undefined)
  await new Promise((resolve) => { setTimeout(resolve, 30) })

  const shown = () => ({ title: cardOf('first-note')?.title, text: noteText() })
  expect(typedLetters).toBeGreaterThan(0)
  expect(shown()).toEqual({ title: undefined, text: 'Synthetic first-note' })
  await save()
  await startAgainAfterRefusedSave()
  expect(shown()).toEqual({ title: undefined, text: 'Synthetic first-note' })
  expect(refusedSaves).toEqual([])
})

it('does not show text as kept when Eido takes no more changes before an update', () => {
  freezeProfileRendererMutationAdmissionForUpdate()

  store().setCardText('first-note', 'Typed too late')

  expect(store().waitingText).toEqual({})
  expect(noteText()).toBe('Synthetic first-note')
})

it('holds no text for a Card that this version cannot read', () => {
  useGraph.setState({
    cards: store().cards.map((card) => (
      card.id === 'first-note' ? { ...card, meta: { unreadable: { reason: 'damaged', records: [] } } } : card
    )),
  })
  const endAction = startAction()

  store().setCardText('first-note', 'Typed over it')

  expect(store().waitingText).toEqual({})
  endAction()
  expect(noteText()).toBe('Synthetic first-note')
})

it.each(['failed', 'recovery-required'] as const)('does not show text as kept when the start of Eido is %s', (profileStartupState) => {
  useGraph.setState({ profileStartupState })

  store().setCardText('first-note', 'Typed too late')

  expect(store().waitingText).toEqual({})
})

it('does not hold text where no Profile service saves it', () => {
  const selection = shared.configuredPersistenceSelection
  shared.configuredPersistenceSelection = undefined
  shared.activeBoardReplacingTransitions += 1
  store().setCardText('first-note', 'Typed in the browser')
  shared.activeBoardReplacingTransitions -= 1
  shared.configuredPersistenceSelection = selection

  expect(waitingTexts.size).toBe(0)
})

it.each([
  ['Agent text', 'Agent text\n\nAB'],
  ['AB', 'AB'],
])('keeps the text "%s" of an agent that changes the Note between two letters', (agentText, kept) => {
  const endAction = startAction()
  store().setCardText('first-note', 'A')
  useGraph.setState({
    cards: store().cards.map((card) => (
      card.id === 'first-note' ? { ...card, blocks: [{ id: 'agent-block', text: agentText }] } : card
    )),
  })
  store().setCardText('first-note', 'AB')
  endAction()

  expect(noteText()).toBe(kept)
})

it('holds text until the last of two actions ends', () => {
  const endFirst = startAction()
  const endSecond = startAction()
  store().setCardText('first-note', 'Typed during both')
  endFirst()
  expect(store().waitingText['first-note']?.blocks?.[0]?.text).toBe('Typed during both')
  endSecond()

  expect(noteText()).toBe('Typed during both')
  expect(store().waitingText).toEqual({})
})

it('saves text that is typed while Eido reads the saved Boards again', async () => {
  shared.packagedCatalogReconcileRequired = true
  await typeWhileBusy(() => store().setCardText('first-note', 'Typed during Retry'), () => store().retrySave())

  expect(noteText()).toBe('Typed during Retry')
  expect(store().waitingText).toEqual({})
  await save()
  await restart()
  expect(noteText()).toBe('Typed during Retry')
  expect(refusedSaves).toEqual([])
})

it('keeps text that is typed while a delete of the open Board fails', async () => {
  const place = (x: number) => useGraph.setState({
    cards: store().cards.map((card) => (card.id === 'first-note' ? { ...card, position: { x, y: 0 } } : card)),
  })
  store().setCardText('first-note', 'Typed before the delete')
  place(Number.NaN)
  const deleted = store().deleteIdea('first')
  store().setCardText('first-note', 'Typed during the delete')
  expect(noteText()).toBe('Typed before the delete')
  await deleted

  expect(store().currentIdeaId).toBe('first')
  expect(noteText()).toBe('Typed during the delete')
  expect(store().waitingText).toEqual({})
  place(0)
  await save()
  await restart()
  expect(noteText()).toBe('Typed during the delete')
})

it('waits for the end of the action and saves its text before Eido closes', async () => {
  const endAction = startAction()
  store().setCardText('first-note', 'Typed before the close')
  const closed = profileRendererCheckpointPersistence().runSerializedCheckpoint!(captureCurrentProfileRendererCommitState)
  await new Promise((resolve) => { setTimeout(resolve, 30) })
  endAction()
  await closed
  await startAgainAfterRefusedSave()

  expect(noteText()).toBe('Typed before the close')
})

it.each(['first', 'second'])('saves text for the first Board in the name of the user when Board %s is open at the end', async (opened) => {
  await agentAddsNote('first')
  const agentNote = store().cards.find(({ id }) => id !== 'first-note')!.id
  expect(cardOf(agentNote)?.lastModifiedBy?.kind).toBe('agent')
  store().setCardText('first-note', 'Typed just before')
  let endOther!: () => void
  const other = new Promise<void>((resolve) => { endOther = resolve })
  await typeWhileBusy(() => {
    store().setCardText(agentNote, 'Typed while Boards change')
    boardOperationLocks.set('first', other)
  }, () => store().loadIdea('second'))
  const reopened = opened === 'first' ? store().loadIdea('first') : undefined
  setTimeout(endOther, 30)
  await reopened
  await other
  await store().flushBackgroundIdeaWrites()
  await new Promise((resolve) => { setTimeout(resolve, 30) })
  await save()
  await startAgainAfterRefusedSave()

  expect(store().currentIdeaId).toBe(opened)
  await store().loadIdea('first')
  expect(noteText(agentNote)).toBe('Typed while Boards change')
  expect(cardOf(agentNote)?.lastModifiedBy?.kind).toBe('user')
  expect(refusedSaves).toEqual([])
})

async function typeAndComeBackBeforeTheSave(type: () => void, beforeComingBack = () => {}) {
  store().setCardText('first-note', 'Typed just before')
  let endOther!: () => void
  const other = new Promise<void>((resolve) => { endOther = resolve })
  await typeWhileBusy(() => {
    type()
    boardOperationLocks.set('first', other)
  }, () => store().loadIdea('second'))
  const comesBack = store().deleteIdea('second')
  beforeComingBack()
  await comesBack
  expect(store().currentIdeaId).toBe('first')
  return async () => {
    endOther()
    await new Promise((resolve) => { setTimeout(resolve, 30) })
  }
}

const typeTextAndTitle = () => {
  store().setCardText('first-note', 'Typed text')
  store().setCardTitle('first-note', 'Typed title')
}
const shownWhileWaiting = () => {
  const shown = store().waitingText['first-note']
  return { title: shown?.title, text: shown?.blocks?.[0]?.text }
}

it('shows held letters as soon as their Board is open again, and doubles nothing when the user types on', async () => {
  const saveNow = await typeAndComeBackBeforeTheSave(typeTextAndTitle)
  expect(typed()).toEqual({ title: 'Typed title', text: 'Typed text' })
  store().setCardText('first-note', 'Typed text that goes on')
  await saveNow()

  expect(typed()).toEqual({ title: 'Typed title', text: 'Typed text that goes on' })
  expect(store().waitingText).toEqual({})
  await save()
  await restart()
  expect(typed()).toEqual({ title: 'Typed title', text: 'Typed text that goes on' })
  expect(refusedSaves).toEqual([])
})

it('goes on to hold letters when their Board is open again but busy with two actions', async () => {
  const actions: (() => void)[] = []
  const saveNow = await typeAndComeBackBeforeTheSave(typeTextAndTitle, () => actions.push(startAction(), startAction()))
  expect(shownWhileWaiting()).toEqual({ title: 'Typed title', text: 'Typed text' })
  await saveNow()
  expect(typed()).toEqual({ title: undefined, text: 'Typed just before' })
  store().setCardText('first-note', 'Typed text that goes on')
  actions[0]!()
  expect(shownWhileWaiting()).toEqual({ title: 'Typed title', text: 'Typed text that goes on' })
  actions[1]!()

  expect(typed()).toEqual({ title: 'Typed title', text: 'Typed text that goes on' })
  expect(store().waitingText).toEqual({})
  await save()
  await restart()
  expect(typed()).toEqual({ title: 'Typed title', text: 'Typed text that goes on' })
  expect(refusedSaves).toEqual([])
})

it('saves held letters before the next letter when no end of an action was told', () => {
  const action = Symbol('synthetic-action')
  packagedTransferFreezeTokens.add(action)
  store().setCardText('first-note', 'Typed text')
  packagedTransferFreezeTokens.delete(action)
  store().setCardText('first-note', 'Typed text that goes on')
  startAction()()

  expect(noteText()).toBe('Typed text that goes on')
})

it('saves the held letters of a closed Board once, also when another action ends before the save', async () => {
  let endOther!: () => void
  const other = new Promise<void>((resolve) => { endOther = resolve })
  store().setCardText('first-note', 'Typed just before')
  await typeWhileBusy(() => {
    typeTextAndTitle()
    boardOperationLocks.set('first', other)
  }, () => store().loadIdea('second'))
  startAction()()
  await save()
  const saves = submittedSaves.length
  endOther()
  await store().flushBackgroundIdeaWrites()
  await save()
  expect(submittedSaves).toHaveLength(saves + 1)
  await restart()
  await store().loadIdea('first')

  expect(typed()).toEqual({ title: 'Typed title', text: 'Typed text' })
  expect(refusedSaves).toEqual([])
})

it('forgets held letters of a Board that is gone', () => {
  const endAction = startAction()
  store().setCardText('first-note', 'Typed text')
  useGraph.setState({ currentIdeaId: 'second', ideas: store().ideas.filter(({ id }) => id !== 'first') })
  endAction()

  expect(waitingTexts.size).toBe(0)
  expect(store().waitingText).toEqual({})
})

const secondActions = {
  'creates a Board': () => store().createIdea('Another'),
  'opens another Board': () => store().loadIdea('second'),
}

it.each([
  ['creates a Board', false],
  ['opens another Board', false],
  ['creates a Board', true],
  ['opens another Board', true],
] as const)('keeps letters in four fields when one action opens their Board and the next %s at once, with a close: %s', async (next, closes) => {
  const titleId = store().addCard('title', { x: 300, y: 0 })
  await save()
  const boards = store().ideas.map(({ id }) => id)
  let letters = 0
  onEachProfileMessage(() => {
    if (isProfileMutationAdmitted() || store().currentIdeaId !== 'first') return
    letters += 1
    store().setCardText('first-note', `Text ${letters}`)
    store().setCardTitle('first-note', `Title ${letters}`)
    store().setCardText(titleId, `Heading ${letters}`)
    store().setCardTitle(titleId, `Name ${letters}`)
  })
  await store().duplicateIdea('second', 'New')
  onEachProfileMessage(() => undefined)
  expect(letters).toBeGreaterThan(0)
  const copyId = store().ideas.find(({ id }) => !boards.includes(id))!.id
  const actions = [store().deleteIdea(copyId), secondActions[next]()]
  const closed = closes
    ? profileRendererCheckpointPersistence().runSerializedCheckpoint!(captureCurrentProfileRendererCommitState)
    : undefined
  await closed
  if (!closes) {
    await Promise.all(actions)
    await store().flushBackgroundIdeaWrites()
    await save()
  }
  await startAgainAfterRefusedSave()
  await store().loadIdea('first')

  expect(typed()).toEqual({ text: `Text ${letters}`, title: `Title ${letters}` })
  expect({ text: noteText(titleId), title: cardOf(titleId)?.title }).toEqual({ text: `Heading ${letters}`, title: `Name ${letters}` })
  expect(refusedSaves).toEqual([])
})

function addQuestion() {
  const askId = store().addCard('askAi', { x: 900, y: 0 })
  store().setCardText(askId, 'Name a fruit')
  return askId
}

const answers = (askId: string) => (
  readAskV3State(cardOf(askId)?.meta).versions.flatMap(({ messages }) => messages.map(({ text }) => text))
)
it.each(['before', 'during', 'after'])('leaves text that was held %s a Send alone when Undo takes the Send back', async (when) => {
  const askId = addQuestion()
  await save()
  const steps = store().undoStack.length
  const typeInBusyBoard = () => {
    const endAction = startAction()
    store().setCardText('first-note', 'Typed while busy')
    store().setCardTitle('first-note', 'Named while busy')
    store().undo()
    endAction()
  }
  if (when === 'before') typeInBusyBoard()
  const outcome = runInlineAnswer(askId, 'Name a fruit', 'made-up/model')
  const { send, end } = await request(0)
  send('Pear')
  if (when === 'during') typeInBusyBoard()
  end()
  expect(await outcome).toBe('done')
  if (when === 'after') typeInBusyBoard()
  const kept = { text: 'Typed while busy', title: 'Named while busy' }
  expect(typed()).toEqual(kept)
  expect(store().undoStack).toHaveLength(steps + 1)

  store().undo()
  expect(answers(askId)).toEqual([])
  expect(typed()).toEqual(kept)
  store().redo()
  expect(answers(askId)).toEqual(['Name a fruit', 'Pear'])
  expect(typed()).toEqual(kept)
  await save()
  await restart()
  expect(answers(askId)).toEqual(['Name a fruit', 'Pear'])
  expect(typed()).toEqual(kept)
  expect(refusedSaves).toEqual([])
})

it('keeps the question of a Send that comes while the Board is busy', async () => {
  const askId = addQuestion()
  await save()
  const steps = store().undoStack.length
  const endAction = startAction()
  store().setCardText(askId, 'Name a tree')
  const outcome = runInlineAnswer(askId, 'Name a tree', 'made-up/model')
  store().setCardText('first-note', 'Typed while busy')
  endAction()
  const early = await Promise.race([outcome, request(0)])
  if (typeof early !== 'string') {
    early.send('Oak')
    early.end()
  }
  const ended = await outcome

  expect(noteText(askId)).toBe('Name a tree')
  expect(noteText()).toBe('Typed while busy')
  expect(answers(askId)).toEqual(ended === 'done' ? ['Name a tree', 'Oak'] : [])
  expect(store().undoStack).toHaveLength(ended === 'done' ? steps + 1 : steps)
  if (ended === 'done') store().undo()
  expect(answers(askId)).toEqual([])
  expect(noteText(askId)).toBe('Name a tree')
  expect(noteText()).toBe('Typed while busy')
  expect(refusedSaves).toEqual([])
})

it('keeps text typed while another Board opens during a Send', async () => {
  const askId = addQuestion()
  const outcome = runInlineAnswer(askId, 'Name a fruit', 'made-up/model')
  const { send } = await request(0)
  send('Pear')
  await save()
  store().setCardText('first-note', 'Typed just before')
  await typeWhileBusy(() => store().setCardText('first-note', 'Typed while Boards change'), () => store().loadIdea('second'))
  await outcome
  await store().flushBackgroundIdeaWrites()
  await store().loadIdea('first')
  expect(noteText()).toBe('Typed while Boards change')
  expect(answers(askId)).toEqual(['Name a fruit', 'Pear'])
  await save()
  await restart()
  expect(noteText()).toBe('Typed while Boards change')
  expect(refusedSaves).toEqual([])
})
