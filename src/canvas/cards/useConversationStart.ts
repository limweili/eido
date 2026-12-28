import { useSyncExternalStore } from 'react'
import {
  conversationStart,
  returnedConversationMessage,
  subscribeToConversationStarts,
  type ConversationStart,
} from '../../brain/conversationStarts'
import { useGraph } from '../../graph/store'

export function useConversationStart(conversationCardId: string | undefined, shownOn: string): ConversationStart | undefined {
  const ideaId = useGraph((s) => s.currentIdeaId)
  return useSyncExternalStore(subscribeToConversationStarts, () => conversationStart(ideaId, conversationCardId, shownOn))
}

export function useReturnedConversationMessage(cardId: string): string | undefined {
  const ideaId = useGraph((s) => s.currentIdeaId)
  return useSyncExternalStore(subscribeToConversationStarts, () => returnedConversationMessage(ideaId, cardId))
}
