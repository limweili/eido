import type { ProfileGatewayOperationName, ProfileGatewaySessionService } from '../src/persistence/profileAgentGateway'
import type { ProfileAgentCommandRequest } from '../src/persistence/profileAgentCommandPlan'
import {
  profileServiceFailure,
  type NormalizedProfileQuery,
  type ProfileJsonValue,
  type ProfileQueryableRecordKind,
  type ProfileQueryItem,
  type ProfileServiceResult,
} from '../src/persistence/profileServiceContract'
import type { AskHarnessPermission } from './aiHarnessPermissions'

export const BOARD_RUN_OPERATIONS = [
  'profile.status', 'idea.list', 'graph.query', 'record.get', 'mod-template.list', 'command.batch',
  'agent.capabilities', 'graph.neighbors', 'graph.bounds', 'result.inspect',
] as const satisfies readonly ProfileGatewayOperationName[]

const NAMED_DELETES = 8
const UNREADABLE_CARD = 'A Card Eido could not read'

type Deletes = Readonly<{ cards: readonly string[]; connections: readonly string[] }>

export function createBoardRunService(
  base: ProfileGatewaySessionService,
  { ideaId, approvedDeletes, ask }: Readonly<{
    ideaId: string
    approvedDeletes: Set<string>
    ask: AskHarnessPermission
  }>,
): ProfileGatewaySessionService {
  const boardId = `board:${ideaId}`

  function onBoard<Request extends { ideaId: string }, Result>(
    invoke: ((request: Request) => Promise<ProfileServiceResult<Result>>) | undefined,
  ) {
    return async (request: Request): Promise<ProfileServiceResult<Result>> => (
      invoke && request.ideaId === ideaId ? invoke(request) : profileServiceFailure('capability-denied')
    )
  }

  async function records(
    recordKinds: readonly ProfileQueryableRecordKind[],
    filter: Pick<NormalizedProfileQuery, 'recordIds' | 'parentIds'>,
  ): Promise<Readonly<{ items: readonly ProfileQueryItem[]; complete: boolean }>> {
    const page = await base.query({
      recordKinds, ownerIds: [boardId], ...filter, limit: 200, byteLimit: 256 * 1024,
      projection: ['from', 'kind', 'text', 'title', 'to'],
    })
    return page.ok ? { items: page.value.items, complete: !page.value.truncated } : { items: [], complete: false }
  }

  async function cardName(cardId: string): Promise<string> {
    const [cards, blocks] = await Promise.all([
      records(['card'], { recordIds: [cardId] }),
      records(['block'], { parentIds: [cardId] }),
    ])
    const [card] = cards.items
    if (!card) return UNREADABLE_CARD
    const text = field(card.payload, 'title') || blocks.items.map(block => field(block.payload, 'text')).find(Boolean)
    const name = text?.replace(/\s+/g, ' ')
    if (!name) return blocks.complete ? 'Untitled Card' : UNREADABLE_CARD
    return name.length > 80 ? `${name.slice(0, 79)}…` : name
  }

  async function connectionName(connectionId: string): Promise<string> {
    const [connection] = (await records(['connection'], { recordIds: [connectionId] })).items
    if (!connection) return 'A Connection Eido could not read'
    const ends = [anchorCard(connection.payload, 'from'), anchorCard(connection.payload, 'to')]
    return (await Promise.all(ends.map(id => id ? cardName(id) : UNREADABLE_CARD))).join(' → ')
  }

  async function describe({ cards, connections }: Deletes): Promise<string> {
    const names = await Promise.all([
      ...cards.slice(0, NAMED_DELETES).map(cardName),
      ...connections.slice(0, NAMED_DELETES).map(connectionName),
    ])
    const hidden = cards.length + connections.length - names.length
    return [
      ...names,
      ...(hidden > 0 ? [`and ${hidden} more`] : []),
      ...(cards.length ? ['', `This also deletes the Connections, results and highlights of ${cards.length === 1 ? 'this Card' : 'these Cards'}.`] : []),
    ].join('\n')
  }

  async function mayDelete(request: ProfileAgentCommandRequest): Promise<boolean> {
    const cards = new Set<string>()
    const connections = new Set<string>()
    for (const { name, payload } of request.commands) {
      if (!name.endsWith('.delete')) continue
      if ('cardId' in payload && typeof payload.cardId === 'string') cards.add(payload.cardId)
      else if ('connectionId' in payload) connections.add(payload.connectionId)
      else return false
    }
    const pending = {
      cards: [...cards].filter(id => !approvedDeletes.has(`card:${id}`)),
      connections: [...connections].filter(id => !approvedDeletes.has(`connection:${id}`)),
    }
    if (!pending.cards.length && !pending.connections.length) return true
    const allowed = await ask({
      title: `Delete ${[count(pending.cards.length, 'Card'), count(pending.connections.length, 'Connection')].filter(Boolean).join(' and ')}`,
      detail: await describe(pending),
    })
    if (!allowed) return false
    for (const id of pending.cards) approvedDeletes.add(`card:${id}`)
    for (const id of pending.connections) approvedDeletes.add(`connection:${id}`)
    return true
  }

  return Object.freeze({
    status: () => base.status(),
    capabilities: () => base.capabilities(),
    query: async (request: NormalizedProfileQuery) => {
      const scoped = queryOnBoard(request, ideaId, boardId)
      return scoped ? base.query(scoped) : profileServiceFailure('capability-denied')
    },
    inspectResult: onBoard(base.inspectResult),
    agentCardNeighbors: onBoard(base.agentCardNeighbors),
    agentCardSetBounds: onBoard(base.agentCardSetBounds),
    applyAgentCommandBatch: async (request: ProfileAgentCommandRequest) => {
      if (!base.applyAgentCommandBatch || !request.commands.every(({ payload }) => (
        'ideaId' in payload && payload.ideaId === ideaId
      )) || request.commands.some(({ name }) => name === 'idea.activate')) return profileServiceFailure('capability-denied')
      if (!request.dryRun && !await mayDelete(request)) {
        return { ...profileServiceFailure('capability-denied'), message: 'The person using Eido did not allow this delete. Do not try it again unless they ask for it.' }
      }
      const applied = await base.applyAgentCommandBatch(request)
      if (applied.ok && !request.dryRun) approvedDeletes.clear()
      return applied
    },
    close: async () => undefined,
  })
}

function queryOnBoard(request: NormalizedProfileQuery, ideaId: string, boardId: string): NormalizedProfileQuery | undefined {
  const only = (values: readonly string[] | undefined, expected: string) => values?.length === 1 && values[0] === expected
  if (only(request.recordKinds, 'mod-template')) return request
  if (only(request.recordKinds, 'idea') || only(request.recordIds, ideaId)) {
    if (request.recordIds && !request.recordIds.includes(ideaId)) return undefined
    return { ...request, recordIds: [ideaId] }
  }
  if (request.ownerIds && !request.ownerIds.some(id => id === ideaId || id === boardId)) return undefined
  return { ...request, ownerIds: [boardId, ideaId].sort() }
}

function count(amount: number, noun: string): string {
  return amount ? `${amount} ${noun}${amount === 1 ? '' : 's'}` : ''
}

function field(payload: ProfileJsonValue, name: string): string | undefined {
  const value = record(payload)?.[name]
  return typeof value === 'string' ? value.trim() : undefined
}

function anchorCard(payload: ProfileJsonValue, end: 'from' | 'to'): string {
  const id = record(record(payload)?.[end])?.cardId
  return typeof id === 'string' ? id : ''
}

function record(value: unknown): Readonly<Record<string, ProfileJsonValue>> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, ProfileJsonValue>> : undefined
}
