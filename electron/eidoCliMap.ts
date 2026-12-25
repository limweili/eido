import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { Effect } from 'effect'
import {
  isProfileAgentCommandBatchReceipt,
  validateInstalledProfileAgentCommandRequest,
} from '../src/persistence/profileAgentCommandInstallation'
import { PROFILE_AGENT_COMMAND_LIMITS as limits } from '../src/persistence/profileAgentCommandManifest'
import type {
  ProfileAgentCardReference,
  ProfileAgentCommand,
  ProfileAgentCommandRequest,
} from '../src/persistence/profileAgentCommandPlan'
import {
  createProfileGatewayFailureResponse,
  type ProfileGatewayRequest,
} from '../src/persistence/profileAgentGateway'
import { profileServiceFailure, type ProfileJsonValue } from '../src/persistence/profileServiceContract'
import type { EidoCliGatewayFailure, EidoCliInvoked } from './eidoCli'
import { deriveEidoCliIdempotencyKey } from './eidoCliMutationKey'
import { layoutSpatialMap, MapInputError, type SpatialLayout, type SpatialNode } from './eidoCliSpatialLayout'
import { readEidoCliStdin } from './eidoCliValueSources'

export type EidoCliMapPlan = Readonly<{
  kind: 'map'
  source: string
  pretty: boolean
  ideaId?: string
  title?: string
  expectedRevision: number
  dryRun: boolean
  requestId: string
  idempotencyKey?: string
  commandId?: string
}>

type Step =
  | { kind: 'idea'; title: string }
  | { kind: 'create'; node: SpatialNode }
  | { kind: 'identity'; node: SpatialNode }
  | { kind: 'arrange'; nodes: readonly SpatialNode[] }
  | { kind: 'connect'; edge: SpatialLayout['connections'][number] }

type Batch = Readonly<{
  steps: readonly Step[]
  offset: number
  idempotencyKey: string
}>

function materialize(
  batch: Batch,
  plan: EidoCliMapPlan,
  ideaId: string,
  expectedRevision: number,
  createdIds: ReadonlyMap<string, string>,
): ProfileAgentCommandRequest {
  const commands: ProfileAgentCommand[] = []
  const ref = (key: string): ProfileAgentCardReference => {
    const cardId = createdIds.get(key)
    if (!cardId) throw new MapInputError(`Missing Card reference for ${key}.`)
    return { cardId }
  }
  for (const step of batch.steps) {
    const id = `${plan.commandId ?? 'map'}:${batch.offset + commands.length + 1}`
    if (step.kind === 'idea') {
      commands.push({ version: 1, id, name: 'idea.create', payload: { name: step.title } })
    } else if (step.kind === 'create') {
      const { node } = step
      const position = { x: node.x, y: node.y }
      commands.push({
        version: 1, id, name: 'card.create',
        payload: node.kind === 'group'
          ? { ideaId, kind: 'group', groupTitle: node.text, compressionPrompt: '', position }
          : { ideaId, kind: node.kind, body: node.text, position },
      })
    } else if (step.kind === 'arrange') {
      const frames = step.nodes.map(({ key, x, y, width, height }) => ({
        card: ref(key), position: { x, y }, size: { width, height },
      }))
      commands.push({ version: 1, id, name: 'cards.arrange', payload: { ideaId, frames } })
    } else if (step.kind === 'identity') {
      commands.push({
        version: 1, id, name: 'card.set-identity',
        payload: { ideaId, card: ref(step.node.key), identity: { preset: step.node.identity!, fill: 'soft' } },
      })
    } else {
      const { from, to, ...meaning } = step.edge
      commands.push({
        version: 1, id, name: 'connection.create',
        payload: { ideaId, from: ref(`note:${from}`), to: ref(`note:${to}`), ...meaning },
      })
    }
  }
  return {
    version: 1, schemaVersion: 1, expectedRevision, idempotencyKey: batch.idempotencyKey,
    commands, dryRun: plan.dryRun,
  }
}

function compileMap(layout: SpatialLayout, plan: EidoCliMapPlan) {
  const title = plan.title ?? layout.title
  if (!plan.ideaId && !title) throw new MapInputError('Provide a map title, --new-idea TITLE or --idea IDEA.')
  const key = plan.idempotencyKey ?? deriveEidoCliIdempotencyKey([
    'map', JSON.stringify([layout, plan.ideaId, title, plan.expectedRevision, plan.dryRun]),
  ])
  const batches: Batch[] = []
  const placeholder = 'x'.repeat(limits.maxIdBytes)
  const ids = new Map<string, string>()
  let commands = 0
  function append(chunk: Step[]): void {
    const batch = {
      steps: chunk, offset: commands,
      idempotencyKey: deriveEidoCliIdempotencyKey(['map', key, String(batches.length)]),
    }
    const request = materialize(batch, plan, plan.ideaId ?? placeholder, plan.expectedRevision, ids)
    if (Buffer.byteLength(JSON.stringify(request)) > limits.maxRequestBytes && chunk.length > 1) {
      const split = Math.ceil(chunk.length / 2)
      append(chunk.slice(0, split))
      append(chunk.slice(split))
      return
    }
    if (!validateInstalledProfileAgentCommandRequest(request).ok) {
      throw new MapInputError('Map batch exceeds Gateway limits. Shorten the text or --command-id.')
    }
    batches.push(batch)
    commands += request.commands.length
    for (const step of chunk) if (step.kind === 'create') ids.set(step.node.key, placeholder)
  }
  if (!plan.ideaId) append([{ kind: 'idea', title: title! }])
  const capacity = limits.maxCommands - 1
  for (let i = 0; i < layout.nodes.length; i += capacity) {
    const nodes = layout.nodes.slice(i, i + capacity)
    append(nodes.map(node => ({ kind: 'create', node })))
    const steps: Step[] = []
    for (const node of nodes) if (node.identity) steps.push({ kind: 'identity', node })
    steps.push({ kind: 'arrange', nodes })
    if (i + capacity >= layout.nodes.length) {
      for (const edge of layout.connections) steps.push({ kind: 'connect', edge })
    }
    for (let j = 0; j < steps.length; j += limits.maxCommands) append(steps.slice(j, j + limits.maxCommands))
  }
  const groups = layout.nodes.filter(n => n.kind === 'group').length
  const counts = {
    columns: layout.columns, groups, cards: layout.nodes.length - layout.columns - groups,
    connections: layout.connections.length, batches: batches.length, commands,
  }
  return { batches, counts }
}

type MapOutcome = Readonly<{
  invoked: EidoCliInvoked
  result?: unknown
  progress?: unknown
}>

const refuseBadMap = <A>(run: () => A) => Effect.suspend((): Effect.Effect<A, MapInputError> => {
  try {
    return Effect.succeed(run())
  } catch (error) {
    if (error instanceof MapInputError) return Effect.fail(error)
    throw error
  }
})

const readMapText = (input: AsyncIterable<string | Uint8Array>, from: 'stdin' | 'file') => (
  readEidoCliStdin(input, '--spec', limits.maxRequestBytes).pipe(
    Effect.mapError(({ usage }) => new MapInputError(
      usage.message.replace('--spec', 'map input').replace('stdin', from),
    )),
  )
)

const mapFileUnreadable = () => (
  new MapInputError('Map input could not be read. Check that the file exists and is readable.')
)

const readMapFile = Effect.fnUntraced(function* (file: string) {
  const before = yield* Effect.tryPromise({ try: () => lstat(file), catch: mapFileUnreadable })
  if (!before.isFile()) {
    return yield* Effect.fail(new MapInputError('Map input requires a regular file. Symlinks are unsupported.'))
  }
  return yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () => open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK),
      catch: mapFileUnreadable,
    }),
    Effect.fnUntraced(function* (handle) {
      const opened = yield* Effect.tryPromise({ try: () => handle.stat(), catch: mapFileUnreadable })
      if (!opened.isFile() || before.dev !== opened.dev || before.ino !== opened.ino) {
        return yield* Effect.fail(new MapInputError('Map input must be a stable regular file.'))
      }
      return yield* readMapText(
        handle.createReadStream({ autoClose: false, end: limits.maxRequestBytes }),
        'file',
      )
    }),
    handle => Effect.tryPromise({ try: () => handle.close(), catch: mapFileUnreadable }),
  )
})

export const executeEidoCliMap = Effect.fnUntraced(function* (
  plan: EidoCliMapPlan,
  stdin: AsyncIterable<string | Uint8Array>,
  invoke: (request: ProfileGatewayRequest) => Effect.Effect<EidoCliInvoked | undefined, EidoCliGatewayFailure>,
): Effect.fn.Return<MapOutcome, MapInputError> {
  const text = yield* plan.source === '-'
    ? readMapText(stdin, 'stdin')
    : readMapFile(plan.source.slice(1))
  const input = yield* Effect.try({
    try: () => JSON.parse(text) as unknown,
    catch: () => new MapInputError('Map input must be valid JSON with a columns array.'),
  })
  let layout = yield* refuseBadMap(() => layoutSpatialMap(input))
  let ideaId = plan.ideaId
  let revision = plan.expectedRevision
  let applied = 0
  const ids = new Map<string, string>()
  const createdCards = new Set<string>()
  const idMap = () => Object.fromEntries(layout.nodes.flatMap(node =>
    node.id && ids.has(node.key) ? [[node.id, ids.get(node.key)!]] : []))
  const fail = (invoked: EidoCliInvoked): MapOutcome => ({
    invoked, progress: { ideaId, completedBatches: applied, lastConfirmedRevision: revision, idMap: idMap() },
  })
  const internal = (invoked?: EidoCliInvoked) => fail({
    servedBy: 'headless', live: { state: 'unavailable' }, ...invoked,
    response: createProfileGatewayFailureResponse(plan.requestId, profileServiceFailure('internal')),
    hint: 'Could not verify the map response. Check eido changes before retrying.',
  })
  const send = (request: ProfileGatewayRequest) => invoke(request).pipe(
    Effect.orElseSucceed(() => undefined),
  )

  if (ideaId) {
    const read = yield* send({ version: 1, requestId: plan.requestId, operation: 'graph.bounds', params: { ideaId } })
    if (!read) return internal()
    if (!read.response.ok) return fail(read)
    const result = read.response.result
    if (read.response.requestId !== plan.requestId || !('bounds' in result) || result.ideaId !== ideaId) {
      return internal(read)
    }
    if (result.revision !== revision) {
      return fail({ ...read, response: createProfileGatewayFailureResponse(plan.requestId,
        profileServiceFailure('conflict', { currentRevision: result.revision })) })
    }
    if (result.bounds) {
      const { x, width } = result.bounds
      layout = yield* refuseBadMap(() => layoutSpatialMap(input, Math.max(0, Math.ceil(x + width + 400))))
    }
  }
  const { batches, counts } = yield* refuseBadMap(() => compileMap(layout, plan))
  const summary = () => ({
    dryRun: plan.dryRun, counts, batchCount: batches.length,
    layout: {
      nodes: layout.nodes.map(({ text: _text, ...node }) => (
        plan.dryRun ? node : { ...node, cardId: ids.get(node.key) }
      )),
      connections: layout.connections,
    },
  })
  for (const batch of batches) {
    const params = yield* refuseBadMap(() => materialize(batch, plan, ideaId ?? '', revision, ids))
    const invoked = yield* send({
      version: 1, requestId: plan.requestId, operation: 'command.batch',
      params: { ...params, commands: params.commands as unknown as ProfileJsonValue },
    })
    if (!invoked) return internal()
    const { response } = invoked
    if (!response.ok) return fail(invoked)
    const receipt = response.result
    if (response.requestId !== plan.requestId || !isProfileAgentCommandBatchReceipt(receipt)
      || receipt.previousRevision !== revision || receipt.dryRun !== plan.dryRun
      || receipt.commandResults.length !== params.commands.length) return internal(invoked)
    const results = new Map(receipt.commandResults.map(result => [result.commandId, result]))
    const pending = new Map<string, string>()
    for (const [index, command] of params.commands.entries()) {
      const result = results.get(command.id)
      if (!result || result.name !== command.name) return internal(invoked)
      if (result.name === 'idea.create') ideaId = result.ideaId
      if (result.name === 'card.create') {
        const step = batch.steps[index]
        if (step?.kind !== 'create' || createdCards.has(result.cardId)) return internal(invoked)
        createdCards.add(result.cardId)
        pending.set(step.node.key, result.cardId)
      }
    }
    if (plan.dryRun) return { invoked, result: { ...summary(), ideaId, preview: receipt } }
    for (const [key, cardId] of pending) ids.set(key, cardId)
    revision = receipt.revision
    applied++
    if (applied === batches.length) {
      return { invoked, result: { ...summary(), ideaId, idMap: idMap(), finalRevision: revision } }
    }
  }
  return internal()
})
