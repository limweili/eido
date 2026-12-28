import { useSyncExternalStore } from 'react'
import { conversationStart, subscribeToConversationStarts, type ConversationStart } from '../../brain/conversationStarts'
import { useGraph } from '../../graph/store'

export function useConversationStart(conversationCardId: string | undefined): ConversationStart | undefined {
  const ideaId = useGraph((s) => s.currentIdeaId)
  return useSyncExternalStore(subscribeToConversationStarts, () => conversationStart(ideaId, conversationCardId))
}
