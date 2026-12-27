import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeProfilePortableZipSource } from './profilePortableZip'
import { createProfileUtilityClient } from './profileUtilityClient'
import {
  createProductionProfileSeed,
  createProfileUtilityHost,
  type ProfileUtilityHostOptions,
} from './profileUtilityHost'
import { createProfileUtilityRequest, PROFILE_UTILITY_PROTOCOL_VERSION } from './profileUtilityProtocol'

vi.mock('./profilePortableZip', async (original) => {
  const actual = await original<typeof import('./profilePortableZip')>()
  return { ...actual, closeProfilePortableZipSource: vi.fn(actual.closeProfilePortableZipSource) }
})

const IDLE_MS = 1_000
const roots: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('Profile utility client readiness timer', () => {
  const startClient = () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const transport = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: () => true })
    const client = createProfileUtilityClient(transport, {
      createRequestId: () => 'session',
      initialize: {
        route: 'active-owner',
        databasePath: 'C:\\proof\\profile.sqlite',
        portableTempRoot: 'C:\\proof\\portable',
      },
    })
    expect(vi.getTimerCount()).toBe(1)
    return { transport, client }
  }

  it('is gone as soon as the utility is ready', () => {
    const { transport } = startClient()

    transport.emit('message', {
      version: PROFILE_UTILITY_PROTOCOL_VERSION,
      kind: 'ready',
      route: 'active-owner',
      state: 'ready',
      profileId: 'profile-default',
      revision: 0,
    })

    expect(vi.getTimerCount()).toBe(0)
  })

  it('is gone as soon as the utility exits', async () => {
    const { transport, client } = startClient()

    transport.emit('exit', 1)

    expect(vi.getTimerCount()).toBe(0)
    await expect(client.ready()).rejects.toMatchObject({ code: 'early-exit' })
  })
})

const startHost = async (
  createRecoveryPoint: () => Promise<unknown> = async () => ({ ok: true, value: { id: 'copy-1' } }),
) => {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-idle-copy-'))
  roots.push(root)
  const seed = createProductionProfileSeed()
  const coordinator = {
    owner: { ownerId: 'synthetic-owner', generation: 1, route: 'active-owner' },
    profileHeaderAndSettings: async () => ({ ok: true, value: seed }),
    snapshot: async () => ({ ok: true, value: seed }),
    duplicateIdea: async () => ({ ok: true, value: {} }),
    close: async () => undefined,
    createRecoveryPoint,
  }
  const host = createProfileUtilityHost({
    idleCopyDelayMs: IDLE_MS,
    acquireProfileOwner: (() => ({ ok: true, value: coordinator })) as unknown as
      ProfileUtilityHostOptions['acquireProfileOwner'],
  })
  await host.initialize({
    route: 'active-owner',
    databasePath: path.join(root, 'profile.sqlite'),
    portableTempRoot: path.join(root, 'portable'),
  })
  let sequence = 0
  const change = () => host.handle(createProfileUtilityRequest(`change-${++sequence}`, 'duplicate-idea', {
    request: {
      version: 1,
      operationId: `operation-${sequence}`,
      idempotencyKey: `key-${sequence}`,
      expectedRevision: 0,
      sourceIdeaId: seed.activeIdeaId,
      name: 'Copy',
    },
  })).catch(() => undefined)
  return { host, root, change }
}

describe('Profile utility idle copy', () => {
  it('does not hold the process open while it waits', async () => {
    const { change } = await startHost()
    const setTimer = vi.spyOn(globalThis, 'setTimeout')

    await change()

    const waiting = setTimer.mock.results[setTimer.mock.calls.findIndex(([, ms]) => ms === IDLE_MS)]
    expect((waiting?.value as NodeJS.Timeout).hasRef()).toBe(false)
    clearTimeout(waiting?.value as NodeJS.Timeout)
  })

  it('finishes and remembers a copy that a new change arrives during', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let finishFirst = (_copy: unknown): void => undefined
    const createRecoveryPoint = vi.fn(async (): Promise<unknown> => ({ ok: true, value: { id: 'copy-2' } }))
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve }))
    const { change } = await startHost(createRecoveryPoint)

    await change()
    await vi.advanceTimersByTimeAsync(IDLE_MS)
    await change()
    finishFirst({ ok: true, value: { id: 'copy-1' } })
    await vi.advanceTimersByTimeAsync(IDLE_MS)

    expect(createRecoveryPoint.mock.calls).toEqual([[undefined], [{ replaceCandidateId: 'copy-1' }]])
  })
})

it('closes an Idea file that turns out to be unreadable', async () => {
  const { host, root } = await startHost()
  const sourcePath = path.join(root, 'broken.zip')
  writeFileSync(sourcePath, 'PK\x03\x04 this is not a real archive')

  const response = await host.handle(createProfileUtilityRequest('import-1', 'import-idea-closure', {
    request: {
      version: 1,
      operationId: 'operation-1',
      idempotencyKey: 'key-1',
      expectedRevision: 0,
      name: 'Imported',
    },
    sourcePath,
  }))

  expect(response.result).toMatchObject({ ok: false, code: 'invalid' })
  expect(closeProfilePortableZipSource).toHaveBeenCalledTimes(1)
})
