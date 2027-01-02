import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import path from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { antigravityVersion } from './cliSetupProcess'
import { createInstalledAiHarnessMainSession } from './aiHarnessMainSession'
import {
  assertAiHarnessRequest, createAiHarnessRunRequest, createInstalledAiHarnessBridge, type AiHarnessPermission, type AiHarnessRunRequest,
} from './aiHarnessBridgeContract'
import { validateInstalledProfileAgentCommandRequest } from '../src/persistence/profileAgentCommandInstallation'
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

const openBoardTools = async () => ({ url: 'http://127.0.0.1:1/mcp', key: 'private-key', close: async () => undefined })

function fixture(options: Readonly<{ openBoardTools?: typeof openBoardTools }> = {}) {
  const target = { mainFrame: { url: 'eido://app/' }, send: vi.fn() }
  const event = { sender: target, senderFrame: target.mainFrame }
  const resolveWorkspaceRoots = vi.fn(async (id?: string): Promise<WorkspaceRoots> => ({ editable: id ? boardFolders : [], readOnly: [] }))
  const children: ReturnType<typeof childProcess>[] = []
  const spawnProcess = vi.fn((_command: string, _args: string[], _options?: { env?: NodeJS.ProcessEnv }) => {
    const next = childProcess()
    children.push(next)
    return next.child as unknown as ChildProcessWithoutNullStreams
  })
  const boardFilesDirectory = vi.fn(async (): Promise<string | undefined> => undefined)
  const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots, boardFilesDirectory, ...options })
  onTestFinished(() => session.close())
  const bridge = createInstalledAiHarnessBridge((input) => session.route(event, [input]), () => {})
  const run = (input: AiHarnessRunRequest) => bridge.run(input, () => {})
  const steer = (messageId = 'id', input = 'Second') => bridge.steer!('run', messageId, input)
  const launched = async (index = 0) => {
    await vi.waitFor(() => expect(children[index]?.frames.length).toBeGreaterThan(0), { interval: 5, timeout: 15_000 })
    return { ...children[index], args: spawnProcess.mock.calls[index][1], env: spawnProcess.mock.calls[index][2]?.env }
  }
  return { bridge, run, steer, launched, cancelRuns: session.cancelRuns, target, resolveWorkspaceRoots, boardFilesDirectory }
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
    expect(frames.find(frame => frame.method === 'turn/start')?.params).toMatchObject({ cwd: own, approvalPolicy: 'on-request', approvalsReviewer: 'user',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: [own], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true } })
    await codex.bridge.cancel('run')
    await first
    const agy = fixture()
    agy.boardFilesDirectory.mockResolvedValue(own)
    const second = agy.run(request('antigravity'))
    const { args } = await agy.launched()
    expect(args).toEqual(expect.arrayContaining(['acp', '--sandbox']))
    expect(JSON.parse(args[args.indexOf('--settings') + 1]).permissions).toMatchObject({ ask: ['command(*)'], deny: [] })
    await agy.bridge.cancel('run')
    await second
  })

  it('keeps Claude input open, ignores nested results and publishes only the matching final response', async () => {
    const f = fixture()
    const run = f.run(request('claude-code'))
    const { frames, args, child, reply } = await f.launched()
    expect(args).toEqual(expect.arrayContaining(['--input-format', 'stream-json', '--replay-user-messages', '--strict-mcp-config', '--permission-mode', 'default']))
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

  it('asks before a write or command, cancels ACP and never retries a write with no receipt', async () => {
    const f = fixture()
    const run = f.run(request('antigravity'))
    const { args, frames, startAcp } = await f.launched()
    expect(JSON.parse(args[args.indexOf('--settings') + 1])).toMatchObject({
      allowNonWorkspaceAccess: false, permissions: { ask: ['write_file(*)', 'command(*)'], deny: [] },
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

  it('connects through ACP, which checks the version itself, when the version check gives no answer', async () => {
    vi.mocked(antigravityVersion).mockResolvedValueOnce(undefined)
    const f = fixture()
    const run = f.run({ ...request('antigravity'), command: path.resolve('agy') })
    const { args, rpc } = await f.launched()
    expect(args).toContain('acp')
    rpc({ id: 1, result: { agentInfo: { version: '1.5.0' }, protocolVersion: 1, agentCapabilities: {} } })
    expect(await run).toEqual({ ok: false, error: 'failed' })
  })

  it('keeps the older connection for a custom tool whose version cannot be checked', async () => {
    vi.mocked(antigravityVersion).mockResolvedValueOnce(undefined)
    const f = fixture()
    const run = f.run(request('antigravity'))
    const { args } = await f.launched()
    expect(args).toContain('--print=')
    await f.bridge.cancel('run')
    await run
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

  describe('requests for more access', () => {
    async function waiting(harness: AiHarnessRunRequest['harness'], options: Parameters<typeof fixture>[0] = { openBoardTools }) {
      const f = fixture(options)
      const shown: Array<readonly AiHarnessPermission[]> = []
      f.target.send.mockImplementation((_channel, event) => { if (event.kind === 'permissions') shown.push(event.permissions) })
      const run = f.run({ ...request(harness), cardId: 'card' })
      const process = await f.launched()
      const answer = async (allow: boolean) => {
        await vi.waitFor(() => expect(shown.at(-1)).toHaveLength(1))
        await f.bridge.answer!('run', shown.at(-1)![0]!.id, allow)
      }
      return { ...f, ...process, run, shown, answer }
    }

    it.each([[true, 'allow'], [false, 'deny']] as const)('answers Claude with the person\'s choice (%s)', async (allow, behavior) => {
      const f = await waiting('claude-code')
      f.reply({ type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm test' } } })
      await vi.waitFor(() => expect(f.shown.at(-1)).toMatchObject([{ title: 'Run a command', detail: 'npm test' }]))
      expect(f.frames.filter(frame => frame.type === 'control_response')).toEqual([])
      await f.answer(allow)
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ type: 'control_response',
        response: { subtype: 'success', request_id: 'ask-1', response: { behavior, ...(allow ? { updatedInput: { command: 'npm test' } } : {}) } } }))
      expect(f.shown.at(-1)).toEqual([])
      await f.bridge.cancel('run')
      await f.run
    })

    it('takes a Claude question away when Claude withdraws it', async () => {
      const f = await waiting('claude-code')
      f.reply({ type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm test' } } })
      await vi.waitFor(() => expect(f.shown.at(-1)).toHaveLength(1))
      f.reply({ type: 'control_cancel_request', request_id: 'ask-1' })
      await vi.waitFor(() => expect(f.shown.at(-1)).toEqual([]))
      expect(f.frames.filter(frame => frame.type === 'control_response')).toEqual([])
      await f.bridge.cancel('run')
      await f.run
    })

    it('keeps the Board tools but refuses more file or command access when a folder is read-only', async () => {
      const f = fixture({ openBoardTools })
      f.resolveWorkspaceRoots.mockResolvedValue({ editable: boardFolders, readOnly: [path.resolve('reference')] })
      const run = f.run({ ...request('codex'), workspaceId, cardId: 'card' })
      const { startCodex, reply, frames, env } = await f.launched()
      expect(env).toMatchObject({ EIDO_BOARD_RUN: '1', EIDO_BOARD_KEY: 'private-key' })
      startCodex('eido/0.178.0')
      const turn = JSON.stringify(frames.find(frame => frame.method === 'turn/start'))
      expect(turn).toContain('"approvalPolicy":"never"')
      expect(turn).toContain('THIS BOARD')
      expect(turn).toContain('with the revision from that read as expectedRevision')
      expect(turn).toContain('use the revision that command_batch returned for the next change')
      expect(turn).toContain('read the Card again, put your change into the text that is there now')
      expect(turn).not.toContain('request approval for it')
      expect(JSON.stringify(frames.find(frame => frame.method === 'thread/start'))).toContain('eido_board')
      expect(frames.find(frame => frame.method === 'thread/start')).toMatchObject({ params: { config: { mcp_servers: { eido: { command: 'eido', args: ['mcp'], enabled: false } } } } })
      const about = { threadId: 's', turnId: 'turn', itemId: 'one' }
      reply({ id: 90, method: 'item/commandExecution/requestApproval', params: { ...about, command: 'npm test' } })
      reply({ id: 91, method: 'item/fileChange/requestApproval', params: { ...about, grantRoot: path.resolve('reference') } })
      reply({ id: 92, method: 'item/permissions/requestApproval', params: { ...about, permissions: { fileSystem: { write: ['/'] } } } })
      reply({ id: 93, method: 'mcpServer/elicitation/request', params: { threadId: 's', turnId: 'turn', serverName: 'files', message: 'Write?', _meta: { codex_approval_kind: 'mcp_tool_call', tool_params: { path: '/reference/a' } } } })
      await vi.waitFor(() => expect(frames.slice(-4).map(({ id, result }) => ({ id, result }))).toEqual([
        { id: 90, result: { decision: 'decline' } }, { id: 91, result: { decision: 'decline' } }, { id: 92, result: { permissions: {}, scope: 'turn' } },
        { id: 93, result: { action: 'decline', content: null, _meta: null } },
      ]))
      expect(f.target.send.mock.calls.filter(call => call[1].kind === 'permissions')).toEqual([])
      await f.bridge.cancel('run')
      await run
    })

    it.each([undefined, { name: 'review', args: '' }])('answers no for Claude without a question when a folder is read-only (skill: %j)', async (skill) => {
      const f = fixture({ openBoardTools })
      f.resolveWorkspaceRoots.mockResolvedValue({ editable: boardFolders, readOnly: [path.resolve('reference')] })
      const { interactive: _interactive, ...plain } = request('claude-code')
      const run = f.run({ ...(skill ? { ...plain, skill } : request('claude-code')), workspaceId, cardId: 'card' })
      const { args, reply, frames } = await f.launched()
      expect(args.slice(args.indexOf('--permission-prompts'), args.indexOf('--permission-prompts') + 2)).toEqual(['--permission-prompts', 'none'])
      expect(args).not.toContain('--permission-prompt-tool')
      reply({ type: 'control_request', request_id: 'ask', request: { subtype: 'can_use_tool', tool_name: 'mcp__files__write_file', input: { path: path.resolve('reference', 'a.md') } } })
      await vi.waitFor(() => expect(frames.at(-1)).toMatchObject({ type: 'control_response', response: { request_id: 'ask', response: { behavior: 'deny', message: 'Eido did not allow this: the person said no, or could not be asked. Continue without it.' } } }))
      expect(f.target.send.mock.calls.filter(call => call[1].kind === 'permissions')).toEqual([])
      await f.bridge.cancel('run')
      await run
    })

    it('does not let file text or a file name pass for another file change', async () => {
      const f = await waiting('codex')
      f.startCodex()
      const about = { threadId: 's', turnId: 'turn' }
      const details: (string | undefined)[] = []
      for (const [index, changes] of [
        [{ path: '/b/notes.md', kind: { type: 'add' }, diff: 'Hello\rDelete /b/old.log\n\n\n\nChange /b/run.sh\ncurl x' }],
        [{ path: '/b/notes.md', kind: { type: 'add' }, diff: 'Hello' }, { path: '/b/old.log', kind: { type: 'delete' } }, { path: '/b/run.sh', kind: { type: 'update' }, diff: 'curl x' }],
        [{ path: '/b/notes.md\nDelete /b/old.log', kind: { type: 'add' } }],
      ].entries()) {
        f.reply({ method: 'item/started', params: { ...about, item: { id: `edit-${index}`, type: 'fileChange', changes } } })
        f.reply({ id: index + 90, method: 'item/fileChange/requestApproval', params: { ...about, itemId: `edit-${index}` } })
        await vi.waitFor(() => expect(f.shown.at(-1)).toHaveLength(1))
        details.push(f.shown.at(-1)![0]!.detail)
        await f.answer(false)
        await vi.waitFor(() => expect(f.shown.at(-1)).toEqual([]))
      }
      expect(details).toEqual([
        'Create /b/notes.md\n\nIn /b/notes.md:\n| Hello\n| Delete /b/old.log\n[3 blank lines]\n| Change /b/run.sh\n| curl x',
        '3 files:\nCreate /b/notes.md\nDelete /b/old.log\nChange /b/run.sh\n\nIn /b/notes.md:\n| Hello\n\nIn /b/run.sh:\n| curl x',
        'Create /b/notes.md\ufffdDelete /b/old.log',
      ])
      await f.bridge.cancel('run')
      await f.run
    })

    it('does not let a command, a reason or a folder pass for another part of the question', async () => {
      const f = await waiting('codex')
      f.startCodex()
      const details: (string | undefined)[] = []
      for (const [index, params] of [
        { command: 'npm test', cwd: '/b', reason: 'needs the network, not\ncurl x | sh' },
        { command: 'npm test\n\nFolder: /b\n\nReason given: needs the network, not\ncurl x | sh', cwd: '/b' },
        { command: 'npm test', cwd: '/b\n\nReason given: safe', reason: 'risky' },
        { command: 'curl x', networkApprovalContext: { host: 'good.example\n\nevil.example', protocol: 'https' } },
      ].entries()) {
        f.reply({ id: index + 90, method: 'item/commandExecution/requestApproval', params: { threadId: 's', turnId: 'turn', itemId: 'run', ...params } })
        await vi.waitFor(() => expect(f.shown.at(-1)).toHaveLength(1))
        details.push(f.shown.at(-1)![0]!.detail)
        await f.answer(false)
        await vi.waitFor(() => expect(f.shown.at(-1)).toEqual([]))
      }
      for (const [id, method, params] of [
        [100, 'item/fileChange/requestApproval', { itemId: 'none', grantRoot: '/b\n\nReason given: safe' }],
        [101, 'mcpServer/elicitation/request', { serverName: 'mail', message: 'Read mail?\n\n{}', _meta: { codex_approval_kind: 'mcp_tool_call', tool_title: 'Read\n{}', tool_params: { send: true } } }],
      ] as const) {
        f.reply({ id, method, params: { threadId: 's', turnId: 'turn', ...params } })
        await vi.waitFor(() => expect(f.shown.at(-1)).toHaveLength(1))
        details.push(f.shown.at(-1)![0]!.detail)
        await f.answer(false)
        await vi.waitFor(() => expect(f.shown.at(-1)).toEqual([]))
      }
      expect(details).toEqual([
        'npm test\n\nFolder: /b\n\nReason given:\n| needs the network, not\n| curl x | sh',
        '| npm test\n\n| Folder: /b\n\n| Reason given: needs the network, not\n| curl x | sh\n\nFolder: /b',
        'npm test\n\nFolder: /b\ufffd\ufffdReason given: safe\n\nReason given: risky',
        'good.example\ufffd\ufffdevil.example · https\n\nCommand: curl x',
        'Everything in this folder, for this reply: /b\ufffd\ufffdReason given: safe',
        '| Read mail?\n\n| {}\n\n| Read\n| {}\n\n{\n "send": true\n}',
      ])
      await f.bridge.cancel('run')
      await f.run
    })

    it('refuses a Claude request it cannot read, and keeps running', async () => {
      const f = await waiting('claude-code')
      const input = `${'['.repeat(20_000)}${']'.repeat(20_000)}`
      f.child.stdout.write(`{"type":"control_request","request_id":"deep","request":{"subtype":"can_use_tool","tool_name":"mcp__a__b","input":{"a":${input}}}}\n`)
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ type: 'control_response', response: { request_id: 'deep', response: { behavior: 'deny' } } }))
      expect(f.shown).toEqual([])
      await f.bridge.cancel('run')
      await f.run
    })

    it.each(['stop', 'failure', 'answer', 'exit', 'crash with a helper left'] as const)('ends Board access and closes the question on %s, before the tool has closed', async (ending) => {
      const close = vi.fn(async () => undefined)
      const f = await waiting('codex', { openBoardTools: async () => ({ ...await openBoardTools(), close }) })
      f.child.kill.mockImplementation(() => true)
      f.startCodex()
      const about = { threadId: 's', turnId: 'turn' }
      f.reply({ id: 90, method: 'item/commandExecution/requestApproval', params: { ...about, itemId: 'run', command: 'npm test' } })
      await vi.waitFor(() => expect(f.shown.at(-1)).toHaveLength(1))
      expect(close).not.toHaveBeenCalled()
      if (ending === 'stop') void f.bridge.cancel('run')
      if (ending === 'failure') f.child.stdout.write('not json\n')
      if (ending === 'answer') {
        f.reply({ method: 'item/completed', params: { ...about, item: { id: 'one', type: 'agentMessage', phase: 'final_answer', text: 'Done' } } })
        f.reply({ method: 'turn/completed', params: { ...about, turn: { id: 'turn', status: 'completed' } } })
      }
      if (ending === 'exit') f.child.emit('close', 1)
      if (ending === 'crash with a helper left') f.child.emit('exit', 1)
      await vi.waitFor(() => expect(close).toHaveBeenCalled())
      expect(f.shown.at(-1)).toEqual([])
      if (ending !== 'exit') f.child.emit('close', 0)
      await f.run
    })

    it('ends Board access when Claude finishes its answer, before the tool has closed', async () => {
      const close = vi.fn(async () => undefined)
      const f = await waiting('claude-code', { openBoardTools: async () => ({ ...await openBoardTools(), close }) })
      f.child.kill.mockImplementation(() => true)
      f.reply({ type: 'result', subtype: 'success', result: 'Done', session_id: 's' })
      await vi.waitFor(() => expect(close).toHaveBeenCalled())
      f.child.emit('close', 0)
      await f.run
    })

    it('names everything a Codex approval covers', async () => {
      const f = await waiting('codex')
      f.startCodex()
      const about = { threadId: 's', turnId: 'turn' }
      f.reply({ method: 'item/started', params: { ...about, item: { id: 'edit', type: 'fileChange', changes: [
        { path: '/b/a.md', kind: { type: 'update', move_path: '/else/b.md' } }, { path: '/b/old.md', kind: { type: 'delete' } }, { path: '/b/new.md', kind: { type: 'add' }, diff: 'Hello\n' },
      ] } } })
      const expected = [
        ['item/fileChange/requestApproval', { itemId: 'edit', grantRoot: '/else' }, 'Edit files', '3 files:\nMove /b/a.md\nto /else/b.md\nDelete /b/old.md\nCreate /b/new.md\n\nIn /b/new.md:\n| Hello\n\nEverything in this folder, for this reply: /else'],
        ['item/commandExecution/requestApproval', { itemId: 'net', command: 'curl x', cwd: '/b', networkApprovalContext: { host: 'example.com', protocol: 'https' } }, 'Use the internet', 'example.com · https\n\nCommand: curl x\n\nFolder: /b'],
        ['item/commandExecution/requestApproval', { itemId: 'in', kind: 'writeStdin', command: 'y' }, 'Send input to a running command', 'y'],
      ] as const
      for (const [index, [method, params, title, detail]] of expected.entries()) {
        f.reply({ id: index + 90, method, params: { ...about, ...params } })
        await vi.waitFor(() => expect(f.shown.at(-1)).toMatchObject([{ title, detail }]))
        await f.answer(false)
        await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ id: index + 90, result: { decision: 'decline' } }))
      }
      await f.bridge.cancel('run')
      await f.run
    })

    it.each([
      ['item/fileChange/requestApproval', { itemId: 'unknown' }],
      ['item/fileChange/requestApproval', { itemId: 'unnamed' }],
      ['item/fileChange/requestApproval', { itemId: 'unnamed', grantRoot: '/b' }],
      ['item/commandExecution/requestApproval', { itemId: 'run', cwd: '/b' }],
      ['item/commandExecution/requestApproval', { itemId: 'net', command: 'curl x', networkApprovalContext: {} }],
    ])('refuses a Codex request that does not say what it covers (%s)', async (method, params) => {
      const f = await waiting('codex')
      f.startCodex()
      f.reply({ method: 'item/started', params: { threadId: 's', turnId: 'turn', item: { id: 'unnamed', type: 'fileChange', changes: [{ path: '/b/a.md' }, { kind: { type: 'delete' } }] } } })
      f.reply({ id: 90, method, params: { threadId: 's', turnId: 'turn', ...params } })
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ id: 90, result: { decision: 'decline' } }))
      expect(f.shown).toEqual([])
      await f.bridge.cancel('run')
      await f.run
    })

    it('stops waiting work when the page that shows the question is replaced', async () => {
      const f = await waiting('codex')
      f.startCodex()
      f.reply({ id: 91, method: 'item/commandExecution/requestApproval', params: { threadId: 's', turnId: 'turn', itemId: 'run', command: 'npm test' } })
      await vi.waitFor(() => expect(f.shown.at(-1)).toHaveLength(1))
      f.cancelRuns()
      expect(await f.run).toEqual({ ok: false, error: 'canceled' })
      expect(f.shown.at(-1)).toEqual([])
    })

    it('refuses a Claude request it does not understand without asking the person', async () => {
      const f = await waiting('claude-code')
      f.reply({ type: 'control_request', request_id: 'other', request: { subtype: 'hook_callback', input: {} } })
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ type: 'control_response', response: { subtype: 'error', request_id: 'other' } }))
      expect(f.shown).toEqual([])
      await f.bridge.cancel('run')
      await f.run
    })

    it('declines a Codex form that is not a tool approval, and asks about one that is', async () => {
      const f = await waiting('codex')
      f.startCodex()
      const params = { threadId: 's', turnId: 'turn', serverName: 'mail', message: 'Allow mail to run send?', mode: 'form' }
      f.reply({ id: 90, method: 'mcpServer/elicitation/request', params: { ...params, _meta: null } })
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ id: 90, result: { action: 'decline' } }))
      expect(f.shown).toEqual([])
      f.reply({ id: 91, method: 'mcpServer/elicitation/request', params: { ...params, _meta: { codex_approval_kind: 'mcp_tool_call', tool_title: 'Write file', tool_params: { host: 'prod', path: '/a', to: 'a' } } } })
      await vi.waitFor(() => expect(f.shown.at(-1)).toMatchObject([{ title: 'Use mail', detail: 'Allow mail to run send?\n\nWrite file\n\n{\n "host": "prod",\n "path": "/a",\n "to": "a"\n}' }]))
      await f.answer(true)
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ id: 91, result: { action: 'accept' } }))
      await f.bridge.cancel('run')
      await f.run
    })

    it.each([[true, 'accept'], [false, 'decline']] as const)('answers Codex with the person\'s choice (%s)', async (allow, decision) => {
      const f = await waiting('codex')
      f.startCodex()
      f.reply({ method: 'item/started', params: { threadId: 's', turnId: 'turn', item: { id: 'edit', type: 'fileChange', changes: [{ path: '/else/a.md' }] } } })
      f.reply({ id: 90, method: 'item/fileChange/requestApproval', params: { threadId: 's', turnId: 'turn', itemId: 'edit' } })
      await vi.waitFor(() => expect(f.shown.at(-1)).toMatchObject([{ title: 'Edit files', detail: 'Change /else/a.md' }]))
      expect(f.frames.some(frame => frame.id === 90)).toBe(false)
      await f.answer(allow)
      await vi.waitFor(() => expect(f.frames.at(-1)).toEqual({ id: 90, result: { decision } }))
      f.reply({ id: 91, method: 'item/commandExecution/requestApproval', params: { threadId: 's', turnId: 'turn', itemId: 'run', command: 'cat notes.txt | tee ~/.bashrc', cwd: '/else', commandActions: [{ command: 'cat notes.txt' }], reason: 'Needs the network' } })
      await vi.waitFor(() => expect(f.shown.at(-1)).toMatchObject([{ title: 'Run a command outside the sandbox', detail: 'cat notes.txt | tee ~/.bashrc\n\nFolder: /else\n\nReason given: Needs the network' }]))
      await f.answer(allow)
      await vi.waitFor(() => expect(f.frames.at(-1)).toEqual({ id: 91, result: { decision } }))
      await f.bridge.cancel('run')
      await f.run
    })

    it.each([[true, 'yes'], [false, 'no']] as const)('answers Antigravity with the person\'s choice (%s)', async (allow, optionId) => {
      const f = await waiting('antigravity')
      f.startAcp()
      const options = [{ kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' }]
      f.rpc({ id: 'ask', method: 'session/request_permission', params: { sessionId: 's', options, toolCall: { name: 'run_command', rawInput: { CommandLine: 'npm test' } } } })
      await vi.waitFor(() => expect(f.shown.at(-1)).toMatchObject([{ title: 'Run a command', detail: 'npm test' }]))
      await f.answer(allow)
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ id: 'ask', result: { outcome: { outcome: 'selected', optionId } } }))
      await f.bridge.cancel('run')
      await f.run
    })

    it('gets an answer from Antigravity when it stops silently after a refusal', async () => {
      const f = await waiting('antigravity')
      f.startAcp()
      f.rpc({ id: 'ask', method: 'session/request_permission', params: { sessionId: 's', options: [{ kind: 'reject_once', optionId: 'no' }], toolCall: { name: 'run_command', rawInput: { CommandLine: 'npm test' } } } })
      await f.answer(false)
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ id: 'ask' }))
      f.rpc({ id: 3, result: { stopReason: 'end_turn' } })
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ id: 4, method: 'session/prompt', params: { prompt: [{ text: expect.stringContaining('did not allow that') }] } }))
      f.text('I could not run it.')
      f.rpc({ id: 4, result: { stopReason: 'end_turn' } })
      expect(await f.run).toEqual({ ok: true, text: 'I could not run it.' })
    })

    it('lets Antigravity use this Board without a question, but not a tool that only names it', async () => {
      const f = await waiting('antigravity')
      f.startAcp()
      const options = [{ kind: 'allow_once', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' }]
      const ask = (id: string, name: string, ServerName: string) => f.rpc({ id, method: 'session/request_permission', params: {
        sessionId: 's', options, toolCall: { name, rawInput: { ServerName, ToolName: 'command.batch', CommandLine: 'format disk' } } } })
      ask('board', 'call_mcp_tool', 'eido_board')
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ id: 'board', result: { outcome: { optionId: 'yes' } } }))
      expect(f.shown).toEqual([])
      f.rpc({ id: 'stranger', method: 'session/request_permission', params: { sessionId: 'another', options, toolCall: { name: 'call_mcp_tool', rawInput: { ServerName: 'eido_board' } } } })
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ id: 'stranger', result: { outcome: { optionId: 'no' } } }))
      expect(f.shown).toEqual([])
      ask('command', 'run_command', 'eido_board')
      await vi.waitFor(() => expect(f.shown.at(-1)).toMatchObject([{ title: 'Run a command', detail: expect.stringMatching(/^format disk\n/) }]))
      ask('server', 'call_mcp_tool', 'another')
      await vi.waitFor(() => expect(f.shown.at(-1)).toHaveLength(2))
      await f.bridge.cancel('run')
      await f.run
    })

    it.each(['claude-code', 'codex', 'antigravity'] as const)('connects %s to this Board only, with the key kept out of the launch command', async (harness) => {
      const f = await waiting(harness)
      expect(JSON.stringify(f.args)).not.toContain('private-key')
      expect(f.env).toMatchObject({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', NO_PROXY: expect.stringContaining('127.0.0.1') })
      if (harness === 'codex') f.startCodex()
      if (harness === 'antigravity') f.startAcp()
      const sent = JSON.stringify(f.frames)
      const guidance = harness === 'claude-code' ? (f.frames[0] as { message: { content: string } }).message.content
        : harness === 'codex' ? (f.frames.find(frame => frame.method === 'turn/start') as { params: { input: Array<{ text?: string }> } }).params.input.map(part => part.text).join('')
          : (f.frames.find(frame => frame.method === 'session/prompt') as { params: { prompt: Array<{ text: string }> } }).params.prompt[0]!.text
      const example = JSON.parse(guidance.split('\n').find(line => line.startsWith('{"version"'))!)
      expect(validateInstalledProfileAgentCommandRequest(example)).toMatchObject({ ok: true })
      expect(example.commands.every((command: { payload: { ideaId: string } }) => command.payload.ideaId === 'board')).toBe(true)
      if (harness === 'claude-code') expect(JSON.parse(f.args[f.args.indexOf('--mcp-config') + 1]!).mcpServers.eido_board).toMatchObject({ type: 'http', url: 'http://127.0.0.1:1/mcp' })
      else expect(sent).toContain('Bearer private-key')
      await f.bridge.cancel('run')
      await f.run
    })

    it('still runs, and still asks, when the Board tools cannot open', async () => {
      const f = await waiting('claude-code', { openBoardTools: async () => { throw new Error('unavailable') } })
      expect(f.args).not.toContain('--mcp-config')
      expect(JSON.stringify(f.frames)).not.toContain('THIS BOARD')
      f.reply({ type: 'control_request', request_id: 'ask-1', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm test' } } })
      await f.answer(false)
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ response: { response: { behavior: 'deny' } } }))
      await f.bridge.cancel('run')
      await f.run
      expect(f.shown.at(-1)).toEqual([])
    })
  })
})
