import { once } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createProfileGatewayFailureResponse,
  type ProfileGatewayRequest,
} from '../src/persistence/profileAgentGateway'
import { profileServiceFailure } from '../src/persistence/profileServiceContract'
import { runEidoCliSeaEntry } from './eidoCliSeaEntry'
import type { StandaloneEidoCliOptions } from './eidoCliStandalone'
import { resolveProfileInstallation } from './profileInstallation'
import { createProfileLiveGatewayLocator } from './profileLiveGatewayLocator'
import { asPromise } from '../src/shared/asPromise.test-helper'
import * as locatorStore from './profileLiveGatewayLocatorStore'
import { createProfileLiveGatewayReady, encodeProfileLiveGatewayFrame } from './profileLiveGatewayProtocol'
import { ProfileLiveGatewayStreamReader } from './profileLiveGatewayStream'
import {
  classifyProfileLiveGatewayAbsent,
  classifyProfileLiveGatewayServed,
  classifyProfileLiveGatewayUnavailable,
  type ProfileLiveGatewayClient,
} from './profileLiveGatewayTransport'

const prepareProfileLiveGatewayDirectory = asPromise(locatorStore.prepareProfileLiveGatewayDirectory)
const publishProfileLiveGatewayLocator = asPromise(locatorStore.publishProfileLiveGatewayLocator)

let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'eido-profile-proof-')))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

function call(id: number) {
  return JSON.stringify({
    jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'record.get', arguments: { recordId: 'card-1' } },
  }) + '\n'
}

function cli(argv: string[], input = '') {
  const invoke = vi.fn<ProfileLiveGatewayClient['invoke']>()
  const runHeadlessRaw = vi.fn<NonNullable<StandaloneEidoCliOptions['runHeadlessRaw']>>()
  let requestId = 0
  let stdout = ''
  let stderr = ''
  const options = {
    argv,
    environment: { HOME: root, APPDATA: root },
    homeDirectory: root,
    platform: 'darwin' as const,
    executablePath: join(root, 'Contents', 'Resources', 'bin', 'eido'),
    stdin: Readable.from([input]),
    stdout: new PassThrough().on('data', (chunk) => { stdout += chunk.toString() }),
    stderr: new PassThrough().on('data', (chunk) => { stderr += chunk.toString() }),
    createRequestId: () => `request-${++requestId}`,
    createSessionId: vi.fn(() => 'one-session'),
    liveClient: { invoke },
    runHeadlessRaw,
    appVersion: '1.2.3',
  }
  return { options, invoke, runHeadlessRaw, stdout: () => stdout, stderr: () => stderr }
}

describe('standalone eido mcp', () => {
  it.each(['--help', '-h'])('prints copyable stdio config on %s without starting a server', async (flag) => {
    const command = cli(['mcp', flag], call(1))
    await expect(runEidoCliSeaEntry(command.options)).resolves.toBe(0)
    expect(command.stderr()).toBe('')
    const help = command.stdout()
    expect(help).toContain('eido mcp')
    for (const text of ['--agent-client', '--agent-session', '--eido-profile-proof-root=', 'Claude Code', 'Codex', 'Cursor']) {
      expect(help).toContain(text)
    }
    expect(help).toContain('codex mcp add eido -- eido mcp')
    expect(help).toContain('agy mcp add eido -- eido mcp')
    expect(help).not.toMatch(/\u2014/)
    expect(JSON.parse(help.split('\n').find((line) => line.startsWith('{'))!)).toEqual({
      mcpServers: { eido: { command: 'eido', args: ['mcp'] } },
    })
    expect(command.invoke).not.toHaveBeenCalled()
  })

  it.each([
    ['--unknown'], ['extra'], ['--help', '--bad'], ['--agent-session'],
    ['--agent-client', '--other'], ['--agent-client', 'one', '--agent-client', 'two'],
    ['--agent-session', 'bad\nid'], ['--agent-client', 'x'.repeat(129)],
    ['--eido-profile-proof-root='], ['--eido-profile-proof-root=relative'],
    ['--profile-root', 'untrusted'], ['--app', 'untrusted'],
  ])('rejects invalid arguments %s before reading stdin', async (...args) => {
    const command = cli(['mcp', ...args], call(1))
    await expect(runEidoCliSeaEntry(command.options)).resolves.toBe(2)
    expect(command.stdout()).toBe('')
    expect(command.stderr()).toMatch(/^eido mcp: .+eido mcp --help\.\n$/)
    if (args[0] === '--unknown') expect(command.stderr()).toContain('--unknown')
    expect(command.invoke).not.toHaveBeenCalled()
    expect(command.runHeadlessRaw).not.toHaveBeenCalled()
  })

  it.each([['idea', 'list'], ['mcp']])('leaves an agent in a Card to the tools for its own Board (%s)', async (...argv) => {
    const command = cli(argv)
    command.options.environment = { ...command.options.environment, EIDO_BOARD_RUN: '1' } as typeof command.options.environment
    expect(await runEidoCliSeaEntry(command.options)).toBe(3)
    expect(command.stderr()).toContain('eido_board')
    expect(command.stdout()).toBe('')
    expect(command.invoke).not.toHaveBeenCalled()
  })

  it('dispatches normal CLI commands unchanged', async () => {
    const command = cli(['--version'])
    await expect(runEidoCliSeaEntry(command.options)).resolves.toBe(0)
    expect(command.stdout()).toBe('eido 1.2.3\n')
    expect(command.stderr()).toBe('')
  })

  it('keeps a stable identity and emits only correlated MCP results across route changes', async () => {
    const command = cli(['mcp'], call(1) + call(2) + call(3) + call(4))
    const identity = { client: 'eido-mcp', sessionId: 'one-session' }
    const error = createProfileGatewayFailureResponse('request-1', profileServiceFailure('not-found'))
    const local = createProfileGatewayFailureResponse('request-2', profileServiceFailure('conflict', {
      currentRevision: 12,
    }))
    const success = {
      version: 1, ok: true, requestId: 'request-4',
      result: { revision: 12, profileId: 'synthetic', items: [], truncated: false },
    } as const
    command.invoke
      .mockResolvedValueOnce(classifyProfileLiveGatewayServed(error))
      .mockResolvedValueOnce(classifyProfileLiveGatewayAbsent('endpoint-not-found'))
      .mockResolvedValueOnce(classifyProfileLiveGatewayUnavailable('disconnected', 'unknown'))
      .mockResolvedValueOnce(classifyProfileLiveGatewayServed(success))
    let forwarded = ''
    command.runHeadlessRaw.mockImplementation(async (io) => {
      for await (const chunk of io.stdin) forwarded += Buffer.from(chunk).toString()
      await io.stdout.write(JSON.stringify(local) + '\n')
      await io.stderr.write('synthetic child diagnostic\n')
      return 4
    })
    const listeners = ['SIGINT', 'SIGTERM'].map((name) => process.listenerCount(name))
    await expect(runEidoCliSeaEntry(command.options)).resolves.toBe(0)
    expect(['SIGINT', 'SIGTERM'].map((name) => process.listenerCount(name))).toEqual(listeners)
    expect(command.options.createSessionId).toHaveBeenCalledTimes(1)
    expect(command.invoke.mock.calls.map(([, actor]) => actor)).toEqual(Array(4).fill(identity))
    expect(command.runHeadlessRaw).toHaveBeenCalledExactlyOnceWith(expect.anything(), identity)
    expect(JSON.parse(forwarded)).toEqual({
      version: 1, requestId: 'request-2', operation: 'record.get', params: { recordId: 'card-1' },
    })
    expect(command.stderr()).toBe('')
    expect(command.stdout()[0]).toBe('{')
    const messages = command.stdout().trimEnd().split('\n').map((line) => JSON.parse(line))
    expect(messages.map(({ id }) => id)).toEqual([1, 2, 3, 4])
    expect(messages.map(({ result }) => result.structuredContent)).toEqual([
      error, local, createProfileGatewayFailureResponse('request-3', profileServiceFailure('internal')), success,
    ])
  })

  it('uses identity flags over environment defaults on the live transport', async () => {
    const command = cli(['mcp', '--agent-client', 'client', '--agent-session', 'session'], call(1))
    command.invoke.mockResolvedValue(classifyProfileLiveGatewayUnavailable('token-rejected', 'none'))
    await runEidoCliSeaEntry({
      ...command.options,
      environment: { EIDO_AGENT_CLIENT: 'other', EIDO_AGENT_SESSION_ID: 'other' },
    })
    expect(command.invoke).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      client: 'client', sessionId: 'session',
    })
    expect(command.runHeadlessRaw).not.toHaveBeenCalled()
  })

  it.each([
    'not JSON',
    '{"ok":true,"version":1,"requestId":"wrong","result":{}}',
    '{"ok":true,"version":1,"requestId":"request-1","result":"malformed"}',
    '{"ok":false,"version":1,"requestId":"request-1","error":{}}',
    '{"ok":true,"version":1,"requestId":"request-1","result":{},"cli":{}}',
  ])(
    'contains malformed or unrelated child output (%s)',
    async (output) => {
      const command = cli(['mcp'], call(1))
      command.invoke.mockResolvedValue(classifyProfileLiveGatewayAbsent('locator-not-found'))
      command.runHeadlessRaw.mockImplementation(async (io) => {
        await io.stdout.write(output)
        return 0
      })
      await expect(runEidoCliSeaEntry(command.options)).resolves.toBe(0)
      expect(JSON.parse(command.stdout()).result.structuredContent).toEqual(
        createProfileGatewayFailureResponse('request-1', profileServiceFailure('internal')),
      )
    },
  )

  it('refuses a proof directory nested below a direct temp child', async () => {
    const nested = join(root, 'eido-profile-proof-nested')
    await mkdir(nested)
    const command = cli(['mcp', `--eido-profile-proof-root=${nested}`], call(1))
    await expect(runEidoCliSeaEntry(command.options)).resolves.toBe(2)
    expect(command.invoke).not.toHaveBeenCalled()
    expect(command.runHeadlessRaw).not.toHaveBeenCalled()
  })

  it.runIf(process.platform !== 'win32')('routes MCP and CLI through the same live socket under a symlinked temp directory', async () => {
    const scratch = await mkdtemp('/tmp/eido-link-')
    const alias = join(scratch, 'tmp')
    const proofRoot = join(alias, 'eido-profile-proof-live')
    const installation = resolveProfileInstallation({ appData: root, proofRoot })
    const locator = createProfileLiveGatewayLocator(installation, 'darwin', '01'.repeat(16), 'ab'.repeat(32))
    const requests: unknown[] = []
    const frame = (value: unknown) => {
      const encoded = encodeProfileLiveGatewayFrame(value, 4096)
      if (!encoded.ok) throw new Error('Invalid test frame')
      return encoded.value
    }
    const server = createServer(async socket => {
      const reader = new ProfileLiveGatewayStreamReader(socket, { maxPayloadBytes: 4096 })
      const hello = await reader.read()
      if (hello?.kind !== 'frame') return socket.destroy()
      socket.write(frame(createProfileLiveGatewayReady(locator.generation)))
      const message = await reader.read()
      if (message?.kind !== 'frame') return socket.destroy()
      const request = JSON.parse(Buffer.from(message.frame.subarray(4)).toString())
      requests.push(request)
      socket.end(frame({ version: 1, ok: true, requestId: request.requestId, result: { revision: 42 } }))
    })
    try {
      await mkdir(join(scratch, 'private'))
      await symlink(join(scratch, 'private'), alias)
      vi.stubEnv('TMPDIR', alias)
      await mkdir(proofRoot)
      expect(await realpath(proofRoot)).not.toBe(proofRoot)
      await prepareProfileLiveGatewayDirectory(installation, 'darwin')
      server.listen(locator.endpoint)
      await once(server, 'listening')
      await publishProfileLiveGatewayLocator(installation, 'darwin', locator)
      const flag = `--eido-profile-proof-root=${proofRoot}`
      const mcp = cli(['mcp', flag], JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'profile.status', arguments: {} },
      }) + '\n')
      const status = cli(['status', flag])
      const bin = dirname(mcp.options.executablePath)
      await mkdir(bin, { recursive: true })
      await writeFile(join(bin, 'eido-profile-live-gateway-helper'), `#!${process.execPath}
const socket = require('node:net').connect(process.argv[3])
process.stdin.pipe(socket).pipe(process.stdout)
`, { mode: 0o700 })
      for (const command of [status, mcp]) {
        await expect(runEidoCliSeaEntry({ ...command.options, liveClient: undefined })).resolves.toBe(0)
        expect(command.runHeadlessRaw).not.toHaveBeenCalled()
        expect(command.stderr()).toBe('')
      }
      const { cli: route, ...response } = JSON.parse(status.stdout())
      expect(route).toMatchObject({ servedBy: 'live' })
      expect(response).toMatchObject({ ok: true, result: { revision: 42 } })
      expect(JSON.parse(mcp.stdout()).result.structuredContent).toEqual(response)
      expect(requests).toEqual(Array(2).fill(expect.objectContaining({ operation: 'profile.status' })))
    } finally {
      vi.unstubAllEnvs()
      server.close()
      await rm(scratch, { recursive: true, force: true })
    }
  })

  it.runIf(process.platform !== 'win32')('spawns the packaged JSON fallback with a disposable proof root', async () => {
    const command = cli(['mcp', `--eido-profile-proof-root=${root}`], call(1))
    const macOS = join(root, 'Contents', 'MacOS')
    await mkdir(macOS, { recursive: true })
    const request: ProfileGatewayRequest = {
      version: 1, requestId: 'request-1', operation: 'record.get', params: { recordId: 'card-1' },
    }
    const response = createProfileGatewayFailureResponse(request.requestId, profileServiceFailure('not-found'))
    await writeFile(join(macOS, 'Eido'), `#!${process.execPath}
const assert = require('node:assert/strict')
assert.deepEqual(process.argv.slice(2), ['--eido-profile-json', ${JSON.stringify(command.options.argv[1])}])
assert.equal(process.env.EIDO_AGENT_CLIENT, 'from-env')
assert.equal(process.env.EIDO_AGENT_SESSION_ID, 'from-session')
assert.deepEqual(JSON.parse(require('node:fs').readFileSync(0, 'utf8')), ${JSON.stringify(request)})
process.stderr.write('synthetic diagnostic\\n')
process.stdout.write(${JSON.stringify(JSON.stringify(response) + '\n')})
process.exitCode = 6
`, { mode: 0o700 })
    await expect(runEidoCliSeaEntry({
      ...command.options,
      environment: { HOME: root, EIDO_AGENT_CLIENT: 'from-env', EIDO_AGENT_SESSION_ID: 'from-session' },
      liveClient: undefined,
      runHeadlessRaw: undefined,
    })).resolves.toBe(0)
    expect(command.stderr()).toBe('')
    expect(JSON.parse(command.stdout()).result).toMatchObject({ isError: true, structuredContent: response })
  })
})
