import { CONVERSATION_STOP_CHANNEL, CONVERSATIONS_MAY_START } from './conversationStopBridgeContract'
import { RendererProfileBarrierRollbackUncertainError } from './profileRendererAgentBarrier'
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

export async function holdWindowForUpdate<Held>({ target, stop, hold }: Readonly<{
  target: Readonly<{ send(channel: string, message: string): void }>
  stop: () => Promise<void>
  hold: () => Promise<Held>
}>): Promise<Held> {
  await stop()
  try {
    return await hold()
  } catch (error) {
    if (!(error instanceof RendererProfileBarrierRollbackUncertainError)) {
      target.send(CONVERSATION_STOP_CHANNEL, CONVERSATIONS_MAY_START)
    }
    throw error
  }
}
