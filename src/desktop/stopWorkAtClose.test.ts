import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConversationStopBridge } from '../../electron/conversationStopBridgeContract'
import { allowNewRuns, mayStartRun } from '../brain/runLifecycle'
import { stopWorkAtClose } from './stopWorkAtClose'

const stopAllConversations = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('../brain/conversationRunner', () => ({ stopAllConversations }))

let steps: string[]
let stopFromApp: (() => Promise<void>) | undefined
let mayStartAgain: () => void

beforeEach(() => {
  steps = []
  stopFromApp = undefined
  stopAllConversations.mockImplementation(async () => { steps.push('Conversations') })
})
afterEach(() => {
  vi.clearAllMocks()
  allowNewRuns()
})

const closing = (bridge?: ConversationStopBridge) => stopWorkAtClose({
  bridge,
  drainAgentRuns: async () => { steps.push('agent runs') },
  waitForBoardChanges: async () => { steps.push('Board changes') },
  saveClosedBoards: async () => { steps.push('closed Boards') },
  freezeBoardChanges: () => { steps.push('freeze') },
})

it('stops all Conversations when Eido asks for it, and starts nothing new until Eido stays open', async () => {
  closing({ onStop: (stop, mayStart) => {
    stopFromApp = stop
    mayStartAgain = mayStart
  } })
  expect(steps).toEqual([])
  expect(mayStartRun()).toBe(true)
  await stopFromApp!()
  expect(steps).toEqual(['Conversations'])
  expect(mayStartRun()).toBe(false)
  mayStartAgain()
  expect(mayStartRun()).toBe(true)
})

it('stops all work before the last save, in order', async () => {
  await closing().prepareForCheckpoint()
  expect(steps).toEqual(['Conversations', 'agent runs', 'Board changes', 'closed Boards'])
  expect(mayStartRun()).toBe(false)
})

it('stops Conversations that began meanwhile just before Boards are frozen for an update', () => {
  closing().freezeMutationAdmission()
  expect(steps).toEqual(['Conversations', 'freeze'])
  expect(mayStartRun()).toBe(false)
})
