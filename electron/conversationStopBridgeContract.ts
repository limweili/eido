export const CONVERSATION_STOP_CHANNEL = 'eido:conversations:stop:v1' as const

export type ConversationStopBridge = Readonly<{ onStop(stop: () => Promise<void>): void }>

export function createConversationStopBridge(
  subscribe: (listener: (token: unknown) => void) => void,
  reply: (token: unknown) => void,
): ConversationStopBridge {
  let stop: () => Promise<void> = async () => undefined
  subscribe((token) => {
    void Promise.resolve().then(() => stop()).catch(() => undefined).then(() => reply(token))
  })
  return Object.freeze({ onStop(stopConversations) { stop = stopConversations } })
}
