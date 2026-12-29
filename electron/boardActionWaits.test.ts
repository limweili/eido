import { beforeEach, expect, it } from 'vitest'
import {
  agentAddsNote,
  backupFile,
  boardFile,
  expectSavedAndKeptAfterRestart,
  onEachProfileMessage,
  save,
  store,
  useLiveEido,
  whenChoosingAnExportFile,
} from './fixtures/liveEido'

const { refusedSaves } = useLiveEido()

const boardNames = () => store().ideas.map(({ name }) => name)

const ACTIONS: [string, () => Promise<unknown>, string[]][] = [
  ['copies a Board', () => store().duplicateIdea('first', 'Copy'), ['first', 'second', 'Copy']],
  ['imports a Board', () => store().importIdeaFromNative(), ['first', 'second', 'second']],
  ['exports a Board', () => store().exportIdea('second'), ['first', 'second']],
  ['backs up all Boards', () => store().exportFullBackup(), ['first', 'second']],
]

beforeEach(async () => {
  whenChoosingAnExportFile(async () => boardFile())
  expect(await store().exportIdea('second')).toBe(true)
  whenChoosingAnExportFile(async () => `${boardFile()}.next`)
  onEachProfileMessage(() => new Promise((resolve) => { setImmediate(resolve) }))
})

async function expectAllDone(names: string[]) {
  expect(store()).toMatchObject({ profileStartupState: 'ready', saveState: 'saved', nativeTransferError: null })
  expect(boardNames().sort()).toEqual([...names].sort())
  await save()
  await expectSavedAndKeptAfterRestart()
  expect(boardNames().sort()).toEqual([...names].sort())
  expect(refusedSaves).toEqual([])
}

it('copies a Board after the import that runs when the user asks for the copy', async () => {
  const importing = store().importIdeaFromNative()
  await store().duplicateIdea('first', 'Copy')

  expect(await importing).toBe(true)
  await expectAllDone(['first', 'second', 'second', 'Copy'])
})

it('runs the actions in the order in which the user asked for them, also during an agent edit', async () => {
  await save()
  let actions: Promise<unknown>[] = []
  onEachProfileMessage(async () => {
    if (actions.length === 0) {
      actions = [
        store().duplicateIdea('first', 'Copy A'),
        store().importIdeaFromNative(),
        store().duplicateIdea('first', 'Copy B'),
      ]
    }
    await new Promise((resolve) => { setImmediate(resolve) })
  })
  await agentAddsNote('first')
  await Promise.all(actions)
  onEachProfileMessage(() => undefined)

  expect(boardNames()).toEqual(['first', 'second', 'Copy A', 'second', 'Copy B'])
  await expectAllDone(['first', 'second', 'second', 'Copy A', 'Copy B'])
})

it.each(ACTIONS.flatMap((action) => [0, 1, 2, 3, 4].map((message) => [...action, message] as const)))(
  '%s after the agent edit that runs when the user asks for it',
  async (_name, act, names, message) => {
    await save()
    const cards = store().cards.length
    let messages = 0
    let acted: Promise<unknown> | undefined
    onEachProfileMessage(async () => {
      if (messages === message) acted = act()
      messages += 1
      await new Promise((resolve) => { setImmediate(resolve) })
    })
    await agentAddsNote('first')
    acted ??= act()
    await acted
    onEachProfileMessage(() => undefined)

    await expectAllDone([...names])
    await store().loadIdea('first')
    expect(store().cards).toHaveLength(cards + 1)
  },
)

const RESTORES: [string, (earlierCopyId: string) => Promise<boolean>][] = [
  ['a backup', () => store().restoreFullBackupFromNative()],
  ['an earlier copy', (earlierCopyId) => store().restoreEarlierCopy(earlierCopyId)],
]

it.each(RESTORES.flatMap((restore) => [0, 1, 2, 3, 4].map((message) => [...restore, message] as const)))(
  'restores %s after the agent edit that runs when the user asks for it',
  async (_name, restore, message) => {
    whenChoosingAnExportFile(async () => backupFile())
    expect(await store().exportFullBackup()).toBe(true)
    expect(await store().restoreFullBackupFromNative()).toBe(true)
    const [earlierCopy] = await store().listEarlierCopies()
    await store().createIdea('Made after the backup')
    await store().loadIdea('first')
    await save()
    let messages = 0
    let restored: Promise<boolean> | undefined
    onEachProfileMessage(async () => {
      if (messages === message) restored = restore(earlierCopy!.id)
      messages += 1
      await new Promise((resolve) => { setImmediate(resolve) })
    })
    await agentAddsNote('first')
    expect(await (restored ?? restore(earlierCopy!.id))).toBe(true)
    onEachProfileMessage(() => undefined)

    await expectAllDone(['first', 'second'])
    expect(store().cards.map(({ id }) => id)).toEqual(['first-note'])
  },
)

const FREEZING_ACTIONS: [string, () => Promise<unknown>, 'keeps the Board' | 'replaces the Board'][] = [
  ['copy a Board', () => store().duplicateIdea('second', 'Copy'), 'keeps the Board'],
  ['import a Board', () => store().importIdeaFromNative(), 'keeps the Board'],
  ['create a Board', () => store().createIdea('New'), 'keeps the Board'],
  ['open a Board', () => store().loadIdea('second'), 'keeps the Board'],
  ['restore a backup', () => store().restoreFullBackupFromNative(), 'replaces the Board'],
]

it.each(FREEZING_ACTIONS)('takes what the user types while the request to %s waits for an agent edit', async (_name, act, effect) => {
  whenChoosingAnExportFile(async () => backupFile())
  expect(await store().exportFullBackup()).toBe(true)
  await save()
  let acted: Promise<unknown> | undefined
  let agentEdits = true
  let typed = 0
  const refused: number[] = []
  const shownText = () => store().cards.find(({ id }) => id === 'first-note')?.blocks[0]?.text
  onEachProfileMessage(async () => {
    acted ??= act()
    await new Promise((resolve) => { setImmediate(resolve) })
    if (!agentEdits) return
    typed += 1
    store().setCardText('first-note', `Typed ${typed}`)
    if (shownText() !== `Typed ${typed}`) refused.push(typed)
  })
  await agentAddsNote('first')
  agentEdits = false
  await acted
  onEachProfileMessage(() => undefined)

  expect(typed).toBeGreaterThan(2)
  expect(refused).toEqual([])
  await store().loadIdea('first')
  if (effect === 'keeps the Board') expect(shownText()).toBe(`Typed ${typed}`)
  else expect(shownText()).not.toContain('Typed')
  await save()
  await expectSavedAndKeptAfterRestart()
})
