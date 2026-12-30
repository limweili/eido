import { describe, expect, it, vi } from 'vitest'
import { ProfileRendererPersistenceError } from '../graph/profileRendererPersistence'
import { profileServiceFailure, type ProfileSnapshot } from '../persistence/profileServiceContract'
import {
  PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT,
  PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT,
  type InstalledProfileBridge,
  type ProfileRendererAgentBarrierAck,
} from '../../electron/profileBridgeContract'
import { registerProfileAgentMutationBarrierHandler } from './profileAgentMutationBarrier'

class TestCustomEvent<Value> extends Event {
  constructor(type: string, readonly detail: Value) {
    super(type)
  }
}

describe('Profile Agent mutation barrier handler', () => {
  it('freezes renderer mutation before capturing an exact terminal seal', async () => {
    const target = new EventTarget()
    const order: string[] = []
    let frozen = false
    let captures = 0
    const persistence = {
      beginAuthoritativeMutation: vi.fn(async () => ({
        generation: 3, nativeGeneration: 2, revision: 7,
      })),
      sealAuthoritativeMutation: vi.fn(async () => {
        order.push('persist-seal')
        expect(frozen).toBe(true)
        return { generation: 4, nativeGeneration: 3, revision: 8 }
      }),
      applyAuthoritativeSnapshot: vi.fn(),
      finishAuthoritativeMutation: vi.fn(async () => ({
        generation: 4, nativeGeneration: 3, revision: 8,
      })),
    }
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    registerProfileAgentMutationBarrierHandler(
      target,
      {} as InstalledProfileBridge,
      persistence,
      () => {
        order.push('capture')
        captures += 1
        expect(frozen).toBe(captures > 1)
        return {} as never
      },
      {
        freezeMutationAdmission: () => {
          order.push('freeze')
          frozen = true
        },
      },
    )
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })
    dispatch(target, { token: 'update-seal', phase: 'begin' })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual(expect.objectContaining({
      token: 'update-seal', phase: 'begin', ok: true,
    })))

    dispatch(target, { token: 'update-seal', phase: 'seal' })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual({
      token: 'update-seal',
      phase: 'seal',
      ok: true,
      generation: 4,
      nativeGeneration: 3,
      revision: 8,
    }))
    dispatch(target, { token: 'update-seal', phase: 'seal' })
    await vi.waitFor(() => expect(acknowledgements.filter((ack) => (
      ack.token === 'update-seal' && ack.phase === 'seal' && ack.ok
    ))).toHaveLength(2))

    expect(order).toEqual(['capture', 'freeze', 'capture', 'persist-seal'])
    expect(persistence.sealAuthoritativeMutation).toHaveBeenCalledOnce()
  })

  it('resumes exact completion after ACK failure and releases the next barrier', async () => {
    const target = new EventTarget()
    const snapshot = { revision: 8 } as ProfileSnapshot
    const order: string[] = []
    let ackAttempts = 0
    const bridge = {
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'desktop-owner',
          snapshot,
          acknowledgement: { epoch: 'agent-epoch-8', revision: 8 },
        },
      })),
      ackHydration: vi.fn(async () => {
        ackAttempts += 1
        order.push(`ack:${ackAttempts}`)
        return ackAttempts === 1
          ? { ok: false as const, code: 'internal' as const, message: 'retry' }
          : {
              ok: true as const,
              value: { acknowledged: true as const, epoch: 'agent-epoch-8', revision: 8 },
            }
      }),
    } as unknown as InstalledProfileBridge
    const persistence = {
      beginAuthoritativeMutation: vi.fn(async () => {
        order.push('begin')
        return { generation: 2, nativeGeneration: 1, revision: 7 }
      }),
      sealAuthoritativeMutation: vi.fn(async () => ({
        generation: 2, nativeGeneration: 1, revision: 7,
      })),
      applyAuthoritativeSnapshot: vi.fn(() => {
        order.push('apply')
        return { status: 'applied' as const, revision: 8 }
      }),
      finishAuthoritativeMutation: vi.fn(async () => {
        order.push('finish')
        return { generation: 3, nativeGeneration: 1, revision: 9 }
      }),
    }
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })
    const onTerminalFailure = vi.fn()
    registerProfileAgentMutationBarrierHandler(
      target,
      bridge,
      persistence,
      () => ({}) as never,
      { onTerminalFailure, waitForRetry: async () => undefined },
    )

    dispatch(target, { token: 'barrier-one', phase: 'begin' })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual({
      token: 'barrier-one',
      phase: 'begin',
      ok: true,
      generation: 2,
      nativeGeneration: 1,
      revision: 7,
    }))
    dispatch(target, { token: 'barrier-one', phase: 'complete', revision: 8 })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual({
      token: 'barrier-one', phase: 'complete', ok: false,
    }))
    dispatch(target, { token: 'barrier-one', phase: 'complete', revision: 8 })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual({
      token: 'barrier-one', phase: 'complete', ok: true,
    }))

    expect(order).toEqual(['begin', 'apply', 'ack:1', 'ack:2', 'finish'])
    expect(bridge.hydrate).toHaveBeenCalledOnce()
    expect(persistence.applyAuthoritativeSnapshot).toHaveBeenCalledOnce()
    expect(onTerminalFailure).not.toHaveBeenCalled()

    dispatch(target, { token: 'barrier-two', phase: 'begin' })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual(expect.objectContaining({
      token: 'barrier-two', phase: 'begin', ok: true,
    })))
    dispatch(target, { token: 'barrier-two', phase: 'cancel' })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual({
      token: 'barrier-two', phase: 'cancel', ok: true,
    }))
    expect(persistence.finishAuthoritativeMutation).toHaveBeenCalledTimes(2)
  })

  it('latches cancellation while a timed-out begin is still draining renderer work', async () => {
    const target = new EventTarget()
    const began = deferred<{ generation: number; nativeGeneration: number; revision: number }>()
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    const persistence = {
      beginAuthoritativeMutation: vi.fn(() => began.promise),
      sealAuthoritativeMutation: vi.fn(async () => ({
        generation: 3, nativeGeneration: 2, revision: 7,
      })),
      applyAuthoritativeSnapshot: vi.fn(),
      finishAuthoritativeMutation: vi.fn(async () => ({
        generation: 4,
        nativeGeneration: 2,
        revision: 7,
      })),
    }
    const onTerminalFailure = vi.fn()
    registerProfileAgentMutationBarrierHandler(
      target,
      {} as InstalledProfileBridge,
      persistence,
      () => ({}) as never,
      { onTerminalFailure },
    )
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })

    dispatch(target, { token: 'late-begin', phase: 'begin' })
    await vi.waitFor(() => expect(persistence.beginAuthoritativeMutation).toHaveBeenCalled())
    dispatch(target, { token: 'late-begin', phase: 'cancel' })
    expect(persistence.finishAuthoritativeMutation).not.toHaveBeenCalled()

    began.resolve({ generation: 3, nativeGeneration: 2, revision: 7 })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual({
      token: 'late-begin', phase: 'cancel', ok: true,
    }))
    expect(persistence.finishAuthoritativeMutation).toHaveBeenCalledOnce()
    expect(acknowledgements).toContainEqual({
      token: 'late-begin',
      phase: 'begin',
      ok: true,
      generation: 3,
      nativeGeneration: 2,
      revision: 7,
    })
    expect(onTerminalFailure).not.toHaveBeenCalled()
  })

  it('refuses to seal an agent edit that has not begun yet', async () => {
    const target = new EventTarget()
    const checkpoint = { generation: 3, nativeGeneration: 2, revision: 7 }
    const began = deferred<typeof checkpoint>()
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    const persistence = {
      beginAuthoritativeMutation: vi.fn(() => began.promise),
      sealAuthoritativeMutation: vi.fn(async () => checkpoint),
      applyAuthoritativeSnapshot: vi.fn(),
      finishAuthoritativeMutation: vi.fn(async () => checkpoint),
    }
    const unregister = registerProfileAgentMutationBarrierHandler(
      target, {} as InstalledProfileBridge, persistence, () => ({}) as never,
    )
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })

    dispatch(target, { token: 'early-seal', phase: 'begin' })
    await vi.waitFor(() => expect(persistence.beginAuthoritativeMutation).toHaveBeenCalled())
    dispatch(target, { token: 'early-seal', phase: 'seal' })
    expect(acknowledgements).toEqual([{ token: 'early-seal', phase: 'seal', ok: false }])
    expect(persistence.sealAuthoritativeMutation).not.toHaveBeenCalled()

    began.resolve(checkpoint)
    await vi.waitFor(() => expect(acknowledgements).toHaveLength(2))
    dispatch(target, { token: 'early-seal', phase: 'cancel' })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual({ token: 'early-seal', phase: 'cancel', ok: true }))
    expect(persistence.finishAuthoritativeMutation).toHaveBeenCalledOnce()
    unregister()
  })

  it.each(['the end of an agent run', 'the end of a Board change'])(
    'cancels at once while it waits for %s, and lets the next agent edit wait',
    async (waitsFor) => {
      const target = new EventTarget()
      const busy = deferred()
      const acknowledgements: ProfileRendererAgentBarrierAck[] = []
      const checkpoint = { generation: 3, nativeGeneration: 2, revision: 7 }
      const beginAuthoritativeMutation = vi.fn(async () => checkpoint)
      let leases = 0
      registerProfileAgentMutationBarrierHandler(
        target,
        {} as InstalledProfileBridge,
        {
          beginAuthoritativeMutation,
          sealAuthoritativeMutation: vi.fn(),
          applyAuthoritativeSnapshot: vi.fn(),
          finishAuthoritativeMutation: vi.fn(async () => checkpoint),
        },
        () => ({}) as never,
        {
          async acquireExecutionLease() {
            if (leases > 0) throw new Error('Another lease is held')
            leases += 1
            if (waitsFor === 'the end of an agent run') await busy.promise
            return () => { leases -= 1 }
          },
          waitForRendererTransition: () => busy.promise,
        },
      )
      target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
        acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
      })
      const pause = () => new Promise((resolve) => { setTimeout(resolve, 0) })

      for (const token of ['first', 'second']) {
        dispatch(target, { token, phase: 'begin' })
        await pause()
        dispatch(target, { token, phase: 'cancel' })
        dispatch(target, { token, phase: 'cancel' })
      }
      expect(acknowledgements).toEqual(['first', 'first', 'second', 'second'].map((token) => (
        { token, phase: 'cancel', ok: true }
      )))

      dispatch(target, { token: 'third', phase: 'begin' })
      await pause()
      expect(beginAuthoritativeMutation).not.toHaveBeenCalled()
      busy.resolve()
      await vi.waitFor(() => expect(acknowledgements).toContainEqual({
        token: 'third', phase: 'begin', ok: true, ...checkpoint,
      }))
      expect(beginAuthoritativeMutation).toHaveBeenCalledOnce()
      dispatch(target, { token: 'third', phase: 'cancel' })
      await vi.waitFor(() => expect(leases).toBe(0))
    },
  )

  it('waits again for answers after each file operation, until none is left', async () => {
    const target = new EventTarget()
    const steps: string[] = []
    const fileOperations = ['export', 'backup']
    registerProfileAgentMutationBarrierHandler(
      target,
      {} as InstalledProfileBridge,
      {
        beginAuthoritativeMutation: vi.fn(async () => {
          steps.push('agent edit')
          return { generation: 1, nativeGeneration: 1, revision: 1 }
        }),
        sealAuthoritativeMutation: vi.fn(),
        applyAuthoritativeSnapshot: vi.fn(),
        finishAuthoritativeMutation: vi.fn(),
        waitForProfileOperation() {
          const operation = fileOperations.shift()
          return operation === undefined ? undefined : Promise.resolve().then(() => { steps.push(operation) })
        },
      },
      () => ({}) as never,
      { waitForRendererTransition: async () => { steps.push('answers') } },
    )

    dispatch(target, { token: 'agent-edit', phase: 'begin' })
    await vi.waitFor(() => expect(steps).toContain('agent edit'))

    expect(steps).toEqual(['answers', 'export', 'answers', 'backup', 'answers', 'agent edit'])
  })

  it('does not stop an agent run for an edit that was cancelled before its turn', async () => {
    const target = new EventTarget()
    const busy = deferred()
    const stopAgentRuns = vi.fn(async () => () => undefined)
    registerProfileAgentMutationBarrierHandler(
      target,
      {} as InstalledProfileBridge,
      {
        beginAuthoritativeMutation: vi.fn(),
        sealAuthoritativeMutation: vi.fn(),
        applyAuthoritativeSnapshot: vi.fn(),
        finishAuthoritativeMutation: vi.fn(),
      },
      () => ({}) as never,
      { acquireExecutionLease: stopAgentRuns, waitForRendererTransition: () => busy.promise },
    )
    const pause = () => new Promise((resolve) => { setTimeout(resolve, 0) })

    for (const token of ['first', 'second']) {
      dispatch(target, { token, phase: 'begin' })
      await pause()
      dispatch(target, { token, phase: 'cancel' })
    }
    expect(stopAgentRuns).toHaveBeenCalledOnce()
    busy.resolve()
    await pause()

    expect(stopAgentRuns).toHaveBeenCalledOnce()
  })

  it.each([
    ['ends', 'the Profile has no room for the last change of the user', profileServiceFailure('idea-remap-too-large'), true],
    ['fails', 'the last change of the user is refused for another reason', profileServiceFailure('invalid'), false],
    ['fails', 'the Profile service gives no reason', undefined, false],
  ])('%s an agent edit when %s', async (_result, _reason, failure, ok) => {
    const target = new EventTarget()
    const checkpoint = { generation: 1, nativeGeneration: 1, revision: 7 }
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    registerProfileAgentMutationBarrierHandler(
      target,
      {} as InstalledProfileBridge,
      {
        beginAuthoritativeMutation: vi.fn(async () => checkpoint),
        sealAuthoritativeMutation: vi.fn(),
        applyAuthoritativeSnapshot: vi.fn(),
        finishAuthoritativeMutation: vi.fn(async () => {
          throw new ProfileRendererPersistenceError('Synthetic refused save', failure)
        }),
      },
      () => ({}) as never,
    )
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })
    dispatch(target, { token: 'agent-edit', phase: 'begin' })
    await vi.waitFor(() => expect(acknowledgements).toHaveLength(1))
    dispatch(target, { token: 'agent-edit', phase: 'cancel' })
    await vi.waitFor(() => expect(acknowledgements).toHaveLength(2))

    expect(acknowledgements[1]).toEqual({ token: 'agent-edit', phase: 'cancel', ok })
  })

  it('keeps the next agent edit when the wait of a cancelled one fails', async () => {
    const target = new EventTarget()
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    const checkpoint = { generation: 3, nativeGeneration: 2, revision: 7 }
    let failWait!: (error: Error) => void
    const failingWait = new Promise<void>((_resolve, reject) => { failWait = reject })
    registerProfileAgentMutationBarrierHandler(
      target,
      {} as InstalledProfileBridge,
      {
        beginAuthoritativeMutation: vi.fn(async () => checkpoint),
        sealAuthoritativeMutation: vi.fn(),
        applyAuthoritativeSnapshot: vi.fn(),
        finishAuthoritativeMutation: vi.fn(async () => checkpoint),
      },
      () => ({}) as never,
      { waitForRendererTransition: vi.fn(async () => undefined).mockReturnValueOnce(failingWait as Promise<undefined>) },
    )
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })

    dispatch(target, { token: 'first', phase: 'begin' })
    await new Promise((resolve) => { setTimeout(resolve, 0) })
    dispatch(target, { token: 'first', phase: 'cancel' })
    dispatch(target, { token: 'second', phase: 'begin' })
    failWait(new Error('Synthetic wait failure'))
    await vi.waitFor(() => expect(acknowledgements).toHaveLength(2))
    dispatch(target, { token: 'second', phase: 'cancel' })
    await vi.waitFor(() => expect(acknowledgements).toEqual([
      { token: 'first', phase: 'cancel', ok: true },
      { token: 'second', phase: 'begin', ok: true, ...checkpoint },
      { token: 'second', phase: 'cancel', ok: true },
    ]))
  })

  it.each(['before', 'after'])('answers that nothing changed when the cancel arrives %s the begin fails', async (when) => {
    const target = new EventTarget()
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    let failBegin!: (error: Error) => void
    const failingBegin = new Promise<never>((_resolve, reject) => { failBegin = reject })
    registerProfileAgentMutationBarrierHandler(
      target,
      {} as InstalledProfileBridge,
      {
        beginAuthoritativeMutation: () => failingBegin,
        sealAuthoritativeMutation: vi.fn(),
        applyAuthoritativeSnapshot: vi.fn(),
        finishAuthoritativeMutation: vi.fn(),
      },
      () => ({}) as never,
    )
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })
    const pause = () => new Promise((resolve) => { setTimeout(resolve, 0) })

    dispatch(target, { token: 'failing', phase: 'begin' })
    await pause()
    if (when === 'before') dispatch(target, { token: 'failing', phase: 'cancel' })
    failBegin(new Error('Synthetic begin failure'))
    await pause()
    if (when === 'after') dispatch(target, { token: 'failing', phase: 'cancel' })
    await pause()

    expect(acknowledgements).toHaveLength(2)
    expect(acknowledgements).toContainEqual({ token: 'failing', phase: 'begin', ok: false })
    expect(acknowledgements).toContainEqual({ token: 'failing', phase: 'cancel', ok: true })
  })

  it('joins concurrent exact completion, replays a lost final ACK, and terminalizes active disposal', async () => {
    const target = new EventTarget()
    const finish = deferred<void>()
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    const onTerminalFailure = vi.fn()
    const bridge = {
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'desktop-owner',
          snapshot: { revision: 8 } as ProfileSnapshot,
          acknowledgement: { epoch: 'joined-epoch', revision: 8 },
        },
      })),
      ackHydration: vi.fn(async () => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch: 'joined-epoch', revision: 8 },
      })),
    } as unknown as InstalledProfileBridge
    const persistence = {
      beginAuthoritativeMutation: vi.fn(async () => ({
        generation: 1, nativeGeneration: 0, revision: 7,
      })),
      sealAuthoritativeMutation: vi.fn(async () => ({
        generation: 1, nativeGeneration: 0, revision: 7,
      })),
      applyAuthoritativeSnapshot: vi.fn(() => ({ status: 'applied' as const, revision: 8 })),
      finishAuthoritativeMutation: vi.fn(async () => {
        await finish.promise
        return { generation: 2, nativeGeneration: 1, revision: 9 }
      }),
    }
    const dispose = registerProfileAgentMutationBarrierHandler(
      target,
      bridge,
      persistence,
      () => ({}) as never,
      { onTerminalFailure },
    )
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })

    dispatch(target, { token: 'joined', phase: 'begin' })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual(expect.objectContaining({
      token: 'joined', phase: 'begin', ok: true,
    })))
    dispatch(target, { token: 'joined', phase: 'complete', revision: 8 })
    dispatch(target, { token: 'joined', phase: 'complete', revision: 8 })
    await vi.waitFor(() => expect(persistence.finishAuthoritativeMutation).toHaveBeenCalledOnce())
    finish.resolve()
    await vi.waitFor(() => expect(acknowledgements).toContainEqual({
      token: 'joined', phase: 'complete', ok: true,
    }))
    const successCount = acknowledgements.filter(ack => (
      ack.token === 'joined' && ack.phase === 'complete' && ack.ok
    )).length

    dispatch(target, { token: 'joined', phase: 'complete', revision: 8 })
    await vi.waitFor(() => expect(acknowledgements.filter(ack => (
      ack.token === 'joined' && ack.phase === 'complete' && ack.ok
    ))).toHaveLength(successCount + 1))
    expect(bridge.hydrate).toHaveBeenCalledOnce()
    expect(bridge.ackHydration).toHaveBeenCalledOnce()
    expect(persistence.applyAuthoritativeSnapshot).toHaveBeenCalledOnce()
    expect(persistence.finishAuthoritativeMutation).toHaveBeenCalledOnce()

    dispatch(target, { token: 'abandoned', phase: 'begin' })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual(expect.objectContaining({
      token: 'abandoned', phase: 'begin', ok: true,
    })))
    dispose()
    expect(onTerminalFailure).toHaveBeenCalledOnce()
  })

  it('holds a live execution lease until authoritative completion is released', async () => {
    const target = new EventTarget()
    const order: string[] = []
    const bridge = {
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'desktop-owner',
          snapshot: { revision: 8 } as ProfileSnapshot,
          acknowledgement: { epoch: 'lease-epoch', revision: 8 },
        },
      })),
      ackHydration: vi.fn(async () => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch: 'lease-epoch', revision: 8 },
      })),
    } as unknown as InstalledProfileBridge
    const persistence = {
      beginAuthoritativeMutation: vi.fn(async () => {
        order.push('begin')
        return { generation: 1, nativeGeneration: 0, revision: 7 }
      }),
      sealAuthoritativeMutation: vi.fn(async () => ({
        generation: 1, nativeGeneration: 0, revision: 7,
      })),
      applyAuthoritativeSnapshot: vi.fn(() => {
        order.push('apply')
        return { status: 'applied' as const, revision: 8 }
      }),
      finishAuthoritativeMutation: vi.fn(async () => {
        order.push('finish')
        return { generation: 2, nativeGeneration: 1, revision: 8 }
      }),
    }
    let held = false
    registerProfileAgentMutationBarrierHandler(
      target,
      bridge,
      persistence,
      () => ({}) as never,
      {
        acquireExecutionLease: async () => {
          expect(held).toBe(false)
          held = true
          order.push('lease')
          return () => {
            expect(held).toBe(true)
            held = false
            order.push('release')
          }
        },
      },
    )
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })

    dispatch(target, { token: 'leased', phase: 'begin' })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual(expect.objectContaining({
      token: 'leased', phase: 'begin', ok: true,
    })))
    expect(held).toBe(true)
    dispatch(target, { token: 'leased', phase: 'complete', revision: 8 })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual({
      token: 'leased', phase: 'complete', ok: true,
    }))

    expect(held).toBe(false)
    expect(order).toEqual(['lease', 'begin', 'apply', 'finish', 'release'])
  })

  it('rejects a competing begin without clearing the active barrier token, checkpoint, or execution lease', async () => {
    const target = new EventTarget()
    const bridge = {
      hydrate: vi.fn(async () => ({
        ok: true as const,
        value: {
          intentActorId: 'desktop-owner',
          snapshot: { revision: 8 } as ProfileSnapshot,
          acknowledgement: { epoch: 'owner-epoch', revision: 8 },
        },
      })),
      ackHydration: vi.fn(async () => ({
        ok: true as const,
        value: { acknowledged: true as const, epoch: 'owner-epoch', revision: 8 },
      })),
    } as unknown as InstalledProfileBridge
    const persistence = {
      beginAuthoritativeMutation: vi.fn(async () => ({
        generation: 1, nativeGeneration: 0, revision: 7,
      })),
      sealAuthoritativeMutation: vi.fn(async () => ({
        generation: 1, nativeGeneration: 0, revision: 7,
      })),
      applyAuthoritativeSnapshot: vi.fn(() => ({ status: 'applied' as const, revision: 8 })),
      finishAuthoritativeMutation: vi.fn(async () => ({
        generation: 2, nativeGeneration: 1, revision: 8,
      })),
    }
    let held = false
    let releaseCount = 0
    registerProfileAgentMutationBarrierHandler(
      target,
      bridge,
      persistence,
      () => ({}) as never,
      {
        acquireExecutionLease: async () => {
          expect(held).toBe(false)
          held = true
          return () => {
            held = false
            releaseCount += 1
          }
        },
      },
    )
    const acknowledgements: ProfileRendererAgentBarrierAck[] = []
    target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
      acknowledgements.push((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
    })

    dispatch(target, { token: 'barrier-a', phase: 'begin' })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual(expect.objectContaining({
      token: 'barrier-a', phase: 'begin', ok: true,
    })))
    expect(held).toBe(true)

    dispatch(target, { token: 'barrier-b', phase: 'begin' })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual({
      token: 'barrier-b', phase: 'begin', ok: false,
    }))
    expect(held).toBe(true)
    expect(releaseCount).toBe(0)
    expect(persistence.beginAuthoritativeMutation).toHaveBeenCalledOnce()

    dispatch(target, { token: 'barrier-a', phase: 'complete', revision: 8 })
    await vi.waitFor(() => expect(acknowledgements).toContainEqual({
      token: 'barrier-a', phase: 'complete', ok: true,
    }))
    expect(held).toBe(false)
    expect(releaseCount).toBe(1)
  })

  describe('while an Agent change holds the edits of the person', () => {
    const profileBridge = (ackHydration: () => Promise<unknown>) => ({
      hydrate: async () => ({
        ok: true,
        value: {
          intentActorId: 'desktop-owner',
          snapshot: { revision: 8 },
          acknowledgement: { epoch: 'epoch-8', revision: 8 },
        },
      }),
      ackHydration,
    } as unknown as InstalledProfileBridge)

    async function startBarrier(bridge: InstalledProfileBridge) {
      const target = new EventTarget()
      const checkpoint = { generation: 1, nativeGeneration: 1, revision: 7 }
      const releaseEdits = vi.fn(async () => checkpoint)
      registerProfileAgentMutationBarrierHandler(target, bridge, {
        beginAuthoritativeMutation: async () => checkpoint,
        sealAuthoritativeMutation: async () => checkpoint,
        applyAuthoritativeSnapshot: () => ({ status: 'applied', revision: 8 }),
        finishAuthoritativeMutation: releaseEdits,
      }, () => ({}) as never)
      const request = async (detail: Readonly<{ token: string; phase: string; revision?: number }>) => {
        const answered = new Promise<ProfileRendererAgentBarrierAck>((resolve) => {
          target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
            resolve((event as CustomEvent<ProfileRendererAgentBarrierAck>).detail)
          }, { once: true })
        })
        dispatch(target, detail)
        const answer = await answered
        await new Promise((resolve) => setTimeout(resolve, 0))
        return answer
      }
      expect(await request({ token: 'held', phase: 'begin' })).toMatchObject({ ok: true })
      return { request, releaseEdits }
    }

    const shown = { acknowledged: true, epoch: 'epoch-8', revision: 8 }

    it.each([
      { reason: 'confirms another revision than the one shown', value: { ...shown, revision: 9 } },
      { reason: 'confirms another reading than the one shown', value: { ...shown, epoch: 'epoch-7' } },
      { reason: 'does not confirm what is shown', value: { ...shown, acknowledged: false } },
    ])('keeps the edits held when the Profile $reason', async ({ value }) => {
      const { request, releaseEdits } = await startBarrier(profileBridge(async () => ({ ok: true, value })))

      expect(await request({ token: 'held', phase: 'complete', revision: 8 })).toMatchObject({ ok: false })
      expect(releaseEdits).not.toHaveBeenCalled()
    })

    it('refuses to end the change for a request that belongs to another change', async () => {
      const { request, releaseEdits } = await startBarrier(profileBridge(async () => ({ ok: true, value: shown })))

      expect(await request({ token: 'other', phase: 'cancel' })).toMatchObject({ ok: false })
      expect(await request({ token: 'other', phase: 'complete', revision: 8 })).toMatchObject({ ok: false })
      expect(releaseEdits).not.toHaveBeenCalled()
    })

    it('refuses to cancel a change that is saved and already shown', async () => {
      const { request, releaseEdits } = await startBarrier(profileBridge(async () => ({ ok: false })))
      expect(await request({ token: 'held', phase: 'complete', revision: 8 })).toMatchObject({ ok: false })

      expect(await request({ token: 'held', phase: 'cancel' })).toMatchObject({ ok: false })
      expect(releaseEdits).not.toHaveBeenCalled()
    })
  })
})

function dispatch(target: EventTarget, detail: unknown): void {
  target.dispatchEvent(new TestCustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, detail))
}

function deferred<Value = void>(): Readonly<{
  promise: Promise<Value>
  resolve(value: Value): void
}> {
  let resolve!: (value: Value) => void
  const promise = new Promise<Value>((next) => { resolve = next })
  return { promise, resolve }
}
