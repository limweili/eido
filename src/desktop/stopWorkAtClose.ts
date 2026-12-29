import type { ConversationStopBridge } from '../../electron/conversationStopBridgeContract'
import { stopAllConversations } from '../brain/conversationRunner'
import { allowNewRuns, refuseNewRuns } from '../brain/runLifecycle'

function stopRuns(): Promise<void> {
  refuseNewRuns()
  return stopAllConversations()
}

export function stopWorkAtClose({ bridge, drainAgentRuns, waitForBoardChanges, saveClosedBoards, freezeBoardChanges }: Readonly<{
  bridge: ConversationStopBridge | undefined
  drainAgentRuns: () => Promise<void>
  waitForBoardChanges: () => Promise<unknown>
  saveClosedBoards: () => Promise<void>
  freezeBoardChanges: () => void
}>): Readonly<{ prepareForCheckpoint: () => Promise<void>; freezeMutationAdmission: () => void }> {
  bridge?.onStop(stopRuns, allowNewRuns)
  return Object.freeze({
    async prepareForCheckpoint() {
      await stopRuns()
      await drainAgentRuns()
      await waitForBoardChanges()
      await saveClosedBoards()
    },
    freezeMutationAdmission() {
      void stopRuns()
      freezeBoardChanges()
    },
  })
}
