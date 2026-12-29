import type { ConversationStopBridge } from '../../electron/conversationStopBridgeContract'
import { stopAllConversations } from '../brain/conversationRunner'

export function stopWorkAtClose({ bridge, drainAgentRuns, waitForBoardChanges, saveClosedBoards, freezeBoardChanges }: Readonly<{
  bridge: ConversationStopBridge | undefined
  drainAgentRuns: () => Promise<void>
  waitForBoardChanges: () => Promise<unknown>
  saveClosedBoards: () => Promise<void>
  freezeBoardChanges: () => void
}>): Readonly<{ prepareForCheckpoint: () => Promise<void>; freezeMutationAdmission: () => void }> {
  bridge?.onStop(stopAllConversations)
  return Object.freeze({
    async prepareForCheckpoint() {
      await stopAllConversations()
      await drainAgentRuns()
      await waitForBoardChanges()
      await saveClosedBoards()
    },
    freezeMutationAdmission() {
      void stopAllConversations()
      freezeBoardChanges()
    },
  })
}
