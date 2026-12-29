import { CONVERSATION_STOP_CHANNEL } from './conversationStopBridgeContract'
import { isTrustedRendererBridgeRequest, type RendererBridgeEvent, type RendererBridgeWebContents } from './security'

const CONVERSATION_STOP_PATIENCE_MS = 3_000

type StopListener = (event: RendererBridgeEvent, ...args: unknown[]) => void

export function requestConversationStop({ ipc, target, createToken, patienceMs = CONVERSATION_STOP_PATIENCE_MS }: Readonly<{
  ipc: Readonly<{
    on(channel: string, listener: StopListener): unknown
    removeListener(channel: string, listener: StopListener): unknown
  }>
  target: RendererBridgeWebContents & Readonly<{ send(channel: string, token: string): void }>
  createToken: () => string
  patienceMs?: number
}>): Promise<void> {
  const token = createToken()
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer)
      ipc.removeListener(CONVERSATION_STOP_CHANNEL, onReply)
      resolve()
    }
    const onReply: StopListener = (event, ...args) => {
      if (isTrustedRendererBridgeRequest(event, target, args) && args[0] === token) finish()
    }
    const timer = setTimeout(finish, patienceMs)
    ipc.on(CONVERSATION_STOP_CHANNEL, onReply)
    try {
      target.send(CONVERSATION_STOP_CHANNEL, token)
    } catch {
      finish()
    }
  })
}
