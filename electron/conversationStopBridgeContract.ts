export const CONVERSATION_STOP_CHANNEL = 'eido:conversations:stop:v1' as const

export const CONVERSATIONS_MAY_START = 'may-start' as const

export type ConversationStopBridge = Readonly<{ onStop(stop: () => Promise<void>, mayStartAgain: () => void): void }>

export function createConversationStopBridge(
  subscribe: (listener: (token: unknown) => void) => void,
  reply: (token: unknown) => void,
): ConversationStopBridge {
  let stop: () => Promise<void> = async () => undefined
  let mayStart: () => void = () => undefined
  subscribe((token) => {
    if (token === CONVERSATIONS_MAY_START) return mayStart()
    void Promise.resolve().then(() => stop()).catch(() => undefined).then(() => reply(token))
  })
  return Object.freeze({
    onStop(stopConversations, mayStartAgain) {
      stop = stopConversations
      mayStart = mayStartAgain
    },
  })
}
