import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { runCard } from '../src/brain/runEngine'
import { shared } from '../src/graph/store/sharedState'
import {
  agentAddsNote,
  eido,
  expectSavedAndKeptAfterRestart,
  hasCard,
  letAgentsWaitFor,
  loseAnswersToAgents,
  onEachProfileMessage,
  restart,
  save,
  store,
  useLiveEido,
  whenAnAgentAsks,
  whenChoosingAnExportFile,
} from './fixtures/liveEido'
import { request, useStreamedAnswers } from './fixtures/streamedAnswers'

const { refusedSaves, reasonsToClose } = useLiveEido()
useStreamedAnswers()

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

it.each<[string, () => Promise<unknown>]>([
  ['the export of a Board', () => store().exportIdea('first')],
  ['a full backup', () => store().exportFullBackup()],
])('keeps an answer that ends, and what is typed, while an agent edit waits for %s', async (_name, start) => {
  const card = store().addCard('askAi', { x: 0, y: 600 })
  store().setCardText(card, 'Synthetic question')
  await save()
  const run = runCard(card)
  const answer = await request(0)

  let closeDialog!: () => void
  const dialogOpens = new Promise<void>((opened) => {
    whenChoosingAnExportFile(() => new Promise((close) => {
      closeDialog = () => close(undefined)
      opened()
    }))
  })
  const asked = whenAnAgentAsks()
  onEachProfileMessage(() => asked)
  const exported = start()
  const edited = expect(agentAddsNote('first')).rejects.toThrow('conflict')
  await dialogOpens
  onEachProfileMessage(() => undefined)

  answer.send('Synthetic answer')
  answer.end()
  await vi.waitFor(() => expect(shared.activeCandidateCommitCount).toBe(1))
  store().setCardText('first-note', 'Typed while the dialog is open')
  store().setCardTitle(card, 'Title typed then')
  closeDialog()
  await Promise.all([exported, run, edited])
  await agentAddsNote('first')
  await save()

  expect(refusedSaves).toEqual([])
  expect(reasonsToClose).toEqual([])
  await restart()
  const kept = JSON.stringify(store().cards)
  expect(kept).toContain('Typed while the dialog is open')
  expect(kept).toContain('Synthetic agent Note')
  expect(store().cards.find(({ id }) => id === card)?.title).toBe('Title typed then')
  expect(store().outputs.flatMap(({ versions }) => versions.map(({ text }) => text))).toEqual(['Synthetic answer'])
  expect(store().runs.map(({ status }) => status)).toEqual(['done'])
})
