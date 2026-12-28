import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { createProfileGatewayFailureResponse, type ProfileGatewayResponse } from '../src/persistence/profileAgentGateway'
import { profileServiceFailure } from '../src/persistence/profileServiceContract'
import {
  createStandaloneHeadlessEnvironment,
  runStandaloneEidoCli,
  routeStandaloneRequest,
} from './eidoCliStandalone'
import type { ProfileLiveGatewayClient } from './profileLiveGatewayTransport'
import {
  PROFILE_JSON_CLI_LIMITS,
  runProfileJsonCli,
} from './profileJsonCli'

vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>()
  return { ...original, spawn: vi.fn(original.spawn) }
})

const request = {
  version: 1 as const,
  requestId: 'standalone-request',
  operation: 'profile.status' as const,
  params: Object.freeze({}),
}
const response = {
  version: 1 as const,
  requestId: request.requestId,
  ok: true as const,
  result: { revision: 4 },
} as unknown as ProfileGatewayResponse
const identity = { client: 'codex', sessionId: 'codex-process-1' }
const runSubmitRequest = {
  version: 1 as const,
  requestId: 'standalone-run-submit',
  operation: 'run.submit' as const,
  params: Object.freeze({ ideaId: 'idea-live', targetCardId: 'ask-live' }),
}

describe('standalone eido live-first routing', () => {
  it('returns a live response without starting Electron', async () => {
    const invokeHeadless = vi.fn()
    const liveClient: ProfileLiveGatewayClient = {
      invoke: vi.fn(async () => ({ state: 'served' as const, response })),
    }

    await expect(routeStandaloneRequest(
      liveClient,
      request,
      identity,
      invokeHeadless,
    )).resolves.toEqual({ response, servedBy: 'live', live: { state: 'served' } })
    expect(invokeHeadless).not.toHaveBeenCalled()
  })

  it('starts headless Electron only after confirmed pre-admission absence', async () => {
    const headlessResponse = { ...response, requestId: request.requestId }
    const invokeHeadless = vi.fn(async () => headlessResponse)
    const absent: ProfileLiveGatewayClient = {
      invoke: vi.fn(async () => ({
        state: 'absent' as const,
        reason: 'locator-not-found' as const,
        admission: 'none' as const,
        fallback: 'headless' as const,
      })),
    }

    await expect(routeStandaloneRequest(
      absent,
      request,
      identity,
      invokeHeadless,
    )).resolves.toEqual({
      response: headlessResponse,
      servedBy: 'headless',
      live: {
        state: 'absent',
        reason: 'locator-not-found',
        admission: 'none',
        fallback: 'headless',
      },
    })
    expect(invokeHeadless).toHaveBeenCalledWith(request, identity)

    invokeHeadless.mockClear()
    const ambiguous: ProfileLiveGatewayClient = {
      invoke: vi.fn(async () => ({
        state: 'unavailable' as const,
        reason: 'disconnected' as const,
        admission: 'unknown' as const,
        fallback: 'forbidden' as const,
      })),
    }
    await expect(routeStandaloneRequest(
      ambiguous,
      request,
      identity,
      invokeHeadless,
    )).resolves.toMatchObject({
      servedBy: 'live',
      live: {
        state: 'unavailable',
        reason: 'disconnected',
        admission: 'unknown',
        fallback: 'forbidden',
      },
      response: { requestId: request.requestId, ok: false, error: { code: 'internal' } },
    })
    expect(invokeHeadless).not.toHaveBeenCalled()
  })

  it('returns live-app-required for an absent app run without starting headless Electron', async () => {
    const invokeHeadless = vi.fn()
    const liveClient: ProfileLiveGatewayClient = {
      invoke: vi.fn(async () => ({
        state: 'absent' as const,
        reason: 'locator-not-found' as const,
        admission: 'none' as const,
        fallback: 'headless' as const,
      })),
    }

    await expect(routeStandaloneRequest(
      liveClient,
      runSubmitRequest,
      identity,
      invokeHeadless,
    )).resolves.toMatchObject({
      servedBy: 'live',
      live: {
        state: 'absent',
        fallback: 'forbidden',
      },
      response: {
        ok: false,
        error: {
          code: 'busy',
          reason: 'live-app-required',
          retryable: true,
        },
      },
    })
    expect(invokeHeadless).not.toHaveBeenCalled()
  })

  it('marks post-admission run submit loss as non-retryable outcome-unknown', async () => {
    const invokeHeadless = vi.fn()
    const liveClient: ProfileLiveGatewayClient = {
      invoke: vi.fn(async () => ({
        state: 'unavailable' as const,
        reason: 'disconnected' as const,
        admission: 'unknown' as const,
        fallback: 'forbidden' as const,
      })),
    }

    await expect(routeStandaloneRequest(
      liveClient,
      runSubmitRequest,
      identity,
      invokeHeadless,
    )).resolves.toMatchObject({
      servedBy: 'live',
      response: {
        ok: false,
        error: {
          code: 'internal',
          reason: 'submit-outcome-unknown',
          retryable: false,
        },
      },
    })
    expect(invokeHeadless).not.toHaveBeenCalled()
  })

  it('preserves a served renderer submit-timeout refusal without retry or fallback', async () => {
    const invokeHeadless = vi.fn()
    const rendererTimeout = {
      version: 1 as const,
      requestId: runSubmitRequest.requestId,
      ok: false as const,
      error: {
        code: 'internal' as const,
        reason: 'submit-outcome-unknown' as const,
        retryable: false,
        message: 'The agent run submission outcome is unknown. Do not retry this submission.',
      },
    }
    const liveClient: ProfileLiveGatewayClient = {
      invoke: vi.fn(async () => ({ state: 'served' as const, response: rendererTimeout })),
    }

    await expect(routeStandaloneRequest(
      liveClient,
      runSubmitRequest,
      identity,
      invokeHeadless,
    )).resolves.toEqual({
      response: rendererTimeout,
      servedBy: 'live',
      live: { state: 'served' },
    })
    expect(invokeHeadless).not.toHaveBeenCalled()
  })

  it.each([
    [
      'absent',
      {
        state: 'absent' as const,
        reason: 'endpoint-not-found' as const,
        admission: 'none' as const,
        fallback: 'headless' as const,
      },
      'live-app-required',
      4,
    ],
    [
      'ambiguous',
      {
        state: 'unavailable' as const,
        reason: 'disconnected' as const,
        admission: 'unknown' as const,
        fallback: 'forbidden' as const,
      },
      'submit-outcome-unknown',
      1,
    ],
  ])('keeps raw run.submit %s routing live-only', async (
    _name,
    liveOutcome,
    expectedReason,
    expectedExit,
  ) => {
    const stdout: string[] = []
    const stderr: string[] = []
    const runHeadlessRaw = vi.fn()
    const exitCode = await runStandaloneEidoCli({
      argv: ['batch'],
      environment: {},
      platform: 'darwin',
      executablePath: path.join('/Applications', 'Eido.app', 'Contents', 'Resources', 'bin', 'eido'),
      homeDirectory: '/Users/friend',
      stdin: chunks(new TextEncoder().encode(JSON.stringify(runSubmitRequest))),
      stdout: { write: value => { stdout.push(value) } },
      stderr: { write: value => { stderr.push(value) } },
      createSessionId: () => 'raw-run-session',
      liveClient: { invoke: vi.fn(async () => liveOutcome) },
      runHeadlessRaw,
    })

    expect(exitCode).toBe(expectedExit)
    expect(JSON.parse(stdout.join(''))).toMatchObject({
      requestId: runSubmitRequest.requestId,
      ok: false,
      error: { reason: expectedReason },
    })
    expect(runHeadlessRaw).not.toHaveBeenCalled()
    expect(stderr).toHaveLength(1)
  })

  it('plans in the SEA process and reports live service metadata', async () => {
    const stdout: string[] = []
    const stderr: string[] = []
    const liveClient: ProfileLiveGatewayClient = {
      invoke: vi.fn(async (candidate, trustedIdentity) => {
        expect(candidate).toEqual(request)
        expect(trustedIdentity).toEqual(identity)
        return { state: 'served' as const, response }
      }),
    }
    const exitCode = await runStandaloneEidoCli({
      argv: ['--agent-client', 'codex', '--agent-session', 'codex-process-1', 'status'],
      environment: {},
      platform: 'darwin',
      executablePath: path.join('/Applications', 'Eido.app', 'Contents', 'Resources', 'bin', 'eido'),
      homeDirectory: '/Users/friend',
      stdin: emptyInput(),
      stdout: { write: (value) => { stdout.push(value) } },
      stderr: { write: (value) => { stderr.push(value) } },
      createRequestId: () => request.requestId,
      createSessionId: () => 'unused-generated-session',
      liveClient,
      invokeHeadless: vi.fn(async () => { throw new Error('Electron started on live hot path') }),
    })

    expect(exitCode).toBe(0)
    expect(stderr).toEqual([])
    expect(JSON.parse(stdout.join(''))).toEqual({
      ...response,
      cli: { version: 1, servedBy: 'live', live: { state: 'served' } },
    })
  })

  it('carries ergonomic Result inspection through closed-app headless routing', async () => {
    const stdout: string[] = []
    const stderr: string[] = []
    const invokeHeadless = vi.fn(async (candidate) => ({
      version: 1 as const,
      requestId: candidate.requestId,
      ok: true as const,
      result: {
        profileId: 'profile-installed',
        revision: 7,
        ideaId: 'idea-main',
        resultCardId: 'card-result',
        items: [],
        truncated: false,
      },
    }) as ProfileGatewayResponse)
    const liveClient: ProfileLiveGatewayClient = {
      invoke: vi.fn(async () => ({
        state: 'absent' as const,
        reason: 'endpoint-not-found' as const,
        admission: 'none' as const,
        fallback: 'headless' as const,
      })),
    }

    const exitCode = await runStandaloneEidoCli({
      argv: [
        'result', 'inspect', 'card-result', '--idea', 'idea-main',
        '--limit', '2', '--byte-limit', '4096',
      ],
      environment: {},
      platform: 'darwin',
      executablePath: path.join('/Applications', 'Eido.app', 'Contents', 'Resources', 'bin', 'eido'),
      homeDirectory: '/Users/friend',
      stdin: emptyInput(),
      stdout: { write: value => { stdout.push(value) } },
      stderr: { write: value => { stderr.push(value) } },
      createRequestId: () => 'result-installed-request',
      createSessionId: () => 'result-installed-session',
      liveClient,
      invokeHeadless,
    })

    expect(exitCode).toBe(0)
    expect(invokeHeadless).toHaveBeenCalledWith({
      version: 1,
      requestId: 'result-installed-request',
      operation: 'result.inspect',
      params: {
        ideaId: 'idea-main',
        resultCardId: 'card-result',
        limit: 2,
        byteLimit: 4_096,
      },
    }, { client: 'eido-cli', sessionId: 'result-installed-session' })
    expect(JSON.parse(stdout.join(''))).toMatchObject({
      ok: true,
      result: {
        revision: 7,
        ideaId: 'idea-main',
        resultCardId: 'card-result',
      },
      cli: { version: 1, servedBy: 'headless', live: { state: 'absent' } },
    })
    expect(stderr).toEqual([])
  })

  it('resolves Windows environment keys case-insensitively and canonicalizes the child allowlist', async () => {
    const stdout: string[] = []
    const stderr: string[] = []
    const liveClient: ProfileLiveGatewayClient = {
      invoke: vi.fn(async () => ({ state: 'served' as const, response })),
    }
    const exitCode = await runStandaloneEidoCli({
      argv: ['status'],
      environment: {
        AppData: '/synthetic/AppData/Roaming',
        systemroot: 'C:\\Windows',
        userprofile: 'C:\\Users\\friend',
      },
      platform: 'win32',
      executablePath: 'C:\\Program Files\\Eido\\resources\\bin\\eido.exe',
      homeDirectory: 'C:\\Users\\friend',
      stdin: emptyInput(),
      stdout: { write: value => { stdout.push(value) } },
      stderr: { write: value => { stderr.push(value) } },
      createRequestId: () => request.requestId,
      createSessionId: () => identity.sessionId,
      liveClient,
    })

    expect(exitCode).toBe(0)
    expect(stderr).toEqual([])
    expect(JSON.parse(stdout.join(''))).toMatchObject({ ok: true })
    expect(createStandaloneHeadlessEnvironment({
      AppData: '/synthetic/AppData/Roaming',
      systemroot: 'C:\\Windows',
      Temp: 'C:\\Temp',
      EIDO_PRIVATE_VALUE: 'not-forwarded',
    }, identity)).toEqual({
      APPDATA: '/synthetic/AppData/Roaming',
      SystemRoot: 'C:\\Windows',
      TEMP: 'C:\\Temp',
      EIDO_AGENT_CLIENT: identity.client,
      EIDO_AGENT_SESSION_ID: identity.sessionId,
    })
  })

  it('returns a correlated ergonomic envelope when headless Electron throws', async () => {
    const stdout: string[] = []
    const stderr: string[] = []
    const liveClient: ProfileLiveGatewayClient = {
      invoke: vi.fn(async () => ({
        state: 'absent' as const,
        reason: 'locator-not-found' as const,
        admission: 'none' as const,
        fallback: 'headless' as const,
      })),
    }
    const exitCode = await runStandaloneEidoCli({
      argv: ['status'],
      environment: {},
      platform: 'darwin',
      executablePath: path.join('/Applications', 'Eido.app', 'Contents', 'Resources', 'bin', 'eido'),
      homeDirectory: '/Users/friend',
      stdin: emptyInput(),
      stdout: { write: value => { stdout.push(value) } },
      stderr: { write: value => { stderr.push(value) } },
      createRequestId: () => 'headless-exception-request',
      createSessionId: () => 'headless-exception-session',
      liveClient,
      invokeHeadless: vi.fn(async () => { throw new Error('/Users/private/eido-profile.sqlite API_KEY=secret') }),
    })

    expect(exitCode).toBe(1)
    expect(JSON.parse(stdout.join(''))).toEqual({
      version: 1,
      requestId: 'headless-exception-request',
      ok: false,
      error: {
        code: 'internal',
        message: 'The operation did not complete. Retry or inspect Profile status.',
        hint: expect.stringContaining('Headless Eido'),
        retryable: true,
      },
      cli: {
        version: 1,
        servedBy: 'headless',
        live: {
          state: 'absent',
          reason: 'locator-not-found',
          admission: 'none',
          fallback: 'headless',
        },
      },
    })
    expect(stderr.join('')).toContain('Eido desktop was unavailable')
    expect([...stderr, ...stdout].join('')).not.toMatch(/Users|sqlite|secret/)
  })

  it('keeps closed-app headless fallback available when the fixed macOS socket path is too long', async () => {
    const stdout: string[] = []
    const stderr: string[] = []
    const invokeHeadless = vi.fn(async () => response)
    const exitCode = await runStandaloneEidoCli({
      argv: ['status'],
      environment: {},
      platform: 'darwin',
      executablePath: path.join('/Applications', 'Eido.app', 'Contents', 'Resources', 'bin', 'eido'),
      homeDirectory: `/Users/${'long-profile-segment-'.repeat(8)}`,
      stdin: emptyInput(),
      stdout: { write: value => { stdout.push(value) } },
      stderr: { write: value => { stderr.push(value) } },
      createRequestId: () => request.requestId,
      createSessionId: () => 'long-profile-session',
      invokeHeadless,
    })

    expect(exitCode).toBe(0)
    expect(invokeHeadless).toHaveBeenCalledWith(request, {
      client: 'eido-cli',
      sessionId: 'long-profile-session',
    })
    expect(JSON.parse(stdout.join(''))).toEqual({
      ...response,
      cli: {
        version: 1,
        servedBy: 'headless',
        live: {
          state: 'absent',
          reason: 'endpoint-not-found',
          admission: 'none',
          fallback: 'headless',
        },
      },
    })
    expect(stderr).toEqual([])
  })

  it('passes raw batch bytes and process outputs through the headless path unchanged', async () => {
    const rawInput = new TextEncoder().encode(
      ' \r\n{ "version": 1, "requestId": "raw-exact", "operation": "profile.status", "params": {} }\r\n',
    )
    const stdout: string[] = []
    const stderr: string[] = []
    const forwarded: Uint8Array[] = []
    const rawStdout = '{"version":1,"requestId":"raw-exact","ok":false,"error":{"code":"not-found"}}\r\n'
    const rawStderr = 'Eido Profile inspection failed (not-found).\r\n'
    const liveClient: ProfileLiveGatewayClient = {
      invoke: vi.fn(async () => ({
        state: 'absent' as const,
        reason: 'endpoint-not-found' as const,
        admission: 'none' as const,
        fallback: 'headless' as const,
      })),
    }
    const exitCode = await runStandaloneEidoCli({
      argv: ['batch'],
      environment: {},
      platform: 'darwin',
      executablePath: path.join('/Applications', 'Eido.app', 'Contents', 'Resources', 'bin', 'eido'),
      homeDirectory: '/Users/friend',
      stdin: chunks(rawInput.subarray(0, 7), rawInput.subarray(7)),
      stdout: { write: value => { stdout.push(value) } },
      stderr: { write: value => { stderr.push(value) } },
      createRequestId: () => 'unused',
      createSessionId: () => 'raw-session',
      liveClient,
      invokeHeadless: vi.fn(async () => { throw new Error('raw mode parsed/reserialized') }),
      runHeadlessRaw: vi.fn(async (io, trustedIdentity) => {
        expect(trustedIdentity).toEqual({ client: 'eido-cli', sessionId: 'raw-session' })
        for await (const chunk of io.stdin) {
          forwarded.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk)
        }
        await io.stdout.write(rawStdout)
        await io.stderr.write(rawStderr)
        return 6
      }),
    })

    expect(exitCode).toBe(6)
    expect(Buffer.concat(forwarded.map(value => Buffer.from(value)))).toEqual(Buffer.from(rawInput))
    expect(stdout).toEqual([rawStdout])
    expect(stderr).toEqual([rawStderr])
  })

  it.each([
    ['malformed', new TextEncoder().encode('{not-json')],
    [
      'oversized',
      new TextEncoder().encode('x'.repeat(PROFILE_JSON_CLI_LIMITS.maxInputBytes + 1)),
    ],
  ])('keeps locally rejected %s raw input byte-contract equivalent to the certified child', async (_name, input) => {
    const expected = await runRawReference(input)
    const stdout: string[] = []
    const stderr: string[] = []
    const liveClient: ProfileLiveGatewayClient = {
      invoke: vi.fn(async () => { throw new Error('invalid raw input reached live routing') }),
    }
    const runHeadlessRaw = vi.fn(async () => {
      throw new Error('invalid raw input reached the headless child')
    })
    const exitCode = await runStandaloneEidoCli({
      argv: ['batch'],
      environment: {},
      platform: 'darwin',
      executablePath: path.join('/Applications', 'Eido.app', 'Contents', 'Resources', 'bin', 'eido'),
      homeDirectory: '/Users/friend',
      stdin: chunks(input),
      stdout: { write: value => { stdout.push(value) } },
      stderr: { write: value => { stderr.push(value) } },
      createSessionId: () => 'raw-invalid-session',
      liveClient,
      runHeadlessRaw,
    })

    expect({ exitCode, stdout: stdout.join(''), stderr: stderr.join('') }).toEqual(expected)
    expect(liveClient.invoke).not.toHaveBeenCalled()
    expect(runHeadlessRaw).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')('bounds a hung headless Electron child, terminates it, and returns correlated ergonomic failure', async () => {
    const root = await mkdtemp('/tmp/eido-headless-timeout-')
    try {
      const resourcesBin = path.join(root, 'Eido.app', 'Contents', 'Resources', 'bin')
      const macosDirectory = path.join(root, 'Eido.app', 'Contents', 'MacOS')
      await mkdir(resourcesBin, { recursive: true })
      await mkdir(macosDirectory, { recursive: true })
      const executable = path.join(macosDirectory, 'Eido')
      await writeFile(executable, [
        `#!${process.execPath}`,
        "process.on('SIGTERM', () => undefined)",
        'setInterval(() => undefined, 1_000)',
        '',
      ].join('\n'))
      await chmod(executable, 0o755)
      const stdout: string[] = []
      const stderr: string[] = []
      const liveClient: ProfileLiveGatewayClient = {
        invoke: vi.fn(async () => ({
          state: 'absent' as const,
          reason: 'endpoint-not-found' as const,
          admission: 'none' as const,
          fallback: 'headless' as const,
        })),
      }
      const started = Date.now()
      const exitCode = await runStandaloneEidoCli({
        argv: ['status'],
        environment: {},
        platform: 'darwin',
        executablePath: path.join(resourcesBin, 'eido'),
        homeDirectory: '/Users/friend',
        stdin: emptyInput(),
        stdout: { write: value => { stdout.push(value) } },
        stderr: { write: value => { stderr.push(value) } },
        createRequestId: () => 'headless-timeout-request',
        createSessionId: () => 'headless-timeout-session',
        liveClient,
        headlessProcessTimeoutMs: 20,
        headlessTerminationGraceMs: 20,
      })

      expect(Date.now() - started).toBeLessThan(1_000)
      expect(exitCode).toBe(1)
      expect(JSON.parse(stdout.join(''))).toMatchObject({
        requestId: 'headless-timeout-request',
        ok: false,
        error: { code: 'internal' },
        cli: {
          servedBy: 'headless',
          live: { state: 'absent', reason: 'endpoint-not-found' },
        },
      })
      expect(stderr.join('')).toContain('timed out')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('headless Eido that is slow to close the Profile', () => {
  it('waits for the child and returns its saved result', async () => {
    const { child, running } = await startSilentChild()
    await vi.advanceTimersByTimeAsync(100_000)
    expect(child.kill).not.toHaveBeenCalled()
    child.stdout.end(`${JSON.stringify(response)}\n`)
    child.finish(0)
    const { exit, stdout, stderr } = await running
    expect(exit).toBe(0)
    expect(stderr).toBe('')
    expect(stdout).toBe(`${JSON.stringify(response)}\n`)
  })

  it.each([
    ['SIGKILL', null, 'SIGKILL'],
    ['exit code 1', 1, null],
    ['a Windows access violation', 3_221_225_477, null],
  ] as const)('keeps a result that arrived before the child ended on %s', async (_name, code, signal) => {
    const { child, running } = await startSilentChild()
    child.stdout.write(`${JSON.stringify(response)}\n`)
    child.finish(code, signal)
    await expect(running).resolves.toEqual({
      exit: 0, stdout: `${JSON.stringify(response)}\n`, stderr: '',
    })
  })

  it.each([
    ['a result', response, 0],
    ['a typed failure', createProfileGatewayFailureResponse(
      request.requestId, profileServiceFailure('conflict', { currentRevision: 27 }),
    ), 4],
  ] as const)('keeps %s that arrived before the child was stopped', async (_name, reply, exitCode) => {
    const { child, running } = await startSilentChild()
    child.kill.mockImplementation(() => { child.finish(null, 'SIGTERM'); return true })
    child.stdout.write(`${JSON.stringify(reply)}\n`)
    await vi.advanceTimersByTimeAsync(120_000)
    const { exit, stdout } = await running
    expect(child.kill).toHaveBeenCalledTimes(1)
    expect(exit).toBe(exitCode)
    expect(stdout).toBe(`${JSON.stringify(reply)}\n`)
  })

  it.each([
    ['cut-off', JSON.stringify(response).slice(0, -1)],
    ['invalid', '{"version":1,"ok":true}\n'],
  ])('does not trust a %s reply from a stopped child', async (_name, reply) => {
    const { child, running } = await startSilentChild()
    child.kill.mockImplementation(() => { child.finish(null, 'SIGTERM'); return true })
    child.stdout.write(reply)
    await vi.advanceTimersByTimeAsync(120_000)
    const { exit, stdout, stderr } = await running
    expect(exit).toBe(1)
    expect(JSON.parse(stdout)).toMatchObject({ ok: false, error: { code: 'internal' } })
    expect(stderr).toContain('timed out')
  })

  it.each([
    ['open streams', false],
    ['ended streams', true],
  ])('keeps a result from a child with %s that cannot be stopped', async (_name, streamsEnd) => {
    const { child, running } = await startSilentChild()
    child.stdout.write(`${JSON.stringify(response)}\n`)
    if (streamsEnd) child.endStreams()
    await vi.advanceTimersByTimeAsync(122_000)
    expect(child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']])
    expect(child.unref).toHaveBeenCalledTimes(1)
    await expect(running).resolves.toEqual({
      exit: 0, stdout: `${JSON.stringify(response)}\n`, stderr: '',
    })
  })

  it.each([
    ['no reply and open streams', '', false],
    ['no reply and ended streams', '', true],
    ['a cut-off reply', JSON.stringify(response).slice(0, -1), true],
  ])('reports a failure for a child with %s that cannot be stopped', async (_name, reply, streamsEnd) => {
    const { child, running } = await startSilentChild()
    child.stdout.write(reply)
    if (streamsEnd) child.endStreams()
    await vi.advanceTimersByTimeAsync(122_000)
    const { exit, stdout, stderr } = await running
    expect(exit).toBe(1)
    expect(JSON.parse(stdout)).toMatchObject({ ok: false, error: { code: 'internal' } })
    expect(stderr).toContain('timed out')
  })

  it('does not trust a reply that grows past the byte limit while the child is stopped', async () => {
    const { child, running } = await startSilentChild()
    child.kill.mockImplementationOnce(() => child.stdout.write('x'.repeat(PROFILE_JSON_CLI_LIMITS.maxOutputBytes)))
    child.stdout.write(`${JSON.stringify(response)}\n`)
    await vi.advanceTimersByTimeAsync(122_000)
    const { exit, stderr } = await running
    expect(exit).toBe(1)
    expect(stderr).toContain('timed out')
  })

  it('stops a child that never answers and reports a failure', async () => {
    const { child, running } = await startSilentChild()
    child.kill.mockImplementation(() => { child.finish(null, 'SIGTERM'); return true })
    await vi.advanceTimersByTimeAsync(120_000)
    const { exit, stdout, stderr } = await running
    expect(child.kill).toHaveBeenCalledTimes(1)
    expect(exit).toBe(1)
    expect(JSON.parse(stdout)).toMatchObject({ ok: false, error: { code: 'internal' } })
    expect(stderr).toContain('timed out')
  })
})

function createFakeChild() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: vi.fn((_signal: NodeJS.Signals) => true),
    unref: vi.fn(),
    endStreams() {
      child.stdout.end()
      child.stderr.end()
    },
    finish(code: number | null, signal: NodeJS.Signals | null = null) {
      child.exitCode = code
      child.signalCode = signal
      child.endStreams()
      child.emit('close', code, signal)
    },
  })
  return child
}

async function startSilentChild() {
  const root = await mkdtemp(path.join(tmpdir(), 'eido-slow-child-'))
  const bin = path.join(root, 'resources', 'bin')
  await mkdir(bin, { recursive: true })
  await writeFile(path.join(root, 'Eido.exe'), '')
  const child = createFakeChild()
  const spawned = new Promise<void>((resolve) => {
    vi.mocked(spawn).mockImplementationOnce(() => {
      resolve()
      return child as unknown as ChildProcessWithoutNullStreams
    })
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  let stdout = ''
  let stderr = ''
  const running = runStandaloneEidoCli({
    argv: ['batch'],
    platform: 'win32',
    homeDirectory: root,
    executablePath: path.join(bin, 'eido.exe'),
    environment: { APPDATA: root },
    liveClient: { invoke: async () => ({
      state: 'absent', reason: 'locator-not-found', admission: 'none', fallback: 'headless',
    }) },
    stdin: chunks(Buffer.from(JSON.stringify(request))),
    stdout: { write: value => { stdout += value } },
    stderr: { write: value => { stderr += value } },
  }).then(exit => ({ exit, stdout, stderr })).finally(async () => {
    vi.useRealTimers()
    await rm(root, { recursive: true, force: true })
  })
  await spawned
  return { child, running }
}

async function* emptyInput(): AsyncGenerator<Uint8Array> {}

async function* chunks(...values: Uint8Array[]): AsyncGenerator<Uint8Array> {
  yield* values
}

async function runRawReference(input: Uint8Array): Promise<Readonly<{
  exitCode: number
  stdout: string
  stderr: string
}>> {
  const stdout: string[] = []
  const stderr: string[] = []
  const exitCode = await runProfileJsonCli({
    openService: async () => { throw new Error('invalid raw input opened Profile authority') },
    stdin: chunks(input),
    stdout: { write: value => { stdout.push(value) } },
    stderr: { write: value => { stderr.push(value) } },
  })
  return Object.freeze({ exitCode, stdout: stdout.join(''), stderr: stderr.join('') })
}

async function runSyntheticChild(script: string, raw = false, temp?: string) {
  const root = await mkdtemp('/tmp/eido-child-')
  try {
    const contents = path.join(root, 'Eido.app', 'Contents')
    const bin = path.join(contents, 'Resources', 'bin')
    const macos = path.join(contents, 'MacOS')
    await mkdir(bin, { recursive: true })
    await mkdir(macos, { recursive: true })
    await writeFile(path.join(macos, 'Eido'), `#!${process.execPath}\n${script}\n`, { mode: 0o755 })
    await writeFile(path.join(macos, '.metadata'), 'ignored')
    await writeFile(path.join(bin, 'eido'), '')
    const executablePath = path.join(root, 'eido')
    await symlink(path.join(bin, 'eido'), executablePath)
    let stdout = ''
    let stderr = ''
    const exit = await runStandaloneEidoCli({
      argv: raw ? ['batch'] : ['status'],
      platform: 'darwin', homeDirectory: root, executablePath,
      environment: { HOME: root, TMPDIR: temp ?? root },
      liveClient: { invoke: async () => ({
        state: 'absent', reason: 'locator-not-found', admission: 'none', fallback: 'headless',
      }) },
      createRequestId: () => request.requestId,
      stdin: chunks(Buffer.from(JSON.stringify(request))),
      stdout: { write: value => { stdout += value } },
      stderr: { write: value => { stderr += value } },
    })
    return { exit, stdout, stderr, envelope: JSON.parse(stdout) }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

describe.skipIf(process.platform === 'win32')('disposable macOS headless process', () => {
  const okScript = [
    "const fs = require('node:fs')",
    "const temp = require('node:os').tmpdir()",
    "process.stderr.write('private-warning'.repeat(4096))",
    `const response = ${JSON.stringify(response)}`,
    'response.result.mode = fs.statSync(temp).mode & 0o777',
    'response.result.temp = temp',
    'response.result.sameHome = temp === process.env.HOME',
    'console.log(JSON.stringify(response))',
  ].join('\n')

  it('bounds UTF-8 IPC paths, uses a private short directory and cleans it up even with noisy stderr', async () => {
    const long = '/var/folders/' + '文'.repeat(32)
    expect(long.length).toBeLessThan(103)
    expect(Buffer.byteLength(long)).toBeGreaterThan(103)
    const first = await runSyntheticChild(okScript, false, long)
    expect(first.exit).toBe(0)
    expect(first.stderr).toBe('')
    const { temp, mode, sameHome } = first.envelope.result
    expect(temp).toMatch(/^\/tmp\/eido-[a-zA-Z0-9]+$/)
    expect(Buffer.byteLength(temp) + 49).toBeLessThanOrEqual(103)
    expect(sameHome).toBe(false)
    expect(mode).toBe(0o700)
    await expect(stat(temp)).rejects.toMatchObject({ code: 'ENOENT' })
    const second = await runSyntheticChild(okScript, true, long)
    expect(second.envelope.result.temp).not.toBe(temp)
    expect(second.stderr).toBe('')
    expect(second.envelope.cli).toBeUndefined()
  })

  it('retains short temporary paths and resolves the packaged executable through a CLI symlink', async () => {
    expect((await runSyntheticChild(okScript)).envelope.result.sameHome).toBe(true)
  })

  it.each([
    ['process.exitCode = 17', /code 17/],
    ["process.kill(process.pid, 'SIGTERM')", /SIGTERM/],
    ["console.log('invalid response')", /valid response/],
    [`console.log(JSON.stringify(${JSON.stringify({ ...response, requestId: 'wrong' })}))`, /uncorrelated/],
  ] as const)('reports safe exit details for failure %$', async (script, expected) => {
    const result = await runSyntheticChild("process.stderr.write('/Users/private/secret.sqlite token=value')\n" + script)
    expect(result.exit).toBe(1)
    expect(result.envelope.error.hint).toMatch(expected)
    expect(result.stderr).toMatch(expected)
    expect(result.stdout + result.stderr).not.toMatch(/Users|private|secret|token=value/)
  })

  it('returns a correlated raw failure with diagnostic details only on stderr', async () => {
    const result = await runSyntheticChild("console.error('secret'); process.exitCode = 23", true)
    expect(result.exit).toBe(1)
    expect(result.envelope).toMatchObject({ requestId: request.requestId, ok: false, error: { code: 'internal' } })
    expect(result.envelope.error.hint).toBeUndefined()
    expect(result.stderr).toContain('code 23')
    expect(result.stdout + result.stderr).not.toContain('secret')
  })

  it('preserves typed Gateway failures and distinguishes a startup failure', async () => {
    const conflict = createProfileGatewayFailureResponse(request.requestId,
      profileServiceFailure('conflict', { currentRevision: 27 }))
    const raw = await runSyntheticChild(`console.log(JSON.stringify(${JSON.stringify(conflict)}))
      process.exitCode = 4`, true)
    expect(raw.exit).toBe(4)
    expect(raw.stdout).toBe(`${JSON.stringify(conflict)}\n`)
    const preflight = createProfileGatewayFailureResponse(null, profileServiceFailure('internal'))
    const status = await runSyntheticChild(`console.log(JSON.stringify(${JSON.stringify(preflight)}))
      process.exitCode = 1`)
    expect(status.exit).toBe(1)
    expect(status.envelope.error.hint).toContain('startup (exit 1)')
  })

  it.each([false, true])('withholds private text even in a JSON failure (raw %s)', async raw => {
    const failure = {
      version: 1, requestId: request.requestId, ok: false,
      error: { code: 'internal', retryable: true, message: '/Users/private/secret.sqlite' },
    }
    const result = await runSyntheticChild(`console.log(JSON.stringify(${JSON.stringify(failure)}))
      process.exitCode = 1`, raw)
    expect(result.exit).toBe(1)
    expect(result.stderr).toContain('code 1')
    expect(result.stdout + result.stderr).not.toMatch(/Users|secret|sqlite/)
  })
})
