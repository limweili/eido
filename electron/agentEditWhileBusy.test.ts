import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  agentAddsNote,
  eido,
  expectSavedAndKeptAfterRestart,
  hasCard,
  letAgentsWaitFor,
  loseAnswersToAgents,
  onEachProfileMessage,
  save,
  store,
  useLiveEido,
  whenChoosingAnExportFile,
} from './fixtures/liveEido'

const { refusedSaves, reasonsToClose } = useLiveEido()

async function keepEidoBusy(start: () => Promise<unknown>, exports: boolean) {
  let finish!: () => void
  const finished = new Promise<void>((resolve) => { finish = resolve })
  const waiting = new Promise<void>((resolve) => {
    const wait = () => {
      resolve()
      return finished
    }
    whenChoosingAnExportFile(async () => {
      await wait()
      return undefined
    })
    if (!exports) onEachProfileMessage(wait)
  })
  const change = start()
  await waiting
  return async () => {
    onEachProfileMessage(() => undefined)
    finish()
    await change
  }
}

it.each<[string, () => Promise<unknown>, boolean]>([
  ['a rename', () => store().renameIdea('second', 'Renamed'), false],
  ['the export of a Board', () => store().exportIdea('first'), true],
  ['a full backup', () => store().exportFullBackup(), true],
])('refuses an agent edit that waited too long for %s, and stays open and saves', async (_name, start, exports) => {
  await save()
  letAgentsWaitFor(50)
  const { revision } = await eido('status')
  const agentEdits = () => eido(
    'card', 'create', '--idea', 'first', '--kind', 'note', '--x', '4000', '--y', '0', '--body', 'Late',
    '--expected-revision', String(revision), '--idempotency-key', randomUUID(), '--apply',
  )
  const finish = await keepEidoBusy(start, exports)
  const typed = store().addCard('note', { x: 0, y: 600 })

  await expect(agentEdits()).rejects.toThrow('busy')
  await expect(agentEdits()).rejects.toThrow('busy')
  expect(reasonsToClose).toEqual([])
  await finish()

  const id = store().addCard('note', { x: 0, y: 900 })
  await save()
  expect(refusedSaves).toEqual([])
  expect(hasCard(typed) && hasCard(id)).toBe(true)
  letAgentsWaitFor(10_000)
  const cards = store().cards.length
  await agentAddsNote('first')
  expect(store().cards).toHaveLength(cards + 1)
  expect(reasonsToClose).toEqual([])
  await expectSavedAndKeptAfterRestart()
})

it('closes when an agent edit cannot be proven undone', async () => {
  await save()
  letAgentsWaitFor(20)
  loseAnswersToAgents()

  await expect(agentAddsNote('first')).rejects.toThrow('internal')

  expect(reasonsToClose).toEqual(['Renderer Profile barrier acquisition could not prove rollback'])
})

it('keeps its failure screen when an agent edit arrives after a failed save', async () => {
  await save()
  onEachProfileMessage(() => { throw new Error('Synthetic save failure') })
  store().addCard('note', { x: 0, y: 600 })
  await expect(save()).rejects.toThrow()
  onEachProfileMessage(() => undefined)

  await expect(agentAddsNote('first')).rejects.toThrow('busy')
  expect(reasonsToClose).toEqual([])
  expect(store().profileStartupState).toBe('failed')
})
