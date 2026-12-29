import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ConversationStopBridge } from '../../electron/conversationStopBridgeContract'
import { stopWorkAtClose } from './stopWorkAtClose'

const stopAllConversations = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('../brain/conversationRunner', () => ({ stopAllConversations }))

let steps: string[]
let stopFromApp: (() => Promise<void>) | undefined

beforeEach(() => {
  steps = []
  stopFromApp = undefined
  stopAllConversations.mockImplementation(async () => { steps.push('Conversations') })
})
afterEach(() => { vi.clearAllMocks() })

const closing = (bridge?: ConversationStopBridge) => stopWorkAtClose({
  bridge,
  drainAgentRuns: async () => { steps.push('agent runs') },
  waitForBoardChanges: async () => { steps.push('Board changes') },
  saveClosedBoards: async () => { steps.push('closed Boards') },
  freezeBoardChanges: () => { steps.push('freeze') },
})

it('stops all Conversations when Eido asks for it', async () => {
  closing({ onStop: (stop) => { stopFromApp = stop } })
  expect(steps).toEqual([])
  await stopFromApp!()
  expect(steps).toEqual(['Conversations'])
})

it('stops all work before the last save, in order', async () => {
  await closing().prepareForCheckpoint()
  expect(steps).toEqual(['Conversations', 'agent runs', 'Board changes', 'closed Boards'])
})

it('stops Conversations that began meanwhile just before Boards are frozen for an update', () => {
  closing().freezeMutationAdmission()
  expect(steps).toEqual(['Conversations', 'freeze'])
})
