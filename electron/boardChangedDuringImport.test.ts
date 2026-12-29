import { beforeEach, expect, it } from 'vitest'
import {
  boardFile,
  expectSavedAndKeptAfterRestart,
  onEachProfileMessage,
  store,
  useLiveEido,
  whenChoosingAnExportFile,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const boardIds = () => store().ideas.map(({ id }) => id)

beforeEach(async () => {
  whenChoosingAnExportFile(async () => boardFile())
  expect(await store().exportIdea('second')).toBe(true)
  onEachProfileMessage(() => new Promise((resolve) => { setImmediate(resolve) }))
})

it('opens the imported Board when the open Board is still being deleted', async () => {
  const deleted = store().deleteIdea('first')

  expect(await store().importIdeaFromNative()).toBe(true)
  await deleted

  expect(store()).toMatchObject({ profileStartupState: 'ready', saveState: 'saved' })
  const imported = store().currentIdeaId!
  expect(boardIds()).toEqual(expect.arrayContaining(['second', imported]))
  expect(['first', 'second']).not.toContain(imported)
  await expectSavedAndKeptAfterRestart()
  expect(boardIds()).not.toContain('first')
  expect(boardIds()).toHaveLength(2)
})

it('keeps a Card that the user moved while the Board got a new name, before an import and a copy', async () => {
  const renamed = store().renameIdea('first', 'New name')
  store().moveCard('first-note', { x: 444, y: 5 })
  await renamed

  const [imported] = await Promise.all([store().importIdeaFromNative(), store().duplicateIdea('first', 'Copy')])

  expect(imported).toBe(true)
  expect(store()).toMatchObject({ profileStartupState: 'ready', saveState: 'saved' })
  await store().loadIdea('first')
  expect(store().cards.find(({ id }) => id === 'first-note')).toMatchObject({ position: { x: 444, y: 5 } })
  expect(store().ideas.find(({ id }) => id === 'first')).toMatchObject({ name: 'New name' })
  await expectSavedAndKeptAfterRestart()
  expect(refusedSaves).toEqual([])
})
