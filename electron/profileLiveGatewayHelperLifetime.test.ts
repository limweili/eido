import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProfileGatewaySessionService } from '../src/persistence/profileAgentGateway'
import type { ProfileInstallation } from './profileInstallation'
import { createProfileLiveGatewayClient } from './profileLiveGatewayClient'
import { createProfileLiveGatewayLocator } from './profileLiveGatewayLocator'
import { asPromise } from '../src/shared/asPromise.test-helper'
import * as locatorStore from './profileLiveGatewayLocatorStore'
import {
  PROFILE_LIVE_GATEWAY_LIMITS,
  createProfileLiveGatewayHello,
  createProfileLiveGatewayReady,
  encodeProfileLiveGatewayFrame,
} from './profileLiveGatewayProtocol'
import {
  startProfileLiveGatewayServer,
  type ProfileLiveGatewayHelperProcess,
  type ProfileLiveGatewayServerOptions,
} from './profileLiveGatewayServer'

const prepareProfileLiveGatewayDirectory = asPromise(locatorStore.prepareProfileLiveGatewayDirectory)
const publishProfileLiveGatewayLocator = asPromise(locatorStore.publishProfileLiveGatewayLocator)
const readProfileLiveGatewayLocator = asPromise(locatorStore.readProfileLiveGatewayLocator)

const roots: string[] = []
const generation = 'ab'.repeat(16)
const token = 'cd'.repeat(32)
const identity = { client: 'codex', sessionId: 'session-1' }
const request = {
  version: 1 as const,
  requestId: 'status-1',
  operation: 'profile.status' as const,
  params: Object.freeze({}),
}
const response = { version: 1, requestId: 'status-1', ok: true, result: { revision: 7 } }

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('Profile Live Gateway client helper lifetime', () => {
  it('asks again once when the helper ends before admission, with a locator read again', async () => {
    const installation = await publishedInstallation()
    const nextGeneration = 'ef'.repeat(16)
    const first = fakeHelper()
    const second = fakeHelper()
    first.onInput(async () => {
      await publishProfileLiveGatewayLocator(
        installation,
        'win32',
        createProfileLiveGatewayLocator(installation, 'win32', nextGeneration, token),
      )
      first.end(0)
    })
    second.answer(createProfileLiveGatewayReady(nextGeneration), response)
    const helpers = [first, second]
    const spawnHelper = vi.fn((_path: string, _args: readonly string[]) => helpers.shift()!)

    await expect(client(installation, spawnHelper).invoke(request, identity))
      .resolves.toEqual({ state: 'served', response })
    expect(spawnHelper.mock.calls.map(([, args]) => args)).toEqual([
      ['--client', `\\\\.\\pipe\\eido-agent-${generation}`],
      ['--client', `\\\\.\\pipe\\eido-agent-${nextGeneration}`],
    ])
  })

  it('stops after two failed attempts and returns the last result', async () => {
    const installation = await publishedInstallation()
    const spawnHelper = vi.fn(() => {
      const helper = fakeHelper()
      helper.onInput(() => helper.end(22))
      return helper
    })

    await expect(client(installation, spawnHelper).invoke(request, identity)).resolves.toEqual({
      state: 'unavailable',
      reason: 'transport-failure',
      admission: 'unknown',
      fallback: 'forbidden',
    })
    expect(spawnHelper).toHaveBeenCalledTimes(2)
  })

  it('never sends a request again once its bytes were on the way', async () => {
    const installation = await publishedInstallation()
    const helper = fakeHelper()
    helper.onInput((inputs) => {
      if (inputs === 1) helper.send(createProfileLiveGatewayReady(generation))
      else {
        helper.child.stdout.push(Uint8Array.of(0, 0))
        helper.end(20)
      }
    })
    const spawnHelper = vi.fn(() => helper)

    await expect(client(installation, spawnHelper).invoke(request, identity)).resolves.toEqual({
      state: 'unavailable',
      reason: 'transport-failure',
      admission: 'unknown',
      fallback: 'forbidden',
    })
    expect(spawnHelper).toHaveBeenCalledTimes(1)
  })

  it('stops the helper when no answer comes in time and leaves its output open', async () => {
    const installation = await publishedInstallation()
    const helper = fakeHelper()
    helper.onInput((inputs) => {
      if (inputs === 1) helper.send(createProfileLiveGatewayReady(generation))
    })

    await expect(client(installation, () => helper).invoke(request, identity))
      .resolves.toMatchObject({ reason: 'disconnected', admission: 'unknown' })
    expect(helper.child.kill.mock.calls).toEqual([['SIGTERM']])
    expect(helper.child.stdin.destroyed).toBe(true)
    expect(helper.child.stdout.destroyed).toBe(false)
  })

  it('stops the helper when the caller has no usable identity', async () => {
    const installation = await publishedInstallation()
    const helper = fakeHelper()

    await expect(client(installation, () => helper).invoke(request, {
      client: '',
      sessionId: 'session-1',
    })).resolves.toMatchObject({ reason: 'transport-failure', admission: 'none' })
    expect(helper.child.kill.mock.calls).toEqual([['SIGTERM']])
    expect(helper.child.stdin.destroyed).toBe(true)
  })

  it('does not hand over an answer that belongs to another request', async () => {
    const installation = await publishedInstallation()
    const helper = fakeHelper()
    helper.answer(createProfileLiveGatewayReady(generation), { ...response, requestId: 'status-2' })

    await expect(client(installation, () => helper).invoke(request, identity))
      .resolves.toMatchObject({ state: 'unavailable', reason: 'protocol-failure' })
  })

  it('keeps a late helper error from reaching the process', async () => {
    const installation = await publishedInstallation()
    const helper = fakeHelper()

    await client(installation, () => helper).invoke(request, identity)
    expect(() => helper.child.emit('error', new Error('kill failed'))).not.toThrow()
  })

  it('returns a refused start as a result', async () => {
    const installation = await publishedInstallation()
    await expect(client(installation, () => {
      throw new Error('spawn refused')
    }).invoke(request, identity)).resolves.toMatchObject({
      reason: 'transport-failure',
      admission: 'none',
    })
  })

  it('rejects when the helper starts without its output', async () => {
    const installation = await publishedInstallation()
    const helper = fakeHelper()
    Object.assign(helper.child, { stdout: undefined })
    await expect(client(installation, () => helper).invoke(request, identity))
      .rejects.toBeInstanceOf(TypeError)
  })
})

describe('Profile Live Gateway server helper lifetime', () => {
  it('stops a helper that never gets ready and stops listening to it', async () => {
    const installation = await emptyInstallation()
    const helper = fakeHelper()

    await expect(start(installation, helper, { helperReadyTimeoutMs: 20 }))
      .rejects.toEqual(new Error('Profile Live Gateway helper readiness timed out'))
    expect(helper.child.kill.mock.calls).toEqual([['SIGTERM']])
    expect(helper.child.stderr.listenerCount('data')).toBe(0)
    await expect(readProfileLiveGatewayLocator(installation, 'win32'))
      .resolves.toMatchObject({ state: 'absent' })
  })

  it.each([
    ['ends', 'Profile Live Gateway helper exited before readiness',
      (helper: FakeHelper) => helper.end(1)],
    ['talks too much', 'Profile Live Gateway helper readiness output exceeded its limit',
      (helper: FakeHelper) => helper.child.stderr.write('x'.repeat(4097))],
  ])('names a helper that %s before it is ready', async (_case, message, act) => {
    const helper = fakeHelper()
    const started = start(await emptyInstallation(), helper, {
      spawnHelper: () => {
        setImmediate(() => act(helper))
        return helper
      },
    })
    await expect(started).rejects.toEqual(new Error(message))
    expect(helper.child.stderr.listenerCount('data')).toBe(0)
  })

  it('passes on the very error of a helper that cannot start', async () => {
    const helper = fakeHelper()
    const refused = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })
    const started = start(await emptyInstallation(), helper, {
      spawnHelper: () => {
        process.nextTick(() => helper.child.emit('error', refused))
        return helper
      },
    })
    expect(await started.catch((error: unknown) => error)).toBe(refused)
  })

  it('withdraws the locator before it stops the helper, then forces it', async () => {
    const installation = await emptyInstallation()
    const helper = readyHelper()
    const statesAtKill: Array<Promise<unknown>> = []
    helper.child.kill.mockImplementation((signal) => {
      statesAtKill.push(readProfileLiveGatewayLocator(installation, 'win32'))
      if (signal === 'SIGKILL') setImmediate(() => helper.end(null))
      return true
    })
    const server = await start(installation, helper, { helperExitTimeoutMs: 20 })
    await expect(readProfileLiveGatewayLocator(installation, 'win32'))
      .resolves.toMatchObject({ state: 'found' })

    const closing = server.close()
    await Promise.all([closing, server.terminate()])
    expect(helper.child.kill.mock.calls).toEqual([['SIGTERM'], ['SIGKILL']])
    expect(await Promise.all(statesAtKill)).toEqual(
      Array(2).fill({ state: 'absent', reason: 'locator-not-found' }),
    )
  })

  it('withdraws the locator and reports once when the helper dies', async () => {
    const installation = await emptyInstallation()
    const helper = readyHelper()
    const onFailure = vi.fn(() => {
      throw new Error('report failed')
    })
    const server = await start(installation, helper, { onFailure })

    helper.end(1)
    await vi.waitFor(async () => {
      expect(onFailure).toHaveBeenCalledOnce()
      await expect(readProfileLiveGatewayLocator(installation, 'win32'))
        .resolves.toMatchObject({ state: 'absent' })
    })
    await server.close()
    expect(onFailure.mock.calls).toEqual([
      [new Error('Profile Live Gateway helper stopped unexpectedly')],
    ])
  })

  it('keeps the reason of a broken helper stream for whoever closes the server', async () => {
    const helper = readyHelper()
    const server = await start(await emptyInstallation(), helper)
    helper.child.stdout.push(Uint8Array.of(0, 0))
    helper.end(1)
    await expect(server.close()).rejects.toEqual(
      new Error('Profile Live Gateway stream ended with a partial frame header'),
    )
  })

  it('serves on after a refused connection and drains accepted work on close', async () => {
    const calls: string[] = []
    const helper = readyHelper()
    helper.child.kill.mockImplementation(() => {
      calls.push('helper stopped')
      setImmediate(() => helper.end(0))
      return true
    })
    let finishWork = (): void => undefined
    const work = new Promise<void>((resolve) => {
      finishWork = resolve
    })
    const service = {
      status: vi.fn(async () => {
        calls.push('status')
        await work
        calls.push('status done')
        return { ok: true as const, value: { revision: 7 } }
      }),
      close: vi.fn(async () => {
        calls.push('service closed')
      }),
    } as unknown as ProfileGatewaySessionService
    const openService = vi.fn(() => ({ ok: true as const, value: service }))
    const server = await start(await emptyInstallation(), helper, { openService })
    const hello = (secret: string) => createProfileLiveGatewayHello({
      generation,
      token: secret,
      ...identity,
    })

    helper.child.stdout.push(Uint8Array.of(0, 0, 0, 0))
    helper.send(hello('ee'.repeat(32)))
    await vi.waitFor(() => expect(helper.inputs()).toHaveLength(1))
    expect(helper.inputs()[0].subarray(0, 4)).toEqual(Buffer.of(0xff, 0xff, 0xff, 0xfe))

    helper.send(request)
    await vi.waitFor(() => expect(helper.inputs()).toHaveLength(2))
    expect(helper.inputs()[1]).toEqual(Buffer.of(0, 0, 0, 0))

    helper.child.stdout.push(Uint8Array.of(0, 0, 0, 0))
    helper.send(hello(token))
    await vi.waitFor(() => expect(helper.inputs()).toHaveLength(3))
    expect(openService).not.toHaveBeenCalled()
    helper.send(request)
    await vi.waitFor(() => expect(calls).toEqual(['status']))
    const closing = server.close()
    setTimeout(finishWork, 20)
    await closing
    expect(calls).toEqual(['status', 'status done', 'service closed', 'helper stopped'])
    expect(helper.child.kill.mock.calls).toEqual([['SIGTERM']])
    expect(helper.inputs().slice(3).map((bytes) => bytes.subarray(4).toString()))
      .toEqual(expect.arrayContaining([expect.stringContaining('"requestId":"status-1"'), '']))
  })
})

describe('Profile Live Gateway locator clean-up', () => {
  it('leaves no temporary file when the locator cannot be put in place', async () => {
    const installation = await emptyInstallation()
    await prepareProfileLiveGatewayDirectory(installation, 'win32')
    const folder = join(installation.userDataRoot, 'profiles', 'default')
    await mkdir(join(folder, 'agent-gateway.json', 'in-the-way'), { recursive: true })

    await expect(publishProfileLiveGatewayLocator(
      installation,
      'win32',
      createProfileLiveGatewayLocator(installation, 'win32', generation, token),
    )).rejects.toMatchObject({ syscall: 'rename', code: expect.any(String) })
    expect(await readdir(folder)).toEqual(['agent-gateway.json'])
  })

  it.each(['{}', '{', ''])('rejects locator text %j', async (text) => {
    const installation = await publishedInstallation()
    await writeFile(
      join(installation.userDataRoot, 'profiles', 'default', 'agent-gateway.json'),
      text,
    )
    await expect(readProfileLiveGatewayLocator(installation, 'win32'))
      .resolves.toEqual({ state: 'rejected', reason: 'locator-rejected' })
  })
})

type FakeHelper = ReturnType<typeof fakeHelper>
type SpawnFakeHelper = (path: string, args: readonly string[]) => FakeHelper

const asProcess = (helper: FakeHelper) => (
  helper.child as unknown as ProfileLiveGatewayHelperProcess
)

function fakeHelper() {
  const received: Buffer[] = []
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: vi.fn((_signal?: NodeJS.Signals | number) => true),
  })
  let onInput: (inputs: number) => unknown = () => undefined
  child.stdin.on('data', (chunk: Buffer) => {
    received.push(Buffer.from(chunk))
    onInput(received.length)
  })
  const send = (value: unknown): void => {
    const frame = encodeProfileLiveGatewayFrame(
      value,
      PROFILE_LIVE_GATEWAY_LIMITS.maxGatewayPayloadBytes,
    )
    if (!frame.ok) throw new Error('Expected a synthetic frame')
    child.stdout.push(frame.value)
  }
  const end = (code: number | null): void => {
    if (code === null) child.signalCode = 'SIGKILL'
    else child.exitCode = code
    child.stdout.end()
    child.emit('exit', child.exitCode, child.signalCode)
  }
  return {
    child,
    send,
    end,
    inputs: () => received,
    onInput(next: (inputs: number) => unknown) {
      onInput = next
    },
    answer(ready: unknown, reply: unknown) {
      onInput = (inputs) => {
        send(inputs === 1 ? ready : reply)
        if (inputs === 2) setImmediate(() => end(0))
      }
    },
  }
}

function readyHelper(): FakeHelper {
  const helper = fakeHelper()
  setImmediate(() => helper.child.stderr.write('ready\n'))
  return helper
}

function client(
  installation: ProfileInstallation,
  spawnHelper: SpawnFakeHelper,
) {
  return createProfileLiveGatewayClient({
    installation,
    platform: 'win32',
    helperPath: '/synthetic/helper',
    spawnHelper: (path, args) => asProcess(spawnHelper(path, args)),
    handshakeTimeoutMs: 200,
    invocationTimeoutMs: 200,
    helperExitTimeoutMs: 200,
  })
}

function start(
  installation: ProfileInstallation,
  helper: FakeHelper,
  { spawnHelper = () => helper, ...options }: Partial<
    Omit<ProfileLiveGatewayServerOptions, 'spawnHelper'> & { spawnHelper: SpawnFakeHelper }
  > = {},
) {
  return startProfileLiveGatewayServer({
    installation,
    platform: 'win32',
    helperPath: '/synthetic/helper',
    createGeneration: () => generation,
    createToken: () => token,
    openService: () => {
      throw new Error('No service was expected')
    },
    spawnHelper: (path, args) => asProcess(spawnHelper(path, args)),
    ...options,
  })
}

async function emptyInstallation(): Promise<ProfileInstallation> {
  const root = await mkdtemp(join(tmpdir(), 'eido-live-lifetime-'))
  roots.push(root)
  return Object.freeze({
    mode: 'proof',
    userDataRoot: root,
    databasePath: join(root, 'profiles', 'default', 'eido-profile.sqlite'),
    disposable: true,
  })
}

async function publishedInstallation(): Promise<ProfileInstallation> {
  const installation = await emptyInstallation()
  await prepareProfileLiveGatewayDirectory(installation, 'win32')
  await publishProfileLiveGatewayLocator(
    installation,
    'win32',
    createProfileLiveGatewayLocator(installation, 'win32', generation, token),
  )
  return installation
}
