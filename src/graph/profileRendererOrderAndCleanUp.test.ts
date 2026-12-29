import { describe, expect, it, vi, type Mock } from 'vitest'
import {
  PROFILE_RENDERER_CHECKPOINT_ACK_EVENT,
  PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT,
  type InstalledProfileBridge,
} from '../../electron/profileBridgeContract'
import {
  PROFILE_CONTRACT_VERSIONS,
  profileServiceFailure,
  type ProfileSnapshot,
} from '../persistence/profileServiceContract'
import {
  createProfileRendererPersistence,
  registerProfileRendererCheckpointHandler,
} from './profileRendererPersistence'

const AT = '2026-07-19T00:00:00.000Z'
const BOARD = { version: 1 as const, cards: [], connections: [], outputs: [], runs: [], updatedAt: AT }
const IDEAS = ['one', 'two'].map((id) => (
  { id, name: id, createdAt: AT, updatedAt: AT, lastOpenedAt: AT }
))
const STATE = {
  activeIdeaId: 'one',
  ideas: IDEAS,
  board: BOARD,
  userModTemplates: [],
  newModOrigins: {},
}
const SNAPSHOT: ProfileSnapshot = {
  profileId: 'profile-synthetic',
  revision: 7,
  versions: PROFILE_CONTRACT_VERSIONS,
  activeIdeaId: 'one',
  ideas: IDEAS,
  boards: { one: BOARD, two: BOARD },
  modTemplates: [],
  modInstances: [],
  profileSettings: [],
  migrationLedger: [],
  recoveryPoints: [],
  compatibility: { read: 'supported', write: 'supported', source: 'friends-alpha' },
}

function connect(overrides: Partial<Record<keyof InstalledProfileBridge, unknown>>) {
  let generation = 0
  const bridge = {
    hydrate: vi.fn(async () => ({
      ok: true,
      value: {
        intentActorId: 'actor-synthetic',
        snapshot: SNAPSHOT,
        acknowledgement: { epoch: 'epoch', revision: SNAPSHOT.revision },
      },
    })),
    ackHydration: vi.fn(async (epoch: string, revision: number) => ({
      ok: true,
      value: { acknowledged: true, epoch, revision },
    })),
    commitGuiProjection: vi.fn(async () => {
      generation += 1
      return {
        ok: true,
        value: { generation, revision: 7 + generation, durable: true, dirty: false },
      }
    }),
    flush: vi.fn(async () => ({ ok: true, value: { generation, revision: 7 + generation } })),
    ...overrides,
  }
  const persistence = createProfileRendererPersistence(bridge as unknown as InstalledProfileBridge)
  persistence.connectStateSink({
    applyHydration: () => undefined,
    applyAuthoritativeUpdate: ({ revision }) => ({ status: 'applied', revision }),
    admitHydration: () => undefined,
    applySaveStatus: () => undefined,
    applyTerminalFailure: () => undefined,
  })
  return { bridge, persistence }
}

type Persistence = ReturnType<typeof connect>['persistence']

describe('Profile renderer persistence order', () => {
  const start = {
    flush: (persistence: Persistence) => persistence.flush(),
    export: (persistence: Persistence) => persistence.exportPortable({ operationId: 'export' }),
    import: (persistence: Persistence) => (
      persistence.importIdeaClosure({ operationId: 'import', idempotencyKey: 'import' })
    ),
    duplicate: (persistence: Persistence) => persistence.duplicateIdea('two'),
    create: (persistence: Persistence) => persistence.createOrdinaryIdea('New'),
    load: (persistence: Persistence) => persistence.loadIdea('two'),
    rename: (persistence: Persistence) => persistence.renameIdea('two', 'Renamed'),
    editInBackground: (persistence: Persistence) => (
      persistence.updateIdeaBoard!('two', (board) => ({ ...board }))
    ),
    agentEdit: async (persistence: Persistence) => {
      await persistence.beginAuthoritativeMutation(STATE, () => STATE)
      await persistence.sealAuthoritativeMutation(STATE)
      await persistence.finishAuthoritativeMutation()
    },
  }

  it.each<{ started: (keyof typeof start)[], order: string }>([
    { started: ['flush', 'export'], order: 'ask flush, ask export, export done, ask flush, flush done' },
    { started: ['flush', 'create'], order: 'ask authorize, ask flush, ask save, flush done, ask flush, create done' },
    { started: ['flush', 'load'], order: 'ask save, ask flush, ask flush, flush done, load done' },
    { started: ['export', 'import', 'export'], order: 'ask flush, ask export, export done, ask flush, ask import, import done, ask flush, ask export, export done' },
    { started: ['editInBackground', 'flush'], order: 'ask save, ask flush, ask flush, flush done, editInBackground done' },
    { started: ['flush', 'duplicate'], order: 'ask flush, ask duplicate, ask hydrate, ask acknowledge, ask flush, duplicate done, flush done' },
    { started: ['import', 'editInBackground'], order: 'ask flush, ask import, ask save, import done, ask flush, editInBackground done' },
    { started: ['agentEdit', 'rename'], order: 'ask flush, ask save, ask flush, ask flush, ask flush, agentEdit done, ask flush, ask save, ask flush, rename done' },
  ])('settles $started in the released order', async ({ started, order }) => {
    const events: string[] = []
    const { bridge, persistence } = connect({
      exportPortable: vi.fn(async () => ({ ok: true, value: { cancelled: true } })),
      importIdeaClosure: vi.fn(async () => ({ ok: true, value: { cancelled: true } })),
      duplicateIdea: vi.fn(async () => ({ ok: true, value: {} })),
      createOrdinaryIdea: vi.fn(async (ideaId: string) => (
        { ok: true, value: { ideaId, authorized: true, createdAt: AT } }
      )),
    })
    await persistence.hydrate()
    const asked = {
      hydrate: 'hydrate',
      ackHydration: 'acknowledge',
      commitGuiProjection: 'save',
      flush: 'flush',
      exportPortable: 'export',
      importIdeaClosure: 'import',
      duplicateIdea: 'duplicate',
      createOrdinaryIdea: 'authorize',
    }
    for (const [method, name] of Object.entries(asked)) {
      const call = bridge[method as keyof typeof bridge] as Mock
      const answer = call.getMockImplementation()!
      call.mockImplementation((...input: unknown[]) => {
        events.push(`ask ${name}`)
        return answer(...input)
      })
    }

    await Promise.all(started.map((name) => start[name](persistence).then(
      () => events.push(`${name} done`),
      () => events.push(`${name} failed`),
    )))

    expect(events.join(', ')).toBe(order)
  })
})

describe('Profile renderer persistence clean-up', () => {
  it('saves waiting edits after an export breaks in an unexpected way', async () => {
    let breakExport!: () => void
    const { bridge, persistence } = connect({
      exportPortable: vi.fn(() => new Promise((resolve) => {
        breakExport = () => resolve(undefined)
      })),
    })
    await persistence.hydrate()
    const exporting = persistence.exportPortable({ operationId: 'export-one' })
    await vi.waitFor(() => expect(bridge.exportPortable).toHaveBeenCalledOnce())
    persistence.schedule(STATE)
    const saved = persistence.flush()
    breakExport()

    await expect(exporting).rejects.toThrow(TypeError)
    await expect(saved).resolves.toMatchObject({ generation: 1 })
    expect(bridge.commitGuiProjection).toHaveBeenCalledOnce()
  })

  it('accepts edits again after a live barrier could not start', async () => {
    const { bridge, persistence } = connect({
      flush: vi.fn()
        .mockResolvedValueOnce(profileServiceFailure('conflict'))
        .mockResolvedValue({ ok: true, value: { generation: 1, revision: 8 } }),
    })
    await persistence.hydrate()
    await expect(persistence.beginAuthoritativeMutation(STATE)).rejects.toThrow('Profile flush failed')

    persistence.schedule(STATE)
    expect(bridge.commitGuiProjection).toHaveBeenCalledOnce()
    await expect(persistence.flush()).resolves.toMatchObject({ generation: 1 })
  })

  it.each([
    ['cannot begin', 0],
    ['is cancelled', undefined],
    ['cannot be sealed and is cancelled', 1],
  ])('lets a waiting rename go on when an agent edit %s', async (_end, refusedFlush) => {
    let flushes = 0
    const { bridge, persistence } = connect({
      flush: vi.fn(async () => {
        const refused = flushes === refusedFlush
        flushes += 1
        return refused
          ? profileServiceFailure('conflict')
          : { ok: true, value: { generation: 1_000, revision: 1_000 } }
      }),
    })
    await persistence.hydrate()
    const begun = persistence.beginAuthoritativeMutation(STATE)
    const renamed = persistence.renameIdea('two', 'Renamed')
    if (refusedFlush === 0) {
      await expect(begun).rejects.toThrow('Profile flush failed')
    } else {
      await begun
      if (refusedFlush === 1) {
        await expect(persistence.sealAuthoritativeMutation(STATE)).rejects.toThrow('Profile flush failed')
      }
      expect(persistence.waitForProfileOperation()).toBeDefined()
      await persistence.finishAuthoritativeMutation()
    }

    await renamed
    expect(persistence.waitForProfileOperation()).toBeUndefined()
    expect(bridge.commitGuiProjection).toHaveBeenLastCalledWith(expect.objectContaining({
      ideas: [expect.objectContaining({ name: 'one' }), expect.objectContaining({ name: 'Renamed' })],
    }))
  })

  it.each([
    ['a backup', (persistence: Persistence) => (
      persistence.restorePortableBackup({ operationId: 'restore', idempotencyKey: 'restore' })
    )],
    ['an earlier copy', (persistence: Persistence) => persistence.restoreRecovery('candidate')],
  ])('does not start a restore of %s during an agent edit, whenever that edit begins', async (_name, restore) => {
    for (let turns = 0; turns < 20; turns += 1) {
      let agentEdits = true
      const agentEditsAtRestore: boolean[] = []
      const startRestore = vi.fn(async () => {
        agentEditsAtRestore.push(agentEdits)
        return profileServiceFailure('internal')
      })
      const { persistence } = connect({ restorePortableBackup: startRestore, restoreRecovery: startRestore })
      await persistence.hydrate()
      await persistence.beginAuthoritativeMutation(STATE)
      const restoring = restore(persistence).catch(() => undefined)
      const finished = persistence.finishAuthoritativeMutation()
      agentEdits = false
      await finished
      for (let turn = 0; turn < turns; turn += 1) await Promise.resolve()
      agentEdits = startRestore.mock.calls.length === 0
      await persistence.beginAuthoritativeMutation(STATE)
      await persistence.finishAuthoritativeMutation()
      agentEdits = false
      await restoring

      expect(agentEditsAtRestore, `${turns} turns`).toEqual([false])
    }
  })

  it('frees recovery after a refused restore', async () => {
    const { persistence } = connect({
      restoreRecovery: vi.fn(async () => profileServiceFailure('internal')),
    })
    await persistence.hydrate()

    await expect(persistence.restoreRecovery('candidate')).rejects.toThrow('Profile recovery restore failed')
    await expect(persistence.restoreRecovery('candidate')).rejects.toThrow('Profile recovery restore failed')
  })

  it.each([
    ['was on show before', true],
    ['came up during it', false],
  ])('answers a failed checkpoint when the failure screen %s, and takes the next one', async (_name, failureShown) => {
    const target = new EventTarget()
    const answers: unknown[] = []
    target.addEventListener(PROFILE_RENDERER_CHECKPOINT_ACK_EVENT, (event) => {
      answers.push((event as CustomEvent).detail)
    })
    let screen = failureShown
    const capture = vi.fn(() => STATE).mockImplementationOnce(() => {
      screen = true
      throw new Error('not ready')
    })
    const unregister = registerProfileRendererCheckpointHandler(target, {
      schedule: () => 1,
      flush: async () => ({ generation: 1, nativeGeneration: 1, revision: 8 }),
    }, capture, { failureIsShown: () => screen })
    const request = (token: string) => target.dispatchEvent(
      new CustomEvent(PROFILE_RENDERER_CHECKPOINT_REQUEST_EVENT, { detail: { token } }),
    )

    request('first')
    await vi.waitFor(() => expect(answers).toEqual([{ token: 'first', ok: false, failureShown }]))
    request('second')
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    expect(answers[1]).toMatchObject({ token: 'second', ok: true, revision: 8 })
    unregister()
  })
})
