import { EventEmitter } from 'node:events'
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { describe, expect, it, vi, type Mock } from 'vitest'
import {
  AI_HARNESS_BRIDGE_VERSION,
  createInstalledAiHarnessBridge,
  createAiHarnessRunRequest,
  type AiHarnessCancelRequest,
} from './aiHarnessBridgeContract'
import { antigravityVersion } from './cliSetupProcess'
import { createInstalledAiHarnessMainSession } from './aiHarnessMainSession'
import type { WorkspaceRoots } from './workspaceBridgeContract'

vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  execFile: vi.fn(),
}))

vi.mock('./cliSetupProcess', async (original) => ({
  ...await original<typeof import('./cliSetupProcess')>(),
  antigravityVersion: vi.fn(async () => '1.5.0'),
}))

type FakeChild = Omit<ChildProcessWithoutNullStreams, 'kill'> & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: Mock<(signal?: NodeJS.Signals | number) => boolean>
  emit(event: string, ...args: unknown[]): boolean
  setExitCode(code: number | null): void
}

function fakeChild(): FakeChild {
  const emitter = new EventEmitter()
  let exitCode: number | null = null
  Object.assign(emitter, {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    killed: false,
    kill: vi.fn(() => true),
    setExitCode(code: number | null) {
      exitCode = code
    },
  })
  Object.defineProperty(emitter, 'exitCode', { get: () => exitCode })
  return emitter as FakeChild
}

async function resolveSyntheticWorkspaceRoots() {
  return { editable: [process.platform === 'win32' ? 'C:\\synthetic-workspace' : '/synthetic-workspace'], readOnly: [] }
}

function trustedRenderer() {
  const mainFrame = { url: 'eido://app/' }
  const target = {
    mainFrame,
    send: vi.fn(),
  }
  const event = { sender: target, senderFrame: mainFrame }
  return { event, target }
}

function complete(child: FakeChild, line: unknown, code = 0): void {
  queueMicrotask(() => {
    const legacy = line as {item?: {type?: string; text?: string}}
    if (legacy.item?.type === 'agent_message') {
      const text = legacy.item.text ?? ''
      for (const frame of [
        {id:1,result:{}},
        {id:2,result:{thread:{id:'thread-test'}}},
        {id:3,result:{turn:{id:'turn-test'}}},
        {method:'item/started',params:{threadId:'thread-test',turnId:'turn-test',item:{id:'answer',type:'agentMessage',phase:'final_answer',text:''}}},
        {method:'item/agentMessage/delta',params:{threadId:'thread-test',turnId:'turn-test',itemId:'answer',delta:text}},
        {method:'turn/completed',params:{threadId:'thread-test',turn:{id:'turn-test',status:'completed',items:[]}}},
      ]) child.stdout.write(`${JSON.stringify(frame)}\n`)
    } else child.stdout.write(`${JSON.stringify(line)}\n`)
    child.setExitCode(code)
    child.emit('close', code)
  })
}

function spawnWhenPathIncludes(expectedBin: string, output: unknown) {
  const child = fakeChild()
  return vi.fn((_command: string, _args: string[], options: Parameters<typeof spawn>[2]) => {
    if (options?.env?.PATH?.split(path.delimiter).includes(expectedBin)) {
      complete(child, output)
    } else {
      queueMicrotask(() => {
        child.emit('error', Object.assign(new Error('command not found'), { code: 'ENOENT' }))
      })
    }
    return child
  })
}

describe('installed AI harness main session', () => {
  it.each([
    ['claude-code', 'sonnet', ['--model', 'sonnet', '--effort', 'medium'], {
      type: 'result', subtype: 'success', result: 'complete',
    }],
    ['codex', 'default', ['app-server', '--listen', 'stdio://'], {
      type: 'item.completed',
      item: { type: 'agent_message', text: 'complete' },
    }],
    ['antigravity', 'gemini-3.7-flash', ['--print=', '--input-format', 'stream-json', '--output-format', 'stream-json', '--sandbox', '--no-server', '--model', 'gemini-3.7-flash'], {
      event: 'result',
      result: { status: 'SUCCESS', response: 'complete' },
    }],
  ] as const)(
    'keeps the %s prompt on stdin and uses its documented non-interactive arguments',
    async (harness, model, expectedArgs, output) => {
      const child = fakeChild()
      let args: string[] = []
      let stdin = ''
      child.stdin.setEncoding('utf8')
      child.stdin.on('data', (chunk: string) => {
        stdin += chunk
      })
      const spawnProcess = vi.fn((_command: string, candidateArgs: string[]) => {
        args = candidateArgs
        complete(child, output)
        return child
      })
      const { event, target } = trustedRenderer()
      const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
      const request = createAiHarnessRunRequest(harness, 'tool', model, 'medium', 'private prompt', [])

      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'complete' })

      expect(args).toEqual(expect.arrayContaining([...expectedArgs]))
      if (harness === 'antigravity') {
        expect(args).toContain('--sandbox')
      } else {
        expect(args).not.toContain('--sandbox')
      }
      expect(args).not.toContain('private prompt')
      if (harness === 'codex') {
        const messages = stdin.trim().split('\n').map((line) => JSON.parse(line))
        expect(messages.find((message) => message.method === 'turn/start')?.params.input[0].text).toBe('private prompt')
      } else expect(stdin).toBe(harness === 'antigravity'
        ? `${JSON.stringify({ event: 'user', message: { role: 'user', content: 'private prompt' } })}\n`
        : 'private prompt')
    },
  )

  it.each([false, true])('denies Claude writes and commands without a folder (skill: %s)', async (skill) => {
    const child = fakeChild()
    let args: string[] = []
    const spawnProcess = vi.fn((_command: string, candidate: string[]) => {
      args = candidate
      complete(child, { type: 'result', subtype: 'success', result: 'done' })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    try {
      const request = { ...createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', []), ...(skill ? { skill: { name: 'review', args: '' } } : {}) }
      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'done' })
      const settings = JSON.parse(args[args.indexOf('--settings') + 1]!)
      expect(settings.permissions.deny).toEqual(expect.arrayContaining(['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell', 'Monitor']))
      expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'dontAsk', '--permission-prompts', 'none']))
      expect(args).not.toContain('--dangerously-skip-permissions')
    } finally { await session.close() }
  })

  it.each(['darwin', 'linux', 'win32'] as const)('lets Claude edit its folders and ask for anything outside its limits on %s', async (platformName) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const child = fakeChild()
    let args: string[] = []
    const spawnProcess = vi.fn((_command: string, candidate: string[]) => {
      args = candidate
      complete(child, { type: 'result', subtype: 'success', result: 'done' })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots: resolveSyntheticWorkspaceRoots })
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: platformName })
      const request = { ...createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' }
      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'done' })
      const settings = JSON.parse(args[args.indexOf('--settings') + 1]!)
      expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits']))
      expect(settings.permissions.deny).not.toEqual(expect.arrayContaining(['Edit', 'Write']))
      expect(args).toEqual(expect.arrayContaining(['--permission-prompt-tool', 'stdio']))
      expect(settings.permissions.allow).toEqual(['WebSearch', 'WebFetch'])
      expect(settings.permissions.deny).toEqual(['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'])
      if (platformName === 'win32') {
        expect(settings.sandbox).toBeUndefined()
      } else expect(settings.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: true })
    } finally {
      Object.defineProperty(process, 'platform', platform)
      await session.close()
    }
  })

  it.each(['darwin', 'win32'] as const)('keeps saved Claude rules from widening a skill run on %s', async (platformName) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const settings: Record<string, any>[] = []
    const spawnProcess = vi.fn((_command: string, args: string[]) => {
      settings.push(JSON.parse(args[args.indexOf('--settings') + 1]!))
      const child = fakeChild()
      complete(child, { type: 'result', subtype: 'success', result: 'done' })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots: async id => id ? resolveSyntheticWorkspaceRoots() : { editable: [], readOnly: [] } })
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: platformName })
      const request = { ...createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', []), ideaId: 'synthetic-board', skill: { name: 'review', args: '' } }
      await session.route(event, [request])
      await session.route(event, [{ ...request, requestId: 'folder', workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481' }])
      const [alone, folder] = settings
      expect(alone!.permissions.ask).toEqual(['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell', 'Monitor'])
      expect(folder!.permissions.ask).toEqual(platformName === 'win32' ? ['Bash', 'PowerShell', 'Monitor'] : [])
      for (const { permissions } of settings) {
        expect(permissions.blockWritesOutsideWorkingDirectories).toBe(true)
        expect(permissions.deny).toContain('mcp__eido')
      }
      if (platformName !== 'win32') expect(folder!.sandbox.allowUnsandboxedCommands).toBe(false)
    } finally {
      Object.defineProperty(process, 'platform', platform)
      await session.close()
    }
  })

  it.each(['claude-code', 'antigravity'] as const)('lets %s save files in the private Board folder and ask before a command', async (harness) => {
    let args: string[] = []
    let cwd: unknown
    const spawnProcess = vi.fn((_command: string, candidate: string[], options: { cwd?: unknown }) => {
      args = candidate
      cwd = options.cwd
      const child = fakeChild()
      complete(child, harness === 'claude-code' ? { type: 'result', subtype: 'success', result: 'done' } : { event: 'result', result: { status: 'SUCCESS', response: 'done' } })
      return child
    })
    const { event, target } = trustedRenderer()
    const directory = path.resolve('/synthetic-board-files')
    const boardFilesDirectory = vi.fn(async () => directory)
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess: spawnProcess as never, resolveWorkspaceRoots: async () => ({ editable: [], readOnly: [] }), boardFilesDirectory })
    try {
      const request = { ...createAiHarnessRunRequest(harness, 'tool', 'default', 'medium', 'Prompt', []), ideaId: 'synthetic-board' }
      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'done' })
      expect(boardFilesDirectory).toHaveBeenCalledWith('synthetic-board')
      expect(cwd).toBe(directory)
      const { deny, allow, ask } = JSON.parse(args[args.indexOf('--settings') + 1]!).permissions
      if (harness === 'claude-code') {
        expect(args).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits']))
        expect(args).toEqual(expect.arrayContaining(['--permission-prompt-tool', 'stdio']))
        expect(allow).not.toEqual(expect.arrayContaining(['Bash']))
        expect(deny).not.toContain('Write')
        expect(allow).toEqual(expect.arrayContaining(['WebSearch', 'WebFetch']))
        expect(args[args.indexOf('--setting-sources') + 1]).toBe('')
        expect(args).toContain('--strict-mcp-config')
        await expect(session.route(event, [{ ...request, requestId: 'skill-run', skill: { name: 'review', args: '' } }])).resolves.toMatchObject({ ok: true })
        expect(args).not.toContain('--strict-mcp-config')
        expect(args[args.indexOf('--setting-sources') + 1]).toBe('user')
      } else {
        expect([deny, ask]).toEqual([['command(*)'], []])
        expect(allow).toContain('read_url(*)')
      }
    } finally { await session.close() }
  })

  it.each([false, true])('pins Antigravity sandbox permissions independently of saved defaults (folder: %s)', async (workspace) => {
    const child = fakeChild()
    let args: string[] = []
    const spawnProcess = vi.fn((_command: string, candidate: string[]) => {
      args = candidate
      complete(child, { event: 'result', result: { status: 'SUCCESS', response: 'done' } })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots: resolveSyntheticWorkspaceRoots })
    try {
      const request = { ...createAiHarnessRunRequest('antigravity', 'agy', 'default', 'medium', 'Prompt', []), ...(workspace ? { workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' } : {}), skill: { name: 'review', args: '' } }
      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'done' })
      const settings = JSON.parse(args[args.indexOf('--settings') + 1]!)
      expect(args).toEqual(expect.arrayContaining(['--sandbox', '--mode', 'accept-edits']))
      expect(settings).toMatchObject({ toolPermission: 'proceed-in-sandbox', allowNonWorkspaceAccess: false })
      expect(settings.permissions).toEqual({ allow: ['read_url(*)'], ask: [], deny: workspace ? [] : ['write_file(*)', 'command(*)'] })
      expect(args).not.toContain('--dangerously-skip-permissions')
    } finally { await session.close() }
  })

  it.each(['claude-code', 'antigravity'] as const)('grants %s access to attachments staged outside the selected folder', async (harness) => {
    const child = fakeChild()
    let args: string[] = []
    const spawnProcess = vi.fn((_command: string, candidate: string[]) => {
      args = candidate
      complete(child, harness === 'claude-code' ? { type: 'result', subtype: 'success', result: 'done' } : { event: 'result', result: { status: 'SUCCESS', response: 'done' } })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots: resolveSyntheticWorkspaceRoots, prepareHarnessAssets: async () => ({ directory: '/synthetic-stage', allPaths: ['/synthetic-stage/attachment.pdf'], imagePaths: [] }) })
    try {
      const request = { ...createAiHarnessRunRequest(harness, 'tool', 'default', 'medium', 'Prompt', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' }
      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'done' })
      if (harness === 'claude-code') {
        const settings = JSON.parse(args[args.indexOf('--settings') + 1]!)
        expect(args).not.toContain('--add-dir')
        expect(settings.permissions.allow).toEqual(['WebSearch', 'WebFetch', 'Read(//synthetic-stage/**)'])
        expect(settings.permissions.deny).toContain('Edit(//synthetic-stage/**)')
        if (process.platform !== 'win32') expect(settings.sandbox.filesystem.denyWrite).toEqual(['/synthetic-stage'])
        else expect(settings.sandbox).toBeUndefined()
      } else expect(JSON.parse(args[args.indexOf('--settings') + 1]!).permissions.allow).toEqual(['read_url(*)', 'read_file(/synthetic-stage)'])
    } finally { await session.close() }
  })

  it.each([
    ['darwin', '/tmp/stage [draft]*?', 'Read(//tmp/stage \\[draft\\]\\*\\?/**)'],
    ['win32', 'C:\\Users\\Test Person\\stage [draft]', 'Read(//c/Users/Test Person/stage \\[draft\\]/**)'],
  ] as const)('escapes the exact Claude attachment directory on %s', async (platformName, directory, expectedRule) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const child = fakeChild()
    let args: string[] = []
    const spawnProcess = vi.fn((_command: string, candidate: string[]) => {
      args = candidate
      complete(child, { type: 'result', subtype: 'success', result: 'done' })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots: resolveSyntheticWorkspaceRoots, prepareHarnessAssets: async () => ({ directory, allPaths: [`${directory}/attachment.pdf`], imagePaths: [] }) })
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: platformName })
      const request = { ...createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' }
      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'done' })
      const settings = JSON.parse(args[args.indexOf('--settings') + 1]!)
      expect(args).not.toContain('--add-dir')
      expect(settings.permissions.allow).toEqual(['WebSearch', 'WebFetch', expectedRule])
      expect(settings.permissions.deny).toContain(expectedRule.replace(/^Read/, 'Edit'))
    } finally {
      Object.defineProperty(process, 'platform', platform)
      await session.close()
    }
  })

  it.each([
    ['xhigh', 'max'],
    ['veryHigh', 'xhigh'],
    ['high', 'high'],
    ['medium', 'medium'],
    ['low', 'low'],
    ['minimal', 'low'],
    ['none', 'low'],
  ] as const)('maps Claude reasoning %s to supported CLI effort %s', async (effort, expected) => {
    const child = fakeChild()
    let args: string[] = []
    const spawnProcess = vi.fn((_command: string, candidateArgs: string[]) => {
      args = candidateArgs
      complete(child, { type: 'result', subtype: 'success', result: 'complete' })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', effort, 'Prompt', [])

    await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'complete' })
    expect(args).toEqual(expect.arrayContaining(['--effort', expected]))
  })

  it.each(['gemini-4-carbon-low', 'claude-sonnet-5-5-high', 'arbitrary-subscription-model'])(
    'passes Antigravity model %s unchanged without an unsupported effort flag', async (model) => {
      const child = fakeChild()
      let args: string[] = []
      const spawnProcess = vi.fn((_command: string, candidateArgs: string[]) => {
        args = candidateArgs
        complete(child, { event: 'result', result: { status: 'SUCCESS', response: 'complete' } })
        return child
      })
      const { event, target } = trustedRenderer()
      const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
      const request = createAiHarnessRunRequest('antigravity', 'agy', model, 'high', 'Prompt', [])
      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'complete' })
      expect(args).toContain('--no-server')
      expect(args).toContain('--sandbox')
      expect(args).toEqual(expect.arrayContaining(['--model', model]))
      expect(args).not.toContain('--effort')
    },
  )

  it('crosses a real child-process stdin and JSONL output boundary', async () => {
    const native = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    vi.mocked(execFile).mockImplementation(native.execFile)
    let requestedCommand = ''
    let requestedArgs: string[] = []
    const spawnProcess = (command: string, args: string[], options: Parameters<typeof spawn>[2]) => {
      requestedCommand = command
      requestedArgs = args
      const fixture = [
        "let input = ''",
        "process.stdin.setEncoding('utf8')",
        "process.stdin.on('data', (chunk) => { input += chunk })",
        "process.stdin.on('end', () => { process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', result: input }) + '\\n') })",
      ].join(';')
      return spawn(process.execPath, ['-e', fixture], options) as ChildProcessWithoutNullStreams
    }
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest(
      'claude-code',
      'claude',
      'sonnet',
      'medium',
      'private process prompt',
      [],
    )

    try {
      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'private process prompt' })
      expect(requestedCommand).toBe('claude')
      expect(requestedArgs).toEqual(expect.arrayContaining(['--model', 'sonnet', '--effort', 'medium']))
      expect(requestedArgs).not.toContain('private process prompt')
    } finally {
      await session.close()
      vi.mocked(execFile).mockReset()
    }
  })

  it('retains cancellation while assets are still being prepared', async () => {
    let finishPreparation: ((value: { imagePaths: never[]; allPaths: never[] }) => void) | undefined
    const prepareHarnessAssets = vi.fn(() => new Promise<{ imagePaths: never[]; allPaths: never[] }>((resolve) => {
      finishPreparation = resolve
    }))
    const spawnProcess = vi.fn()
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, prepareHarnessAssets })
    const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])

    const running = session.route(event, [request])
    await vi.waitFor(() => expect(prepareHarnessAssets).toHaveBeenCalled())
    const cancel: AiHarnessCancelRequest = Object.freeze({
      version: AI_HARNESS_BRIDGE_VERSION,
      requestId: request.requestId,
      operation: 'cancel',
    })
    await expect(session.route(event, [cancel])).resolves.toEqual({ canceled: true })
    finishPreparation?.({ imagePaths: [], allPaths: [] })

    await expect(running).resolves.toEqual({ ok: false, error: 'canceled' })
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('joins a Windows launcher that reports ENOENT after obtaining a PID', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const child = Object.assign(fakeChild(), { pid: 12345, signalCode: null })
    const { event, target } = trustedRenderer()
    const spawnProcess = vi.fn(() => child)
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      const request = createAiHarnessRunRequest('codex', 'absent', 'default', 'medium', 'Prompt', [])
      const settled = vi.fn()
      const task = session.route(event, [request]).then(settled)
      await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledOnce())
      child.setExitCode(1)
      child.emit('error', Object.assign(new Error('absent'), { code: 'ENOENT' }))
      await new Promise(resolve => setImmediate(resolve))
      expect(settled).not.toHaveBeenCalled()
      child.emit('close', 1)
      await task
      expect(settled).toHaveBeenCalledWith({ ok: false, error: 'unavailable' })
    } finally {
      Object.defineProperty(process, 'platform', platform)
      await session.close()
    }
  })

  it('reports a genuinely missing executable as unavailable', async () => {
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target })
    const request = createAiHarnessRunRequest(
      'codex',
      `eido-missing-harness-${process.pid}`,
      'default',
      'medium',
      'Prompt',
      [],
    )

    await expect(session.route(event, [request])).resolves.toEqual({ ok: false, error: 'unavailable' })
  })

  it.skipIf(process.platform === 'win32')('finds a user-local harness outside a Finder-style PATH', async () => {
    const previousHome = process.env.HOME
    const previousPath = process.env.PATH
    const home = await mkdtemp(path.join(os.tmpdir(), 'eido-harness-home-'))
    const bin = path.join(home, '.local', 'bin')
    const command = `eido-user-local-harness-${process.pid}`
    const executable = path.join(bin, command)
    await mkdir(bin, { recursive: true })
    await writeFile(executable, [
      '#!/bin/sh',
      'cat >/dev/null',
      `printf '%s\\n' '${JSON.stringify({
        event: 'result',
        result: { status: 'SUCCESS', response: 'complete' },
      })}'`,
    ].join('\n'))
    await chmod(executable, 0o700)

    try {
      process.env.HOME = home
      process.env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
      const { event, target } = trustedRenderer()
      const session = createInstalledAiHarnessMainSession({ target })
      const request = createAiHarnessRunRequest(
        'antigravity',
        command,
        'gemini-3.7-flash',
        'medium',
        'Prompt',
        [],
      )

      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'complete' })
    } finally {
      if (previousHome === undefined) delete process.env.HOME
      else process.env.HOME = previousHome
      if (previousPath === undefined) delete process.env.PATH
      else process.env.PATH = previousPath
      await rm(home, { recursive: true, force: true })
    }
  })

  it.each([
    [
      'Antigravity',
      'antigravity',
      'agy',
      'gemini-3.7-flash',
      ['agy', 'bin'],
      { event: 'result', result: { status: 'SUCCESS', response: 'complete' } },
    ],
    [
      'Codex',
      'codex',
      'codex',
      'default',
      ['Programs', 'OpenAI', 'Codex', 'bin'],
      { type: 'item.completed', item: { type: 'agent_message', text: 'complete' } },
    ],
  ] as const)(
    'finds %s in its Windows user-local installer directory',
    async (_name, harness, command, model, binSegments, output) => {
      const previousLocalAppData = process.env.LOCALAPPDATA
      const localAppData = path.join(os.tmpdir(), `eido-${harness}-local-app-data-${process.pid}`)
      const expectedBin = path.join(localAppData, ...binSegments)
      const spawnProcess = spawnWhenPathIncludes(expectedBin, output)

      try {
        process.env.LOCALAPPDATA = localAppData
        const { event, target } = trustedRenderer()
        const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
        const request = createAiHarnessRunRequest(
          harness,
          command,
          model,
          'medium',
          'Prompt',
          [],
        )

        await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'complete' })
      } finally {
        if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA
        else process.env.LOCALAPPDATA = previousLocalAppData
      }
    },
  )

  it('finds Claude Code in the Windows native installer directory', async () => {
    const previousPath = process.env.PATH
    const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
    const expectedBin = path.join(os.homedir(), '.local', 'bin')
    const spawnProcess = spawnWhenPathIncludes(expectedBin, { type: 'result', subtype: 'success', result: 'complete' })

    try {
      Object.defineProperty(process, 'platform', { ...platformDescriptor, value: 'win32' })
      process.env.PATH = path.join(os.tmpdir(), 'windows-system32')
      const { event, target } = trustedRenderer()
      const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
      const request = createAiHarnessRunRequest(
        'claude-code',
        'claude',
        'sonnet',
        'medium',
        'Prompt',
        [],
      )

      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'complete' })
    } finally {
      Object.defineProperty(process, 'platform', platformDescriptor)
      if (previousPath === undefined) delete process.env.PATH
      else process.env.PATH = previousPath
    }
  })

  it('reports unexpected spawn errors as failed rather than canceled', async () => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => {
        child.emit('error', Object.assign(new Error('permission denied'), { code: 'EACCES' }))
      })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest('codex', 'codex', 'default', 'medium', 'Prompt', [])

    await expect(session.route(event, [request])).resolves.toEqual({ ok: false, error: 'failed' })
  })

  it('treats exit-zero unrecognized output as incompatible output drift', async () => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      complete(child, { type: 'future-format', text: 'not recognized' })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest('antigravity', 'agy', 'gemini-3.7-flash', 'medium', 'Prompt', [])

    await expect(session.route(event, [request])).resolves.toEqual({ ok: false, error: 'incompatible-output' })
  })

  it('completes a partial stream from its terminal result', async () => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => {
        child.stdout.write(`${JSON.stringify({
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial' } },
        })}\n`)
        child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', result: 'partial answer' })}\n`)
        child.setExitCode(0)
        child.emit('close', 0)
      })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])

    await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'partial answer' })
    expect(target.send.mock.calls.filter(call => call[1].kind === 'chunk').map((call) => call[1].text)).toEqual(['partial answer'])
  })

  it('fails closed when a terminal result diverges from streamed text', async () => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => {
        child.stdout.write(`${JSON.stringify({
          type: 'stream_event',
          event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'wrong' } },
        })}\n`)
        child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', result: 'complete answer' })}\n`)
        child.setExitCode(0)
        child.emit('close', 0)
      })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])

    await expect(session.route(event, [request])).resolves.toEqual({
      ok: false,
      error: 'incompatible-output',
    })
  })

  it('streams only Antigravity agent_response steps', async () => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => {
        child.stdout.write(`${JSON.stringify({
          event: 'step_update',
          step_update: { step_type: 'user_input', text_delta: 'private prompt' },
        })}\n`)
        child.stdout.write(`${JSON.stringify({
          event: 'step_update',
          step_update: { step_type: 'tool', text_delta: 'tool output', tool_info: { name: 'run_command' } },
        })}\n`)
        child.stdout.write(`${JSON.stringify({
          event: 'step_update',
          step_update: { step_type: 'agent_response', text_delta: 'safe answer' },
        })}\n`)
        child.stdout.write(`${JSON.stringify({
          event: 'result',
          result: { status: 'SUCCESS', response: 'safe answer' },
        })}\n`)
        child.setExitCode(0)
        child.emit('close', 0)
      })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest('antigravity', 'agy', 'gemini-3.7-flash', 'medium', 'private prompt', [])

    await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'safe answer' })
    expect(target.send.mock.calls.filter((call) => call[1].kind === 'chunk').map((call) => call[1].text)).toEqual(['safe answer'])
  })

  it('ignores nested Claude subagent envelopes without resetting the root answer', async () => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => {
        const frames = [
          { type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start' } },
          { type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Root ' } } },
          { type: 'stream_event', parent_tool_use_id: 'nested-agent', event: { type: 'message_start' } },
          { type: 'stream_event', parent_tool_use_id: 'nested-agent', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Nested response' } } },
          { type: 'assistant', parent_tool_use_id: 'nested-agent', message: { content: [{ type: 'text', text: 'Nested response' }] } },
          { type: 'result', parent_tool_use_id: 'nested-agent', subtype: 'error_during_execution', is_error: true },
          { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'answer.' } } },
          { type: 'result', parent_tool_use_id: null, subtype: 'success', result: 'Root answer.' },
        ]
        for (const frame of frames) child.stdout.write(`${JSON.stringify(frame)}\n`)
        child.setExitCode(0)
        child.emit('close', 0)
      })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    try {
      await expect(session.route(event, [createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])])).resolves.toEqual({ ok: true, text: 'Root answer.' })
      const sent = target.send.mock.calls.map((call) => call[1])
      expect(sent.filter(frame => frame.kind === 'chunk')).toEqual([expect.objectContaining({ text: 'Root answer.' })])
      expect(JSON.stringify(sent)).not.toContain('Nested response')
    } finally { await session.close() }
  })

  it('ignores user-role message events instead of echoing the prompt', async () => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => {
        child.stdout.write(`${JSON.stringify({ type: 'message', role: 'user', content: 'private prompt' })}\n`)
        child.stdout.write(`${JSON.stringify({ type: 'message', role: 'model', content: 'safe answer' })}\n`)
        child.stdout.write(`${JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'safe answer' } })}\n`)
        child.setExitCode(0)
        child.emit('close', 0)
      })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest('antigravity', 'agy', 'gemini-3.7-flash', 'medium', 'private prompt', [])

    await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'safe answer' })
    expect(target.send.mock.calls.filter(call => call[1].kind === 'chunk').map(call => call[1].text)).toEqual(['safe answer'])
    expect(JSON.stringify(target.send.mock.calls)).not.toContain('private prompt')
  })

  it.each(['claude-code', 'codex', 'antigravity'] as const)('ends a %s answer that only repeats itself', async (harness) => {
    const child = fakeChild()
    const fragment = 'GWpTIt3VUogS3cXZybmuF_JzqmPLf5R4a'.repeat(20)
    const write = (frame: unknown) => child.stdout.write(`${JSON.stringify(frame)}\n`)
    let sent = 0
    let ended = false
    Object.assign(child, { kill: vi.fn(() => {
      if (!ended) setImmediate(() => child.emit('close', null))
      return ended = true
    }) })
    const repeat = () => {
      if (ended || sent >= 200) return
      sent++
      write(harness === 'claude-code'
        ? { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: fragment } } }
        : harness === 'antigravity'
          ? { event: 'step_update', step_update: { step_type: 'agent_response', step_index: 1, text_delta: fragment } }
          : { method: 'item/agentMessage/delta', params: { threadId: 'thread', turnId: 'turn', itemId: 'answer', delta: fragment } })
      setImmediate(repeat)
    }
    if (harness === 'codex') child.stdin.on('data', (chunk) => {
      for (const line of String(chunk).split('\n').filter(Boolean)) {
        const { id, method } = JSON.parse(line)
        if (method === 'initialize') write({ id, result: {} })
        if (method === 'thread/start') write({ id, result: { thread: { id: 'thread' } } })
        if (method === 'turn/start') {
          write({ id, result: { turn: { id: 'turn' } } })
          write({ method: 'item/started', params: { threadId: 'thread', turnId: 'turn', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '' } } })
          setImmediate(repeat)
        }
      }
    })
    const { event, target } = trustedRenderer()
    const spawnProcess = vi.fn(() => {
      if (harness !== 'codex') setImmediate(repeat)
      return child
    })
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    try {
      await expect(session.route(event, [createAiHarnessRunRequest(harness, 'tool', 'default', 'medium', 'Prompt', [])]))
        .resolves.toEqual({ ok: false, error: 'repeating' })
      expect(sent).toBeLessThan(100)
    } finally { await session.close() }
  })

  it('reports a nonzero harness exit as failed', async () => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      complete(child, { type: 'result', subtype: 'success', result: 'ignored' }, 2)
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])

    await expect(session.route(event, [request])).resolves.toEqual({ ok: false, error: 'failed' })
  })

  it('retains repeated token deltas and flushes them when the turn settles', async () => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => {
        for (const text of ['ha', 'ha']) child.stdout.write(`${JSON.stringify({
          type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } },
        })}\n`)
        child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', result: 'haha' })}\n`)
        child.setExitCode(0)
        child.emit('close', 0)
      })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])
    await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'haha' })
    expect(target.send.mock.calls.filter(call => call[1].kind === 'chunk').map((call) => call[1].text)).toEqual(['haha'])
    await session.close()
  })

  it.each(['claude-code', 'antigravity'] as const)('restarts the %s answer after tool commentary without retaining it in the result', async (harness) => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => {
        const frames = harness === 'claude-code' ? [
          { type: 'stream_event', event: { type: 'message_start', message: { role: 'assistant' } } },
          { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'I will inspect the file.' } } },
          { type: 'stream_event', event: { type: 'message_start', message: { role: 'assistant' } } },
          { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'The answer is lavender.' } } },
          { type: 'result', subtype: 'success', result: 'The answer is lavender.' },
        ] : [
          { event: 'step_update', step_update: { step_type: 'agent_response', step_index: 1, text_delta: 'I will inspect the file.' } },
          { event: 'step_update', step_update: { step_type: 'tool', step_index: 2, text_delta: 'private tool body' } },
          { event: 'step_update', step_update: { step_type: 'agent_response', step_index: 3, text_delta: 'The answer is lavender.' } },
          { event: 'result', result: { status: 'SUCCESS', response: 'I will inspect the file.The answer is lavender.' } },
        ]
        for (const frame of frames) child.stdout.write(`${JSON.stringify(frame)}\n`)
        child.setExitCode(0)
        child.emit('close', 0)
      })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest(harness, 'tool', 'default', 'medium', 'Prompt', [])
    await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'The answer is lavender.' })
    expect(target.send.mock.calls.filter((call) => call[1].kind === 'chunk').map((call) => call[1])).toEqual([
      expect.objectContaining({ kind: 'chunk', text: 'The answer is lavender.' }),
    ])
    await session.close()
  })

  it.each(['claude-code', 'antigravity'] as const)('rejects %s truncated output even when the process exits zero', async (harness) => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      complete(child, harness === 'claude-code'
        ? { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial answer' } } }
        : { event: 'step_update', step_update: { step_type: 'agent_response', step_index: 1, text_delta: 'partial answer' } })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest(harness, 'tool', 'default', 'medium', 'Prompt', [])
    await expect(session.route(event, [request])).resolves.toEqual({ ok: false, error: 'incompatible-output' })
    await session.close()
  })

  it('admits independent turns beyond four and cancels each owned request', async () => {
    const release: (() => void)[] = []
    const prepareHarnessAssets = () => new Promise<{ imagePaths: never[]; allPaths: never[] }>((resolve) => {
      release.push(() => resolve({ imagePaths: [], allPaths: [] }))
    })
    const spawnProcess = vi.fn()
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, prepareHarnessAssets })
    const runs = Array.from({ length: 8 }, () => session.route(event, [
      createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', []),
    ]))
    expect(release).toHaveLength(8)
    const closing = session.close()
    release.forEach((done) => done())
    await closing
    expect(await Promise.all(runs)).toEqual(Array.from({ length: 8 }, () => ({ ok: false, error: 'canceled' })))
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('fails before launch when the selected workspace cannot be resolved', async () => {
    const spawnProcess = vi.fn()
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = { ...createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' }
    await expect(session.route(event, [request])).resolves.toEqual({ ok: false, error: 'workspace-unavailable' })
    expect(spawnProcess).not.toHaveBeenCalled()
    await session.close()
  })

  it.each([
    { ideaId: 'another-board', workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481' },
    { ideaId: 'folderless-board' },
  ])('verifies Board ownership and the expected folderless state before launch: $ideaId', async (selection) => {
    const spawnProcess = vi.fn()
    const resolveWorkspaceRoots = vi.fn(async () => { throw new Error('Expected Board folder set changed') })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots })
    try {
      const request = { ...createAiHarnessRunRequest('codex', 'codex', 'default', 'medium', 'Prompt', []), ...selection }
      await expect(session.route(event, [request])).resolves.toEqual({ ok: false, error: 'workspace-unavailable' })
      expect(resolveWorkspaceRoots).toHaveBeenCalledWith('workspaceId' in selection ? selection.workspaceId : undefined, selection.ideaId)
      expect(spawnProcess).not.toHaveBeenCalled()
    } finally { await session.close() }
  })

  it('launches a Board turn only after confirming its expected folderless state', async () => {
    const child = fakeChild()
    const resolveWorkspaceRoots = vi.fn(async () => ({ editable: [], readOnly: [] }))
    const spawnProcess = vi.fn(() => {
      expect(resolveWorkspaceRoots).toHaveBeenCalledWith(undefined, 'folderless-board')
      complete(child, { type: 'result', subtype: 'success', result: 'done' })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots })
    try {
      const request = { ...createAiHarnessRunRequest('claude-code', 'claude', 'default', 'medium', 'Prompt', []), ideaId: 'folderless-board' }
      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'done' })
      expect(spawnProcess).toHaveBeenCalledOnce()
    } finally { await session.close() }
  })

  it.each(['claude-code', 'antigravity'] as const)('emits %s extra-root file activity without exposing its absolute folder', async (harness) => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => child.stdout.write(`${JSON.stringify(harness === 'claude-code'
        ? { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 'edit', name: 'Edit', input: { path: '/private/second folder/report.md' } } } }
        : { event: 'step_update', step_update: { step_type: 'tool', step_index: 1, tool_info: { name: 'Edit', parameters: { path: '/private/second folder/report.md' } } } })}\n`))
      complete(child, harness === 'claude-code'
        ? { type: 'result', subtype: 'success', result: 'done' }
        : { event: 'result', result: { status: 'SUCCESS', response: 'done' } })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots: async () => ({ editable: ['/primary', '/private/second folder'], readOnly: [] }) })
    try {
      const request = { ...createAiHarnessRunRequest(harness, 'tool', 'default', 'medium', 'Prompt', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' }
      await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'done' })
      const activities = target.send.mock.calls.map((call) => call[1]).filter(frame => frame.kind === 'activity')
      expect(activities).toHaveLength(1)
      expect(activities[0].activity).toEqual({ kind: 'edit', label: 'Editing a file', path: 'report.md', rootIndex: 1, step: 1 })
      expect(JSON.stringify(activities)).not.toContain('/private')
    } finally { await session.close() }
  })

  it('keeps a run that does not name its Board away from every Board', async () => {
    let env: NodeJS.ProcessEnv | undefined
    const spawnProcess = vi.fn((_command: string, _args: string[], options: { env: NodeJS.ProcessEnv }) => {
      env = options.env
      const child = fakeChild()
      complete(child, { event: 'result', result: { status: 'SUCCESS', response: 'done' } })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess: spawnProcess as never })
    try {
      await expect(session.route(event, [createAiHarnessRunRequest('antigravity', 'agy', 'default', 'medium', 'Prompt', [])])).resolves.toEqual({ ok: true, text: 'done' })
      expect(env).toMatchObject({ EIDO_BOARD_RUN: '1' })
    } finally { await session.close() }
  })

  describe.each([
    ['darwin', '/Projects/Main folder', '/Library/Notes [v1]', '//Library/Notes \\[v1\\]/**', '/Eido/board-files'],
    ['win32', 'C:\\Projects\\Main folder', 'D:\\Library\\Notes [v1]', '//d/Library/Notes \\[v1\\]/**', 'C:\\Eido\\board-files'],
  ] as const)('read-only folders on %s', (platformName, editable, reference, pattern, boardFiles) => {
    async function launch(harness: 'claude-code' | 'codex' | 'antigravity', roots: WorkspaceRoots, attachments?: string) {
      const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
      const child = fakeChild()
      let input = ''
      let launched: { args: string[]; cwd: string; env: NodeJS.ProcessEnv } | undefined
      child.stdin.on('data', (chunk) => {
        input += String(chunk)
        for (const [id, result] of [[1, { userAgent: 'eido/0.178.0 (Windows)' }], [2, { thread: { id: 's' } }]] as const) {
          if (harness === 'codex' && String(chunk).includes(`"id":${id},`)) child.stdout.write(JSON.stringify({ id, result }) + '\n')
        }
        if (String(chunk).includes('"id":3,')) child.emit('close', 1)
      })
      const spawnProcess = vi.fn((_command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => {
        launched = { args, cwd: options.cwd, env: options.env }
        if (harness === 'claude-code') complete(child, { type: 'result', subtype: 'success', result: 'done' })
        if (harness === 'antigravity') complete(child, { event: 'result', result: { status: 'SUCCESS', response: 'done' } })
        return child
      })
      const { event, target } = trustedRenderer()
      const session = createInstalledAiHarnessMainSession({ target, spawnProcess: spawnProcess as never,
        resolveWorkspaceRoots: async () => roots, boardFilesDirectory: async () => boardFiles,
        ...(attachments ? { prepareHarnessAssets: async () => ({ directory: attachments, allPaths: [`${attachments}/a.pdf`], imagePaths: [] }) } : {}) })
      try {
        Object.defineProperty(process, 'platform', { ...platform, value: platformName })
        const result = await session.route(event, [{ ...createAiHarnessRunRequest(harness, 'tool', 'default', 'medium', 'Prompt', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' }])
        const settings = launched!.args.indexOf('--settings')
        const frames = harness === 'codex' ? input.trim().split('\n').map(line => JSON.parse(line)) : []
        return { ...launched!, input, result, settings: settings < 0 ? undefined : JSON.parse(launched!.args[settings + 1]!),
          thread: frames.find(frame => frame.id === 2)?.params, turn: frames.find(frame => frame.id === 3)?.params }
      } finally {
        Object.defineProperty(process, 'platform', platform)
        await session.close()
      }
    }

    it('lets Claude read the folder and blocks every edit, without adding it to the workspace', async () => {
      const { args, cwd, settings, input } = await launch('claude-code', { editable: [editable], readOnly: [reference] })
      expect(cwd).toBe(editable)
      expect(args).not.toContain('--add-dir')
      expect(settings.permissions.allow).toContain(`Read(${pattern})`)
      expect(settings.permissions.deny).toContain(`Edit(${pattern})`)
      expect(settings.permissions.blockWritesOutsideWorkingDirectories).toBe(true)
      if (platformName === 'win32') expect(settings.permissions.deny).toEqual(expect.arrayContaining(['Bash', 'PowerShell']))
      else expect(settings.sandbox.filesystem.denyWrite).toEqual([reference])
      expect(settings.permissions.ask).toBeUndefined()
      if (platformName === 'darwin') expect(settings.sandbox.allowUnsandboxedCommands).toBe(false)
      const sent = JSON.parse(input.trim().split('\n')[0]!).message.content
      expect(sent).toContain('READ-ONLY FOLDERS')
      expect(sent).toContain(reference)
    })

    it('lets Antigravity read the folder and blocks every edit, without adding it to the workspace', async () => {
      const { args, cwd, settings } = await launch('antigravity', { editable: [editable], readOnly: [reference] })
      expect(cwd).toBe(editable)
      expect(args).not.toContain('--add-dir')
      expect(settings.permissions.allow).toContain(`read_file(${reference})`)
      expect(settings.permissions.deny).toEqual([`write_file(${reference})`])
    })

    it.each(['claude-code', 'codex', 'antigravity'] as const)('keeps %s away from the other Boards, also without Board tools', async (harness) => {
      const { env, thread } = await launch(harness, { editable: [editable], readOnly: [reference] })
      expect(env).toMatchObject({ EIDO_BOARD_RUN: '1' })
      expect(env).not.toHaveProperty('EIDO_BOARD_KEY')
      if (harness === 'codex') expect(thread.config.mcp_servers).toEqual({ eido: { command: 'eido', args: ['mcp'], enabled: false } })
    })

    it('keeps the folder out of the places Codex can write, in a sandbox that also stops deletes on Windows', async () => {
      const { args, turn } = await launch('codex', { editable: [editable], readOnly: [reference] })
      expect(turn.sandboxPolicy.writableRoots).toEqual([editable])
      expect(JSON.stringify(turn.input)).toContain('READ-ONLY FOLDERS')
      expect(args.slice(0, 2)).toEqual(platformName === 'win32' ? ['-c', 'windows.sandbox=mxc'] : ['app-server', '--listen'])
      const plain = await launch('codex', { editable: [editable], readOnly: [] })
      expect(plain.args[0]).toBe('app-server')
      expect(JSON.stringify(plain.turn.input)).not.toContain('READ-ONLY FOLDERS')
    })

    it('protects every read-only folder, also when a file is attached', async () => {
      const [second, secondPattern, stage] = platformName === 'win32'
        ? ['E:\\Archive', '//e/Archive/**', 'C:\\stage'] : ['/Archive', '//Archive/**', '/stage']
      const roots = { editable: [editable], readOnly: [reference, second] }
      const claude = await launch('claude-code', roots, stage)
      expect(claude.settings.permissions.allow).toEqual(expect.arrayContaining([`Read(${pattern})`, `Read(${secondPattern})`]))
      expect(claude.settings.permissions.deny).toEqual(expect.arrayContaining([`Edit(${pattern})`, `Edit(${secondPattern})`]))
      if (platformName === 'darwin') expect(claude.settings.sandbox.filesystem.denyWrite).toEqual([stage, reference, second])
      const antigravity = await launch('antigravity', roots, stage)
      expect(antigravity.settings.permissions.allow).toEqual(['read_url(*)', `read_file(${stage})`, `read_file(${reference})`, `read_file(${second})`])
      expect(antigravity.settings.permissions.deny).toEqual([`write_file(${reference})`, `write_file(${second})`])
      const codex = await launch('codex', roots, stage)
      expect(codex.turn.sandboxPolicy.writableRoots).toEqual([editable])
    })

    it('names the Windows requirement only when Codex fails before it answers with a read-only folder', async () => {
      const blocked = await launch('codex', { editable: [editable], readOnly: [reference] })
      expect(blocked.result).toEqual({ ok: false, error: platformName === 'win32' ? 'read-only-unsupported' : 'failed' })
      const plain = await launch('codex', { editable: [editable], readOnly: [] })
      expect(plain.result).toEqual({ ok: false, error: 'failed' })
    })

    it('refuses a read-only folder that has no full path', async () => {
      await expect(launch('codex', { editable: [editable], readOnly: ['relative'] })).rejects.toThrow()
    })

    it('works in the private Board folder, without commands, when every folder is read-only', async () => {
      const roots = { editable: [], readOnly: [reference] }
      const claude = await launch('claude-code', roots)
      expect(claude.cwd).toBe(boardFiles)
      expect(claude.settings.permissions.deny).toEqual(expect.arrayContaining(['Bash', 'PowerShell', 'Monitor', `Edit(${pattern})`]))
      const antigravity = await launch('antigravity', roots)
      expect(antigravity.cwd).toBe(boardFiles)
      expect(antigravity.settings.permissions.deny).toEqual([`write_file(${reference})`, 'command(*)'])
      const codex = await launch('codex', roots)
      expect(codex.cwd).toBe(boardFiles)
      expect(codex.turn.sandboxPolicy.writableRoots).toEqual([boardFiles])
      expect(codex.thread.config).toEqual({ project_doc_max_bytes: 0, mcp_servers: { eido: { command: 'eido', args: ['mcp'], enabled: false } } })
    })
  })

  it.each([
    ['darwin', ['/Projects/Main folder', '/Projects/Second folder', '/Projects/Shared files']],
    ['win32', ['C:\\Projects\\Main folder', 'D:\\Projects\\Second folder', 'C:\\Projects\\Shared files']],
  ] as const)('passes exactly the selected roots to every native provider on %s', async (platformName, roots) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: platformName })
      for (const harness of ['claude-code', 'codex', 'antigravity'] as const) {
        const child = fakeChild()
        let input = ''
        child.stdin.on('data', (chunk) => { input += String(chunk) })
        const spawnProcess = vi.fn((_command: string, _args: string[], _options: { cwd: string; shell: false }) => {
          complete(child, harness === 'claude-code'
            ? { type: 'result', subtype: 'success', result: 'done' }
            : harness === 'codex'
              ? { item: { type: 'agent_message', text: 'done' } }
              : { event: 'result', result: { status: 'SUCCESS', response: 'done' } })
          return child
        })
        const { event, target } = trustedRenderer()
        const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots: async () => ({ editable: roots, readOnly: [] }) })
        try {
          const request = { ...createAiHarnessRunRequest(harness, 'tool', 'default', 'medium', 'Prompt', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' }
          await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'done' })
          const [command, args, options] = spawnProcess.mock.calls[0]!
          expect(command).toBe('tool')
          expect(options).toMatchObject({ cwd: roots[0], shell: false })
          expect(args).not.toContain('--dangerously-skip-permissions')
          if (harness === 'codex') {
            const turn = input.trim().split('\n').map((line) => JSON.parse(line)).find((frame) => frame.method === 'turn/start')
            expect(turn.params).toMatchObject({ cwd: roots[0], approvalPolicy: 'on-request', approvalsReviewer: 'user' })
            expect(turn.params.sandboxPolicy).toEqual({ type: 'workspaceWrite', writableRoots: [...roots], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true })
          } else {
            const directoryArgs = harness === 'claude-code'
              ? args.slice(args.indexOf('--add-dir'), args.indexOf('--add-dir') + roots.length)
              : args.filter((_arg, index) => args[index] === '--add-dir' || args[index - 1] === '--add-dir')
            expect(directoryArgs).toEqual(harness === 'claude-code' ? ['--add-dir', ...roots.slice(1)] : roots.slice(1).flatMap((root) => ['--add-dir', root]))
            const settings = JSON.parse(args[args.indexOf('--settings') + 1]!)
            if (harness === 'claude-code') {
              expect(settings.permissions.allow).toEqual(['WebSearch', 'WebFetch'])
              if (platformName === 'darwin') expect(settings.sandbox).toMatchObject({ enabled: true, failIfUnavailable: true })
            } else expect(settings).toMatchObject({ allowNonWorkspaceAccess: false, toolPermission: 'proceed-in-sandbox' })
          }
        } finally { await session.close() }
      }
    } finally { Object.defineProperty(process, 'platform', platform) }
  })

  it.each([{ roots: [] }, { roots: ['/absolute', 'relative'] }])('fails before launch for invalid native roots $roots', async ({ roots }) => {
    const spawnProcess = vi.fn()
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots: async () => ({ editable: roots, readOnly: [] }) })
    try {
      const request = { ...createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' }
      await expect(session.route(event, [request])).resolves.toEqual({ ok: false, error: 'workspace-unavailable' })
      expect(spawnProcess).not.toHaveBeenCalled()
    } finally { await session.close() }
  })

  it('rechecks a removed Board selection after attachment preparation and before launch', async () => {
    const spawnProcess = vi.fn()
    const resolveWorkspaceRoots = vi.fn(async () => { throw new Error('Selection was removed') })
    const { event, target } = trustedRenderer()
    let release: () => void = () => undefined
    const prepared = new Promise<{ imagePaths: never[]; allPaths: never[] }>((resolve) => {
      release = () => resolve({ imagePaths: [], allPaths: [] })
    })
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots, prepareHarnessAssets: () => prepared })
    try {
      const request = { ...createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' }
      const running = session.route(event, [request])
      expect(resolveWorkspaceRoots).not.toHaveBeenCalled()
      release()
      await expect(running).resolves.toEqual({ ok: false, error: 'workspace-unavailable' })
      expect(resolveWorkspaceRoots).toHaveBeenCalledWith(request.workspaceId, request.ideaId)
      expect(spawnProcess).not.toHaveBeenCalled()
    } finally { release(); await session.close() }
  })

  it('does not launch when canceled while the Board roots are being rechecked', async () => {
    const spawnProcess = vi.fn()
    const { event, target } = trustedRenderer()
    let release: () => void = () => undefined
    const roots = new Promise<WorkspaceRoots>((resolve) => { release = () => resolve({ editable: [path.resolve('synthetic-workspace')], readOnly: [] }) })
    const resolveWorkspaceRoots = vi.fn(() => roots)
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots })
    try {
      const request = { ...createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' }
      const running = session.route(event, [request])
      await vi.waitFor(() => expect(resolveWorkspaceRoots).toHaveBeenCalledOnce())
      expect(() => session.beforeFolderChange(request.ideaId, false)).toThrow('Finish current work')
      expect(() => session.beforeFolderChange('other-board', false)).not.toThrow()
      let stopped = false
      const stopping = session.beforeFolderChange(request.ideaId, true).then(() => { stopped = true })
      await new Promise(resolve => setTimeout(resolve))
      expect(stopped).toBe(false)
      release()
      await stopping
      await expect(running).resolves.toEqual({ ok: false, error: 'canceled' })
      expect(spawnProcess).not.toHaveBeenCalled()
    } finally { release(); await session.close() }
  })

  it.each(['claude-code', 'antigravity'] as const)('runs %s native skills in the selected workspace with separate staged context', async (harness) => {
    const child = fakeChild()
    const launches: { args: string[]; cwd: string }[] = []
    let stdin = ''
    child.stdin.on('data', (chunk) => { stdin += String(chunk) })
    const spawnProcess = vi.fn((_command: string, args: string[], options: { cwd: string }) => {
      launches.push({ args, cwd: options.cwd })
      complete(child, harness === 'claude-code' ? { type: 'result', subtype: 'success', result: 'done' } : { event: 'result', result: { status: 'SUCCESS', response: 'done' } })
      return child
    })
    const { event, target } = trustedRenderer()
    const resolveWorkspaceRoots = vi.fn(async () => ({ editable: ['/selected-repository'], readOnly: [] }))
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess, resolveWorkspaceRoots })
    const request = { ...createAiHarnessRunRequest(harness, 'tool', 'default', 'medium', 'Connected board context', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board', skill: { name: 'native-review', args: 'private arguments' } }
    await expect(session.route(event, [request])).resolves.toEqual({ ok: true, text: 'done' })
    expect(resolveWorkspaceRoots).toHaveBeenCalledWith(request.workspaceId, request.ideaId)
    expect(launches[0]!.cwd).toBe('/selected-repository')
    expect(launches[0]!.args).not.toContain('private arguments')
    expect(launches[0]!.args).not.toContain('--dangerously-skip-permissions')
    expect(launches[0]!.args).not.toContain('--safe-mode')
    expect(launches[0]!.args).not.toContain('--setting-sources')
    const input = JSON.parse(stdin)
    expect(input.message.content).toBe('/native-review private arguments\n\nConnected board context')
    if (harness === 'claude-code') expect(launches[0]!.args).toEqual(expect.arrayContaining(['--permission-mode', 'acceptEdits', '--permission-prompt-tool', 'stdio']))
    else expect(launches[0]!.args).toEqual(expect.arrayContaining(['--sandbox', '--mode', 'accept-edits', '--no-server']))
    await session.close()
  })

  it('bounds work events, shows the command being run, and never forwards results, keys or hidden reasoning', async () => {
    const child = fakeChild()
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => {
        for (let index = 0; index < 300; index++) child.stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: `tool-${index}`, name: 'Bash', input: { command: 'TOKEN=private-key npm test', description: 'private note' } } } })}\n`)
        child.stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'private reasoning' } } })}\n`)
        child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', result: 'done' })}\n`)
        child.setExitCode(0)
        child.emit('close', 0)
      })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    await expect(session.route(event, [createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])])).resolves.toEqual({ ok: true, text: 'done' })
    const events = target.send.mock.calls.map((call) => call[1])
    const steps = events.filter((item) => item.kind === 'activity')
    expect(steps.map((item) => item.activity.step)).toEqual(Array.from({ length: 300 }, (_, index) => index + 1))
    expect(steps[0].activity.detail).toContain('npm test')
    expect(JSON.stringify(events)).not.toContain('private')
    await session.close()
  })

  it.each(['claude-code', 'codex', 'antigravity'] as const)('preserves %s roots with spaces through a native platform shim', async (harness) => {
    const native = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    vi.mocked(execFile).mockImplementation(native.execFile)
    const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'eido multi root CLI ')))
    const roots = ['Main folder', 'Shared folder & material', 'Third folder'].map((name) => path.join(directory, name))
    await Promise.all(roots.map((root) => mkdir(root)))
    const program = path.join(directory, 'synthetic harness.cjs')
    const shim = process.platform === 'win32' ? path.join(directory, 'synthetic harness.cmd') : program
    await writeFile(program, [
      `#!${process.execPath}`,
      "const send = frame => process.stdout.write(JSON.stringify(frame) + '\\n')",
      "const received = {args:process.argv.slice(2),cwd:process.cwd()}",
      "if (process.argv.includes('app-server')) {",
      "  require('node:readline').createInterface({input:process.stdin}).on('line', line => {",
      "    const frame = JSON.parse(line)",
      "    if (frame.method === 'initialize') send({id:frame.id,result:{}})",
      "    if (frame.method === 'thread/start') send({id:frame.id,result:{thread:{id:'fixture-thread'}}})",
      "    if (frame.method === 'turn/start') {",
      "      received.turn = frame.params",
      "      send({id:frame.id,result:{turn:{id:'fixture-turn'}}})",
      "      send({method:'turn/completed',params:{threadId:'fixture-thread',turn:{id:'fixture-turn',status:'completed',items:[{id:'answer',type:'agentMessage',phase:'final_answer',text:JSON.stringify(received)}]}}})",
      "    }",
      "  })",
      "} else {",
      "  process.stdin.resume()",
      "  process.stdin.once(process.argv.includes('--permission-prompt-tool') ? 'data' : 'end', () => send(process.argv.includes('--print=')",
      "    ? {event:'result',result:{status:'SUCCESS',response:JSON.stringify(received)}}",
      "    : {type:'result',subtype:'success',result:JSON.stringify(received)}))",
      "}",
    ].join('\n'))
    if (process.platform === 'win32') await writeFile(shim, `@echo off\r\n"${process.execPath}" "%~dp0synthetic harness.cjs" %*\r\n`)
    else await chmod(program, 0o700)
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, resolveWorkspaceRoots: async () => ({ editable: roots, readOnly: [] }) })
    try {
      const request = { ...createAiHarnessRunRequest(harness, shim, 'default', 'medium', 'Prompt', []), workspaceId: '46f1b189-6fd8-4da2-bc29-f27767517481', ideaId: 'synthetic-board' }
      const result = await session.route(event, [request])
      expect(result).toMatchObject({ ok: true })
      if ('ok' in result && result.ok) {
        const received = JSON.parse(result.text)
        expect(received.cwd).toBe(roots[0])
        if (harness === 'codex') {
          expect(received.turn.sandboxPolicy).toEqual({ type: 'workspaceWrite', writableRoots: roots, networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true })
        } else {
          for (const root of roots.slice(1)) expect(received.args).toContain(root)
          expect(received.args.filter((arg: string) => arg === '--add-dir')).toHaveLength(harness === 'claude-code' ? 1 : 2)
          const settings = JSON.parse(received.args[received.args.indexOf('--settings') + 1])
          if (harness === 'antigravity') expect(settings.allowNonWorkspaceAccess).toBe(false)
        }
      }
    } finally {
      await session.close()
      await rm(directory, { recursive: true, force: true })
      vi.mocked(execFile).mockReset()
    }
  })

  it.skipIf(process.platform !== 'win32')('runs a native Windows npm-style cmd shim from a path with spaces', async () => {
    const native = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    vi.mocked(execFile).mockImplementation(native.execFile)
    const directory = await mkdtemp(path.join(os.tmpdir(), 'eido CLI shim '))
    const shim = path.join(directory, 'synthetic harness.cmd')
    const program = path.join(directory, 'synthetic harness.cjs')
    await writeFile(program, [
      "let input = ''",
      "process.stdin.setEncoding('utf8')",
      "process.stdin.on('data', text => { input += text })",
      "process.stdin.on('end', () => { process.stdout.write(JSON.stringify({type:'result',subtype:'success',result:JSON.stringify({args:process.argv.slice(2),input})})+'\\n') })",
    ].join(';'))
    await writeFile(shim, `@echo off\r\n"${process.execPath}" "%~dp0synthetic harness.cjs" %*\r\n`)
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target })
    try {
      const request = createAiHarnessRunRequest('claude-code', shim, 'model with spaces', 'medium', 'Prompt with spaces\nand another line', [])
      const result = await session.route(event, [request])
      expect(result).toMatchObject({ ok: true })
      if ('ok' in result && result.ok) {
        const received = JSON.parse(result.text)
        expect(received.args).toEqual(expect.arrayContaining(['--model', 'model with spaces']))
        const settings = JSON.parse(received.args[received.args.indexOf('--settings') + 1])
        expect(settings.permissions.deny).toEqual(expect.arrayContaining(['Write', 'Bash', 'PowerShell']))
        expect(received.input).toBe(request.prompt)
      }
    } finally {
      await session.close()
      await rm(directory, { recursive: true, force: true })
      vi.mocked(execFile).mockReset()
    }
  })

  it.skipIf(process.platform !== 'win32').each(['quick', 'slow'])('joins a Windows CLI and its helper on cancellation when taskkill is %s', async (speed) => {
    const native = await vi.importActual<typeof import('node:child_process')>('node:child_process')
    const slowTaskkill = (_program: string, args: string[], options: object, done: () => void) => native.execFile(process.execPath, [
      '-e', `setTimeout(() => require('node:child_process').spawnSync('taskkill', ${JSON.stringify(args)}, { windowsHide: true }), 1600)`,
    ], options, done)
    vi.mocked(execFile).mockImplementation((speed === 'quick' ? native.execFile : slowTaskkill) as typeof native.execFile)
    let helperPid: number | undefined
    let ready: () => void = () => undefined
    const readyPromise = new Promise<void>((resolve) => { ready = resolve })
    const spawnProcess = (_command: string, _args: string[], options: Parameters<typeof spawn>[2]) => {
      const fixture = [
        "const {spawn}=require('node:child_process')",
        "const helper=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true,windowsHide:true})",
        "process.stdout.write(JSON.stringify({type:'synthetic-ready',pid:helper.pid})+'\\n')",
        "process.stdin.resume();setInterval(()=>{},1000)",
      ].join(';')
      const child = spawn(process.execPath, ['-e', fixture], options) as ChildProcessWithoutNullStreams
      child.stdout.once('data', (data) => { helperPid = JSON.parse(String(data)).pid; ready() })
      return child
    }
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    try {
      const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])
      const running = session.route(event, [request])
      await readyPromise
      await session.route(event, [{ version: 1, operation: 'cancel', requestId: request.requestId }])
      await expect(running).resolves.toEqual({ ok: false, error: 'canceled' })
      expect(helperPid).toBeDefined()
      expect(() => process.kill(helperPid!, 0)).toThrow()
    } finally {
      await session.close()
      if (helperPid) await new Promise<void>((resolve) => native.execFile('taskkill', ['/pid', String(helperPid), '/T', '/F'], { windowsHide: true }, () => resolve()))
      vi.mocked(execFile).mockReset()
    }
  }, 30_000)

  it('refuses new runs after close without spawning another process', async () => {
    const spawnProcess = vi.fn()
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    await session.close()
    const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])
    await expect(session.route(event, [request])).resolves.toEqual({ ok: false, error: 'canceled' })
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('stops a child whose output never frames a bounded JSONL event', async () => {
    const child = fakeChild()
    child.kill.mockImplementation(() => {
      child.setExitCode(143)
      child.emit('close', 143)
      return true
    })
    const spawnProcess = vi.fn(() => {
      queueMicrotask(() => child.stdout.write('x'.repeat(4 * 1024 * 1024 + 1)))
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])
    await expect(session.route(event, [request])).resolves.toEqual({ ok: false, error: 'failed' })
    expect(child.kill).toHaveBeenCalledWith('SIGTERM')
    expect(target.send).not.toHaveBeenCalled()
    await session.close()
  })

  it('resumes only the matching visible conversation and sends only its new message', async () => {
    const launches: { args: string[]; cwd: string; input: string }[] = []
    const spawnProcess = vi.fn((_command: string, args: string[], options: { cwd: string }) => {
      const child = fakeChild()
      const launch = { args, cwd: options.cwd, input: '' }
      launches.push(launch)
      child.stdin.on('data', (chunk) => { launch.input += String(chunk) })
      complete(child, { type: 'result', subtype: 'success', result: launches.length === 1 ? 'first answer' : 'second answer', session_id: 'native-test-thread' })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    try {
      const first = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Frozen context plus first question', [], undefined,
        { key: 'visible-version', context: 'Frozen context', history: [], message: 'first question' })
      await expect(session.route(event, [first])).resolves.toEqual({ ok: true, text: 'first answer' })
      const second = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Full frozen context and discussion', [], undefined,
        { key: 'visible-version', context: 'Frozen context', history: [{ role: 'user', text: 'first question' }, { role: 'assistant', text: 'first answer' }], message: 'second question' })
      await expect(session.route(event, [second])).resolves.toEqual({ ok: true, text: 'second answer' })
      expect(launches[0]!.args).not.toContain('--no-session-persistence')
      expect(launches[1]!.args).toEqual(expect.arrayContaining(['--resume', 'native-test-thread']))
      expect(launches[1]!.cwd).toBe(launches[0]!.cwd)
      expect(launches[1]!.input).toBe('second question')
    } finally { await session.close() }
  })

  it('continues a real Result through both bridge boundaries and rebuilds only frozen context after a settings change', async () => {
    const { useGraph } = await import('../src/graph/store')
    const { runCard } = await import('../src/brain/runEngine')
    const { runFollowUp } = await import('../src/brain/followUpRunner')
    const original = useGraph.getState()
    const { event, target } = trustedRenderer()
    const launches: { args: string[]; input: string }[] = []
    const session = createInstalledAiHarnessMainSession({
      target,
      resolveWorkspaceRoots: async () => ({ editable: [], readOnly: [] }),
      spawnProcess: (_command, args) => {
        const child = fakeChild()
        const launch = { args, input: '' }
        launches.push(launch)
        child.stdin.on('data', (chunk) => { launch.input += String(chunk) })
        complete(child, {
          type: 'result', subtype: 'success', session_id: 'private-native-id',
          result: ` Answer ${launches.length} \n`,
        })
        return child
      },
    })
    const bridge = createInstalledAiHarnessBridge(
      (request) => session.route(event, [structuredClone(request)]),
      (listen) => { target.send.mockImplementation((_channel, payload) => listen(structuredClone(payload))) },
    )
    vi.stubGlobal('window', { eidoAiHarness: bridge })
    try {
      useGraph.setState({
        currentIdeaId: 'synthetic-idea', hydrated: false, outputs: [], runs: [], connections: [],
        cards: [
          { id: 'ask', kind: 'askAi', model: 'sonnet', meta: { aiProvider: 'claude-code' },
            blocks: [{ id: 'request', text: 'Discuss this source.' }], position: { x: 0, y: 0 } },
          { id: 'note', kind: 'note', blocks: [{ id: 'source', text: 'Frozen material' }], position: { x: 400, y: 0 } },
        ],
        settings: { apiKey: '', provider: 'openrouter', model: 'remote/model', models: ['remote/model'], reasoningEffort: 'medium' },
      })
      useGraph.getState().addConnection('note', 'ask')
      const outcome = await runCard('ask')
      if (!outcome.ok || !outcome.versionId) throw new Error('Expected a synthetic Result')
      expect(launches[0]!.input).toContain('Frozen material')
      useGraph.getState().setCardText('note', 'New live material')
      for (const question of ['What next?', 'And then?']) {
        await expect(runFollowUp(outcome.versionId, question)).resolves.toMatchObject({ ok: true, status: 'done' })
        const launch = launches[launches.length - 1]!
        expect(launch.args).toEqual(expect.arrayContaining(['--resume', 'private-native-id']))
        expect(JSON.parse(launch.input).message.content).toBe(question)
      }
      useGraph.setState((state) => ({ settings: { ...state.settings, systemPrompt: 'New guidance' } }))
      await expect(runFollowUp(outcome.versionId, 'Explain.')).resolves.toMatchObject({ ok: true, status: 'done' })
      expect(launches[3]!.args).not.toContain('--resume')
      expect(launches[3]!.input).toContain('Frozen material')
      expect(launches[3]!.input).not.toContain('New live material')
      expect(launches[3]!.input).toContain('Answer 3')
      expect(JSON.stringify(useGraph.getState().snapshot())).not.toContain('private-native-id')
    } finally {
      await session.close()
      useGraph.setState(original, true)
      vi.unstubAllGlobals()
    }
  }, 30_000)

  it.each(['different-thread', undefined])('requires the resumed session ID on the terminal frame (received %s)', async (returnedId) => {
    let launches = 0
    const spawnProcess = vi.fn(() => {
      const child = fakeChild()
      queueMicrotask(() => child.stdout.write('{"type":"system","session_id":"original-thread"}\n'))
      complete(child, { type: 'result', subtype: 'success', result: 'answer', session_id: ++launches === 1 ? 'original-thread' : returnedId })
      return child
    })
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    try {
      const first = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'full prompt', [], undefined,
        { key: 'visible-version', context: 'frozen', history: [], message: 'first' })
      await expect(session.route(event, [first])).resolves.toEqual({ ok: true, text: 'answer' })
      const second = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'full context plus follow-up', [], undefined,
        { key: 'visible-version', context: 'frozen', history: [{ role: 'user', text: 'first' }, { role: 'assistant', text: 'answer' }], message: 'second' })
      await expect(session.route(event, [second])).resolves.toEqual({ ok: false, error: 'incompatible-output' })
    } finally { await session.close() }
  })

  it.each(['claude-code', 'antigravity'] as const)('joins the Windows %s helper tree on terminal success', async (harness) => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const child = Object.assign(fakeChild(), { pid: 12345, signalCode: null })
    const spawnProcess = vi.fn(() => child)
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      const result = session.route(event, [createAiHarnessRunRequest(harness, 'tool', 'default', 'medium', 'Prompt', [])])
      await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledOnce())
      child.stdout.write(`${JSON.stringify(harness === 'claude-code' ? { type: 'result', subtype: 'success', result: 'done' } : { event: 'result', result: { status: 'SUCCESS', response: 'done' } })}\n`)
      expect(execFile).toHaveBeenCalledExactlyOnceWith('taskkill', ['/PID', '12345', '/T', '/F'], expect.objectContaining({ timeout: 5000 }), expect.any(Function))
      child.setExitCode(1)
      child.emit('close', 1)
      const finishKill = vi.mocked(execFile).mock.calls[0]![3] as (error: null) => void
      finishKill(null)
      await expect(result).resolves.toEqual({ ok: true, text: 'done' })
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.mocked(execFile).mockClear()
      await session.close()
    }
  })

  it('waits for one bounded Windows tree termination even when the direct child closes first', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const child = Object.assign(fakeChild(), { pid: 12345, signalCode: null })
    const spawnProcess = vi.fn(() => child)
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])
      const result = session.route(event, [request])
      await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledOnce())
      const closed = vi.fn()
      const closing = session.close().then(closed)
      child.emit('close', 1)
      await new Promise((resolve) => setImmediate(resolve))
      expect(closed).not.toHaveBeenCalled()
      expect(execFile).toHaveBeenCalledExactlyOnceWith('taskkill', ['/PID', '12345', '/T', '/F'],
        expect.objectContaining({ timeout: 5000 }), expect.any(Function))
      const finishKill = vi.mocked(execFile).mock.calls[0]![3] as (error: null) => void
      finishKill(null)
      await closing
      await expect(result).resolves.toEqual({ ok: false, error: 'canceled' })
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.mocked(execFile).mockClear()
    }
  })

  it.each([
    ['Stop', 'taskkill ran out of time twice', false, 2],
    ['Stop', 'a helper keeps the output of an ended tool open', true, 0],
    ['an error', 'a helper keeps the output of an ended tool open', true, 0],
  ])('says after %s that a Windows tool may still run when %s', async (stop, _reason, ended, attempts) => {
    vi.useFakeTimers()
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const child = Object.assign(fakeChild(), { pid: 12345, signalCode: null })
    const spawnProcess = vi.fn(() => child)
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    vi.mocked(execFile).mockImplementation(((_program: string, _args: string[], _options: object, done: (error: object) => void) => {
      done(Object.assign(new Error('taskkill'), { code: null }))
    }) as never)
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])
      const result = session.route(event, [request])
      await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledOnce())
      if (ended) {
        child.setExitCode(0)
        child.emit('exit', 0)
      }
      const settled = vi.fn()
      void result.then(settled)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(settled).not.toHaveBeenCalled()
      expect(child.stdout.destroyed).toBe(false)
      if (stop === 'Stop') await session.route(event, [{ version: 1, operation: 'cancel', requestId: request.requestId }])
      else child.stdout.write('{"type":"result","subtype":"error"}\n')
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(result).resolves.toEqual({ ok: false, error: 'still-running' })
      expect(execFile).toHaveBeenCalledTimes(attempts)
      expect(child.stdout.destroyed).toBe(true)
      await expect(session.close()).resolves.toBeUndefined()
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.mocked(execFile).mockReset()
      vi.useRealTimers()
    }
  })

  it('stops the Windows tree of a tool that Eido cannot talk to after its start', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const child = Object.assign(fakeChild(), { pid: 12345, signalCode: null })
    child.stdout.setEncoding = () => { throw new Error('synthetic') }
    vi.mocked(execFile).mockImplementation(((_program: string, _args: string[], _options: object, done: (...result: unknown[]) => void) => {
      child.setExitCode(1)
      done(null, '', '')
      child.emit('close', 1)
    }) as never)
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess: () => child })
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      await expect(session.route(event, [createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])]))
        .resolves.toEqual({ ok: false, error: 'failed' })
      expect(execFile).toHaveBeenCalledOnce()
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.mocked(execFile).mockReset()
    }
  })

  it('says after Stop that a version check may still run', async () => {
    let endCheck = () => {}
    vi.mocked(antigravityVersion).mockImplementationOnce((_command, _env, _signal, onStillRunning) => new Promise((resolve) => {
      endCheck = () => {
        onStillRunning?.()
        resolve(undefined)
      }
    }))
    const spawnProcess = vi.fn(() => fakeChild())
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({
      target, spawnProcess, resolveWorkspaceRoots: async () => ({ editable: [], readOnly: [] }),
    })
    const request = {
      ...createAiHarnessRunRequest('antigravity', path.resolve('synthetic-agy'), 'gemini-3.7-flash', 'medium', 'Prompt', []),
      ideaId: 'synthetic-board',
    }
    const result = session.route(event, [request])
    await vi.waitFor(() => expect(antigravityVersion).toHaveBeenCalled())
    await session.route(event, [{ version: 1, operation: 'cancel', requestId: request.requestId }])
    endCheck()
    await expect(result).resolves.toEqual({ ok: false, error: 'still-running' })
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it.each(['win32', 'linux'] as const)('says after Stop that a helper may still run when only the tool itself ended (%s)', async (system) => {
    vi.useFakeTimers()
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const child = Object.assign(fakeChild(), { pid: 12345, signalCode: null })
    const end = () => {
      child.setExitCode(1)
      child.emit('exit', 1)
      child.emit('close', 1)
      return true
    }
    child.kill.mockImplementation(end)
    const kill = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
      expect(target).toBe(-12345)
      if (signal === 'SIGTERM' && child.exitCode === null) end()
      return true
    })
    const spawnProcess = vi.fn(() => child)
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    vi.mocked(execFile).mockImplementation(((_program: string, _args: string[], _options: object, done: (error: object) => void) => {
      done(Object.assign(new Error('taskkill'), { code: null }))
    }) as never)
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: system })
      const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])
      const result = session.route(event, [request])
      await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledOnce())
      await session.route(event, [{ version: 1, operation: 'cancel', requestId: request.requestId }])
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(result).resolves.toEqual({ ok: false, error: 'still-running' })
    } finally {
      kill.mockRestore()
      Object.defineProperty(process, 'platform', platform)
      vi.mocked(execFile).mockReset()
      vi.useRealTimers()
    }
  })

  it.each([
    ['Stop ends when a helper outside the group keeps the output open', false, 'Stop', { ok: false, error: 'still-running' }],
    ['an error ends a run whose helper keeps the output open', false, 'an error', { ok: false, error: 'still-running' }],
    ['a finished answer is kept when a helper goes on', true, 'the tool', { ok: true, text: 'done', stillRunning: true }],
    ['a finished answer is kept when a helper outside the group keeps the output open', true, 'nothing', { ok: true, text: 'done', stillRunning: true }],
    ['an answer that is read after the tool ended is kept too', true, 'a late answer', { ok: true, text: 'done', stillRunning: true }],
  ])('on macOS and Linux %s', async (_name, finished, ending, expected) => {
    vi.useFakeTimers()
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const child = Object.assign(fakeChild(), { pid: 12345, signalCode: null })
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (ending !== 'the tool') throw Object.assign(new Error('no such group'), { code: 'ESRCH' })
      return true
    })
    child.kill.mockReturnValue(true)
    const spawnProcess = vi.fn(() => child)
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
      const request = createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])
      const result = session.route(event, [request])
      await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledOnce())
      const answer = () => child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', result: 'done' })}\n`)
      if (finished && ending !== 'a late answer') answer()
      await vi.advanceTimersByTimeAsync(10)
      child.setExitCode(0)
      child.emit('exit', 0)
      if (ending === 'a late answer') answer()
      if (ending === 'the tool') child.emit('close', 0)
      if (!finished) {
        await vi.advanceTimersByTimeAsync(10_000)
        expect(child.stdout.destroyed).toBe(false)
        if (ending === 'Stop') await session.route(event, [{ version: 1, operation: 'cancel', requestId: request.requestId }])
        else child.stdout.write('{"type":"result","subtype":"error"}\n')
      }
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(result).resolves.toEqual(expected)
      expect(child.stdout.destroyed).toBe(ending !== 'the tool')
    } finally {
      kill.mockRestore()
      Object.defineProperty(process, 'platform', platform)
      vi.useRealTimers()
    }
  })

  it('lets quitting wait for the slowest possible stop of a Windows tool', async () => {
    vi.useFakeTimers()
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const child = Object.assign(fakeChild(), { pid: 12345, signalCode: null })
    const spawnProcess = vi.fn(() => child)
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    vi.mocked(execFile).mockImplementation(((_program: string, _args: string[], options: { timeout: number }, done: (error: object) => void) => {
      setTimeout(() => done(Object.assign(new Error('taskkill'), { code: null })), options.timeout)
    }) as never)
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      const result = session.route(event, [createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])])
      await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledOnce())
      const closed = vi.fn()
      const closing = session.close().then(() => closed('in time'), () => closed('too late'))
      await vi.advanceTimersByTimeAsync(12_500)
      await vi.waitFor(() => expect(closed).toHaveBeenCalled())
      await closing
      expect(closed).toHaveBeenCalledExactlyOnceWith('in time')
      await expect(result).resolves.toEqual({ ok: false, error: 'still-running' })
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.mocked(execFile).mockReset()
      vi.useRealTimers()
    }
  })

  it('keeps a finished answer when Windows could not stop the tool afterwards', async () => {
    vi.useFakeTimers()
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    const child = Object.assign(fakeChild(), { pid: 12345, signalCode: null })
    const spawnProcess = vi.fn(() => child)
    const { event, target } = trustedRenderer()
    const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
    vi.mocked(execFile).mockImplementation(((_program: string, _args: string[], _options: object, done: (error: object) => void) => {
      done(Object.assign(new Error('taskkill'), { code: null }))
    }) as never)
    try {
      Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
      const result = session.route(event, [createAiHarnessRunRequest('claude-code', 'claude', 'sonnet', 'medium', 'Prompt', [])])
      await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalledOnce())
      child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', result: 'done' })}\n`)
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(result).resolves.toEqual({ ok: true, text: 'done', stillRunning: true })
      expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
    } finally {
      Object.defineProperty(process, 'platform', platform)
      vi.mocked(execFile).mockReset()
      vi.useRealTimers()
    }
  })

  it('joins a resistant harness through forced termination before close resolves', async () => {
    vi.useFakeTimers()
    try {
      const child = fakeChild()
      child.kill.mockImplementation((signal?: NodeJS.Signals | number) => {
        if (signal === 'SIGKILL') {
          child.setExitCode(137)
          child.emit('close', 137)
        }
        return true
      })
      const spawnProcess = vi.fn(() => child)
      const { event, target } = trustedRenderer()
      const session = createInstalledAiHarnessMainSession({ target, spawnProcess })
      const request = createAiHarnessRunRequest('codex', 'codex', 'default', 'medium', 'Prompt', [])

      const running = session.route(event, [request])
      await vi.waitFor(() => expect(spawnProcess).toHaveBeenCalled())
      const closing = session.close()
      expect(child.kill).toHaveBeenCalledWith('SIGTERM')

      await vi.advanceTimersByTimeAsync(1_500)
      await expect(closing).resolves.toBeUndefined()
      await expect(running).resolves.toEqual({ ok: false, error: 'canceled' })
      expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    } finally {
      vi.useRealTimers()
    }
  })
})
