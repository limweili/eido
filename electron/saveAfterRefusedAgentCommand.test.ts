import { expect, it, vi } from 'vitest'
import * as plans from '../src/persistence/profileAgentCommandPlan'
import {
  agentAddsNote,
  expectSavedAndKeptAfterRestart,
  save,
  store,
  useLiveEido,
} from './fixtures/liveEido'
import * as audit from './sqliteProfileAgentCommandAudit'

vi.mock('./sqliteProfileAgentCommandAudit', { spy: true })
vi.mock('../src/persistence/profileAgentCommandPlan', { spy: true })

const { refusedSaves } = useLiveEido()

it.each([
  ['its plan fails', () => vi.mocked(plans.planProfileAgentCommandBatch).mockImplementation(() => {
    throw new Error('Synthetic plan failure')
  })],
  ['its claims are invalid', () => (
    vi.mocked(audit.attachAgentClaimedTransitionEvidence).mockReturnValue(undefined)
  )],
  ['its result does not match its plan', () => (
    vi.mocked(audit.auditAgentCommandRevision).mockReturnValue(undefined)
  )],
])('keeps saving after an agent command is refused because %s', async (_reason, breakCommand) => {
  const { revision } = await save()
  const spy = breakCommand()

  await expect(agentAddsNote('first')).rejects.toThrow(/: invalid$/)

  spy.mockRestore()
  store().addCard('note', { x: 9_000, y: 0 })
  expect(await save()).toMatchObject({ revision: revision + 1 })
  await agentAddsNote('first')
  expect(store().cards).toHaveLength(3)
  expect(refusedSaves).toEqual([])
  await expectSavedAndKeptAfterRestart()
})
