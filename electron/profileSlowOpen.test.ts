import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Card } from '../src/graph/types'
import { GUI_PROFILE_PROJECTION_VERSION } from '../src/persistence/profileGuiProjection'
import { reportProfileProgress, withProfileProgress } from '../src/persistence/profileProgress'
import type { ProfileSnapshot } from '../src/persistence/profileServiceContract'
import { createProfileUtilityClient, type ProfileUtilityClientOptions } from './profileUtilityClient'
import { createProductionProfileSeed, createProfileUtilityHost } from './profileUtilityHost'
import { createProfileUtilityProgress, createProfileUtilityReady } from './profileUtilityProtocol'
import type { SqliteProfileBlobStore } from './sqliteProfileBlobStore'
import { validateRevisionHistory } from './sqliteProfileHistoryCheck'
import { acquireSqliteProfileOwner } from './sqliteProfileOwnerCoordinator'
import { readDocument, validatedLogicalDocument } from './sqliteProfileRecords'
import { createSqliteProfileRecoveryManager } from './sqliteProfileRecovery'
import { openSqliteRuntime, type SqliteExclusiveRuntime, type SqliteRuntime } from './sqliteRuntime'

const SECOND = 1_000
const CARD_COUNT = 40
const roots: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('a Profile utility that is slow to get ready', () => {
  const start = (limits: Partial<ProfileUtilityClientOptions> = {}) => {
    vi.useFakeTimers()
    const kill = vi.fn(() => true)
    const transport = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill })
    const client = createProfileUtilityClient(transport, {
      createRequestId: () => 'session',
      initialize: {
        route: 'active-owner',
        databasePath: 'C:\\proof\\profile.sqlite',
        portableTempRoot: 'C:\\proof\\portable',
      },
      ...limits,
    })
    const failure = vi.fn()
    client.ready().catch(failure)
    const step = () => transport.emit('message', createProfileUtilityProgress())
    return { client, failure, kill, step, transport }
  }

  it('stays alive for minutes while it reports steps, then opens', async () => {
    const { client, kill, step, transport } = start()

    for (let elapsed = 0; elapsed < 300; elapsed += 20) {
      await vi.advanceTimersByTimeAsync(20 * SECOND)
      step()
    }
    transport.emit('message', createProfileUtilityReady('active-owner', 'ready', 4))

    await expect(client.ready()).resolves.toMatchObject({ state: 'ready', revision: 4 })
    await vi.advanceTimersByTimeAsync(20 * 60 * SECOND)
    expect(kill).not.toHaveBeenCalled()
  })

  it('is stopped after 30 seconds when it never reports a step', async () => {
    const { failure, kill } = start()

    await vi.advanceTimersByTimeAsync(29 * SECOND)
    expect(kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(SECOND)

    expect(kill).toHaveBeenCalledTimes(1)
    expect(failure).toHaveBeenCalledWith(expect.objectContaining({
      code: 'not-ready',
      message: 'Profile utility reported no progress for 30000 milliseconds',
    }))
  })

  it('is stopped within 30 seconds of its last step', async () => {
    const { kill, step } = start()

    await vi.advanceTimersByTimeAsync(25 * SECOND)
    step()
    await vi.advanceTimersByTimeAsync(23 * SECOND)
    expect(kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(7 * SECOND)

    expect(kill).toHaveBeenCalledTimes(1)
  })

  it('is stopped at the final limit when it reports steps but never finishes', async () => {
    const { failure, kill, step } = start()

    for (let elapsed = 0; elapsed < 590; elapsed += 10) {
      await vi.advanceTimersByTimeAsync(10 * SECOND)
      step()
    }
    expect(kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10 * SECOND)

    expect(kill).toHaveBeenCalledTimes(1)
    expect(failure).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Profile utility did not become ready within 600000 milliseconds',
    }))
  })

  it('is not blamed for time during which the computer slept', async () => {
    const { kill } = start()

    vi.setSystemTime(Date.now() + 8 * 60 * 60 * SECOND)
    await vi.advanceTimersByTimeAsync(6 * SECOND)

    expect(kill).not.toHaveBeenCalled()
  })

  it('is reported at once when it crashes', async () => {
    const { failure, transport } = start()

    transport.emit('exit', 1)
    await vi.advanceTimersByTimeAsync(0)

    expect(failure).toHaveBeenCalledWith(expect.objectContaining({ code: 'early-exit' }))
  })

  it('accepts a late step after it is ready', async () => {
    const { client, kill, step, transport } = start()

    transport.emit('message', createProfileUtilityReady('active-owner', 'ready', 0))
    step()

    await expect(client.ready()).resolves.toMatchObject({ state: 'ready' })
    expect(kill).not.toHaveBeenCalled()
  })

  it.each([{ silenceTimeoutMs: 0 }, { silenceTimeoutMs: 600_001 }, { readyTimeoutMs: 600_001 }])(
    'refuses the limit %o',
    (limits) => {
      expect(() => start(limits)).toThrow('startup limits')
    },
  )
})

describe('steps reported while a Profile opens', () => {
  it('are limited to four in a second', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const report = vi.fn()

    await withProfileProgress(report, async () => {
      for (; now < SECOND; now += 1) reportProfileProgress()
    })

    expect(report).toHaveBeenCalledTimes(4)
  })

  it('never change the result when a step cannot be sent, and stop when the open ends', async () => {
    const report = vi.fn(() => { throw new Error('port closed') })

    await expect(withProfileProgress(report, async () => {
      reportProfileProgress()
      return 'opened'
    })).resolves.toBe('opened')
    await expect(withProfileProgress(report, async () => {
      throw new Error('damaged')
    })).rejects.toThrow('damaged')
    reportProfileProgress()

    expect(report).toHaveBeenCalledTimes(1)
  })

  it('grow with the number of saved Cards', async () => {
    const empty = await stepsToOpen(createProductionProfileSeed())
    const steps = await stepsToOpen(profileWithCards())

    expect(steps - empty).toBeGreaterThanOrEqual(CARD_COUNT * 6)
  })

  it('grow with the length of the saved history', async () => {
    const seed = profileWithCards()
    const stepsToCheckHistory = async (moves: number) => {
      const databasePath = await savedProfile(seed, moves)
      const runtime = openSqliteRuntime(databasePath)
      try {
        const document = readDocument(runtime)
        validatedLogicalDocument(document)
        return await countSteps(() => validateRevisionHistory(runtime, document))
      } finally {
        runtime.close()
      }
    }

    expect(await stepsToCheckHistory(12) - await stepsToCheckHistory(0)).toBe(24)
  })

  it.each<[string, (runtime: SqliteRuntime) => unknown]>([
    ['prepared statement', (runtime) => runtime.prepare('SELECT 1')],
    ['executed statement', (runtime) => runtime.exec('SELECT 1')],
    ['checkpoint', (runtime) => runtime.checkpointFull()],
    ['integrity check', (runtime) => runtime.integrityCheck()],
  ])('come with each %s', async (_name, operation) => {
    const runtime = openSqliteRuntime(await savedProfile(createProductionProfileSeed(), 0))
    try {
      expect(await countSteps(() => operation(runtime))).toBe(1)
    } finally {
      runtime.close()
    }
  })

  it('come before and after the startup copy, and with each block compared with an older copy', async () => {
    const databasePath = await savedProfile(createProductionProfileSeed(), 0)
    const recovery = createSqliteProfileRecoveryManager({
      profileDatabasePath: databasePath,
      sidecarRuntime: {} as SqliteExclusiveRuntime,
      blobStore: {} as SqliteProfileBlobStore,
    })
    recovery.captureStartupSafetyCopy()
    let copy: ReturnType<typeof recovery.captureStartupSafetyCopy>

    expect(await countSteps(() => { copy = recovery.captureStartupSafetyCopy() })).toBe(2)
    expect(await countSteps(() => { recovery.discardStartupSafetyCopy(copy!) }))
      .toBeGreaterThanOrEqual(Math.ceil(statSync(databasePath).size / 65_536))
  })
})

async function countSteps(operation: () => unknown): Promise<number> {
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += SECOND))
  let steps = 0
  await withProfileProgress(() => { steps += 1 }, async () => operation())
  clock.mockRestore()
  return steps
}

async function stepsToOpen(seed: ProfileSnapshot): Promise<number> {
  const databasePath = await savedProfile(seed, 0)
  const host = createProfileUtilityHost()
  const steps = await countSteps(async () => {
    expect(await host.initialize({
      route: 'active-owner',
      databasePath,
      portableTempRoot: path.join(path.dirname(databasePath), 'portable'),
    })).toMatchObject({ kind: 'ready', state: 'ready' })
  })
  await host.handle({ version: 1, kind: 'request', requestId: 'close', operation: 'close', payload: {} })
  return steps
}

async function savedProfile(seed: ProfileSnapshot, moves: number): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), 'eido-slow-open-'))
  roots.push(root)
  const databasePath = path.join(root, 'profile.sqlite')
  const acquired = acquireSqliteProfileOwner({ databasePath, seed })
  if (!acquired.ok) throw new Error(acquired.message)
  const ideaId = seed.activeIdeaId
  for (let revision = 0; revision < moves; revision += 1) {
    const card = seed.boards[ideaId]!.cards[0]!
    const at = new Date(Date.now() + (revision + 1) * SECOND).toISOString()
    const from = { x: revision, y: 0 }
    const to = { x: revision + 1, y: 0 }
    const saved = await acquired.value.commitGuiProjection({
      generation: revision + 1,
      expectedRevision: revision,
      clientTxnId: `move-${revision}`,
      idempotencyKey: `move-key-${revision}`,
      committedAt: at,
      context: { trustedActorId: 'eido-desktop-gui', ordinaryNewIdeas: [] },
      projection: {
        projectionVersion: GUI_PROFILE_PROJECTION_VERSION,
        profileId: seed.profileId,
        activeIdeaId: ideaId,
        ideas: seed.ideas,
        boardReplacements: {},
        boardDeltas: {
          [ideaId]: {
            version: 1,
            updatedAt: at,
            baseIntentLogLength: revision,
            upsertedCards: [{ ...card, position: to }],
            appendedIntentLog: [{
              id: `move-event-${revision}`,
              at,
              type: 'card.moved',
              cardId: card.id,
              data: { moves: [{ cardId: card.id, from, to }] },
              actorId: 'eido-desktop-gui',
            }],
          },
        },
        userModTemplates: [],
        profileSettings: seed.profileSettings,
        newModOrigins: {},
      },
    })
    if (!saved.ok) throw new Error(JSON.stringify(saved))
  }
  await acquired.value.close()
  return databasePath
}

function profileWithCards(): ProfileSnapshot {
  const seed = createProductionProfileSeed()
  const cards = Array.from({ length: CARD_COUNT }, (_, index): Card => ({
    id: `note-${index}`,
    kind: 'note',
    title: `Note ${index}`,
    blocks: [{ id: `note-${index}-block`, text: `Synthetic text ${index}` }],
    position: { x: 0, y: index * 200 },
  }))
  return {
    ...seed,
    boards: { [seed.activeIdeaId]: { ...seed.boards[seed.activeIdeaId]!, cards } },
  }
}
