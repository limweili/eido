import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect } from 'vitest'
import { registerProfileAgentMutationBarrierHandler } from '../../src/desktop/profileAgentMutationBarrier'
import { createProfileRendererPersistence } from '../../src/graph/profileRendererPersistence'
import { configureGraphPersistence, resetGraphPersistenceForTests, useGraph } from '../../src/graph/store'
import {
  captureCurrentProfileRendererCommitState,
  flushDeferredPackagedProfileState,
} from '../../src/graph/store/profileCapture'
import { waitForActiveProfileTransition } from '../../src/graph/store/profileTransitions'
import type { Card, SavedBoard } from '../../src/graph/types'
import type { ProfileAgentCommand } from '../../src/persistence/profileAgentCommandPlan'
import type { ProfileGatewayResponse } from '../../src/persistence/profileAgentGateway'
import type { ProfileSnapshot } from '../../src/persistence/profileServiceContract'
import { createBoardRunMemory, createBoardRunService } from '../boardRunService'
import { runEidoCli } from '../eidoCli'
import { createInstalledProfileHost, type InstalledProfileHost } from '../installedProfileHost'
import {
  createInstalledProfileBridge,
  PROFILE_BRIDGE_CHANNEL,
  PROFILE_BRIDGE_VERSION,
  PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT,
  PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT,
  type ProfileBridgeRequest,
} from '../profileBridgeContract'
import { runProfileJsonCli } from '../profileJsonCli'
import { requestRendererProfileAgentBarrier } from '../profileRendererAgentBarrier'
import { createMonotonicProfileSaveIdentityFactory } from '../profileSaveIdentity'
import type { ProfileUtilityTransport } from '../profileUtilityClient'
import { createProductionProfileSeed, createProfileUtilityHost, type ProfileUtilityHost } from '../profileUtilityHost'
import { createProfileUtilityRequest, type ProfileUtilityInitializePayload } from '../profileUtilityProtocol'

const AT = '2026-07-19T00:00:00.000Z'

let root: string
let utility: ProfileUtilityHost
let host: InstalledProfileHost
let persistence: ReturnType<typeof createProfileRendererPersistence>
let stopListening: () => void
let editBeforeAgentUpdate: () => void = () => undefined
const refusedSaves: string[] = []
const submittedSaves: string[] = []
const reasonsToClose: string[] = []
let agentWaitMs: number | undefined
let chooseExportFile: () => Promise<string | undefined> = async () => undefined
let chooseBackupFile: () => Promise<string | undefined> = async () => backupFile()
let eachMessage: () => void | Promise<void> = () => undefined
let windowAnswersAgents = true
let agentAsks: () => void = () => undefined

export function oneAfterTheOther(step: () => void | Promise<void>) {
  let last = Promise.resolve()
  return () => {
    const turn = last.then(step)
    last = turn.catch(() => undefined)
    return turn
  }
}

export function withStepAroundEachMessage<Request, Response>(
  step: () => void | Promise<void>,
  handle: (request: Request) => Promise<Response>,
) {
  const beforeRequest = oneAfterTheOther(step)
  const beforeResponse = oneAfterTheOther(step)
  return async (request: Request) => {
    await beforeRequest()
    const response = await handle(request)
    await beforeResponse()
    return response
  }
}

export function onEachProfileMessage(step: typeof eachMessage) {
  eachMessage = step
}

export const boardFile = () => path.join(root, 'board.eido')
export const backupFile = () => path.join(root, 'backup.eido')

export function whenChoosingAnExportFile(choose: typeof chooseExportFile) {
  chooseExportFile = choose
}

export function whenChoosingABackup(choose: typeof chooseBackupFile) {
  chooseBackupFile = choose
}

export const whenAnAgentAsks = () => new Promise<void>((resolve) => { agentAsks = resolve })

export function loseAnswersToAgents() {
  windowAnswersAgents = false
}

export function letAgentsWaitFor(ms: number) {
  agentWaitMs = ms
}

export const store = () => useGraph.getState()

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
  page.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, () => { agentAsks() })
  const mainFrame = { url: 'eido://app/index.html' }
  const contents = {
    mainFrame,
    send(_channel: string, message: unknown) {
      const { token, phase, revision } = message as { token: string; phase: string; revision?: number }
      if (phase === 'complete') editBeforeAgentUpdate()
      page.dispatchEvent(new CustomEvent(PROFILE_RENDERER_AGENT_BARRIER_REQUEST_EVENT, {
        detail: { token, phase, ...(revision === undefined ? {} : { revision }) },
      }))
    },
  }
  page.addEventListener(PROFILE_RENDERER_AGENT_BARRIER_ACK_EVENT, (event) => {
    if (!windowAnswersAgents) return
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
    createIdentity: createMonotonicProfileSaveIdentityFactory(() => Date.now()),
    createHydrationEpoch: randomUUID,
    acquireRendererAgentMutationBarrier: () => requestRendererProfileAgentBarrier({
      ipc,
      target: contents as never,
      createToken: randomUUID,
      timeoutMs: agentWaitMs,
    }),
    choosePortableExportPath: () => chooseExportFile(),
    chooseIdeaExportPath: () => chooseExportFile(),
    choosePortableImportPath: async () => boardFile(),
    choosePortableRestorePath: () => chooseBackupFile(),
    onRendererAgentMutationBarrierFailure: (error) => { reasonsToClose.push(error.message) },
    utilityExitTimeoutMs: 20_000,
  })
  const route = withStepAroundEachMessage(() => eachMessage(), async (request: ProfileBridgeRequest) => {
    if (request.operation === 'commit-gui-projection') submittedSaves.push(request.requestId)
    const response = await host.route(request)
    if (!response.ok && response.operation === 'commit-gui-projection') refusedSaves.push(response.error.code)
    return response
  })
  const bridge = createInstalledProfileBridge((_channel, request) => route(request as ProfileBridgeRequest))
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
  useGraph.setState({ hydrated: false, profileStartupState: 'idle', waitingText: {} })
  await store().hydrate()
  expect(store().profileStartupState).toBe('ready')
}

export async function savedProfile(): Promise<ProfileSnapshot> {
  const { operation, result } = await askUtility('hydrate')
  if (operation !== 'hydrate' || !result.ok) throw new Error('The saved Profile could not be read')
  return result.value as ProfileSnapshot
}

function openAgentService() {
  const service = host.openAgentService({ client: 'eido-cli', sessionId: 'agent-session' })
  if (!service.ok) throw new Error(service.message)
  return service
}

async function runEido(argv: readonly string[], input = '') {
  const output: string[] = []
  await runEidoCli({
    argv,
    createRequestId: randomUUID,
    describeGateway: () => { throw new Error('This journey asked for discovery') },
    stdin: (async function* () { yield input })(),
    stdout: { write: (value) => { output.push(value) } },
    stderr: { write: () => undefined },
    runRaw: (io) => runProfileJsonCli({ ...io, openService: async () => openAgentService() }),
  })
  const response = JSON.parse(output.join('')) as ProfileGatewayResponse
  if (!response.ok) throw new Error(`${argv.join(' ')}: ${response.error.code}`)
  return response.result as { revision: number }
}

export const eido = (...argv: string[]) => runEido(argv)

export async function agentRunsBatch(commands: readonly object[]) {
  const { revision } = await eido('status')
  await runEido(['batch'], JSON.stringify({
    version: 1,
    requestId: randomUUID(),
    operation: 'command.batch',
    params: {
      version: 1,
      schemaVersion: 1,
      expectedRevision: revision,
      idempotencyKey: randomUUID(),
      dryRun: false,
      commands,
    },
  }))
}

export async function agentEdits(...argv: string[]) {
  const { revision } = await eido('status')
  await eido(...argv, '--expected-revision', String(revision), '--idempotency-key', randomUUID(), '--apply')
}

export async function agentEditsWhile(edit: () => void, ...argv: string[]) {
  editBeforeAgentUpdate = edit
  try {
    await agentEdits(...argv)
  } finally {
    editBeforeAgentUpdate = () => undefined
  }
}

export const agentEditEnds = () => persistence.waitForProfileOperation()

type CommandOf<Name extends ProfileAgentCommand['name']> = Extract<ProfileAgentCommand, { name: Name }>
type WithoutBoard<Payload> = Payload extends unknown ? Omit<Payload, 'ideaId'> : never
type AgentCall = {
  [Name in ProfileAgentCommand['name']]: readonly [name: Name, payload: WithoutBoard<CommandOf<Name>['payload']>]
}[ProfileAgentCommand['name']]

export function startAgentInCard() {
  const ideaId = store().currentIdeaId!
  const tools = createBoardRunService(openAgentService().value, {
    ideaId, memory: createBoardRunMemory(), ask: async () => true,
  })
  return {
    async readBoard() {
      let cursor: string | undefined
      do {
        const page = await tools.query({
          recordKinds: ['block', 'card', 'connection', 'mod-instance'], limit: 200, byteLimit: 256 * 1024,
          ...(cursor === undefined ? {} : { cursor }),
        })
        if (!page.ok) return
        cursor = page.value.nextCursor
      } while (cursor !== undefined)
    },
    async send(...calls: readonly AgentCall[]) {
      const status = await tools.status()
      if (!status.ok) throw new Error(status.message)
      return tools.applyAgentCommandBatch!({
        version: 1,
        schemaVersion: 1,
        expectedRevision: status.value.revision,
        idempotencyKey: randomUUID(),
        dryRun: false,
        commands: calls.map(([name, payload], index) => (
          { version: 1, id: `call-${index}`, name, payload: { ideaId, ...payload } } as unknown as ProfileAgentCommand
        )),
      })
    },
  }
}

export async function agentInCard(...calls: readonly AgentCall[]): Promise<readonly string[]> {
  const agent = startAgentInCard()
  const send = async () => {
    await agent.readBoard()
    return agent.send(...calls)
  }
  let applied = await send()
  for (let retry = 0; retry < 5 && !applied.ok && applied.code === 'conflict'; retry += 1) applied = await send()
  if (!applied.ok) throw new Error(`${calls.map(([name]) => name).join(', ')}: ${applied.code}`)
  return applied.value.commandResults.flatMap((result) => (
    'cardId' in result ? [result.cardId] : 'connectionId' in result ? [result.connectionId] : []
  ))
}

export const agentAddsNote = (ideaId: string) => agentEdits(
  'card', 'create', '--idea', ideaId, '--kind', 'note', '--x', '4000', '--y', '0', '--body', 'Synthetic agent Note',
)

export const agentStampsMod = (ideaId: string, y: number) => agentEdits(
  'mod', 'stamp', 'builtin-mod-slider', '--template-version', '1', '--idea', ideaId, '--x', '4000', '--y', String(y),
)

export async function save() {
  flushDeferredPackagedProfileState(persistence)
  return persistence.flush()
}

export const modInstances = async () => (await savedProfile()).modInstances.map(({ recordId, ownerId, parentId, payload }) => (
  { recordId, ownerId, parentId, mod: payload.mod, source: payload.source }
))

export async function restart(whileClosed: (databasePath: string) => void = () => undefined) {
  const { nativeGeneration, revision } = await save()
  await host.shutdown({ nativeGeneration, revision })
  stopListening()
  whileClosed(path.join(root, 'profile.sqlite'))
  await startEido()
  expect((await savedProfile()).revision, 'Eido rebuilt the Profile when it started').toBe(revision)
}

export async function startAgainAfterRefusedSave() {
  stopListening()
  await host.terminate()
  await startEido()
}

export async function expectSavedAndKeptAfterRestart() {
  const ideaId = store().currentIdeaId!
  store().setCardText(`${ideaId}-note`, 'Typed after Undo')
  await save().catch(() => undefined)
  expect(refusedSaves).toEqual([])
  const { cards } = store()
  await restart()
  expect(store().currentIdeaId).toBe(ideaId)
  expect(store().cards.map(({ id, blocks, modV2 }) => ({ id, blocks, modV2 })))
    .toEqual(cards.map(({ id, blocks, modV2 }) => ({ id, blocks, modV2 })))
}

export const hasCard = (id: string) => store().cards.some((card) => card.id === id)

export function useLiveEido() {
  beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'eido-live-'))
    refusedSaves.length = 0
    chooseBackupFile = async () => backupFile()
    reasonsToClose.length = 0
    agentWaitMs = undefined
    windowAnswersAgents = true
    onEachProfileMessage(() => undefined)
    submittedSaves.length = 0
    whenChoosingAnExportFile(async () => undefined)
    await startEido()
  })

  afterEach(async () => {
    stopListening()
    resetGraphPersistenceForTests()
    await host.terminate()
    rmSync(root, { recursive: true, force: true })
  })

  return { refusedSaves, submittedSaves, reasonsToClose }
}
