import { expect, it, vi } from 'vitest'
import { useGraph } from '../src/graph/store'
import { isBoardDeletionInFlight } from '../src/graph/store/catalogQueue'
import {
  expectSavedAndKeptAfterRestart,
  onEachProfileMessage,
  save,
  store,
  useLiveEido,
  whenChoosingAnExportFile,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const boardNames = () => store().ideas.map((idea) => idea.name)
const hasBoard = (id: string) => store().ideas.some((idea) => idea.id === id)

async function earlierCopy() {
  store().addCard('note', { x: 0, y: 900 })
  await expectSavedAndKeptAfterRestart()
  await save()
  const [earlier] = await store().listEarlierCopies()
  return earlier!.id
}

async function restoreWhile(copyId: string, message: number, change: () => Promise<unknown>) {
  let messages = 0
  let changed: Promise<unknown> | undefined
  onEachProfileMessage(async () => {
    messages += 1
    if (messages === message) changed = change()
    await new Promise((resolve) => { setImmediate(resolve) })
  })
  const restored = await store().restoreEarlierCopy(copyId)
  await changed
  onEachProfileMessage(() => undefined)
  expect(changed).toBeDefined()
  return restored
}

const CHANGES: [string, () => Promise<unknown>, () => void][] = [
  ['renames a Board', () => store().renameIdea('first', 'Renamed'), () => expect(boardNames()).toContain('Renamed')],
  ['copies a Board', () => store().duplicateIdea('first', 'Copy'), () => expect(boardNames()).toContain('Copy')],
  ['adds a Board', () => store().createIdea('Added'), () => expect(boardNames()).toContain('Added')],
  ['opens a Board', () => store().loadIdea('second'), () => expect(store().currentIdeaId).toBe('second')],
  ['deletes a Board', () => store().deleteIdea('second'), () => expect(hasBoard('second')).toBe(true)],
]

it.each(CHANGES.flatMap((change) => [3, 5].map((message) => [...change, message] as const)))(
  'keeps saving when the user %s while an earlier copy is restored',
  async (_name, change, expectResult, message) => {
    const copyId = await earlierCopy()

    expect(await restoreWhile(copyId, message, change)).toBe(true)

    expect(refusedSaves).toEqual([])
    expect(store()).toMatchObject({ profileStartupState: 'ready', nativeTransferError: null, saveState: 'saved' })
    expectResult()
    await expectSavedAndKeptAfterRestart()
    expectResult()
  },
)

it('lets the user open and delete a Board again after the restore brought it back', async () => {
  const copyId = await earlierCopy()
  await restoreWhile(copyId, 3, () => store().deleteIdea('second'))

  await store().loadIdea('second')
  expect(store().currentIdeaId).toBe('second')
  await store().deleteIdea('second')

  expect(hasBoard('second')).toBe(false)
  await expectSavedAndKeptAfterRestart()
})

it.each<[string, () => Promise<unknown>, () => void]>([
  ['delete', () => store().deleteIdea('second'), () => expect(hasBoard('second')).toBe(false)],
  ['rename', () => store().renameIdea('second', 'Renamed'), () => expect(boardNames()).toContain('Renamed')],
  ['copy', () => store().duplicateIdea('second', 'Copy'), () => expect(boardNames()).toContain('Copy')],
  ['open', () => store().loadIdea('second'), () => expect(store().currentIdeaId).toBe('second')],
])('lets the user %s a Board that the restore just brought back, while an earlier delete of it still waits', async (_name, change, expectResult) => {
  const copyId = await earlierCopy()
  let earlierChanges: Promise<unknown> | undefined
  await restoreWhile(copyId, 3, async () => {
    earlierChanges = Promise.all([store().createIdea('Added'), store().deleteIdea('second')])
  })
  expect(hasBoard('second')).toBe(true)

  await change()
  await earlierChanges

  expectResult()
  await expectSavedAndKeptAfterRestart()
  expectResult()
})

it('still knows that a restored Board is being deleted when its earlier delete ends', async () => {
  const copyId = await earlierCopy()
  let earlierDelete: Promise<unknown> | undefined
  await restoreWhile(copyId, 3, async () => {
    void store().createIdea('Added')
    earlierDelete = store().deleteIdea('second')
  })

  const laterDelete = store().deleteIdea('second')
  await earlierDelete
  expect(isBoardDeletionInFlight('second')).toBe(true)

  await laterDelete
  expect(isBoardDeletionInFlight('second')).toBe(false)
  expect(hasBoard('second')).toBe(false)
  await expectSavedAndKeptAfterRestart()
})

it.each(['open', 'closed'])('keeps the %s restored Board when its delete waited for another delete during the restore', async (shown) => {
  const third = (await store().createIdea('Third'))!
  await store().loadIdea(shown === 'open' ? third : 'first')
  const copyId = await earlierCopy()
  let deletes: Promise<unknown> | undefined
  await restoreWhile(copyId, 3, async () => {
    deletes = Promise.all([store().stageIdeaDelete('second'), store().stageIdeaDelete(third)])
  })
  await deletes
  await store().commitStagedIdeaDelete()

  expect(hasBoard(third)).toBe(true)
  expect(hasBoard('second')).toBe(true)
  await expectSavedAndKeptAfterRestart()
  expect(hasBoard(third)).toBe(true)
})

it('deletes each of three Boards that the user deletes quickly, one after the other', async () => {
  const third = (await store().createIdea('Third'))!
  const fourth = (await store().createIdea('Fourth'))!
  await store().loadIdea('first')
  const offered: string[] = []
  const stopWatching = useGraph.subscribe(({ pendingIdeaDelete }, before) => {
    if (pendingIdeaDelete && pendingIdeaDelete !== before.pendingIdeaDelete) offered.push(pendingIdeaDelete.id)
  })

  await Promise.all(['second', third, fourth].map((id) => store().stageIdeaDelete(id)))

  expect(offered).toEqual(['second', third, fourth])
  expect(store().ideas.map(({ id }) => id).sort()).toEqual(['first', fourth].sort())
  expect(store().pendingIdeaDelete?.id).toBe(fourth)
  store().undoStagedIdeaDelete()
  await expectSavedAndKeptAfterRestart()
  expect(hasBoard(fourth)).toBe(true)
  stopWatching()
})

it('still lets the user delete a Board after an earlier delete failed', async () => {
  const third = (await store().createIdea('Third'))!
  await store().loadIdea('first')
  const { deleteIdea } = store()
  await store().stageIdeaDelete('second')
  useGraph.setState({ deleteIdea: async () => { throw new Error('This delete fails') } })
  await expect(store().stageIdeaDelete(third)).rejects.toThrow('This delete fails')
  useGraph.setState({ deleteIdea })

  await store().stageIdeaDelete(third)
  await store().commitStagedIdeaDelete()

  expect(hasBoard(third)).toBe(false)
  await expectSavedAndKeptAfterRestart()
})

it('copies a restored Board before a later delete, while an earlier delete of it still waits', async () => {
  const copyId = await earlierCopy()
  let earlierChanges: Promise<unknown> | undefined
  await restoreWhile(copyId, 3, async () => {
    earlierChanges = Promise.all([store().createIdea('Added'), store().deleteIdea('second')])
  })

  await Promise.all([store().duplicateIdea('second', 'Copy'), store().deleteIdea('second'), earlierChanges])

  expect(boardNames()).toContain('Copy')
  expect(hasBoard('second')).toBe(false)
  await expectSavedAndKeptAfterRestart()
})

it.each<[string, () => Promise<unknown>]>([
  ['a Board', () => store().exportIdea('second')],
  ['a backup', () => store().exportFullBackup()],
])('saves %s to a file only before or after a restore, not during it', async (_name, saveToFile) => {
  const copyId = await earlierCopy()
  const chooseFile = vi.fn(async () => undefined)
  whenChoosingAnExportFile(chooseFile)
  let asked: Promise<unknown> | undefined
  await restoreWhile(copyId, 3, async () => { asked = saveToFile() })

  expect(await asked).toBe('busy')
  expect(chooseFile).not.toHaveBeenCalled()
  expect(await saveToFile()).toBe(false)
  expect(chooseFile).toHaveBeenCalledOnce()
  await expectSavedAndKeptAfterRestart()
})

it('deletes the Board after all when the restore of an earlier copy fails', async () => {
  await earlierCopy()

  expect(await restoreWhile('no-such-copy', 1, () => store().deleteIdea('second'))).toBe(false)

  expect(hasBoard('second')).toBe(false)
  await expectSavedAndKeptAfterRestart()
})

it('still deletes a Board after its Undo time when the restore failed', async () => {
  await earlierCopy()
  await store().stageIdeaDelete('second')

  expect(await store().restoreEarlierCopy('no-such-copy')).toBe(false)
  await store().commitStagedIdeaDelete()

  expect(hasBoard('second')).toBe(false)
})

it('brings back a Board that the user deleted just before the restore', async () => {
  const copyId = await earlierCopy()
  await store().stageIdeaDelete('second')

  expect(await store().restoreEarlierCopy(copyId)).toBe(true)
  await store().commitStagedIdeaDelete()

  expect(hasBoard('second')).toBe(true)
  expect(store().pendingIdeaDelete).toBeNull()
})

it('shows no endless saving when the user renames a Board that is gone', async () => {
  await store().deleteIdea('second')

  await store().renameIdea('second', 'Too late')

  expect(store().saveState).toBe('saved')
})
