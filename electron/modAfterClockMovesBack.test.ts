import { afterEach, expect, it, vi } from 'vitest'
import {
  agentEdits,
  expectSavedAndKeptAfterRestart,
  hasCard,
  modInstances,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

afterEach(() => {
  vi.useRealTimers()
})

function moveClock(hours: number) {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + hours * 3_600_000 })
}

const addMod = (template = 'builtin-mod-switch') => store().addModFromLibrary(template, { x: 0, y: 900 })!

it.each([
  ['with', expectSavedAndKeptAfterRestart],
  ['without', async () => undefined],
])('saves a Mod whose template is newer than the clock, %s a restart', async (_name, restart) => {
  moveClock(-1)
  await restart()

  const id = addMod()
  await save().catch(() => undefined)

  expect(refusedSaves).toEqual([])
  expect(hasCard(id)).toBe(true)
  await expectSavedAndKeptAfterRestart()
  expect(await modInstances()).toHaveLength(1)
})

it('saves a Mod on a new Board when its template is newer than the clock', async () => {
  moveClock(-1)
  await expectSavedAndKeptAfterRestart()

  await store().createIdea('New')
  addMod()
  await save().catch(() => undefined)

  expect(refusedSaves).toEqual([])
  expect(store().ideas.map((idea) => idea.name)).toContain('New')
  await expectSavedAndKeptAfterRestart()
})

it('saves a Mod whose template an agent made just before the clock moved back', async () => {
  moveClock(1)
  await agentEdits(
    'mod', 'template', 'create', 'template-agent',
    '--spec', JSON.stringify({
      version: 1,
      kind: 'switch',
      title: 'AGENT LENS',
      identity: 'mint',
      treatment: null,
      state: { items: [{ label: 'SYNTHETIC', on: true, frame: 'Synthetic instruction.' }] },
    }),
  )
  moveClock(-1)

  const id = addMod('template-agent')
  await save().catch(() => undefined)

  expect(refusedSaves).toEqual([])
  expect(hasCard(id)).toBe(true)
  await expectSavedAndKeptAfterRestart()
})

it('saves a new Board when the last save is newer than the clock and every template', async () => {
  moveClock(1)
  store().addCard('note', { x: 0, y: 900 })
  await save()
  moveClock(-1)

  await store().createIdea('New')
  await save().catch(() => undefined)

  expect(refusedSaves).toEqual([])
  expect(store().ideas.map((idea) => idea.name)).toContain('New')
  await expectSavedAndKeptAfterRestart()
})
