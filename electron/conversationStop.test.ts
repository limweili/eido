import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { holdWindowForUpdate, requestConversationStop } from './conversationStop'
import { CONVERSATION_STOP_CHANNEL, createConversationStopBridge } from './conversationStopBridgeContract'
import { RendererProfileBarrierBusyError, RendererProfileBarrierRollbackUncertainError } from './profileRendererAgentBarrier'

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
    bridge.onStop(() => new Promise((resolve) => { finish = resolve }), () => undefined)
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
  ['the stop fails', (bridge: ReturnType<typeof createConversationStopBridge>) => bridge.onStop(() => { throw new Error('Synthetic') }, () => undefined)],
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

it.each([
  ['lets work start again', 'an update could not begin to close Eido', new RendererProfileBarrierBusyError('Synthetic'), ['stopped', 'may start']],
  ['starts no work', 'Eido must start again', new RendererProfileBarrierRollbackUncertainError('Synthetic'), ['stopped']],
])('%s when %s', async (_result, _case, failure, expected) => {
  const steps: string[] = []
  let deliver!: (token: unknown) => void
  createConversationStopBridge((listener) => { deliver = listener }, () => undefined)
    .onStop(async () => { steps.push('stopped') }, () => { steps.push('may start') })

  await expect(holdWindowForUpdate({
    target: { send: (_channel, message) => deliver(message) },
    stop: async () => {
      deliver('token')
      await vi.advanceTimersByTimeAsync(0)
    },
    hold: () => Promise.reject(failure),
  })).rejects.toBe(failure)

  expect(steps).toEqual(expected)
})

it('starts no work while an update closes Eido', async () => {
  const send = vi.fn()
  await expect(holdWindowForUpdate({ target: { send }, stop: async () => undefined, hold: async () => 'held' })).resolves.toBe('held')
  expect(send).not.toHaveBeenCalled()
})
