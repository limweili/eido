import { afterEach, expect, it, vi } from 'vitest'
import {
  expectSavedAndKeptAfterRestart,
  hasCard,
  onEachProfileMessage,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

afterEach(() => {
  vi.useRealTimers()
})

const MINUTE = 60_000

it.each([1, 2, 3, 4, 5, 6].flatMap((step) => [
  ['back by an hour', -60 * MINUTE, step] as const,
  ['forward by six minutes', 6 * MINUTE, step] as const,
]))('saves a new Board when the clock moves %s (%i ms) at step %i of its creation', async (_name, change, step) => {
  store().addCard('note', { x: 0, y: 900 })
  await save()
  let messages = 0
  onEachProfileMessage(() => {
    messages += 1
    if (messages === step) vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + change })
  })

  await store().createIdea('New')
  const id = store().addCard('note', { x: 0, y: 900 })
  await save().catch(() => undefined)

  expect(messages).toBeGreaterThanOrEqual(step)
  expect(refusedSaves).toEqual([])
  expect(store().ideas.map((idea) => idea.name)).toContain('New')
  expect(hasCard(id)).toBe(true)
  await expectSavedAndKeptAfterRestart()
})
