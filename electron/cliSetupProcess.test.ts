import { EventEmitter } from 'node:events'
import { execFile, type ChildProcess } from 'node:child_process'
import crossSpawn from 'cross-spawn'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { harnessEnvironment } from './harnessEnvironment'
import { antigravityVersion, CLI_SETUP_INSTALL_SOURCES, listCliModels, resolveDefaultCliCommand, runCliSetup } from './cliSetupProcess'

vi.mock('cross-spawn', () => ({ default: vi.fn() }))
vi.mock('./harnessEnvironment', () => ({ harnessEnvironment: vi.fn() }))
vi.mock('node:child_process', async (original) => ({ ...await original<typeof import('node:child_process')>(), execFile: vi.fn() }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, access: vi.fn(), chmod: vi.fn(), mkdtemp: vi.fn(), rm: vi.fn(), stat: vi.fn(), writeFile: vi.fn() }
})

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
const setupDirectory = '/private/tmp/eido-cli-setup-synthetic'
const syntheticEnvironment = { PATH: '/synthetic/bin', SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\Users\\Synthetic Person\\AppData\\Local' }
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>

function platform(value: 'darwin' | 'win32' | 'linux') {
  Object.defineProperty(process, 'platform', { ...originalPlatform, value })
}

type FakeChild = ChildProcess & { stdout: PassThrough; stderr: PassThrough; finish(code: number | null): void }
function fakeChild(pid?: number): FakeChild {
  const child = new EventEmitter() as FakeChild
  Object.assign(child, {
    pid,
    spawnfile: 'synthetic-tool.exe',
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    kill: vi.fn((signal: NodeJS.Signals) => {
      Object.assign(child, { signalCode: signal })
      queueMicrotask(() => child.finish(null))
      return true
    }),
    finish(code: number | null) {
      Object.assign(child, { exitCode: code })
      child.emit('exit', code)
      child.emit('close', code)
    },
  })
  return child
}

function completes(code = 0, stdout = '', stderr = ''): FakeChild {
  const child = fakeChild()
  vi.mocked(crossSpawn).mockImplementationOnce(() => {
    queueMicrotask(() => {
      if (stdout) child.stdout.write(stdout)
      if (stderr) child.stderr.write(stderr)
      child.finish(code)
    })
    return child
  })
  return child
}

function shellResponse(text = '#!/bin/bash\nprintf synthetic\n', headers: Record<string, string> = {}) {
  return new Response(text, { status: 200, headers: { 'content-type': 'text/plain', ...headers } })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(fs.stat).mockReset()
  vi.mocked(fs.access).mockReset()
  platform('darwin')
  vi.mocked(crossSpawn).mockReset()
  vi.mocked(execFile).mockReset()
  vi.mocked(harnessEnvironment).mockReturnValue({ ...syntheticEnvironment })
  vi.mocked(fs.mkdtemp).mockResolvedValue(setupDirectory)
  vi.mocked(fs.chmod).mockResolvedValue(undefined)
  vi.mocked(fs.rm).mockResolvedValue(undefined)
  vi.mocked(fs.writeFile).mockResolvedValue(undefined)
  vi.mocked(fs.access).mockResolvedValue(undefined)
  vi.mocked(fs.stat).mockImplementation(async (candidate) => {
    if (/^\/synthetic\/bin\/(claude|codex|agy)$/.test(String(candidate))) return { isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>
    throw Object.assign(new Error('missing synthetic executable'), { code: 'ENOENT' })
  })
  fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new Error('No real network in setup tests'))
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('default CLI command resolution', () => {
  it('ignores empty and relative PATH entries and returns an absolute executable', async () => {
    const result = await resolveDefaultCliCommand('claude-code', { PATH: ':.:project/bin:/not-installed:/synthetic/bin' })
    expect(result).toBe('/synthetic/bin/claude')
    expect(vi.mocked(fs.stat).mock.calls.map(([candidate]) => candidate)).toEqual(['/not-installed/claude', '/synthetic/bin/claude'])
  })

  it('finds a Windows npm cmd shim in an absolute path with spaces', async () => {
    platform('win32')
    const command = 'C:\\Program Files\\synthetic npm\\codex.cmd'
    vi.mocked(fs.stat).mockImplementation(async (candidate) => {
      if (candidate === command) return { isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>
      throw new Error('missing')
    })
    await expect(resolveDefaultCliCommand('codex', { PATH: '.;relative;"C:\\Program Files\\synthetic npm"', PATHEXT: '.JS;.CMD' })).resolves.toBe(command)
    expect(vi.mocked(fs.stat).mock.calls.every(([candidate]) => path.win32.isAbsolute(String(candidate)))).toBe(true)
    expect(vi.mocked(fs.stat).mock.calls.some(([candidate]) => String(candidate).endsWith('.JS'))).toBe(false)
  })

  it('skips directories and files without execute permission on macOS', async () => {
    vi.mocked(fs.stat).mockResolvedValue({ isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>)
    vi.mocked(fs.access).mockRejectedValueOnce(new Error('not executable'))
    await expect(resolveDefaultCliCommand('antigravity', { PATH: '/first:/second' })).resolves.toBe('/second/agy')
    vi.mocked(fs.stat).mockResolvedValue({ isFile: () => false } as Awaited<ReturnType<typeof fs.stat>>)
    await expect(resolveDefaultCliCommand('antigravity', { PATH: '/directory' })).resolves.toBeUndefined()
  })
})

describe('CLI sign-in status', () => {
  it.each([
    ['claude-code', 0, '{"loggedIn":true,"email":"private@example.invalid"}', '', 'ready'],
    ['claude-code', 1, '{"loggedIn":false}', '', 'signed-out'],
    ['claude-code', 0, '{"loggedIn":false}', '', 'unknown'],
    ['claude-code', 0, 'unexpected text', '', 'unknown'],
    ['claude-code', 1, '{"error":"private detail"}', '', 'unknown'],
    ['codex', 0, '', 'Logged in using an API key: private-token', 'ready'],
    ['codex', 1, '', 'Not logged in\n', 'signed-out'],
    ['codex', 1, '', 'Error reading configuration: private path', 'unknown'],
    ['codex', 2, '', 'Not logged in', 'unknown'],
    ['antigravity', 0, 'signed in: private@example.invalid', '', 'ready'],
    ['antigravity', 1, '', '', 'signed-out'],
    ['antigravity', 2, '', 'private diagnostic', 'unknown'],
    ['antigravity', 1, '', 'unknown flag: --status', 'unknown'],
    ['antigravity', 1, '', 'flag provided but not defined: -status', 'unknown'],
  ] as const)('returns only a category for %s status (exit %s)', async (provider, code, stdout, stderr, expected) => {
    completes(code, stdout, stderr)
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await expect(runCliSetup(provider, 'status', new AbortController().signal)).resolves.toBe(expected)
    const [command, args, options] = vi.mocked(crossSpawn).mock.calls[0]!
    expect(command).toBe(`/synthetic/bin/${provider === 'claude-code' ? 'claude' : provider === 'codex' ? 'codex' : 'agy'}`)
    expect(args).toEqual(provider === 'claude-code' ? ['auth', 'status', '--json'] : provider === 'codex' ? ['login', 'status'] : ['login', '--status'])
    expect(options).toMatchObject({ cwd: setupDirectory, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
    expect(fs.chmod).toHaveBeenCalledWith(setupDirectory, 0o700)
    expect(fs.rm).toHaveBeenCalledWith(setupDirectory, { recursive: true, force: true })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(log).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  it('reports missing without spawning or installing anything', async () => {
    vi.mocked(fs.stat).mockRejectedValue(new Error('not found'))
    await expect(runCliSetup('codex', 'status', new AbortController().signal)).resolves.toBe('missing')
    expect(crossSpawn).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('handles an executable disappearing before spawn without exposing errors', async () => {
    const child = fakeChild()
    vi.mocked(crossSpawn).mockImplementationOnce(() => {
      queueMicrotask(() => child.emit('error', Object.assign(new Error('private installation path'), { code: 'ENOENT' })))
      return child
    })
    await expect(runCliSetup('codex', 'status', new AbortController().signal)).resolves.toBe('missing')
  })

  it('bounds captured status output', async () => {
    completes(0, 'private-output'.repeat(10_000))
    await expect(runCliSetup('claude-code', 'status', new AbortController().signal)).resolves.toBe('unknown')
  })

  it('does no work for a cancelled action', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(runCliSetup('codex', 'status', controller.signal)).resolves.toBe('cancelled')
    expect(fs.mkdtemp).not.toHaveBeenCalled()
    expect(crossSpawn).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('vendor browser login', () => {
  it.each(['claude-code', 'codex', 'antigravity'] as const)('uses %s native login and leaves the status recheck to its caller', async (provider) => {
    completes(0, 'Private browser URL and one-time code')
    await expect(runCliSetup(provider, 'login', new AbortController().signal)).resolves.toBe('ready')
    expect(vi.mocked(crossSpawn).mock.calls[0]![1]).toEqual(provider === 'claude-code' ? ['auth', 'login'] : ['login'])
    expect(crossSpawn).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not recheck status after a failed login', async () => {
    completes(1, '', 'Private authentication details')
    await expect(runCliSetup('codex', 'login', new AbortController().signal)).resolves.toBe('failed')
    expect(crossSpawn).toHaveBeenCalledTimes(1)
  })

  it('finishes when the login process exits even if a browser keeps inherited pipes open', async () => {
    const child = fakeChild(44125)
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    const kill = vi.spyOn(process, 'kill')
    const running = runCliSetup('codex', 'login', new AbortController().signal)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    Object.assign(child, { exitCode: 0 })
    child.emit('exit', 0)
    await expect(running).resolves.toBe('ready')
    expect(vi.mocked(crossSpawn).mock.calls[0]![2]).toMatchObject({ stdio: ['ignore', 'ignore', 'ignore'] })
    expect(kill).not.toHaveBeenCalled()
  })

  it('cancels a Windows login directly without tree-killing the browser', async () => {
    platform('win32')
    vi.mocked(harnessEnvironment).mockReturnValue({ PATH: 'C:\\synthetic bin', SystemRoot: 'C:\\Windows' })
    vi.mocked(fs.stat).mockResolvedValue({ isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>)
    const child = fakeChild(44123)
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    const controller = new AbortController()
    const result = runCliSetup('codex', 'login', controller.signal)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    controller.abort()
    await expect(result).resolves.toBe('cancelled')
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    expect(execFile).not.toHaveBeenCalled()
    expect(fs.rm).toHaveBeenCalledOnce()
  })

  it('preserves browser descendants when a POSIX login ends or is cancelled', async () => {
    const child = fakeChild(44124)
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      expect(pid).toBe(44124)
      if (signal === 'SIGTERM') { Object.assign(child, { signalCode: 'SIGTERM' }); child.finish(null) }
      return true
    })
    const controller = new AbortController()
    const result = runCliSetup('claude-code', 'login', controller.signal)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    controller.abort()
    await expect(result).resolves.toBe('cancelled')
    expect(kill).toHaveBeenCalledWith(44124, 'SIGTERM')
    expect(kill.mock.calls.every(([pid]) => pid > 0)).toBe(true)
  })
})

describe('explicit CLI installation', () => {
  it('exposes the exact installer sources shown in the confirmation', () => {
    expect(CLI_SETUP_INSTALL_SOURCES).toEqual({
      'claude-code': { darwin: 'https://claude.ai/install.sh', win32: 'Anthropic.ClaudeCode' },
      codex: { darwin: 'https://chatgpt.com/codex/install.sh', win32: 'OpenAI.Codex' },
      antigravity: { darwin: 'https://antigravity.google/cli/install.sh', win32: 'Google.AntigravityCLI' },
    })
  })

  it.each([
    ['claude-code', 'https://claude.ai/install.sh', 'https://downloads.claude.ai/claude-code-releases/bootstrap.sh', 'text/x-sh', '#!/bin/bash\nprintf synthetic\n'],
    ['codex', 'https://chatgpt.com/codex/install.sh', 'https://releases.openai.com/codex/install.sh', 'application/x-sh', '#!/bin/sh\nprintf synthetic\n'],
    ['antigravity', 'https://antigravity.google/cli/install.sh', undefined, 'application/x-sh', '#!/bin/bash\nprintf synthetic\n'],
  ] as const)('stages the official Mac %s installer privately without executing it in this test', async (provider, source, redirect, contentType, script) => {
    if (redirect) fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: redirect } }))
    fetchMock.mockResolvedValueOnce(shellResponse(script, { 'content-type': contentType }))
    completes(0, 'private installation diagnostic')
    await expect(runCliSetup(provider, 'install', new AbortController().signal)).resolves.toBe('installed')
    expect(fetchMock).toHaveBeenNthCalledWith(1, source, expect.objectContaining({ redirect: 'manual', credentials: 'omit', cache: 'no-store', signal: expect.any(AbortSignal) }))
    if (redirect) expect(fetchMock).toHaveBeenNthCalledWith(2, redirect, expect.any(Object))
    const installer = path.join(setupDirectory, 'installer.sh')
    expect(fs.writeFile).toHaveBeenCalledWith(installer, Buffer.from(script), { flag: 'wx', mode: 0o600 })
    expect(crossSpawn).toHaveBeenCalledExactlyOnceWith('/bin/bash', [installer], expect.objectContaining({ cwd: setupDirectory, env: expect.objectContaining({ CODEX_NON_INTERACTIVE: '1' }), shell: false, detached: true, stdio: ['ignore', 'ignore', 'ignore'] }))
    expect(fs.rm).toHaveBeenCalledWith(setupDirectory, { recursive: true, force: true })
  })

  it.each([
    ['claude-code', 'Anthropic.ClaudeCode'],
    ['codex', 'OpenAI.Codex'],
    ['antigravity', 'Google.AntigravityCLI'],
  ] as const)('uses only the fixed WinGet package for %s without executing it in this test', async (provider, packageId) => {
    platform('win32')
    completes(0)
    await expect(runCliSetup(provider, 'install', new AbortController().signal)).resolves.toBe('installed')
    expect(crossSpawn).toHaveBeenCalledExactlyOnceWith(
      'C:\\Users\\Synthetic Person\\AppData\\Local\\Microsoft\\WindowsApps\\winget.exe',
      ['install', '--id', packageId, '--exact', '--source', 'winget', '--scope', 'user', '--no-upgrade', '--silent', '--disable-interactivity'],
      expect.objectContaining({ cwd: setupDirectory, shell: false, detached: false, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'] }),
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(fs.writeFile).not.toHaveBeenCalled()
  })

  it.each([
    'http://releases.openai.com/codex/install.sh',
    'https://untrusted.invalid/codex/install.sh',
    'https://releases.openai.com/other-script.sh',
    'https://user:password@releases.openai.com/codex/install.sh',
    'https://releases.openai.com/codex/install.sh?redirect=elsewhere',
  ])('refuses an installer redirect to %s before requesting it', async (location) => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }))
    await expect(runCliSetup('codex', 'install', new AbortController().signal)).resolves.toBe('failed')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fs.writeFile).not.toHaveBeenCalled()
    expect(crossSpawn).not.toHaveBeenCalled()
  })

  it.each([
    ['error response', () => new Response('private error', { status: 500, headers: { 'content-type': 'text/plain' } })],
    ['HTML content type', () => new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } })],
    ['HTML body', () => shellResponse('<html>login</html>')],
    ['JSON body', () => shellResponse('{"error":"private"}')],
    ['empty response', () => shellResponse('')],
    ['whitespace response', () => shellResponse(' \n\t')],
    ['binary response', () => shellResponse('#!/bin/sh\n\0binary')],
    ['missing shell header', () => shellResponse('not a shell installer')],
    ['oversized declared response', () => shellResponse('#!/bin/sh\ntrue\n', { 'content-length': String(2 * 1024 * 1024 + 1) })],
  ] as const)('refuses a bad installer: %s', async (_name, response) => {
    fetchMock.mockResolvedValueOnce(response())
    await expect(runCliSetup('codex', 'install', new AbortController().signal)).resolves.toBe('failed')
    expect(fs.writeFile).not.toHaveBeenCalled()
    expect(crossSpawn).not.toHaveBeenCalled()
  })

  it('bounds chunked installer downloads and cancels their body', async () => {
    const cancel = vi.fn()
    fetchMock.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)) },
      cancel,
    }), { headers: { 'content-type': 'application/x-sh' } }))
    await expect(runCliSetup('codex', 'install', new AbortController().signal)).resolves.toBe('failed')
    expect(cancel).toHaveBeenCalledOnce()
    expect(crossSpawn).not.toHaveBeenCalled()
  })

  it('bounds redirect loops', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 302, headers: { location: CLI_SETUP_INSTALL_SOURCES.codex.darwin } }))
    await expect(runCliSetup('codex', 'install', new AbortController().signal)).resolves.toBe('failed')
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(crossSpawn).not.toHaveBeenCalled()
  })

  it('returns failure when WinGet needs approval, without accepting licenses or escalating', async () => {
    platform('win32')
    completes(1, '', 'Package source agreements require confirmation')
    await expect(runCliSetup('claude-code', 'install', new AbortController().signal)).resolves.toBe('failed')
    expect(crossSpawn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(vi.mocked(crossSpawn).mock.calls)).not.toMatch(/accept-package-agreements|accept-source-agreements|runas|Bypass/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not fall back to a script or a PATH command when WinGet is absent', async () => {
    platform('win32')
    vi.mocked(crossSpawn).mockImplementationOnce(() => { throw Object.assign(new Error('not installed'), { code: 'ENOENT' }) })
    await expect(runCliSetup('codex', 'install', new AbortController().signal)).resolves.toBe('failed')
    expect(crossSpawn).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['relative-appdata', '\\unqualified-root'])('refuses an unqualified Windows AppData path: %s', async (LOCALAPPDATA) => {
    platform('win32')
    vi.mocked(harnessEnvironment).mockReturnValue({ ...syntheticEnvironment, LOCALAPPDATA })
    await expect(runCliSetup('claude-code', 'install', new AbortController().signal)).resolves.toBe('failed')
    expect(crossSpawn).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not install on an unsupported operating system', async () => {
    platform('linux')
    await expect(runCliSetup('codex', 'install', new AbortController().signal)).resolves.toBe('failed')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(crossSpawn).not.toHaveBeenCalled()
  })
})

describe('setup cancellation and deadlines', () => {
  it('joins Windows installer tree termination before returning cancellation', async () => {
    platform('win32')
    const child = fakeChild(44200)
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    const controller = new AbortController()
    const running = runCliSetup('claude-code', 'install', controller.signal)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    controller.abort()
    await vi.waitFor(() => expect(execFile).toHaveBeenCalledOnce())
    expect(execFile).toHaveBeenCalledWith('C:\\Windows\\System32\\taskkill.exe', ['/PID', '44200', '/T', '/F'], expect.objectContaining({ timeout: 5000, windowsHide: true }), expect.any(Function))
    child.finish(1)
    const settled = vi.fn()
    void running.then(settled)
    await Promise.resolve()
    expect(settled).not.toHaveBeenCalled()
    const finishKill = vi.mocked(execFile).mock.calls[0]![3] as (error: null) => void
    finishKill(null)
    await expect(running).resolves.toBe('cancelled')
    expect(fs.rm).toHaveBeenCalledOnce()
  })

  it.each(['cancelled', 'timeout'])('says that a tool may still run when Windows could not stop it (%s)', async (reason) => {
    vi.useFakeTimers()
    platform('win32')
    vi.mocked(harnessEnvironment).mockReturnValue({ PATH: 'C:\\synthetic bin', SystemRoot: 'C:\\Windows' })
    vi.mocked(fs.stat).mockResolvedValue({ isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>)
    vi.mocked(execFile).mockImplementation(((_file: string, _args: string[], _options: object, done: (error: object) => void) => {
      done(Object.assign(new Error('taskkill'), { code: null }))
    }) as never)
    const child = fakeChild(44202)
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    const controller = new AbortController()
    const running = runCliSetup('codex', 'status', controller.signal)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    if (reason === 'cancelled') controller.abort()
    await vi.advanceTimersByTimeAsync(20_000)
    await expect(running).resolves.toBe('still-running')
    expect(execFile).toHaveBeenCalledTimes(2)
    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
  })

  it('stops an installer without calling it cancelled when Windows has no taskkill', async () => {
    platform('win32')
    vi.mocked(harnessEnvironment).mockReturnValue({ ...syntheticEnvironment, SystemRoot: undefined })
    const child = fakeChild(44204)
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    const controller = new AbortController()
    const running = runCliSetup('codex', 'install', controller.signal)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    controller.abort()
    await expect(running).resolves.toBe('still-running')
    expect(execFile).not.toHaveBeenCalled()
    expect(child.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  })

  it('says that a tool may still run when its output stays open after the stop', async () => {
    vi.useFakeTimers()
    platform('win32')
    vi.mocked(harnessEnvironment).mockReturnValue({ PATH: 'C:\\synthetic bin', SystemRoot: 'C:\\Windows' })
    vi.mocked(fs.stat).mockResolvedValue({ isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>)
    const child = fakeChild(44203)
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    const controller = new AbortController()
    const running = runCliSetup('codex', 'status', controller.signal)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    Object.assign(child, { exitCode: 0 })
    controller.abort()
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(running).resolves.toBe('still-running')
    expect(execFile).not.toHaveBeenCalled()
  })

  it.each([
    ['login', 'timeout', 'timeout'],
    ['login', 'cancelled', 'cancelled'],
    ['install', 'timeout', 'still-running'],
  ] as const)('reports only its own time limit, before the tool has ended (%s, %s)', async (action, reason, answer) => {
    vi.useFakeTimers()
    platform('win32')
    vi.mocked(harnessEnvironment).mockReturnValue({ PATH: 'C:\\synthetic bin', LOCALAPPDATA: syntheticEnvironment.LOCALAPPDATA })
    vi.mocked(fs.stat).mockResolvedValue({ isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>)
    const child = fakeChild(44205)
    vi.mocked(child.kill).mockReturnValue(true)
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    const controller = new AbortController()
    const events: string[] = []
    const running = runCliSetup('codex', action, controller.signal, () => events.push('stopping'))
    void running.then(result => events.push(result))
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(299_000)
    expect(events).toEqual([])
    if (reason === 'cancelled') controller.abort()
    await vi.advanceTimersByTimeAsync(1_100)
    const before = reason === 'timeout' ? ['stopping'] : []
    expect(events).toEqual(before)
    child.finish(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(events).toEqual([...before, answer])
  })

  it('times out a stalled status process and joins its POSIX group', async () => {
    vi.useFakeTimers()
    const child = fakeChild(44201)
    let alive = true
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    const kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      expect(pid).toBe(-44201)
      if (!alive) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
      if (signal === 'SIGTERM') { alive = false; child.finish(null) }
      return true
    })
    const running = runCliSetup('codex', 'status', new AbortController().signal)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(15_001)
    await expect(running).resolves.toBe('timeout')
    expect(kill).toHaveBeenCalledWith(-44201, 'SIGTERM')
    expect(fs.rm).toHaveBeenCalledOnce()
  })

  it('says that a tool may still run when its POSIX group survives', async () => {
    vi.useFakeTimers()
    const child = fakeChild(44205)
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    const kill = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 'SIGTERM') child.finish(null)
      return true
    })
    const controller = new AbortController()
    const running = runCliSetup('codex', 'status', controller.signal)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    controller.abort()
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(running).resolves.toBe('still-running')
    expect(kill).toHaveBeenCalledWith(-44205, 'SIGKILL')
  })

  it('reports a version check that could not be stopped', async () => {
    vi.useFakeTimers()
    const child = fakeChild(44206)
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    vi.mocked(fs.stat).mockRejectedValue(new Error('missing'))
    vi.spyOn(process, 'kill').mockReturnValue(true)
    const controller = new AbortController()
    const stillRunning = vi.fn()
    const version = antigravityVersion(path.resolve('synthetic-agy'), {}, controller.signal, stillRunning)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    controller.abort()
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(version).resolves.toBeUndefined()
    expect(stillRunning).toHaveBeenCalled()
  })

  it('cancels while an installer response body is waiting for another chunk', async () => {
    const cancel = vi.fn()
    const response = new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('#!/bin/bash\n')) },
      cancel,
    }), { headers: { 'content-type': 'application/x-sh' } })
    fetchMock.mockResolvedValueOnce(response)
    const controller = new AbortController()
    const running = runCliSetup('codex', 'install', controller.signal)
    await vi.waitFor(() => expect(response.body!.locked).toBe(true))
    controller.abort()
    await expect(running).resolves.toBe('cancelled')
    expect(cancel).toHaveBeenCalledOnce()
    expect(fs.writeFile).not.toHaveBeenCalled()
    expect(crossSpawn).not.toHaveBeenCalled()
  })

  it('bounds a stalled PATH filesystem check', async () => {
    vi.useFakeTimers()
    vi.mocked(fs.stat).mockImplementation(() => new Promise(() => undefined))
    const running = runCliSetup('codex', 'status', new AbortController().signal)
    await vi.waitFor(() => expect(fs.stat).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(15_001)
    await expect(running).resolves.toBe('timeout')
    expect(crossSpawn).not.toHaveBeenCalled()
    expect(fs.rm).toHaveBeenCalledOnce()
  })

  it('removes a temporary directory that finishes creating after cancellation', async () => {
    let finishCreation: (directory: string) => void = () => undefined
    vi.mocked(fs.mkdtemp).mockImplementation(() => new Promise<string>((resolve) => { finishCreation = resolve }))
    const controller = new AbortController()
    const running = runCliSetup('codex', 'status', controller.signal)
    controller.abort()
    await expect(running).resolves.toBe('cancelled')
    finishCreation(setupDirectory)
    await vi.waitFor(() => expect(fs.rm).toHaveBeenCalledWith(setupDirectory, { recursive: true, force: true }))
    expect(crossSpawn).not.toHaveBeenCalled()
  })

  it('bounds cleanup rather than hanging after a successful status', async () => {
    vi.useFakeTimers()
    completes(0, '{"loggedIn":true}')
    vi.mocked(fs.rm).mockImplementation(() => new Promise(() => undefined))
    const running = runCliSetup('claude-code', 'status', new AbortController().signal)
    await vi.waitFor(() => expect(fs.rm).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(1_501)
    await expect(running).resolves.toBe('ready')
  })

  it.each(['cancelled', 'timeout'] as const)('stops a stalled installer download on %s without spawning', async (outcome) => {
    vi.useFakeTimers()
    fetchMock.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(new Error('private network diagnostic')), { once: true })
    }))
    const controller = new AbortController()
    const running = runCliSetup('codex', 'install', controller.signal)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    if (outcome === 'cancelled') controller.abort()
    else await vi.advanceTimersByTimeAsync(300_001)
    await expect(running).resolves.toBe(outcome)
    expect(crossSpawn).not.toHaveBeenCalled()
    expect(fs.writeFile).not.toHaveBeenCalled()
    expect(fs.rm).toHaveBeenCalledOnce()
  })
})

async function useNativeFixtures() {
  Object.defineProperty(process, 'platform', originalPlatform)
  const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const actualSpawn = await vi.importActual<{ default: typeof crossSpawn }>('cross-spawn')
  const actualChildProcess = await vi.importActual<typeof import('node:child_process')>('node:child_process')
  vi.mocked(fs.access).mockImplementation(actualFs.access)
  vi.mocked(fs.chmod).mockImplementation(actualFs.chmod)
  vi.mocked(fs.mkdtemp).mockImplementation(actualFs.mkdtemp)
  vi.mocked(fs.rm).mockImplementation(actualFs.rm)
  vi.mocked(fs.stat).mockImplementation(actualFs.stat)
  vi.mocked(fs.writeFile).mockImplementation(actualFs.writeFile)
  vi.mocked(crossSpawn).mockImplementation(actualSpawn.default)
  vi.mocked(execFile).mockImplementation(actualChildProcess.execFile)
  return actualFs
}

async function removeWithSetupDirectories(actualFs: typeof fs, directory: string) {
  const setupDirectories = await Promise.all(vi.mocked(fs.mkdtemp).mock.results.map(({ value }) => value))
  for (const used of [directory, ...setupDirectories]) await actualFs.rm(used, { recursive: true, force: true, maxRetries: 10 })
}

async function writeSyntheticStatusCli(directory: string, source: string, name = 'claude') {
  const actualFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const program = path.join(directory, 'synthetic provider.cjs')
  await actualFs.writeFile(program, source)
  if (process.platform === 'win32') {
    await actualFs.writeFile(path.join(directory, `${name}.cmd`), `@echo off\r\n"${process.execPath}" "%~dp0synthetic provider.cjs" %*\r\n`)
  } else {
    const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`
    await actualFs.writeFile(path.join(directory, name), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(program)} "$@"\n`, { mode: 0o700 })
  }
}

describe('synthetic native status processes', () => {
  it('runs a disposable status CLI from a path with spaces and removes its empty private cwd', async () => {
    const actualFs = await useNativeFixtures()
    const directory = await actualFs.mkdtemp(path.join(os.tmpdir(), 'eido setup fixture '))
    const record = path.join(directory, 'record.json')
    await writeSyntheticStatusCli(directory, [
      "const fs=require('node:fs')",
      `fs.writeFileSync(${JSON.stringify(record)},JSON.stringify({cwd:process.cwd(),files:fs.readdirSync(process.cwd()),args:process.argv.slice(2)}))`,
      "process.stdout.write(JSON.stringify({loggedIn:true})+'\\n')",
    ].join(';'))
    vi.mocked(harnessEnvironment).mockReturnValue({ ...process.env, PATH: directory })
    try {
      await expect(runCliSetup('claude-code', 'status', new AbortController().signal)).resolves.toBe('ready')
      const observed = JSON.parse(await actualFs.readFile(record, 'utf8'))
      expect(observed.args).toEqual(['auth', 'status', '--json'])
      expect(observed.files).toEqual([])
      expect(observed.cwd).not.toBe(process.cwd())
      expect(observed.cwd).not.toBe(directory)
      await expect(actualFs.stat(observed.cwd)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(fetchMock).not.toHaveBeenCalled()
      if (process.platform === 'win32') expect(vi.mocked(crossSpawn).mock.calls[0]![0]).toBe(path.join(directory, 'claude.cmd'))
    } finally { await actualFs.rm(directory, { recursive: true, force: true }) }
  })

  it.each(process.platform === 'win32' ? ['quick', 'slow'] : ['quick'])('cancels and joins a SIGTERM-resistant status CLI and its helper when taskkill is %s', async (speed) => {
    const actualFs = await useNativeFixtures()
    if (speed === 'slow') {
      const native = await vi.importActual<typeof import('node:child_process')>('node:child_process')
      const slowTaskkill = (program: string, args: string[], options: object, done: () => void) => native.execFile(process.execPath, [
        '-e', `setTimeout(() => require('node:child_process').spawnSync(${JSON.stringify(program)}, ${JSON.stringify(args)}, { windowsHide: true }), 1600)`,
      ], options, done)
      vi.mocked(execFile).mockImplementation(slowTaskkill as typeof native.execFile)
    }
    const directory = await actualFs.mkdtemp(path.join(os.tmpdir(), 'eido setup cancel '))
    const record = path.join(directory, 'processes.json')
    await writeSyntheticStatusCli(directory, [
      "const fs=require('node:fs')",
      "const {spawn}=require('node:child_process')",
      "process.on('SIGTERM',()=>{})",
      "const helper=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'})",
      `fs.writeFileSync(${JSON.stringify(record)},JSON.stringify({pid:process.pid,helperPid:helper.pid}))`,
      'setInterval(()=>{},1000)',
    ].join(';'))
    vi.mocked(harnessEnvironment).mockReturnValue({ ...process.env, PATH: directory })
    const controller = new AbortController()
    const running = runCliSetup('claude-code', 'status', controller.signal)
    let owned: { pid: number; helperPid: number } | undefined
    try {
      await vi.waitFor(async () => {
        owned = JSON.parse(await actualFs.readFile(record, 'utf8'))
        expect(owned?.helperPid).toBeGreaterThan(0)
      }, { timeout: 15_000 })
      controller.abort()
      await expect(running).resolves.toBe('cancelled')
      await vi.waitFor(() => {
        expect(() => process.kill(owned!.pid, 0)).toThrow()
        expect(() => process.kill(owned!.helperPid, 0)).toThrow()
      })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      controller.abort()
      await running
      for (const pid of owned ? [owned.pid, owned.helperPid] : []) { try { process.kill(pid, 'SIGKILL') } catch { } }
      await removeWithSetupDirectories(actualFs, directory)
    }
  }, 40_000)
})

it.skipIf(process.platform !== 'win32').each(['one .cmd starter', 'a .cmd starter in another one'])('cancels a sign-in behind %s and leaves its browser open', async (starters) => {
  const actualFs = await useNativeFixtures()
  const directory = await actualFs.mkdtemp(path.join(os.tmpdir(), 'eido setup login '))
  const record = path.join(directory, 'processes.json')
  await writeSyntheticStatusCli(directory, [
    "const {spawn}=require('node:child_process')",
    "const browser=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',detached:true,windowsHide:true})",
    `require('node:fs').writeFileSync(${JSON.stringify(record)},JSON.stringify({pid:process.pid,browserPid:browser.pid}))`,
    'setInterval(()=>{},1000)',
  ].join(';'), starters === 'one .cmd starter' ? 'codex' : 'inner')
  if (starters !== 'one .cmd starter') {
    await actualFs.writeFile(path.join(directory, 'codex.cmd'), '@echo off\r\n"%ComSpec%" /d /s /c ""%~dp0inner.cmd" %*"\r\n')
  }
  vi.mocked(harnessEnvironment).mockReturnValue({ ...process.env, PATH: directory })
  const controller = new AbortController()
  const running = runCliSetup('codex', 'login', controller.signal)
  let owned: { pid: number; browserPid: number } | undefined
  try {
    await vi.waitFor(async () => {
      owned = JSON.parse(await actualFs.readFile(record, 'utf8'))
      expect(owned?.browserPid).toBeGreaterThan(0)
    }, { timeout: 15_000 })
    controller.abort()
    await expect(running).resolves.toBe('cancelled')
    expect(() => process.kill(owned!.pid, 0)).toThrow()
    expect(process.kill(owned!.browserPid, 0)).toBe(true)
  } finally {
    controller.abort()
    await running
    for (const pid of owned ? [owned.pid, owned.browserPid] : []) { try { process.kill(pid, 'SIGKILL') } catch { } }
    await removeWithSetupDirectories(actualFs, directory)
  }
}, 60_000)

it.each([
  ['login', 'ready'],
  ['install', 'installed'],
] as const)('does not call a finished %s failed when its folder is still in use', async (action, answer) => {
  platform('win32')
  vi.mocked(harnessEnvironment).mockReturnValue({ ...syntheticEnvironment, PATH: 'C:\\synthetic bin' })
  vi.mocked(fs.stat).mockResolvedValue({ isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>)
  vi.mocked(fs.rm).mockRejectedValue(Object.assign(new Error('in use'), { code: 'EBUSY' }))
  completes()
  await expect(runCliSetup('codex', action, new AbortController().signal)).resolves.toBe(answer)
  expect(fs.rm).toHaveBeenCalledOnce()
})

describe('updating an installed AI tool', () => {
  const commands = () => vi.mocked(crossSpawn).mock.calls.map(([command, args]) => [path.win32.basename(path.posix.basename(command)), ...args as string[]].slice(0, 2).join(' '))

  it.each([
    ['claude-code', 0, '2', 'ready'], ['codex', 1, '2', 'ready'],
    ['codex', 0, '1', 'unchanged'], ['antigravity', 1, '1', 'failed'], ['antigravity', 0, '', 'unchanged'],
  ] as const)('believes the version and not the updater (%s, exit %i, version %s)', async (provider, code, after, answer) => {
    completes(0, '1')
    completes(code)
    completes(after ? 0 : 1, after)
    await expect(runCliSetup(provider, 'update', new AbortController().signal)).resolves.toBe(answer)
    const name = { 'claude-code': 'claude', codex: 'codex', antigravity: 'agy' }[provider]
    expect(commands()).toEqual([name + ' --version', name + ' update', name + ' --version'])
  })

  it.each([
    ['claude-code', 'WinGet\\Links', true], ['codex', 'WinGet\\Links', true], ['claude-code', 'Other', false], ['antigravity', 'WinGet\\Links', false],
  ] as const)('asks WinGet only for a Claude Code or Codex that WinGet installed (%s in %s)', async (provider, folder, asks) => {
    platform('win32')
    vi.mocked(harnessEnvironment).mockReturnValue({ PATH: 'C:\\synthetic\\Microsoft\\' + folder, LOCALAPPDATA: syntheticEnvironment.LOCALAPPDATA })
    vi.mocked(fs.stat).mockResolvedValue({ isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>)
    completes(0, '1')
    completes(0)
    completes(0, '1')
    if (asks) { completes(0); completes(0, '2') }
    await expect(runCliSetup(provider, 'update', new AbortController().signal)).resolves.toBe(asks ? 'ready' : 'unchanged')
    expect(vi.mocked(crossSpawn).mock.calls.some(([command]) => command.endsWith('winget.exe'))).toBe(asks)
    if (asks) expect(vi.mocked(crossSpawn).mock.calls[3]?.[1]).toEqual(['upgrade', '--id', CLI_SETUP_INSTALL_SOURCES[provider].win32, '--exact', '--source', 'winget', '--silent', '--disable-interactivity'])
  })

  it.each([[0, 'ready'], [1, 'failed']] as const)('believes the updater when the old version is unknown (exit %i)', async (code, answer) => {
    completes(1)
    completes(code)
    completes(0, '2')
    await expect(runCliSetup('codex', 'update', new AbortController().signal)).resolves.toBe(answer)
  })

  it.each([[0, 'ready'], [1, 'unchanged']] as const)('believes WinGet and not the updater when the old version is unknown (exit %i)', async (code, answer) => {
    platform('win32')
    vi.mocked(harnessEnvironment).mockReturnValue({ PATH: 'C:\\synthetic\\Microsoft\\WinGet\\Links', LOCALAPPDATA: syntheticEnvironment.LOCALAPPDATA })
    vi.mocked(fs.stat).mockResolvedValue({ isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>)
    completes(1)
    completes(0)
    completes(code)
    completes(0, '2')
    await expect(runCliSetup('codex', 'update', new AbortController().signal)).resolves.toBe(answer)
  })

  it('updates a tool that does not tell its version within 15 seconds', async () => {
    vi.useFakeTimers()
    vi.mocked(crossSpawn).mockReturnValueOnce(fakeChild())
    completes(0)
    completes(0, '2')
    const running = runCliSetup('codex', 'update', new AbortController().signal)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(14_000)
    expect(crossSpawn).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(commands()).toEqual(['codex --version', 'codex update', 'codex --version'])
    await running
  })

  it('stops an updater after ten minutes and not before', async () => {
    vi.useFakeTimers()
    completes(0, '1')
    vi.mocked(crossSpawn).mockReturnValueOnce(fakeChild())
    const stopping = vi.fn()
    const running = runCliSetup('codex', 'update', new AbortController().signal, stopping)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledTimes(2))
    await vi.advanceTimersByTimeAsync(590_000)
    expect(stopping).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(stopping).toHaveBeenCalledOnce()
    await expect(running).resolves.toBe('still-running')
  })

  it('does not install a tool that is missing', async () => {
    vi.mocked(fs.stat).mockRejectedValue(new Error('missing'))
    await expect(runCliSetup('codex', 'update', new AbortController().signal)).resolves.toBe('missing')
    expect(crossSpawn).not.toHaveBeenCalled()
  })
})

describe('model lists from an installed AI tool', () => {
  const ask = (provider: Parameters<typeof listCliModels>[0], stdout: string, code = 0) => {
    const child = Object.assign(completes(code, stdout), { stdin: new PassThrough() })
    let sent = ''
    child.stdin.on('data', chunk => { sent += String(chunk) })
    return listCliModels(provider, new AbortController().signal).then(models => ({ models, sent, args: vi.mocked(crossSpawn).mock.calls[0]?.[1] }))
  }

  it('reads each tool’s own list without sending a prompt', async () => {
    const claude = await ask('claude-code', JSON.stringify({ type: 'control_response', response: { response: { models: [{ value: 'opus', displayName: 'Opus' }] } } }) + '\n')
    expect(claude.models).toEqual([{ id: 'opus', name: 'Opus' }])
    expect(JSON.parse(claude.sent)).toMatchObject({ type: 'control_request', request: { subtype: 'initialize' } })
    expect(claude.args).toEqual(expect.arrayContaining(['--safe-mode', '--no-session-persistence']))
    vi.mocked(crossSpawn).mockClear()
    const codex = await ask('codex', 'noise\n' + JSON.stringify({ id: 2, result: { data: [{ id: 'gpt', displayName: 'GPT' }, { id: 'old', hidden: true }] } }) + '\n')
    expect(codex.models).toEqual([{ id: 'gpt', name: 'GPT' }])
    expect(codex.sent).not.toMatch(/turn|thread/)
    vi.mocked(crossSpawn).mockClear()
    const agy = await ask('antigravity', 'Models\ngemini-low\tGemini (Low)\n')
    expect(agy.models).toEqual([{ id: 'gemini-low', name: 'Gemini (Low)' }])
    expect(agy.args).toEqual(['models'])
  })

  it.each(['win32', 'darwin'] as const)('stops a tool that answered and waits for more input (%s)', async (system) => {
    platform(system)
    if (system === 'win32') {
      vi.mocked(harnessEnvironment).mockReturnValue({ PATH: 'C:\\synthetic bin', SystemRoot: 'C:\\Windows' })
      vi.mocked(fs.stat).mockResolvedValue({ isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>)
    }
    const child = Object.assign(fakeChild(44300), { stdin: new PassThrough() })
    vi.mocked(crossSpawn).mockReturnValueOnce(child)
    vi.mocked(execFile).mockImplementation(((_file: string, _args: string[], _options: object, done: (error: null) => void) => { child.finish(1); done(null) }) as never)
    let alive = true
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (!alive) throw Object.assign(new Error('gone'), { code: 'ESRCH' })
      alive = false; child.finish(null)
      return true
    })
    const listing = listCliModels('codex', new AbortController().signal)
    await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
    child.stdout.write(JSON.stringify({ id: 2, result: { data: [{ id: 'gpt', displayName: 'GPT' }] } }) + '\n')
    await expect(listing).resolves.toEqual([{ id: 'gpt', name: 'GPT' }])
    if (system === 'win32') expect(execFile).toHaveBeenCalledWith(expect.stringContaining('taskkill'), ['/PID', '44300', '/T', '/F'], expect.anything(), expect.any(Function))
    else expect(kill).toHaveBeenCalledWith(-44300, 'SIGTERM')
    expect(child.stdin.destroyed).toBe(true)
  })

  it('gives up on a tool that never answers or answers without end', async () => {
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    try {
      for (const flood of [true, false]) {
        vi.mocked(crossSpawn).mockClear()
        const child = Object.assign(fakeChild(), { stdin: new PassThrough() })
        vi.mocked(crossSpawn).mockReturnValueOnce(child)
        const listing = listCliModels('codex', new AbortController().signal)
        await vi.waitFor(() => expect(crossSpawn).toHaveBeenCalledOnce())
        if (flood) child.stdout.write('x'.repeat(1024 * 1024 + 1))
        else deadline.abort()
        await expect(listing).resolves.toEqual([])
      }
      expect(timeout).toHaveBeenCalledWith(20_000)
    } finally { timeout.mockRestore() }
  })

  it('returns nothing for a failure, an unexpected answer or a missing tool', async () => {
    expect((await ask('antigravity', 'x\tX\n', 1)).models).toEqual([])
    expect((await ask('codex', JSON.stringify({ id: 2, result: { data: 'none' } }) + '\n')).models).toEqual([])
    vi.mocked(fs.stat).mockRejectedValue(new Error('missing'))
    expect(await listCliModels('codex', new AbortController().signal)).toEqual([])
  })
})
