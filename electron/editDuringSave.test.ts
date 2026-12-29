import { expect, it } from 'vitest'
import {
  expectSavedAndKeptAfterRestart,
  onEachProfileMessage,
  oneAfterTheOther,
  save,
  store,
  useLiveEido,
  withStepAroundEachMessage,
} from './fixtures/liveEido'

const { refusedSaves, submittedSaves } = useLiveEido()

it('saves when the user adds a Card while a save is on its way', async () => {
  const alreadySubmitted = submittedSaves.length
  let messages = 0
  onEachProfileMessage(async () => {
    messages += 1
    if (messages !== 1) return
    store().addCard('note', { x: 0, y: 1_800 })
    await new Promise((resolve) => { setTimeout(resolve, 50) })
  })

  store().addCard('note', { x: 0, y: 900 })
  await save()
  await save()

  expect(submittedSaves.length).toBeGreaterThan(alreadySubmitted + 1)
  expect(refusedSaves).toEqual([])
  await expectSavedAndKeptAfterRestart()
})

it('delivers messages in the order in which they were sent', async () => {
  const delivered: string[] = []
  const delays = [20, 0]
  const nextTurn = oneAfterTheOther(() => new Promise((resolve) => { setTimeout(resolve, delays.shift()) }))

  await Promise.all(['first', 'second'].map((message) => nextTurn().then(() => { delivered.push(message) })))

  expect(delivered).toEqual(['first', 'second'])
})

it('delivers answers in the order in which they were given', async () => {
  const delivered: string[] = []
  const delays = [0, 0, 20, 0]
  const send = withStepAroundEachMessage(
    () => new Promise((resolve) => { setTimeout(resolve, delays.shift()) }),
    async (message: string) => message,
  )

  await Promise.all(['first', 'second'].map((message) => send(message).then((answer) => { delivered.push(answer) })))

  expect(delivered).toEqual(['first', 'second'])
})

it('delivers the next message after a step that failed', async () => {
  const steps = [() => { throw new Error('Synthetic step') }, () => undefined]
  const nextTurn = oneAfterTheOther(() => steps.shift()!())

  await expect(nextTurn()).rejects.toThrow('Synthetic step')
  await expect(nextTurn()).resolves.toBeUndefined()
})
