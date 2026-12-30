import type { ProfileGatewayOperationName, ProfileGatewaySessionService } from '../src/persistence/profileAgentGateway'
import type { ProfileAgentCommandBatchReceipt } from '../src/persistence/profileAgentCommandInstallation'
import type { ProfileAgentCommandRequest } from '../src/persistence/profileAgentCommandPlan'
import {
  profileServiceFailure,
  type NormalizedProfileQuery,
  type ProfileServiceFailure,
  type ProfileJsonValue,
  type ProfileQueryableRecordKind,
  type ProfileQueryItem,
  type ProfileServiceResult,
  PROFILE_QUERY_LIMITS,
} from '../src/persistence/profileServiceContract'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { isTooLongToShow, type AskHarnessPermission } from './aiHarnessPermissions'
import { createKnownText, readsOf, replacedText, textOf, type KnownText, type ReplacedText } from './boardRunKnownText'

export const BOARD_RUN_OPERATIONS = [
  'profile.status', 'idea.list', 'graph.query', 'record.get', 'mod-template.list', 'command.batch',
  'graph.neighbors', 'graph.bounds', 'result.inspect',
] as const satisfies readonly ProfileGatewayOperationName[]

const READABLE_KINDS: readonly ProfileQueryableRecordKind[] = [
  'block', 'board', 'board-settings', 'card', 'connection', 'follow-up-message', 'logical-asset',
  'mod-instance', 'output', 'output-version', 'transcript-message',
]
const READABLE_CARD_SETTINGS = ['aiProvider', 'cliReasoningEffort', 'contextOrder', 'linkPreviewExtras', 'noteFontSize', 'reachMode', 'researchDepth']
const READABLE_IN_A_CHAT = [
  'accepted', 'activeVersionId', 'answerVersions', 'attachmentNames', 'auto', 'chatMessages', 'chosenAnswerVersionId',
  'createdAt', 'debateMessages', 'debateParticipants', 'error', 'folderId', 'id', 'messages', 'mode', 'model', 'noteId',
  'number', 'ownAiRemoved', 'participantId', 'path', 'prompt', 'provider', 'provisional', 'range', 'reasoningEffort',
  'replyTo', 'role', 'source', 'standaloneParticipants', 'streaming', 'text', 'versions', 'workFiles',
]
const PROFILE_KINDS: readonly ProfileQueryableRecordKind[] = ['idea', 'mod-template']
const HISTORY_REFUSED = `The Board tools read only what is on the Board now. Use these recordKinds: ${READABLE_KINDS.join(', ')}. ${PROFILE_KINDS.join(' and ')} each need a query of their own.`
const DELETED_WITH_CARDS = ['connection', 'follow-up-message', 'highlight', 'output', 'output-version', 'transcript-message'] as const
const ASK_ALONE = `Ask for ${PROFILE_KINDS.join(' or ')} in a query of its own, without other recordKinds.`
const oldReason = (connectionIds: readonly string[]) =>
  `These Connections still have a reason from when they were Avoid before: ${connectionIds.join(', ')}. For each, send your own reason in the same command, or null to remove the old one.`
const DELETE_REFUSED = 'Eido did not allow this delete: the person did not say yes. Do not try it again unless they ask for it.'
const DELETE_TOO_LONG = 'Eido did not ask the person about this delete because the list is too long to show. Use smaller batches.'
const readAgain = (changed: readonly string[], reads: readonly NormalizedProfileQuery[]) =>
  `Nothing was changed. The text of ${changed.join(', ')} is not the text that you read last, or you have not read it. Read it again: send graph_query with exactly ${reads.map(read => JSON.stringify(read)).join(' and then with exactly ')}. If an answer is truncated, read the rest with its nextCursor as cursor. Keep what the person changed, then send the change with the revision from the first of these reads and a new idempotencyKey.`
const TOO_LONG_TO_REPLACE = 'Nothing was changed. This text is too long for you to read in full, so Eido does not let you replace it. Add a new Card instead.'
const UNREADABLE_CARD = 'A Card Eido could not read'

type Described = Readonly<{ key: string; line: string; content?: string }>
export type BoardRunMemory = Readonly<{ approvedDeletes: Map<string, string>; firstNames: Map<string, string>; knownText: KnownText }>

export function describeBoardTool(tool: Tool): Tool {
  if (tool.name === 'result.inspect') return { ...tool, description: 'Inspect the versions, transcripts and follow-ups of a Result at one revision.' }
  if (tool.name !== 'graph.query') return tool
  const { properties } = tool.inputSchema
  return { ...tool, inputSchema: { ...tool.inputSchema, properties: {
    ...properties,
    recordKinds: { ...properties?.recordKinds, items: { type: 'string', enum: [...READABLE_KINDS, ...PROFILE_KINDS] } },
  } } }
}

export const createBoardRunMemory = (): BoardRunMemory => ({ approvedDeletes: new Map(), firstNames: new Map(), knownText: createKnownText() })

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
    projection = ['from', 'kind', 'text', 'title', 'to'],
  ): Promise<Readonly<{ items: readonly ProfileQueryItem[]; complete: boolean }>> {
    const page = await base.query({
      recordKinds, ownerIds: [boardId], ...filter, limit: 200, byteLimit: 256 * 1024, projection,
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

  async function describeCard(cardId: string, others: Awaited<ReturnType<typeof records>>): Promise<Described> {
    const described = await describeCardText(cardId)
    return { ...described, content: described.content && others.complete ? JSON.stringify([described.content, deletedWith(cardId, others.items)]) : undefined }
  }

  async function describeCardText(cardId: string): Promise<Described> {
    const { name, content } = await readCard(cardId)
    const first = memory.firstNames.get(cardId)
    return { key: `card:${cardId}`, line: first === undefined || first === name ? name : `${first} (now: ${name})`, content }
  }

  async function describeConnection(connectionId: string): Promise<Described> {
    const key = `connection:${connectionId}`
    const [connection] = (await records(['connection'], { recordIds: [connectionId] })).items
    if (!connection) return { key, line: 'A Connection Eido could not read' }
    const ends = [anchorCard(connection.payload, 'from'), anchorCard(connection.payload, 'to')]
    const line = (await Promise.all(ends.map(async id => id ? (await describeCardText(id)).line : UNREADABLE_CARD))).join(' → ')
    return { key, line, content: JSON.stringify([line, connection.payload]) }
  }

  async function rememberNames(request: ProfileAgentCommandRequest): Promise<void> {
    const changing = new Set(request.commands.flatMap(({ payload }) => 'cardId' in payload && typeof payload.cardId === 'string' ? [payload.cardId] : []))
    await Promise.all([...changing].filter(id => !memory.firstNames.has(id)).map(async (id) => {
      const { name, found } = await readCard(id)
      if (found && !memory.firstNames.has(id)) memory.firstNames.set(id, name)
    }))
  }

  async function byId(kind: 'card' | 'connection' | 'output', ids: readonly string[], projection: readonly string[]): Promise<ProfileServiceResult<readonly ProfileQueryItem[]>> {
    const parts = Array.from({ length: Math.ceil(ids.length / PROFILE_QUERY_LIMITS.maxFilterValues) }, (_, index) => (
      ids.slice(index * PROFILE_QUERY_LIMITS.maxFilterValues, (index + 1) * PROFILE_QUERY_LIMITS.maxFilterValues)
    ))
    const pages = await Promise.all(parts.map(recordIds => (
      base.query({ recordKinds: [kind], ownerIds: [boardId], recordIds, limit: 200, byteLimit: 256 * 1024, projection: [...projection] })
    )))
    const failed = pages.find(page => !page.ok)
    if (failed && !failed.ok) return failed
    if (pages.some(page => page.ok && page.value.truncated)) return profileServiceFailure('internal')
    return { ok: true, value: pages.flatMap(page => page.ok ? page.value.items : []) }
  }

  async function resultOutputs(items: readonly ProfileQueryItem[]): Promise<ProfileServiceResult<ReadonlySet<string>>> {
    const outputIds = [...new Set(items.flatMap(({ kind, parentId }) => kind === 'output-version' && parentId ? [parentId] : []))].sort()
    const outputs = await byId('output', outputIds, ['resultCardId'])
    if (!outputs.ok) return outputs
    const cards = await byId('card', [...new Set(outputs.value.flatMap(({ payload }) => field(payload, 'resultCardId') ?? []))].sort(), ['kind'])
    if (!cards.ok) return cards
    const results = new Set(cards.value.filter(({ payload }) => field(payload, 'kind') === 'result').map(({ recordId }) => recordId))
    return { ok: true, value: new Set(outputs.value.filter(({ payload }) => results.has(field(payload, 'resultCardId') ?? '')).map(({ recordId }) => recordId)) }
  }

  async function currentItems(items: readonly ProfileQueryItem[]): Promise<ProfileServiceResult<readonly ProfileQueryItem[]>> {
    const results = await resultOutputs(items)
    if (!results.ok) return results
    const current = items.filter(({ kind }) => READABLE_KINDS.includes(kind) || PROFILE_KINDS.includes(kind)).map((item) => {
      if (item.kind === 'card') return { ...item, payload: currentCard(item.payload) }
      if (item.kind === 'connection') return { ...item, payload: currentConnection(item.payload) }
      if (item.kind === 'board') return { ...item, payload: without(item.payload, ['settings']) }
      if (item.kind === 'follow-up-message') return { ...item, payload: without(item.payload, ['inputs']) }
      if (item.kind !== 'output-version') return item
      return { ...item, payload: without(item.payload, results.value.has(item.parentId ?? '') ? ['sourceContext'] : ['sourceContext', 'text']) }
    })
    return { ok: true, value: current }
  }

  async function withCurrentItems<Page extends Readonly<{ items: readonly ProfileQueryItem[] }>>(page: ProfileServiceResult<Page>): Promise<ProfileServiceResult<Page>> {
    if (!page.ok) return page
    const items = await currentItems(page.value.items)
    return items.ok ? { ok: true, value: { ...page.value, items: items.value } } : items
  }

  const refuse = (message: string): ProfileServiceFailure => ({ ...profileServiceFailure('capability-denied'), message })

  async function refusalOfOldReason(request: ProfileAgentCommandRequest): Promise<ProfileServiceFailure | undefined> {
    const reasoned = new Set<string>()
    const unexplained = new Set<string>()
    for (const command of request.commands) {
      if (command.name !== 'connection.update-meaning') continue
      const { connectionId, polarity, reason } = command.payload
      if (reason !== undefined) reasoned.add(connectionId)
      if (polarity === 'pushesAgainst' && !reasoned.has(connectionId)) unexplained.add(connectionId)
    }
    if (!unexplained.size) return undefined
    return unlessRepeat(request, async () => {
      const connections = await byId('connection', [...unexplained].sort(), ['polarity', 'reason'])
      if (!connections.ok) return connections
      const withOldReason = connections.value
        .filter(({ payload }) => field(payload, 'polarity') !== 'pushesAgainst' && field(payload, 'reason'))
        .map(({ recordId }) => recordId)
      return withOldReason.length ? { ...profileServiceFailure('invalid'), message: oldReason(withOldReason) } : undefined
    })
  }

  async function textItems(replaced: readonly ReplacedText[], revision: number): Promise<ProfileServiceResult<readonly ProfileQueryItem[]>> {
    const items: ProfileQueryItem[] = []
    for (const read of readsOf(replaced)) {
      let cursor: string | undefined
      do {
        const page = await base.query({ ...read, ownerIds: [boardId], ...(cursor === undefined ? {} : { cursor }) })
        if (!page.ok) return page.code === 'invalid' ? refuse(TOO_LONG_TO_REPLACE) : page
        if (page.value.revision !== revision) return profileServiceFailure('conflict', { currentRevision: page.value.revision })
        items.push(...page.value.items)
        cursor = page.value.nextCursor
      } while (cursor !== undefined)
    }
    return { ok: true, value: items }
  }

  async function refusalToReplaceUnreadText(request: ProfileAgentCommandRequest): Promise<ProfileServiceFailure | undefined> {
    const replaced = replacedText(request.commands)
    if (!replaced.length) return undefined
    return unlessRepeat(request, async () => {
      const items = await textItems(replaced, request.expectedRevision)
      if (!items.ok) return items
      const changed = replaced.filter(({ kind, ownerId, field: name, blockId }) => {
        const item = items.value.find(({ kind: itemKind, recordId, parentId, ordinal }) => itemKind === kind && (
          kind === 'block' ? parentId === ownerId && (blockId === undefined ? ordinal === 0 : recordId === blockId)
            : (kind === 'mod-instance' ? parentId : recordId) === ownerId
        ))
        if (!item) return false
        if (kind === 'connection' && textOf(currentConnection(item.payload), name) === undefined) return false
        return !memory.knownText.isCurrent(item, name)
      })
      if (!changed.length) return undefined
      const names = new Set(changed.map(({ kind, ownerId }) => `${kind === 'connection' ? 'Connection' : 'Card'} ${ownerId}`))
      return { ...profileServiceFailure('conflict', { currentRevision: request.expectedRevision }), message: readAgain([...names], readsOf(changed)) }
    })
  }

  const modsOf = (cardIds: readonly string[], revision: number) => (
    textItems(cardIds.map(ownerId => ({ kind: 'mod-instance', ownerId, field: 'mod' })), revision)
  )

  async function knownModsToColor(request: ProfileAgentCommandRequest): Promise<ReadonlySet<string | null>> {
    const colored = request.commands.flatMap(({ name, payload }) => (
      name === 'card.set-identity' && 'card' in payload && 'cardId' in payload.card ? [payload.card.cardId] : []
    ))
    const mods = await modsOf(colored, request.expectedRevision)
    return new Set(mods.ok ? mods.value.filter(mod => memory.knownText.isCurrent(mod, 'mod')).map(({ parentId }) => parentId) : [])
  }

  async function rememberOwnMods({ commandResults, revision }: ProfileAgentCommandBatchReceipt, knownBefore: ReadonlySet<string | null>): Promise<void> {
    const own = commandResults.flatMap(result => (
      result.name === 'mod-instance.stamp' || (result.name === 'card.set-identity' && knownBefore.has(result.cardId)) ? [result.cardId] : []
    ))
    const mods = await modsOf(own, revision)
    if (mods.ok) memory.knownText.read(mods.value, revision)
  }

  async function unlessRepeat(
    request: ProfileAgentCommandRequest,
    check: () => Promise<ProfileServiceFailure | undefined>,
  ): Promise<ProfileServiceFailure | undefined> {
    const status = await base.status()
    if (!status.ok) return status
    if (request.expectedRevision > status.value.revision) return profileServiceFailure('conflict', { currentRevision: status.value.revision })
    const mayBeRepeat = request.expectedRevision < status.value.revision
    return mayBeRepeat ? undefined : check()
  }

  async function refusalToDelete(request: ProfileAgentCommandRequest): Promise<ProfileServiceFailure | undefined> {
    if (!request.commands.some(({ name }) => name.endsWith('.delete'))) return undefined
    const status = await base.status()
    if (!status.ok) return status
    if (request.expectedRevision > status.value.revision) return profileServiceFailure('conflict', { currentRevision: status.value.revision })
    const cards = new Set<string>()
    const connections = new Set<string>()
    for (const { name, payload } of request.commands) {
      if (!name.endsWith('.delete')) continue
      if ('cardId' in payload && typeof payload.cardId === 'string') cards.add(payload.cardId)
      else if ('connectionId' in payload) connections.add(payload.connectionId)
      else return refuse(DELETE_REFUSED)
    }
    const unapproved = ({ key, content }: Described) => content === undefined || memory.approvedDeletes.get(key) !== content
    const others = cards.size ? await records(DELETED_WITH_CARDS, {}, ['cardId', 'from', 'resultCardId', 'to']) : { items: [], complete: true }
    const [askedCards, askedConnections] = await Promise.all([
      Promise.all([...cards].map(id => describeCard(id, others))).then(items => items.filter(unapproved)),
      Promise.all([...connections].map(describeConnection)).then(items => items.filter(unapproved)),
    ])
    const asked = [...askedCards, ...askedConnections]
    if (!asked.length) return undefined
    const question = {
      title: `Delete ${[count(askedCards.length, 'Card'), count(askedConnections.length, 'Connection')].filter(Boolean).join(' and ')}`,
      detail: [
        ...asked.map(({ line }) => line),
        ...(askedCards.length ? ['', `This also deletes the Connections, results and highlights of ${askedCards.length === 1 ? 'this Card' : 'these Cards'}.`] : []),
      ].join('\n'),
    }
    if (isTooLongToShow(question)) return { ...refuse(DELETE_TOO_LONG), retryable: true }
    if (!await ask(question)) return refuse(DELETE_REFUSED)
    for (const { key, content } of asked) if (content !== undefined) memory.approvedDeletes.set(key, content)
    return undefined
  }

  return Object.freeze({
    status: () => base.status(),
    capabilities: () => base.capabilities(),
    query: async (request: NormalizedProfileQuery) => {
      const scoped = queryOnBoard(request, ideaId, boardId)
      if (!scoped) return profileServiceFailure('capability-denied')
      if (scoped.recordKinds?.some(kind => !READABLE_KINDS.includes(kind) && !PROFILE_KINDS.includes(kind))) return refuse(HISTORY_REFUSED)
      if (scoped.recordKinds?.some(kind => PROFILE_KINDS.includes(kind)) && scoped.recordKinds.length > 1) return { ...profileServiceFailure('invalid'), message: ASK_ALONE }
      const page = await withCurrentItems(await base.query(scoped))
      if (page.ok) memory.knownText.read(page.value.items, page.value.revision, scoped.projection)
      return page
    },
    inspectResult: onBoard(base.inspectResult && (async (request: Parameters<NonNullable<typeof base.inspectResult>>[0]) => {
      const page = await base.inspectResult!(request)
      return withCurrentItems(page)
    })),
    agentCardNeighbors: onBoard(base.agentCardNeighbors && (async (request: Parameters<NonNullable<typeof base.agentCardNeighbors>>[0]) => {
      const read = await base.agentCardNeighbors!(request)
      if (!read.ok) return read
      const items = read.value.items.map((item) => {
        const { reason, ...connection } = item.connection
        return reason === undefined || connection.polarity === 'pushesAgainst' ? item : { ...item, connection }
      })
      memory.knownText.read(items.map(({ connection }) => ({ kind: 'connection', recordId: connection.id, payload: connection })), read.value.revision)
      return { ok: true, value: { ...read.value, items } }
    })),
    agentCardSetBounds: onBoard(base.agentCardSetBounds),
    applyAgentCommandBatch: async (request: ProfileAgentCommandRequest) => {
      if (!base.applyAgentCommandBatch || !request.commands.every(({ payload }) => (
        'ideaId' in payload && payload.ideaId === ideaId
      )) || request.commands.some(({ name }) => name === 'idea.activate')) return profileServiceFailure('capability-denied')
      const oldReason = await refusalOfOldReason(request)
      if (oldReason) return oldReason
      const unread = await refusalToReplaceUnreadText(request)
      if (unread) return unread
      if (!request.dryRun) {
        const refusal = await refusalToDelete(request)
        if (refusal) return refusal
        await rememberNames(request)
      }
      const knownMods = request.dryRun ? new Set<string>() : await knownModsToColor(request)
      const applied = await base.applyAgentCommandBatch(request)
      if (applied.ok && !request.dryRun) {
        memory.approvedDeletes.clear()
        memory.knownText.wrote(request.commands, applied.value)
        await rememberOwnMods(applied.value, knownMods).catch(() => undefined)
      }
      return applied
    },
    close: async () => undefined,
  })
}

function deletedWith(cardId: string, others: readonly ProfileQueryItem[]): readonly string[] {
  const deleted = new Set([cardId])
  for (const { recordId, payload } of others) {
    if ([field(payload, 'cardId'), field(payload, 'resultCardId'), anchorCard(payload, 'from'), anchorCard(payload, 'to')].includes(cardId)) deleted.add(recordId)
  }
  for (let before = 0; before < deleted.size;) {
    before = deleted.size
    for (const { recordId, parentId } of others) if (parentId !== null && deleted.has(parentId)) deleted.add(recordId)
  }
  return [...deleted].sort()
}

function queryOnBoard(request: NormalizedProfileQuery, ideaId: string, boardId: string): NormalizedProfileQuery | undefined {
  const only = (values: readonly string[] | undefined, expected: string) => values?.length === 1 && values[0] === expected
  if (only(request.recordKinds, 'mod-template')) return request
  if (only(request.recordKinds, 'idea') || only(request.recordIds, ideaId)) {
    if (request.recordIds && !request.recordIds.includes(ideaId)) return undefined
    return { ...request, recordIds: [ideaId] }
  }
  if (request.ownerIds && !request.ownerIds.some(id => id === ideaId || id === boardId)) return undefined
  const { projection } = request
  return {
    ...request,
    recordKinds: request.recordKinds ?? READABLE_KINDS,
    ownerIds: [boardId, ideaId].sort(),
    ...(projection?.includes('reason') && !projection.includes('polarity') && projection.length < PROFILE_QUERY_LIMITS.maxProjectionFields
      ? { projection: [...projection, 'polarity'].sort() } : {}),
  }
}

function currentCard(payload: ProfileJsonValue): ProfileJsonValue {
  const meta = record(record(payload)?.meta)
  if (!meta) return without(payload, ['meta'])
  const settings = Object.fromEntries(Object.entries(meta).filter(([name]) => READABLE_CARD_SETTINGS.includes(name)))
  const unreadable = field(meta.unreadable ?? null, 'reason')
  return { ...record(payload), meta: {
    ...settings,
    ...(unreadable === undefined ? {} : { unreadable: { reason: unreadable } }),
    ...(meta.askV3 === undefined ? {} : { askV3: onlyChat(meta.askV3) }),
  } }
}

function currentConnection(payload: ProfileJsonValue): ProfileJsonValue {
  return field(payload, 'polarity') === 'pushesAgainst' ? payload : without(payload, ['reason'])
}

function onlyChat(value: ProfileJsonValue): ProfileJsonValue {
  if (Array.isArray(value)) return value.map(onlyChat)
  const fields = record(value)
  return fields ? Object.fromEntries(Object.entries(fields).flatMap(([name, entry]) => READABLE_IN_A_CHAT.includes(name) ? [[name, onlyChat(entry)]] : [])) : value
}

function without(payload: ProfileJsonValue, names: readonly string[]): ProfileJsonValue {
  const fields = record(payload)
  return fields ? Object.fromEntries(Object.entries(fields).filter(([name]) => !names.includes(name))) : payload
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
