import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { registerProfileAgentMutationBarrierHandler } from '../src/desktop/profileAgentMutationBarrier'
import { createProfileRendererPersistence } from '../src/graph/profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../src/graph/store'
import {
  captureCurrentProfileRendererCommitState,
  flushDeferredPackagedProfileState,
} from '../src/graph/store/profileCapture'
import { waitForActiveProfileTransition } from '../src/graph/store/profileTransitions'
import type { Card, SavedBoard } from '../src/graph/types'
import type { ProfileGatewayResponse } from '../src/persistence/profileAgentGateway'
import type { ProfileSnapshot } from '../src/persistence/profileServiceContract'
import { runEidoCli } from './eidoCli'
import { createInstalledProfileHost, type InstalledProfileHost } from './installedProfileHost'
import {
  createInstalledProfileBridge,
  PROFILE_BRIDGE_CHANNEL,
  PROFILE_BRIDGE_VERSION,
  PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT,
  PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT,
  type ProfileBridgeRequest,
} from './profileBridgeContract'
import { runProfileJsonCli } from './profileJsonCli'
import { requestRendererProfileAgentBarrier } from './profileRendererAgentBarrier'
import { createInstalledProfileSaveIdentity } from './profileSaveIdentity'
import type { ProfileUtilityTransport } from './profileUtilityClient'
import { createProductionProfileSeed, createProfileUtilityHost, type ProfileUtilityHost } from './profileUtilityHost'
import { createProfileUtilityRequest, type ProfileUtilityInitializePayload } from './profileUtilityProtocol'

const AT = '2026-07-19T00:00:00.000Z'

let root: string
let utility: ProfileUtilityHost
let host: InstalledProfileHost
let persistence: ReturnType<typeof createProfileRendererPersistence>
let stopListening: () => void
let refusedSaves: string[]

const store = () => useGraph.getState()

const noteOf = (id: string): Card => (
  { id, kind: 'note', position: { x: 0, y: 0 }, blocks: [{ id: `${id}-block`, text: `Synthetic ${id}` }] }
)

const boardOf = (id: string): SavedBoard => ({
  version: 1,
  cards: [noteOf(`${id}-note`)],
  connections: [],
  outputs: [],
  runs: [],
  intentLog: [],
  updatedAt: AT,
})

const seed = (): ProfileSnapshot => ({
  ...createProductionProfileSeed(),
  activeIdeaId: 'first',
  ideas: ['first', 'second'].map((id) => ({ id, name: id, createdAt: AT, updatedAt: AT, lastOpenedAt: AT })),
  boards: { first: boardOf('first'), second: boardOf('second') },
})

const askUtility = (operation: 'hydrate' | 'close') => (
  utility.handle(createProfileUtilityRequest(randomUUID(), operation, {}))
)

function startUtility(): ProfileUtilityTransport {
  const port = new EventEmitter()
  utility = createProfileUtilityHost({ createInitialProfile: seed })
  let queue = Promise.resolve()
  return {
    postMessage(message) {
      const { kind, payload } = message as { kind: string; payload: ProfileUtilityInitializePayload }
      if (kind === 'close-acknowledgement') {
        setImmediate(() => port.emit('exit', 0))
        return
      }
      const request = structuredClone(message)
      queue = queue.then(async () => {
        const reply = kind === 'initialize' ? await utility.initialize(payload) : await utility.handle(request)
        port.emit('message', structuredClone(reply))
      })
    },
    kill() {
      void queue.then(() => askUtility('close')).then(() => port.emit('exit', 0))
      return true
    },
    on: (event, listener) => port.on(event, listener),
    removeListener: (event, listener) => port.removeListener(event, listener),
  }
}

async function startEido() {
  const ipc = new EventEmitter()
  const page = new EventTarget()
  const mainFrame = { url: 'eido://app/index.html' }
  const contents = {
    mainFrame,
    send(_channel: string, message: unknown) {
      const { token, phase, revision } = message as { token: string; phase: string; revision?: number }
      page.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token, phase, ...(revision === undefined ? {} : { revision }) },
      }))
    },
  }
  page.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
    ipc.emit(PROFILE_BRIDGE_CHANNEL, { sender: contents, senderFrame: mainFrame }, {
      version: PROFILE_BRIDGE_VERSION,
      kind: 'agent-barrier-ack',
      ...(event as CustomEvent<object>).detail,
    })
  })
  host = await createInstalledProfileHost({
    transport: startUtility(),
    initialize: {
      route: 'active-owner',
      databasePath: path.join(root, 'profile.sqlite'),
      portableTempRoot: path.join(root, 'portable'),
    },
    trustedActorId: 'actor-owner',
    createRequestId: randomUUID,
    createIdentity: createInstalledProfileSaveIdentity,
    createHydrationEpoch: randomUUID,
    acquireRendererAgentMutationBarrier: () => requestRendererProfileAgentBarrier({
      ipc,
      target: contents as never,
      createToken: randomUUID,
    }),
  })
  const bridge = createInstalledProfileBridge(async (_channel, request) => {
    const response = await host.route(request as ProfileBridgeRequest)
    if (!response.ok && response.operation === 'commit-gui-projection') refusedSaves.push(response.error.code)
    return response
  })
  resetGraphPersistenceForTests()
  persistence = createProfileRendererPersistence(bridge, { preferBoardDeltas: true })
  configureGraphPersistence({ kind: 'packaged-profile', persistence })
  stopListening = registerProfileAgentMutationBarrierHandler(
    page,
    bridge,
    persistence,
    captureCurrentProfileRendererCommitState,
    { waitForRendererTransition: waitForActiveProfileTransition },
  )
  useGraph.setState({ hydrated: false, profileStartupState: 'idle' })
  await store().hydrate()
  expect(store().profileStartupState).toBe('ready')
}

async function savedProfile(): Promise<ProfileSnapshot> {
  const { operation, result } = await askUtility('hydrate')
  if (operation !== 'hydrate' || !result.ok) throw new Error('The saved Profile could not be read')
  return result.value as ProfileSnapshot
}

async function eido(...argv: string[]) {
  const service = host.openAgentService({ client: 'eido-cli', sessionId: 'agent-session' })
  if (!service.ok) throw new Error(service.message)
  const output: string[] = []
  await runEidoCli({
    argv,
    createRequestId: randomUUID,
    describeGateway: () => { throw new Error('This journey asked for discovery') },
    stdin: (async function* () {})(),
    stdout: { write: (value) => { output.push(value) } },
    stderr: { write: () => undefined },
    runRaw: (io) => runProfileJsonCli({ ...io, openService: async () => service }),
  })
  const response = JSON.parse(output.join('')) as ProfileGatewayResponse
  if (!response.ok) throw new Error(`${argv.join(' ')}: ${response.error.code}`)
  return response.result as { revision: number }
}

async function agentEdits(...argv: string[]) {
  const { revision } = await eido('status')
  await eido(...argv, '--expected-revision', String(revision), '--idempotency-key', randomUUID(), '--apply')
}

const agentAddsNote = (ideaId: string) => agentEdits(
  'card', 'create', '--idea', ideaId, '--kind', 'note', '--x', '4000', '--y', '0', '--body', 'Synthetic agent Note',
)

const agentStampsMod = (ideaId: string, y: number) => agentEdits(
  'mod', 'stamp', 'builtin-mod-slider', '--template-version', '1', '--idea', ideaId, '--x', '4000', '--y', String(y),
)

async function save() {
  flushDeferredPackagedProfileState(persistence)
  return persistence.flush()
}

const modInstances = async () => (await savedProfile()).modInstances.map(({ recordId, ownerId, parentId, payload }) => (
  { recordId, ownerId, parentId, mod: payload.mod, source: payload.source }
))

async function expectSavedAndKeptAfterRestart() {
  const ideaId = store().currentIdeaId!
  store().setCardText(`${ideaId}-note`, 'Typed after Undo')
  await save().catch(() => undefined)
  expect(refusedSaves).toEqual([])
  const { cards } = store()
  const { nativeGeneration, revision } = await save()
  await host.shutdown({ nativeGeneration, revision })
  stopListening()
  await startEido()
  expect(store().currentIdeaId).toBe(ideaId)
  expect(store().cards.map(({ id, blocks, modV2 }) => ({ id, blocks, modV2 })))
    .toEqual(cards.map(({ id, blocks, modV2 }) => ({ id, blocks, modV2 })))
}

const hasCard = (id: string) => store().cards.some((card) => card.id === id)

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'eido-undo-mod-after-agent-'))
  refusedSaves = []
  await startEido()
})

afterEach(async () => {
  stopListening()
  resetGraphPersistenceForTests()
  await host.terminate()
  rmSync(root, { recursive: true, force: true })
})

it.each([
  ['a new Mod', () => store().addCard('mod', { x: 0, y: 900 })],
  ['a Mod from the library', () => store().addModFromLibrary('builtin-mod-slider', { x: 0, y: 900 })!],
])('saves %s that Undo brings back after an agent edits another Board', async (_name, add) => {
  const id = add()
  await save()
  const saved = await modInstances()
  expect(saved).toHaveLength(1)
  store().deleteCard(id)
  await save()
  expect(await modInstances()).toEqual([])
  await agentAddsNote('second')

  store().undo()

  expect(hasCard(id)).toBe(true)
  await expectSavedAndKeptAfterRestart()
  expect(await modInstances()).toEqual(saved)
})

it('saves an added Mod that Redo brings back after an agent edits another Board', async () => {
  const id = store().addCard('mod', { x: 0, y: 900 })
  await save()
  const saved = await modInstances()
  store().undo()
  await save()
  await agentAddsNote('second')

  store().redo()

  expect(hasCard(id)).toBe(true)
  await expectSavedAndKeptAfterRestart()
  expect(await modInstances()).toEqual(saved)
})

it.each([47, 165, 222])('saves every step of mixed Mod edits, Undo, Redo and agent edits, order %i', async (order) => {
  let state = order * 48_271
  const next = (limit: number) => {
    state = (state * 48_271) % 2_147_483_647
    return state % limit
  }
  const instanceIds = new Map<string, string>()
  const seenModIds = new Set<string>()
  for (let step = 1; step <= 20; step += 1) {
    const position = { x: 0, y: step * 300 }
    store().cards
      .filter(({ modV2 }) => modV2)
      .sort((left, right) => left.position.y - right.position.y || left.position.x - right.position.x)
      .forEach(({ id }) => seenModIds.add(id))
    const modIds = [...seenModIds].filter(hasCard)
    const modId = modIds[next(Math.max(1, modIds.length))]
    const ideaId = store().currentIdeaId!
    const otherIdeaId = ideaId === 'first' ? 'second' : 'first'
    const choice = next(22)
    if (choice < 2) store().addCard('mod', position)
    else if (choice < 4) store().addModFromLibrary('builtin-mod-slider', position)
    else if (choice < 5 && modId) store().duplicateCard(modId)
    else if (choice < 9 && modId) store().deleteCard(modId)
    else if (choice < 14) store().undo()
    else if (choice < 16) store().redo()
    else if (choice < 18) await agentAddsNote(otherIdeaId)
    else if (choice < 19) await agentStampsMod(next(2) ? ideaId : otherIdeaId, position.y)
    else if (choice < 20 && modId) await agentEdits('mod', 'delete', modId, '--idea', ideaId)
    else if (choice < 21) store().setCardText(`${ideaId}-note`, `Typed ${step}`)
    else await store().loadIdea(otherIdeaId)
    await save().catch(() => undefined)
    expect(refusedSaves).toEqual([])
    if (step % 10 === 0) await expectSavedAndKeptAfterRestart()
    for (const { parentId, recordId } of await modInstances()) {
      expect(instanceIds.get(parentId) ?? recordId).toBe(recordId)
      instanceIds.set(parentId, recordId)
    }
  }
})
