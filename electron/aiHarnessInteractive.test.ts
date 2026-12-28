import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import path from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { antigravityVersion } from './cliSetupProcess'
import { createInstalledAiHarnessMainSession } from './aiHarnessMainSession'
import {
  assertAiHarnessRequest, createAiHarnessRunRequest, createInstalledAiHarnessBridge, type AiHarnessRunRequest,
} from './aiHarnessBridgeContract'
import { createTurnSteering } from './aiHarnessSteering'
import type { WorkspaceRoots } from './workspaceBridgeContract'
import { supportsInteractiveAgy } from './aiHarnessAntigravityProtocol'

vi.mock('./cliSetupProcess', () => ({ antigravityVersion: vi.fn(async () => '1.6.1') }))

type Frame = Record<string, unknown>
const workspaceId = 'ff305197-0a44-4d75-8d6e-ad5370c05fda'
const boardFolders = [path.resolve('example'), path.resolve('more')]
const conversation = { key: 'subject', context: 'snapshot', history: [], message: 'First' }
const request = (harness: AiHarnessRunRequest['harness']): AiHarnessRunRequest => ({
  ...createAiHarnessRunRequest(harness, 'synthetic', 'default', 'low', 'Snapshot + First', [], () => 'run', conversation),
  ideaId: 'board', interactive: true,
})

function childProcess() {
  const frames: Frame[] = []
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => {
      queueMicrotask(() => child.emit('close', null))
      return true
    }),
  })
  child.stdin.on('data', (chunk) => { frames.push(JSON.parse(chunk.toString())) })
  const reply = (event: Frame) => child.stdout.write(JSON.stringify(event) + '\n')
  const rpc = (frame: Frame) => reply({ jsonrpc: '2.0', ...frame })
  const update = (event: Frame, sessionId = 's') => rpc({ method: 'session/update', params: { sessionId, update: event } })
  const text = (value: string, messageId?: string, sessionId?: string) => update({
    sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: value },
  }, sessionId)
  const startAcp = () => {
    rpc({ id: 1, result: { agentInfo: { version: '1.6.1' }, protocolVersion: 1,
      agentCapabilities: { sessionCapabilities: { resume: {} } } } })
    rpc({ id: 2, result: { sessionId: 's', modes: { currentModeId: 'default' } } })
  }
  const startCodex = (userAgent = 'eido/0.162.0 (Windows)') => {
    reply({ id: 1, result: { userAgent } })
    reply({ id: 2, result: { thread: { id: 's' } } })
    reply({ id: 3, result: { turn: { id: 'turn' } } })
  }
  return { child, frames, reply, rpc, update, text, startAcp, startCodex }
}

function fixture() {
  const target = { mainFrame: { url: 'eido://app/' }, send: vi.fn() }
  const event = { sender: target, senderFrame: target.mainFrame }
  const resolveWorkspaceRoots = vi.fn(async (id?: string): Promise<WorkspaceRoots> => ({ editable: id ? boardFolders : [], readOnly: [] }))
  const children: ReturnType<typeof childProcess>[] = []
  const spawnProcess = vi.fn((_command: string, _args: string[]) => {
    const next = childProcess()
    children.push(next)
    return next.child as unknown as ChildProcessWithoutNullStreams
  })
  const boardFilesDirectory = vi.fn(async (): Promise<string | undefined> => undefined)
  const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots, boardFilesDirectory })
  onTestFinished(() => session.close())
  const bridge = createInstalledAiHarnessBridge((input) => session.route(event, [input]), () => {})
  const run = (input: AiHarnessRunRequest) => bridge.run(input, () => {})
  const steer = (messageId = 'id', input = 'Second') => bridge.steer!('run', messageId, input)
  const launched = async (index = 0) => {
    await vi.waitFor(() => expect(children[index]?.frames.length).toBeGreaterThan(0), { interval: 5 })
    return { ...children[index], args: spawnProcess.mock.calls[index][1] }
  }
  return { bridge, run, steer, launched, target, resolveWorkspaceRoots, boardFilesDirectory }
}

describe('interactive CLI transport', () => {
  it('runs Antigravity outside live mode, which ignores folder rules, when a Board has a read-only folder', async () => {
    const f = fixture()
    const reference = path.resolve('reference')
    f.resolveWorkspaceRoots.mockResolvedValue({ editable: boardFolders, readOnly: [reference] })
    const running = f.run({ ...request('antigravity'), workspaceId })
    const { args, reply, child } = await f.launched()
    expect(args).not.toContain('acp')
    expect(JSON.parse(args[args.indexOf('--settings') + 1]).permissions.deny).toEqual([`write_file(${reference})`])
    await expect(f.steer()).resolves.toBe('next-turn')
    reply({ event: 'result', result: { status: 'SUCCESS', response: 'done', conversation_id: 's' } })
    child.emit('close', 0)
    await expect(running).resolves.toMatchObject({ text: 'done' })
  })

  it('blames Windows for a Codex failure with a read-only folder only if Codex wrote nothing', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    onTestFinished(() => { Object.defineProperty(process, 'platform', platform) })
    for (const wrote of [false, true]) {
      const f = fixture()
      f.resolveWorkspaceRoots.mockResolvedValue({ editable: [], readOnly: ['C:\\reference'] })
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      const running = f.run({ ...request('codex'), workspaceId })
      const { startCodex, reply, child } = await f.launched()
      startCodex()
      if (wrote) reply({ method: 'item/completed', params: { threadId: 's', turnId: 'turn', item: { id: 'one', type: 'agentMessage', phase: 'final_answer', text: 'Answer' } } })
      reply({ method: 'error', params: { threadId: 's', turnId: 'turn', willRetry: false, error: { message: 'Usage limit' } } })
      child.emit('close', 1)
      await expect(running).resolves.toEqual({ ok: false, error: wrote ? 'failed' : 'read-only-unsupported' })
    }
  })

  it.each([
    ['eido/0.161.0 (Windows)', false], ['eido/0.99.0 (Windows)', false], ['eido/unknown', false], ['', false], ['eido/0.162.0 (Windows)', true], ['eido/1.0.0', true],
  ])('sends nothing to a Codex too old to protect a read-only folder on Windows (%s)', async (userAgent, starts) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    onTestFinished(() => { Object.defineProperty(process, 'platform', platform) })
    const f = fixture()
    f.resolveWorkspaceRoots.mockResolvedValue({ editable: [], readOnly: ['C:\\reference'] })
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    const running = f.run({ ...request('codex'), workspaceId })
    const { startCodex, frames, child } = await f.launched()
    startCodex(userAgent)
    expect(frames.some(frame => frame.method === 'turn/start')).toBe(starts)
    child.emit('close', 1)
    await expect(running).resolves.toEqual({ ok: false, error: 'read-only-unsupported' })
  })

  it('only permits scoped text follow-ups, with no change of harness, folder or skill', () => {
    const steer = { version: 1, operation: 'steer', requestId: 'run', messageId: 'id', text: 'Second' }
    expect(assertAiHarnessRequest(steer)).toEqual(steer)
    for (const patch of [{ text: ' /command' }, { text: ' ' }, { text: '\0' }, { workspaceId }, { messageId: '' }]) {
      expect(() => assertAiHarnessRequest({ ...steer, ...patch })).toThrow()
    }
    for (const patch of [{ skill: { name: 'x', args: '' } }, { conversation: undefined }, { ideaId: undefined },
      { assets: [{ kind: 'image', mimeType: 'image/png', name: 'a', dataUrl: 'data:image/png;base64,AA==' }] }]) {
      expect(() => assertAiHarnessRequest({ ...request('codex'), ...patch })).toThrow()
    }
  })

  it('matches the active Codex turn, deduplicates sends and resumes from the exact visible input order', async () => {
    const f = fixture()
    const run = f.run(request('codex'))
    const { frames, startCodex, reply } = await f.launched()
    expect(await f.steer('during-start')).toBe('next-turn')
    startCodex()
    const pending = f.steer()
    const duplicate = f.steer()
    await vi.waitFor(() => expect(frames.at(-1)?.method).toBe('turn/steer'))
    expect(frames.at(-1)?.params).toEqual({
      threadId: 's', expectedTurnId: 'turn', input: [{ type: 'text', text: 'Second', text_elements: [] }],
    })
    expect(frames.filter((frame) => frame.method === 'turn/steer')).toHaveLength(1)
    reply({ id: frames.at(-1)?.id, result: { turnId: 'turn' } })
    expect(await Promise.all([pending, duplicate])).toEqual(['accepted', 'accepted'])
    expect(await f.steer()).toBe('accepted')
    const items = ['Draft', 'Final'].map((text) => ({ type: 'agentMessage', id: text, text, phase: 'final_answer' }))
    reply({ method: 'item/completed', params: { threadId: 's', turnId: 'turn', item: items[0] } })
    expect(f.target.send.mock.calls.filter(call => call[1].kind === 'chunk')).toEqual([])
    reply({ method: 'turn/completed', params: { threadId: 's', turn: { id: 'turn', status: 'completed', items } } })
    expect(await run).toEqual({ ok: true, text: 'Final' })
    const next = f.run({ ...request('codex'), conversation: {
      ...conversation, message: 'Third', history: [
        { role: 'user', text: 'First' }, { role: 'user', text: 'Second' }, { role: 'assistant', text: 'Final' },
      ],
    } })
    const child = await f.launched(1)
    child.startCodex()
    expect(child.frames.map((frame) => frame.method)).toContain('thread/resume')
    expect(JSON.stringify(child.frames.at(-1))).toContain('Third')
    expect(JSON.stringify(child.frames.at(-1))).not.toContain('Snapshot')
    await f.bridge.cancel('run')
    expect(await next).toEqual({ ok: false, error: 'canceled' })
  })

  it('stops a Codex chat answer that only repeats itself', async () => {
    const f = fixture()
    const run = f.run(request('codex'))
    const { startCodex, reply } = await f.launched()
    startCodex()
    reply({ method: 'item/started', params: { threadId: 's', turnId: 'turn',
      item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '' } } })
    const delta = 'GWpTIt3VUogS3cXZybmuF_JzqmPLf5R4a'.repeat(20)
    for (let sent = 0; sent < 100; sent++) {
      reply({ method: 'item/agentMessage/delta', params: { threadId: 's', turnId: 'turn', itemId: 'answer', delta } })
    }
    reply({ method: 'turn/completed', params: { threadId: 's', turn: { id: 'turn', status: 'completed' } } })
    expect(await run).toEqual({ ok: false, error: 'repeating' })
  })

  it('never writes after a folder change and discards uncertain references', async () => {
    const f = fixture()
    const run = f.run({ ...request('codex'), workspaceId })
    const { startCodex, frames, reply } = await f.launched()
    startCodex()
    f.resolveWorkspaceRoots.mockResolvedValueOnce({ editable: boardFolders.slice(0, 1), readOnly: [] })
    expect(await f.steer('folder-change')).toBe('next-turn')
    f.resolveWorkspaceRoots.mockResolvedValueOnce({ editable: boardFolders, readOnly: [path.resolve('added')] })
    expect(await f.steer('read-only-change')).toBe('next-turn')
    expect(frames.at(-1)?.method).toBe('turn/start')
    const pending = f.steer()
    await vi.waitFor(() => expect(frames.at(-1)?.method).toBe('turn/steer'))
    reply({ id: frames.at(-1)?.id, result: { turnId: 'another' } })
    expect(await pending).toBe('uncertain')
    reply({ method: 'turn/completed', params: { threadId: 's', turn: { id: 'turn', status: 'completed',
      items: [{ id: 'one', type: 'agentMessage', phase: 'final_answer', text: 'Final' }] } } })
    expect(await run).toEqual({ ok: true, text: 'Final' })
    const next = f.run({ ...request('codex'), workspaceId, conversation: { ...conversation,
      history: [{ role: 'user', text: 'First' }, { role: 'assistant', text: 'Final' }],
    } })
    const child = await f.launched(1)
    child.startCodex()
    expect(child.frames.map((frame) => frame.method)).toContain('thread/start')
    await f.bridge.cancel('run')
    await next
  })

  it('gives an interactive turn only the private Board folder when none was chosen', async () => {
    const own = path.resolve('private-board')
    const codex = fixture()
    codex.boardFilesDirectory.mockResolvedValue(own)
    const first = codex.run(request('codex'))
    const { startCodex, frames } = await codex.launched()
    startCodex()
    expect(frames.find(frame => frame.method === 'turn/start')?.params).toMatchObject({ cwd: own, approvalPolicy: 'never',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: [own], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true } })
    await codex.bridge.cancel('run')
    await first
    const agy = fixture()
    agy.boardFilesDirectory.mockResolvedValue(own)
    const second = agy.run(request('antigravity'))
    const { args } = await agy.launched()
    expect(args).toEqual(expect.arrayContaining(['acp', '--sandbox']))
    expect(JSON.parse(args[args.indexOf('--settings') + 1]).permissions.deny).toEqual(['command(*)'])
    await agy.bridge.cancel('run')
    await second
  })

  it('keeps Claude input open, ignores nested results and publishes only the matching final response', async () => {
    const f = fixture()
    const run = f.run(request('claude-code'))
    const { frames, args, child, reply } = await f.launched()
    expect(args).toEqual(expect.arrayContaining(['--input-format', 'stream-json', '--replay-user-messages', '--safe-mode', '--permission-mode', 'dontAsk']))
    expect(child.stdin.writableEnded).toBe(false)
    const receipt = f.steer()
    await vi.waitFor(() => expect(frames.length).toBe(2))
    expect(frames[1]).toMatchObject({ priority: 'next', message: { role: 'user', content: 'Second' } })
    const result = { type: 'result', subtype: 'success', session_id: 's', user_message_uuids: [frames[0].uuid] }
    reply({ ...result, result: 'Draft' })
    reply({ ...result, user_message_uuids: [frames[1].uuid], parent_tool_use_id: 'nested', result: 'Private' })
    expect(f.target.send).not.toHaveBeenCalled()
    expect(child.stdin.writableEnded).toBe(false)
    reply({ type: 'user', isReplay: true, uuid: frames[1].uuid })
    expect(await receipt).toBe('accepted')
    reply({ ...result, user_message_uuids: [frames[1].uuid], result: 'Final' })
    expect(child.stdin.writableEnded).toBe(true)
    child.emit('close', 0)
    expect(await run).toEqual({ ok: true, text: 'Final' })
  })

  it('uses scoped ACP, denies permission requests, waits for both prompt results and hides interim work', async () => {
    const f = fixture()
    const run = f.run({ ...request('antigravity'), workspaceId, model: 'custom-model' })
    const { args, frames, startAcp, rpc, text, update } = await f.launched()
    expect(args).toEqual(expect.arrayContaining(['acp', '--sandbox', '--add-dir', boardFolders[1]]))
    expect(args.indexOf('--settings')).toBeLessThan(args.indexOf('acp'))
    expect(args).not.toContain('--dangerously-skip-permissions')
    expect(frames[0]).toMatchObject({ method: 'initialize', params: { clientCapabilities: {} } })
    startAcp()
    expect(frames.at(-1)).toMatchObject({ method: 'session/set_mode', params: { modeId: 'accept-edits' } })
    rpc({ id: 3, result: {} })
    expect(frames.at(-1)).toMatchObject({ method: 'session/set_config_option', params: { configId: 'model', value: 'custom-model' } })
    rpc({ id: 4, result: {} })
    expect(frames.at(-1)).toMatchObject({ method: 'session/prompt', params: { sessionId: 's', prompt: [{ type: 'text', text: 'Snapshot + First' }] } })
    rpc({ method: 'session/request_permission', id: 5 })
    expect(frames.at(-1)).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } })
    rpc({ method: 'fs/read_text_file', id: 6 })
    expect(frames.at(-1)).toMatchObject({ error: { code: -32601 } })
    text('progress')
    update({ sessionUpdate: 'tool_call', toolCallId: 'tool', kind: 'execute', rawInput: { command: 'private-command' } })
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'private-thought' } })
    expect(f.target.send.mock.calls.map(call => call[1].kind)).toEqual(['activity', 'activity'])
    expect(f.target.send.mock.calls[1][1].activity).toMatchObject({ kind: 'command', detail: 'private-command' })
    expect(JSON.stringify(f.target.send.mock.calls)).not.toContain('private-thought')
    const pending = f.steer()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({
      id: 6, method: 'session/prompt', params: { sessionId: 's', prompt: [{ type: 'text', text: 'Second' }] },
    }))
    const end = { stopReason: 'end_turn' }
    rpc({ id: 5, result: end })
    text('earlier response')
    update({ sessionUpdate: 'usage_update' })
    text('earlier message', 'first')
    text('Fi', 'second')
    text('Wrong session', 'other', 'wrong-session')
    text('nal', 'second')
    update({ sessionUpdate: 'usage_update' })
    expect(f.target.send.mock.calls.filter(call => call[1].kind === 'chunk')).toEqual([])
    rpc({ id: 6, result: end })
    expect(await pending).toBe('accepted')
    expect(await run).toEqual({ ok: true, text: 'Final' })

    const second = f.run({ ...request('antigravity'), workspaceId, model: 'custom-model', conversation: {
      ...conversation, message: 'Third', history: [
        { role: 'user', text: 'First' }, { role: 'user', text: 'Second' }, { role: 'assistant', text: 'Final' },
      ],
    } })
    const next = await f.launched(1)
    next.startAcp()
    expect(next.frames[1]).toMatchObject({ method: 'session/resume', params: { sessionId: 's' } })
    await f.bridge.cancel('run')
    await second
  })

  it('preserves read-only rules, cancels ACP and never retries a write with no receipt', async () => {
    const f = fixture()
    const run = f.run(request('antigravity'))
    const { args, frames, startAcp } = await f.launched()
    expect(JSON.parse(args[args.indexOf('--settings') + 1])).toMatchObject({
      allowNonWorkspaceAccess: false, permissions: { deny: ['write_file(*)', 'command(*)'] },
    })
    startAcp()
    const pending = f.steer()
    await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ id: 4, method: 'session/prompt' }))
    await f.bridge.cancel('run')
    expect(frames.at(-1)).toMatchObject({ method: 'session/cancel', params: { sessionId: 's' } })
    expect(await pending).toBe('uncertain')
    expect(await run).toEqual({ ok: false, error: 'canceled' })
    expect(await f.steer('after')).toBe('next-turn')
  })

  it('avoids splicing unlabelled live chunks, but can steer after a message boundary', async () => {
    const f = fixture()
    const run = f.run(request('antigravity'))
    const { startAcp, text, update, frames, rpc } = await f.launched()
    startAcp()
    text('Progress')
    expect(await f.steer('in-flight')).toBe('next-turn')
    expect(frames.filter(frame => frame.method === 'session/prompt')).toHaveLength(1)
    update({ sessionUpdate: 'usage_update' })
    text('New message', 'first')
    const receipt = f.steer('labelled')
    await vi.waitFor(() => expect(frames.at(-1)?.id).toBe(4))
    rpc({ id: 3, result: { stopReason: 'end_turn' } })
    text('Trailing progress', 'first')
    text('Final', 'second')
    text('Late progress', 'first')
    rpc({ id: 4, result: { stopReason: 'end_turn' } })
    expect(await receipt).toBe('accepted')
    expect(await run).toEqual({ ok: true, text: 'Final' })
  })

  it('never dispatches a prompt if the ACP handshake and version probe disagree', async () => {
    const f = fixture()
    const run = f.run(request('antigravity'))
    const { rpc, frames } = await f.launched()
    rpc({ id: 1, result: { agentInfo: { version: '1.5.0' }, protocolVersion: 1 } })
    expect(await run).toEqual({ ok: false, error: 'failed' })
    expect(frames.map(frame => frame.method)).toEqual(['initialize'])
  })

  it('treats an unsupported native steering method as a rejected write', async () => {
    const f = fixture()
    const run = f.run(request('codex'))
    const { startCodex, frames, reply } = await f.launched()
    startCodex()
    const pending = f.steer()
    await vi.waitFor(() => expect(frames.at(-1)?.method).toBe('turn/steer'))
    reply({ id: frames.at(-1)?.id, error: { code: -32601 } })
    expect(await pending).toBe('next-turn')
    await f.bridge.cancel('run')
    await run
  })

  it('keeps the running answer when Antigravity refuses only the follow-up', async () => {
    const f = fixture()
    const run = f.run(request('antigravity'))
    const { startAcp, text, frames, rpc } = await f.launched()
    startAcp()
    text('The first ', 'first')
    const receipt = f.steer()
    await vi.waitFor(() => expect(frames.at(-1)?.id).toBe(4))
    text('answer ', 'first')
    rpc({ id: 4, result: undefined, error: { code: -32600, message: 'Prompt in progress' } })
    expect(await receipt).toBe('next-turn')
    text('is safe', 'first')
    rpc({ id: 3, result: { stopReason: 'end_turn' } })
    expect(await run).toEqual({ ok: true, text: 'The first answer is safe' })
  })

  it('confirms an Antigravity follow-up as soon as the earlier answer ends', async () => {
    const f = fixture()
    const run = f.run(request('antigravity'))
    const { startAcp, text, frames, rpc } = await f.launched()
    startAcp()
    const receipt = f.steer()
    await vi.waitFor(() => expect(frames.at(-1)?.id).toBe(4))
    rpc({ id: 3, result: { stopReason: 'end_turn' } })
    expect(await receipt).toBe('accepted')
    text('Final', 'second')
    rpc({ id: 4, result: { stopReason: 'end_turn' } })
    expect(await run).toEqual({ ok: true, text: 'Final' })
  })

  it('waits for a slow receipt, then settles a lost one when the turn closes', async () => {
    vi.useFakeTimers()
    try {
      const steering = createTurnSteering()
      const write = vi.fn()
      steering.bind(write, async () => true)
      const input = { operation: 'steer', version: 1, requestId: 'id', messageId: 'first', text: 'Second' } as const
      const attempt = steering.steer(input)
      const settled = vi.fn()
      void attempt.then(settled)
      await vi.advanceTimersByTimeAsync(600_000)
      expect(settled).not.toHaveBeenCalled()
      steering.close()
      expect(await attempt).toBe('uncertain')
      expect(await steering.steer(input)).toBe('uncertain')
      write.mock.calls[0][1]('accepted')
      expect(steering.confirmedInputs).toBeUndefined()
      expect(write).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })

  it('uses the existing one-shot path on older or unrecognized Antigravity builds', async () => {
    expect(['1.6.0', '1.5.0', '1.6.1-test', 'unknown', undefined].some(supportsInteractiveAgy)).toBe(false)
    expect(['1.6.1', '1.12.0', '2.0.0'].every(supportsInteractiveAgy)).toBe(true)
    vi.mocked(antigravityVersion).mockResolvedValueOnce('1.5.0')
    const f = fixture()
    const run = f.run(request('antigravity'))
    const { args, child, reply } = await f.launched()
    expect(args).toContain('--print=')
    expect(await f.steer()).toBe('next-turn')
    reply({ event: 'result', result: { status: 'SUCCESS', response: 'Final' } })
    child.emit('close', 0)
    expect(await run).toEqual({ ok: true, text: 'Final' })
  })

  it('does not retry an ACP failure or leak tool preambles into chat', async () => {
    const f = fixture()
    const run = f.run(request('antigravity'))
    const { startAcp, text, update, rpc } = await f.launched()
    startAcp()
    text('Preamble')
    update({ sessionUpdate: 'tool_call', kind: 'read' })
    rpc({ id: 3, result: { stopReason: 'end_turn' } })
    expect(await run).toEqual({ ok: false, error: 'failed' })
    expect(f.target.send.mock.calls.filter(call => call[1].kind !== 'activity')).toEqual([])
  })
})
