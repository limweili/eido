import { expect, it } from 'vitest'
import {
  PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT,
  PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT,
  type InstalledProfileBridge,
  type ProfileRendererAgentBarrierRequest,
} from '../../electron/profileBridgeContract'
import { registerProfileAgentMutationBarrierHandler } from './profileAgentMutationBarrier'
import { registerProfileAgentRunRendererRuntime } from './profileAgentRunRendererRuntime'

it('answers a command line agent in the same turns as v0.3.0', async () => {
  const target = new EventTarget()
  const checkpoint = { generation: 1, nativeGeneration: 1, revision: 1 }
  const runtime = registerProfileAgentRunRendererRuntime(target, {
    isAuthorityReady: () => true,
    subscribeAuthorityReadiness: () => () => undefined,
    readLiveBoard: () => ({ ideaId: null, board: {} as never }),
    flush: async () => undefined,
  })
  registerProfileAgentMutationBarrierHandler(
    target,
    {
      hydrate: async () => ({
        ok: true,
        value: { snapshot: { revision: 2 }, acknowledgement: { epoch: 'e', revision: 2 } },
      }),
      ackHydration: async () => ({ ok: true, value: { acknowledged: true, epoch: 'e', revision: 2 } }),
    } as unknown as InstalledProfileBridge,
    {
      beginAuthoritativeMutation: async () => checkpoint,
      sealAuthoritativeMutation: async () => checkpoint,
      applyAuthoritativeSnapshot: () => ({ status: 'applied', revision: 2 }) as never,
      finishAuthoritativeMutation: async () => checkpoint,
    },
    () => ({}) as never,
    { acquireExecutionLease: runtime.acquireAuthoritativeMutationLease },
  )
  let answered = false
  target.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, () => { answered = true })
  const turnsToAnswer = async (request: ProfileRendererAgentBarrierRequest) => {
    answered = false
    target.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, { detail: request }))
    let turns = 0
    for (; !answered && turns < 50; turns += 1) await Promise.resolve()
    return turns
  }

  expect(await turnsToAnswer({ token: 'agent', phase: 'begin' })).toBe(4)
  expect(await turnsToAnswer({ token: 'agent', phase: 'complete', revision: 2 })).toBe(4)
})
