import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { requestConversationStop } from './conversationStop'
import { CONVERSATION_STOP_CHANNEL, createConversationStopBridge } from './conversationStopBridgeContract'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function closingEido(onSend: (token: string, reply: (token: unknown, from?: object) => void) => void) {
  const ipc = new EventEmitter()
  const mainFrame = { url: 'eido://app/index.html' }
  const target = {
    mainFrame,
    send: (_channel: string, token: string) => onSend(token, (answer, from = mainFrame) => {
      ipc.emit(CONVERSATION_STOP_CHANNEL, { sender: target, senderFrame: from }, answer)
    }),
  }
  const stopped = vi.fn()
  void requestConversationStop({ ipc, target: target as never, createToken: () => 'token', patienceMs: 1_000 }).then(stopped)
  return { ipc, stopped, settle: () => vi.advanceTimersByTimeAsync(0) }
}

it('waits until the window has stopped its Conversations', async () => {
  let finish!: () => void
  const { ipc, stopped, settle } = closingEido((token, reply) => {
    const bridge = createConversationStopBridge((listener) => { queueMicrotask(() => listener(token)) }, reply)
    bridge.onStop(() => new Promise((resolve) => { finish = resolve }))
  })
  await settle()
  expect(stopped).not.toHaveBeenCalled()
  finish()
  await settle()
  expect(stopped).toHaveBeenCalledOnce()
  expect(ipc.listenerCount(CONVERSATION_STOP_CHANNEL)).toBe(0)
})

it.each([
  ['the window has nothing to stop', () => undefined],
  ['the stop fails', (bridge: ReturnType<typeof createConversationStopBridge>) => bridge.onStop(() => { throw new Error('Synthetic') })],
])('goes on when %s', async (_case, prepare) => {
  const { stopped, settle } = closingEido((token, reply) => {
    prepare(createConversationStopBridge((listener) => { queueMicrotask(() => listener(token)) }, reply))
  })
  await settle()
  expect(stopped).toHaveBeenCalledOnce()
})

it('takes no answer from another page or for another request, and does not wait forever', async () => {
  const { ipc, stopped, settle } = closingEido((token, reply) => {
    reply('other')
    reply(token, { url: 'https://example.com/' })
  })
  await settle()
  expect(stopped).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(stopped).toHaveBeenCalledOnce()
  expect(ipc.listenerCount(CONVERSATION_STOP_CHANNEL)).toBe(0)
})

it('goes on when the window is already gone', async () => {
  const { stopped, settle } = closingEido(() => { throw new Error('Object has been destroyed') })
  await settle()
  expect(stopped).toHaveBeenCalledOnce()
})
