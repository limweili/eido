import { asPromise } from '../src/shared/asPromise.test-helper'
import { openAiHarnessConversations } from './aiHarnessConversations'

type Conversations = ReturnType<typeof openAiHarnessConversations>

export type AiHarnessConversations = ReturnType<typeof createAiHarnessConversations>

export function createAiHarnessConversations(options?: Parameters<typeof openAiHarnessConversations>[0]) {
  const conversations = openAiHarnessConversations(options)
  const prepare = asPromise(conversations.prepare)
  let closing: Promise<void> | undefined
  return Object.freeze({
    prepare: async (...request: Parameters<Conversations['prepare']>) => {
      const turn = await prepare(...request)
      return Object.freeze({
        ...turn,
        restoreBeforeLaunch: asPromise(() => turn.restoreBeforeLaunch),
        complete: asPromise(turn.complete),
      })
    },
    close: () => closing ??= asPromise(() => conversations.close)(),
  })
}
