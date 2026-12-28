import { afterEach, expect, it, vi } from 'vitest'
import {
  agentAddsNote,
  expectSavedAndKeptAfterRestart,
  hasCard,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

afterEach(() => {
  vi.useRealTimers()
})

function moveClockBackOneHour() {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 3_600_000 })
}

const addNote = () => store().addCard('note', { x: 0, y: 900 })

it('saves edits, Undo and Redo after the clock moved back', async () => {
  addNote()
  await save()
  moveClockBackOneHour()

  const id = addNote()
  await expectSavedAndKeptAfterRestart()
  store().deleteCard(id)
  await save()
  store().undo()
  expect(hasCard(id)).toBe(true)
  await save()
  store().redo()
  expect(hasCard(id)).toBe(false)

  await expectSavedAndKeptAfterRestart()
})

it('saves edits before and after an agent edit after the clock moved back', async () => {
  addNote()
  await save()
  moveClockBackOneHour()

  addNote()
  await save().catch(() => undefined)
  expect(refusedSaves).toEqual([])
  await agentAddsNote('first')
  addNote()
  await save().catch(() => undefined)

  expect(refusedSaves).toEqual([])
  expect(store().cards).toHaveLength(5)
  await expectSavedAndKeptAfterRestart()
})

it('saves new Boards after the clock moved back', async () => {
  addNote()
  await save()
  moveClockBackOneHour()

  for (const name of ['One', 'Two']) {
    await store().createIdea(name)
    addNote()
    await save().catch(() => undefined)
  }

  expect(refusedSaves).toEqual([])
  expect(store().ideas.map((idea) => idea.name)).toEqual(expect.arrayContaining(['One', 'Two']))
  await expectSavedAndKeptAfterRestart()
})
