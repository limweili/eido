import { expect, it } from 'vitest'
import {
  agentAddsNote,
  eido,
  expectSavedAndKeptAfterRestart,
  onEachProfileMessage,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

async function agentReads() {
  await eido('status')
  await eido('capabilities')
  await eido('graph', 'query', '--idea', 'first')
  await eido('graph', 'neighbors', 'first-note', '--idea', 'first')
  await eido('graph', 'bounds', '--idea', 'first').catch((error: Error) => {
    expect(error.message).toMatch(/: conflict$/)
  })
  await eido('changes')
}

const CHANGES: [string, () => Promise<unknown>][] = [
  ['copied', () => store().duplicateIdea('first', 'Copy')],
  ['replaced by an earlier copy', async () => {
    const [earlier] = await store().listEarlierCopies()
    await store().restoreEarlierCopy(earlier!.id)
  }],
]

it.each(CHANGES)('answers an agent at every moment while a Board is %s', async (_name, change) => {
  store().addCard('note', { x: 0, y: 900 })
  await expectSavedAndKeptAfterRestart()
  await save()
  const answers: Promise<void>[] = []
  onEachProfileMessage(async () => {
    answers.push(agentReads())
    await new Promise((resolve) => { setImmediate(resolve) })
  })

  await change()
  onEachProfileMessage(() => undefined)

  expect(answers.length).toBeGreaterThan(7)
  await expect(Promise.all(answers)).resolves.toBeDefined()
  expect(store().profileStartupState).toBe('ready')
  await agentAddsNote(store().currentIdeaId!)
  expect(refusedSaves).toEqual([])
  await expectSavedAndKeptAfterRestart()
})
