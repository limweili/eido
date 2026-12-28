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

const UNREADABLE_CARD = 'A Card Eido could not read'

type Described = Readonly<{ key: string; line: string; content?: string }>
export type BoardRunMemory = Readonly<{ approvedDeletes: Map<string, string>; firstNames: Map<string, string> }>

export const createBoardRunMemory = (): BoardRunMemory => ({ approvedDeletes: new Map(), firstNames: new Map() })

export function createBoardRunService(
  base: ProfileGatewaySessionService,
  { ideaId, memory, ask }: Readonly<{
    ideaId: string
    memory: BoardRunMemory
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

  async function readCard(cardId: string): Promise<Readonly<{ name: string; found: boolean; content?: string }>> {
    const [cards, blocks] = await Promise.all([
      records(['card'], { recordIds: [cardId] }),
      records(['block'], { parentIds: [cardId] }),
    ])
    const [card] = cards.items
    if (!card) return { name: UNREADABLE_CARD, found: false }
    const text = field(card.payload, 'title') || blocks.items.map(block => field(block.payload, 'text')).find(Boolean)
    const name = text?.replace(/\s+/g, ' ')
    const content = blocks.complete ? JSON.stringify([card.payload, blocks.items.map(({ recordId, payload }) => [recordId, payload])]) : undefined
    if (!name) return { name: blocks.complete ? 'Untitled Card' : UNREADABLE_CARD, found: blocks.complete, content }
    return { name: name.length > 80 ? `${name.slice(0, 79)}…` : name, found: true, content }
  }

  async function describeCard(cardId: string): Promise<Described> {
    const { name, content } = await readCard(cardId)
    const first = memory.firstNames.get(cardId)
    return { key: `card:${cardId}`, line: first === undefined || first === name ? name : `${first} (now: ${name})`, content }
  }

  async function describeConnection(connectionId: string): Promise<Described> {
    const key = `connection:${connectionId}`
    const [connection] = (await records(['connection'], { recordIds: [connectionId] })).items
    if (!connection) return { key, line: 'A Connection Eido could not read' }
    const ends = [anchorCard(connection.payload, 'from'), anchorCard(connection.payload, 'to')]
    const line = (await Promise.all(ends.map(async id => id ? (await describeCard(id)).line : UNREADABLE_CARD))).join(' → ')
    return { key, line, content: JSON.stringify([line, connection.payload]) }
  }

  async function rememberNames(request: ProfileAgentCommandRequest): Promise<void> {
    const changing = new Set(request.commands.flatMap(({ payload }) => 'cardId' in payload && typeof payload.cardId === 'string' ? [payload.cardId] : []))
    await Promise.all([...changing].filter(id => !memory.firstNames.has(id)).map(async (id) => {
      const { name, found } = await readCard(id)
      if (found && !memory.firstNames.has(id)) memory.firstNames.set(id, name)
    }))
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
    const unapproved = ({ key, content }: Described) => content === undefined || memory.approvedDeletes.get(key) !== content
    const [askedCards, askedConnections] = await Promise.all([
      Promise.all([...cards].map(describeCard)).then(items => items.filter(unapproved)),
      Promise.all([...connections].map(describeConnection)).then(items => items.filter(unapproved)),
    ])
    const asked = [...askedCards, ...askedConnections]
    if (!asked.length) return true
    const allowed = await ask({
      title: `Delete ${[count(askedCards.length, 'Card'), count(askedConnections.length, 'Connection')].filter(Boolean).join(' and ')}`,
      detail: [
        ...asked.map(({ line }) => line),
        ...(askedCards.length ? ['', `This also deletes the Connections, results and highlights of ${askedCards.length === 1 ? 'this Card' : 'these Cards'}.`] : []),
      ].join('\n'),
    })
    if (!allowed) return false
    for (const { key, content } of asked) if (content !== undefined) memory.approvedDeletes.set(key, content)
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
        return { ...profileServiceFailure('capability-denied'), message: 'Eido did not allow this delete: the person said no, or the list was too long to show. Do not try it again unless they ask for it.' }
      }
      if (!request.dryRun) await rememberNames(request)
      const applied = await base.applyAgentCommandBatch(request)
      if (applied.ok && !request.dryRun) memory.approvedDeletes.clear()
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
