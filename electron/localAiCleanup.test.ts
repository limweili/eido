import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Effect } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AiHarnessRunRequest } from './aiHarnessBridgeContract'
import { openAiHarnessConversations } from './aiHarnessConversations'
import { createAiHarnessConversations } from './aiHarnessConversations.test-helper'
import { createTurnSteering } from './aiHarnessSteering'
import { resolveDefaultCliCommand } from './cliSetupProcess'
import { createProfileAgentRunWireResponse } from './profileAgentRunBridgeContract'
import { createProfileAgentRunRendererBroker } from './profileAgentRunRendererBroker'

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, stat: vi.fn(actual.stat), mkdir: vi.fn(actual.mkdir) }
})

const turn: AiHarnessRunRequest = {
  version: 1, requestId: 'run', operation: 'run', harness: 'codex', command: 'codex', model: 'default',
  reasoningEffort: 'medium', prompt: 'First', assets: [],
  conversation: { key: 'subject', context: '', history: [], message: 'First' },
}

const folders: string[] = []
const folder = async () => {
  const created = await fs.mkdtemp(path.join(os.tmpdir(), 'eido-local-ai-cleanup-'))
  folders.push(created)
  return created
}

afterEach(async () => {
  vi.useRealTimers()
  vi.mocked(fs.stat).mockReset()
  await Promise.all(folders.splice(0).map((created) => fs.rm(created, { recursive: true, force: true })))
})

describe('conversation turns that never start', () => {
  it('frees the conversation after a refused folder', async () => {
    const root = path.join(await folder(), 'sessions')
    await fs.writeFile(root, 'not a folder')
    const conversations = createAiHarnessConversations({ root })
    await expect(conversations.prepare(turn)).rejects.toMatchObject({ code: 'EEXIST' })
    await fs.rm(root)
    const next = await conversations.prepare(turn)
    next.release()
    await conversations.close()
  })

  it('frees the conversation when the turn is interrupted while it waits for the disk', async () => {
    const conversations = openAiHarnessConversations({ root: await folder() })
    vi.mocked(fs.mkdir).mockImplementationOnce(() => new Promise(() => undefined))
    const stop = new AbortController()
    const waiting = Effect.runPromiseExit(conversations.prepare(turn), { signal: stop.signal })
    await expect(Effect.runPromise(conversations.prepare(turn))).rejects.toMatchObject({ _tag: 'ConversationBusy' })
    stop.abort()
    await waiting
    const next = await Effect.runPromise(conversations.prepare(turn))
    next.release()
    await Effect.runPromise(conversations.close)
  })
})

describe('stopping local AI work', () => {
  it('names an interrupted command search and looks no further', async () => {
    vi.mocked(fs.stat).mockImplementation(() => new Promise(() => undefined))
    const stop = new AbortController()
    const settled = vi.fn()
    void resolveDefaultCliCommand('codex', { PATH: ['one', 'two'].map((name) => path.resolve(name)).join(path.delimiter) }, stop.signal).catch(settled)
    stop.abort()
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith(expect.objectContaining({ _tag: 'SetupInterrupted', message: 'Setup interrupted' })))
    expect(fs.stat).toHaveBeenCalledOnce()
  })

  it('gives up on a stuck folder check and never sends the message late', async () => {
    vi.useFakeTimers()
    let answer: (matches: boolean) => void = () => undefined
    const steering = createTurnSteering()
    const write = vi.fn()
    steering.bind(write, () => new Promise((resolve) => { answer = resolve }))
    const settled = vi.fn()
    void steering.steer({ operation: 'steer', version: 1, requestId: 'run', messageId: 'one', text: 'Second' }).then(settled)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(settled).toHaveBeenCalledExactlyOnceWith('next-turn')
    answer(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(write).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('agent run requests that lose their window', () => {
  it('ignores a late answer whose frame is already gone and keeps the request', async () => {
    const actor = { kind: 'agent' as const, client: 'codex', sessionId: 'session' }
    let answer: Parameters<Parameters<typeof createProfileAgentRunRendererBroker>[0]['ipc']['on']>[1] = () => undefined
    let gone = true
    const mainFrame = {
      get url() {
        if (gone) throw new Error('Render frame was disposed before WebFrameMain could be accessed')
        return 'eido://app/'
      },
    }
    const target = { mainFrame, send: vi.fn() }
    const broker = createProfileAgentRunRendererBroker({
      ipc: { on: (_channel, listener) => { answer = listener }, removeListener: vi.fn() },
      target,
      createToken: () => 'token',
    })
    const asked = broker.dispatch(actor, 'run.status', { runId: 'one' })
    const response = createProfileAgentRunWireResponse('token', 'run.status', {
      ok: false, code: 'not-found', retryable: false, message: 'The requested agent run was not found.',
    })
    expect(() => answer({ sender: target, senderFrame: mainFrame }, response)).not.toThrow()
    gone = false
    answer({ sender: target, senderFrame: mainFrame }, response)
    await expect(asked).resolves.toEqual(response.result)
    broker.close()
  })

  it('frees the place of a timed-out request and of a request that could not be sent', async () => {
    vi.useFakeTimers()
    const target = { mainFrame: { url: 'eido://app/' }, send: vi.fn() }
    let respond: (event: never, response: unknown) => void = () => undefined
    let sequence = 0
    const broker = createProfileAgentRunRendererBroker({
      ipc: { on: (_channel, listener) => { respond = listener as typeof respond }, removeListener: () => undefined },
      target,
      createToken: () => `request-${++sequence}`,
      timeoutMs: 1_000,
      maxPendingRequests: 1,
    })
    const actor = { kind: 'agent', client: 'codex', sessionId: 'session' } as const
    const first = broker.dispatch(actor, 'run.status', { runId: 'one' })
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(first).resolves.toMatchObject({ ok: false, code: 'internal' })

    target.send.mockImplementationOnce(() => { throw new Error('window closed') })
    await expect(broker.dispatch(actor, 'run.submit', { ideaId: 'idea', targetCardId: 'ask' }))
      .resolves.toMatchObject({ ok: false, code: 'internal', retryable: false })

    const third = broker.dispatch(actor, 'run.status', { runId: 'three' })
    const answer = { ok: false, code: 'internal', retryable: true, message: 'The agent run did not complete.' } as const
    respond({ sender: target, senderFrame: target.mainFrame } as never, createProfileAgentRunWireResponse('request-3', 'run.status', answer))
    await expect(third).resolves.toEqual(answer)
    expect(target.send).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
    broker.close()
  })
})
