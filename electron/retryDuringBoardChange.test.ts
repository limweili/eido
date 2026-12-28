import { expect, it } from 'vitest'
import { expectSavedAndKeptAfterRestart, hasCard, onEachProfileMessage, save, store, useLiveEido } from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const CHANGES: [string, () => Promise<unknown>][] = [
  ['creates', () => store().createIdea('New')],
  ['renames', () => store().renameIdea('first', 'Renamed')],
  ['copies', () => store().duplicateIdea('first', 'Copy')],
  ['opens', () => store().loadIdea('second')],
]

it.each(CHANGES.flatMap((change) => [0, 1, 2, 3, 4, 5, 6].map((step) => [...change, step] as const)))(
  'keeps saving when the user %s a Board, deletes another one and presses Retry at step $2',
  async (_name, change, step) => {
    await save()
    let messages = 0
    let retried: Promise<void> | undefined
    onEachProfileMessage(() => {
      messages += 1
      if (messages === step) retried = store().retrySave()
    })

    const changes = [change(), store().deleteIdea('second')]
    if (step === 0) retried = store().retrySave()
    await Promise.all(changes)
    await retried
    onEachProfileMessage(() => undefined)
    const id = store().addCard('note', { x: 0, y: 1800 })
    await save().catch(() => undefined)

    expect(refusedSaves).toEqual([])
    expect(store()).toMatchObject({ profileStartupState: 'ready', saveState: 'saved' })
    expect(store().ideas.some((idea) => idea.id === 'second')).toBe(false)
    expect(hasCard(id)).toBe(true)
    await expectSavedAndKeptAfterRestart()
  },
)

it('waits also for a Board change that starts while Retry waits', async () => {
  await save()
  let messages = 0
  let renamed: Promise<void> | undefined
  onEachProfileMessage(async () => {
    messages += 1
    if (messages === 2) renamed = store().renameIdea('second', 'Renamed')
    await new Promise((resolve) => { setTimeout(resolve, 20) })
  })
  const created = store().createIdea('New')
  const retry = store().retrySave().then(() => store().ideas.find((idea) => idea.id === 'second')?.name)

  await created
  expect(await retry).toBe('Renamed')
  await renamed
  onEachProfileMessage(() => undefined)
  await save()
  expect(refusedSaves).toEqual([])
  await expectSavedAndKeptAfterRestart()
})
