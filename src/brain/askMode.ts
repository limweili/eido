import type { AiProvider, ReasoningEffort } from '../graph/types'
import type { RoomDelivery } from './roomDelivery'
import type { RoomName } from './roomMentions'
import type { CliWorkFileReference } from './cliWork'
import { remapRoomContextReceipt } from './roomContextReceipt'
import { cardIdentityPresetSolid } from '../graph/cardIdentityPresets'
import { useSyncExternalStore } from 'react'
import { DEFAULT_MODEL, DEFAULT_MODEL_SLUGS } from './models'
import { incomingConnections, cardById } from '../graph/graphHelpers'
import { newId } from '../shared/ids'
import type { Card, Connection, ConnectionGroupMode, SavedBoard, SourceContextSnapshot } from '../graph/types'
import { canBeAiConnection, cardIdentityColor, isAiConnection } from '../graph/aiConnection'

export type AskMode = 'answer' | 'chat' | 'debate'

export type DebateParticipant = {
  id: string
  noteId?: string
  model: string
  provider?: AiProvider
  reasoningEffort?: ReasoningEffort
  auto?: boolean
}

export type InlineContextTopologyEntry = {
  cardId: string
  relation: 'feeds-strong' | 'feeds-weak' | 'constrains' | 'modifies'
  hop: number
  groupMode?: ConnectionGroupMode
}

export type InlineAnswerVersion = {
  provider?: AiProvider
  id: string
  number: number
  text: string
  prompt?: string
  model: string
  createdAt: string
  accepted?: boolean
  streaming?: boolean
  provisional?: boolean
  error?: string
  sourceContext?: SourceContextSnapshot
  contextTopology?: InlineContextTopologyEntry[]
}

type RoomAttribution = {
  replyTo?: import('./roomReplies').RoomReply
  workFiles?: readonly CliWorkFileReference[]
  attachmentNames?: string[]
  provider?: AiProvider
  delivery?: RoomDelivery
  participantId?: string
}

export type InlineChatMessage = RoomAttribution & {
  id: string
  role: 'user' | 'assistant'
  text: string
  model?: string
  createdAt: string
  streaming?: boolean
  provisional?: boolean
  error?: string
}

export type DebateMessageSource = 'provider' | 'simulated'

export type InlineDebateMessage = RoomAttribution & {
  id: string
  role: 'user' | 'speaker'
  text: string
  noteId?: string
  noteTitle?: string
  noteColor?: string
  model?: string
  source?: DebateMessageSource
  createdAt: string
  streaming?: boolean
  provisional?: boolean
  error?: string
}

export type RoomMessage = InlineChatMessage | InlineDebateMessage
export type RoomVersion = {
  provider?: AiProvider
  id: string
  number: number
  messages: RoomMessage[]
  createdAt?: string
  model?: string
  accepted?: boolean
  sourceContext?: SourceContextSnapshot
  contextTopology?: InlineContextTopologyEntry[]
}

export type AskRoom = {
  versions: RoomVersion[]
  activeVersionId?: string
  standaloneParticipants: DebateParticipant[]
  ownAiRemoved?: true
  names?: readonly RoomName[]
}

export type AskV3State = AskRoom & LegacyAskState
type LegacyAskState = {
  mode: AskMode
  debateParticipants: DebateParticipant[]
  answerVersions: InlineAnswerVersion[]
  chosenAnswerVersionId?: string
  chatMessages: InlineChatMessage[]
  debateMessages: InlineDebateMessage[]
}

export const ASK_V3_META_KEY = 'askV3'
export const MAX_DEBATE_PARTICIPANTS = 8

const FALLBACK_DISTINCT_OPENROUTER_MODELS = [
  'anthropic/claude-sonnet-4',
  'openai/gpt-5',
  'google/gemini-2.5-pro',
  'deepseek/deepseek-r1',
] as const

const SEAT_PRESETS = ['sky', 'purple', 'mint', 'amber', 'coral', 'blue', 'orchid', 'slate'] as const
const SEAT_HABITS: ReadonlyArray<readonly [RegExp, typeof SEAT_PRESETS[number]]> = [
  [/anthropic|claude/, 'amber'], [/openai|gpt|codex/, 'mint'], [/google|gemini|antigravity/, 'sky'],
  [/deepseek/, 'blue'], [/x-ai|grok/, 'slate'],
]

export function seatColors(
  participants: readonly DebateParticipant[],
  cardFor: (id: string) => Card | undefined,
  versions: readonly Pick<RoomVersion, 'messages'>[] = [],
): string[] {
  const key = (owner: string | undefined, provider: AiProvider | undefined) => owner + ' ' + (provider ?? '')
  const earlier = new Map(versions.flatMap(v => v.messages).flatMap(m =>
    m.role === 'speaker' && m.noteColor ? [[key(m.noteId ?? m.participantId, m.provider), m.noteColor] as const] : []))
  const past = new Set(earlier.values())
  const used = new Set<string>()
  const colors: string[] = participants.map(() => '')
  const claim = (choose: (p: DebateParticipant, index: number) => string | undefined) => participants.forEach((p, index) => {
    const color = colors[index] ? undefined : choose(p, index)
    if (!color || used.has(color)) return
    used.add(color)
    colors[index] = color
  })
  const own = (p: DebateParticipant) => p.noteId ? cardIdentityColor(cardFor(p.noteId)) : undefined
  claim(p => p.noteId && cardFor(p.noteId)?.headerColor)
  claim(p => earlier.get(key(p.noteId ?? p.id, p.provider)))
  claim(p => { const color = own(p); return color && !past.has(color) ? color : undefined })
  return colors.map((color, index) => {
    if (color) return color
    const { provider, model } = participants[index]
    const maker = (provider && provider !== 'openrouter' ? provider : model).toLowerCase()
    const usual = SEAT_HABITS.find(([pattern]) => pattern.test(maker))?.[1]
    const choices = [...(usual ? [usual] : []), ...SEAT_PRESETS].map(id => cardIdentityPresetSolid(id)!)
    const free = choices.find(choice => !used.has(choice) && !past.has(choice))
      ?? choices.find(choice => !used.has(choice)) ?? choices[index % choices.length]
    used.add(free)
    return free
  })
}

function vendorOf(slug: string): string {
  const slash = slug.indexOf('/')
  return slash > 0 ? slug.slice(0, slash).toLowerCase() : ''
}

export function pickDistinctModels(
  count: number,
  options: {
    primaryModel?: string
    pinnedModels?: readonly string[]
    savedModels?: readonly string[]
    provider?: string
    exclude?: readonly string[]
  },
): string[] {
  const {
    primaryModel,
    pinnedModels = DEFAULT_MODEL_SLUGS,
    provider = 'openrouter',
    savedModels = provider === 'openrouter' ? DEFAULT_MODEL_SLUGS : [],
    exclude = [],
  } = options

  const pool: string[] = []
  const pushUnique = (slug: string | undefined) => {
    const trimmed = slug?.trim()
    if (!trimmed || pool.includes(trimmed)) return
    pool.push(trimmed)
  }

  pushUnique(primaryModel)
  if (provider === 'openrouter') for (const slug of pinnedModels) pushUnique(slug)
  for (const slug of savedModels) pushUnique(slug)
  if (provider === 'openrouter') {
    for (const slug of FALLBACK_DISTINCT_OPENROUTER_MODELS) pushUnique(slug)
  }
  if (pool.length === 0) pushUnique(provider === 'openrouter' ? DEFAULT_MODEL : 'default')

  const chosen: string[] = []
  const usedVendors = new Set<string>(exclude.map(vendorOf).filter(Boolean))
  const excludedSet = new Set(exclude)

  for (const candidate of pool) {
    if (chosen.length >= count) break
    if (excludedSet.has(candidate) || chosen.includes(candidate)) continue
    const vendor = vendorOf(candidate)
    if (vendor && usedVendors.has(vendor)) continue
    chosen.push(candidate)
    if (vendor) usedVendors.add(vendor)
  }

  for (const candidate of pool) {
    if (chosen.length >= count) break
    if (excludedSet.has(candidate) || chosen.includes(candidate)) continue
    chosen.push(candidate)
  }

  while (chosen.length < count) {
    chosen.push(pool[chosen.length % pool.length] ?? DEFAULT_MODEL)
  }

  return chosen
}

export function defaultDebateParticipants(options: {
  primaryModel?: string
  pinnedModels?: readonly string[]
  savedModels?: readonly string[]
  provider?: string
}): DebateParticipant[] {
  const [first, second] = pickDistinctModels(2, options)
  return [
    { id: 'auto-1', model: first ?? DEFAULT_MODEL, auto: true },
    { id: 'auto-2', model: second ?? first ?? DEFAULT_MODEL, auto: true },
  ]
}

export function activeVersion(room: AskRoom): RoomVersion | undefined {
  return room.versions.find((v) => v.id === room.activeVersionId) ?? room.versions[room.versions.length - 1]
}

export function keptVersion(room: AskRoom): RoomVersion | undefined {
  return room.versions.find((v) => v.accepted)
}

export function outputVersion(room: AskRoom): RoomVersion | undefined {
  return keptVersion(room) ?? activeVersion(room)
}

export function newRoomVersion(room: AskRoom): RoomVersion {
  return {
    id: newId('ver'),
    number: room.versions.reduce((max, version) => Math.max(max, version.number), 0) + 1,
    createdAt: new Date().toISOString(),
    messages: [],
  }
}

function fromAnswer({ text, prompt, error, provisional, streaming, ...version }: InlineAnswerVersion): RoomVersion {
  const { id, createdAt, model } = version
  return {
    ...version,
    messages: [
      ...(prompt !== undefined ? [{ id: id + '-u', role: 'user' as const, text: prompt, createdAt }] : []),
      { id: id + '-a', role: 'assistant', text, model, createdAt, ...(streaming ? { streaming } : {}), ...(provisional ? { provisional } : {}), ...(error ? { error } : {}) },
    ],
  }
}

function readRoom(obj: Partial<AskV3State>, defaults: Parameters<typeof defaultDebateParticipants>[0]): AskRoom {
  const unified = Array.isArray(obj.versions)
  const versions = unified
    ? obj.versions!.filter((v) => v && Array.isArray(v.messages))
    : (Array.isArray(obj.answerVersions) ? obj.answerVersions.filter(Boolean).map(fromAnswer) : [])
  let activeVersionId = unified ? obj.activeVersionId : obj.chosenAnswerVersionId ?? versions[versions.length - 1]?.id
  if (!unified) {
    for (const kind of ['chat', 'debate'] as const) {
      const messages = kind === 'chat' ? obj.chatMessages : obj.debateMessages
      if (!Array.isArray(messages) || !messages.length) continue
      const number = versions.reduce((max, v) => Math.max(max, v.number), 0) + 1
      const id = 'legacy-' + kind + '-' + number
      versions.push({ id, number, messages, createdAt: messages[0]?.createdAt })
      if (obj.mode === kind) activeVersionId = id
    }
  }
  const raw = unified ? obj.standaloneParticipants : obj.debateParticipants
  const seats = Array.isArray(raw) ? raw.filter((p) =>
    p && typeof p.id === 'string' && typeof p.model === 'string' && p.model.trim()) : []
  const unusedDefaults = !unified && obj.mode !== 'debate' && !obj.debateMessages?.length
    && seats.every((p) => p.auto && !p.noteId && (p.id === 'auto-1' || p.id === 'auto-2'))
  const standaloneParticipants = !unified && obj.mode === 'debate' && !seats.length
    ? defaultDebateParticipants(defaults)
    : unusedDefaults ? [] : seats
  const names = Array.isArray(obj.names) ? obj.names.filter(n =>
    n && typeof n.name === 'string' && n.name && typeof n.owner === 'string') : []
  return {
    versions, activeVersionId: activeVersionId ?? versions[versions.length - 1]?.id, standaloneParticipants,
    ...(names.length ? { names } : {}), ...(obj.ownAiRemoved ? { ownAiRemoved: true } : {}),
  }
}

export function roomKind(messages: readonly Pick<RoomMessage, 'role'>[]): 'answer' | 'chat' | 'debate' {
  if (messages.some((m) => m.role === 'speaker')) return 'debate'
  return messages.length > 2 ? 'chat' : 'answer'
}

export function readAskV3State(
  meta: Record<string, unknown> | undefined,
  defaults: Parameters<typeof defaultDebateParticipants>[0] = {},
): AskV3State {
  const obj = (meta?.[ASK_V3_META_KEY] ?? {}) as Partial<AskV3State>
  const room = readRoom(obj, defaults)
  const active = activeVersion(room)
  const messages = active?.messages ?? []
  const answerVersions = room.versions.map(({ messages, ...version }) => {
    const reply = messages.find((m) => m.role !== 'user')
    return {
      ...version, prompt: messages.find((m) => m.role === 'user')?.text,
      provider: version.provider ?? reply?.provider, model: version.model ?? reply?.model ?? '', createdAt: version.createdAt ?? reply?.createdAt ?? '',
      text: reply?.text ?? '', streaming: reply?.streaming, provisional: reply?.provisional, error: reply?.error,
    }
  })
  const kind = roomKind(messages)
  const mode = kind === 'debate' || room.standaloneParticipants.length > 1 || room.standaloneParticipants.some((p) => p.noteId)
    ? 'debate'
    : kind === 'chat' || (!Array.isArray(obj.versions) && obj.mode === 'chat')
      ? 'chat' : 'answer'
  return {
    ...room, mode, answerVersions, chosenAnswerVersionId: active?.id,
    debateParticipants: room.standaloneParticipants,
    chatMessages: messages.map((m) => ({ ...m, role: m.role === 'user' ? 'user' : 'assistant' })),
    debateMessages: messages.map((m) => ({ ...m, role: m.role === 'user' ? 'user' : 'speaker' })),
  }
}

export function settleInterruptedAsk(card: Card, liveCard?: Card): Card {
  const room = card.meta?.[ASK_V3_META_KEY] as Partial<AskV3State> | undefined
  if (card.kind !== 'askAi' || !room) return card
  if (!Array.isArray(room.versions)) {
    const saved = { ...room }
    let changed = false
    for (const key of ['answerVersions', 'chatMessages', 'debateMessages'] as const) {
      const rows = room[key]
      if (!Array.isArray(rows) || !rows.some(m => m?.streaming)) continue
      Object.assign(saved, { [key]: rows.map(m => m?.streaming
        ? { ...m, streaming: false, provisional: true } : m) })
      changed = true
    }
    return changed ? { ...card, meta: { ...card.meta, [ASK_V3_META_KEY]: saved } } : card
  }
  const live = liveCard?.meta?.[ASK_V3_META_KEY] as Partial<AskRoom> | undefined
  let changed = false
  const versions = room.versions.map(version => {
    if (!Array.isArray(version?.messages) || !version.messages.some(m => m?.streaming && m.role !== 'user')) return version
    const current = liveCard?.id === card.id && Array.isArray(live?.versions)
      ? live.versions.find(v => v?.id === version.id)?.messages : undefined
    const messages = version.messages.map(m => {
      if (!m?.streaming || m.role === 'user') return m
      if (Array.isArray(current) && current.some(reply => reply?.streaming && reply.id === m.id && reply.role === m.role)) return m
      changed = true
      return { ...m, streaming: false, provisional: true }
    })
    return { ...version, messages }
  })
  return changed ? { ...card, meta: { ...card.meta, [ASK_V3_META_KEY]: { ...room, versions } } } : card
}

export function writeAskV3Meta(
  meta: Record<string, unknown> | undefined,
  next: AskRoom | LegacyAskState,
): Record<string, unknown> {
  const { versions, activeVersionId, standaloneParticipants, names, ownAiRemoved } = readRoom(next, {})
  return { ...meta, [ASK_V3_META_KEY]: {
    versions, ...(activeVersionId ? { activeVersionId } : {}), standaloneParticipants, ...(names ? { names } : {}),
    ...(ownAiRemoved ? { ownAiRemoved } : {}),
  } }
}

type RoomBoard = Pick<SavedBoard, 'cards' | 'connections'>

export function roomParticipants(
  board: RoomBoard,
  ask: Pick<Card, 'kind' | 'id' | 'model' | 'meta'>,
  room: AskRoom = readAskV3State(ask.meta),
  defaultModel = ask.model || DEFAULT_MODEL,
): DebateParticipant[] {
  const wired: DebateParticipant[] = []
  const legacy = room.standaloneParticipants.some((p) => p.noteId)
  const connected = new Set<string>()
  for (const conn of incomingConnections(board, ask.id)) {
    if (!legacy && !conn.meta?.aiParticipant) continue
    const source = cardById(board, conn.from.cardId)
    if (!source || !canBeAiConnection(conn, ask, source) || conn.polarity !== 'helps') continue
    connected.add(source.id)
    if (isAiConnection(conn, ask, source)) {
      const { model, provider, reasoningEffort } = conn.meta!.aiParticipant!
      wired.push({ id: 'wire:' + conn.id, noteId: source.id, model,
        ...(provider ? { provider } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) })
    }
  }
  const standalone = room.standaloneParticipants
    .filter((p) => !p.noteId || !wired.some((w) => w.noteId === p.noteId))
    .map((p) => p.id === 'default'
      ? { ...p, model: defaultModel }
      : p.noteId && !connected.has(p.noteId) ? { ...p, noteId: undefined, auto: false } : p)
  if (!standalone.length && (!wired.length || (wired.length < 2 && !room.ownAiRemoved))) {
    wired.push({ id: 'default', model: defaultModel })
  }
  return [...wired, ...standalone]
}

export function withOwnAi<Room extends AskRoom>(room: Room, model: string): Room {
  return room.standaloneParticipants.some(p => p.id === 'default') ? room : {
    ...room, standaloneParticipants: [{ id: 'default', model }, ...room.standaloneParticipants],
  }
}

export function withoutAi<Room extends AskRoom>(room: Room, id: string): Room {
  return {
    ...room, standaloneParticipants: room.standaloneParticipants.filter(p => p.id !== id),
    ...(id === 'default' ? { ownAiRemoved: true } : {}),
  }
}

export function nextAiModelForRoom(
  board: RoomBoard,
  ask: Pick<Card, 'kind' | 'id' | 'model' | 'meta'>,
  options: {
    primaryModel?: string
    pinnedModels?: readonly string[]
    savedModels?: readonly string[]
    provider?: string
  } = {},
): string {
  const primaryModel = options.primaryModel || ask.model || DEFAULT_MODEL
  const room = readAskV3State(ask.meta, options)
  const current = roomParticipants(board, ask, room, primaryModel)
  const exclude = current.map((participant) => participant.model)
  return pickDistinctModels(1, { ...options, primaryModel, exclude })[0] ?? primaryModel
}

export function migrateRoomWires(board: SavedBoard): SavedBoard {
  const changes = new Map<string, Connection>()
  const cards = board.cards.map((ask) => {
    if (ask.kind !== 'askAi' || !ask.meta?.askV3) return ask
    const state = readAskV3State(ask.meta)
    if (!state.standaloneParticipants.some((p) => p.noteId)) return ask
    const standaloneParticipants: DebateParticipant[] = []
    for (const seat of state.standaloneParticipants) {
      const wire = seat.noteId && incomingConnections(board, ask.id).find((c) =>
        c.from.cardId === seat.noteId && c.polarity === 'helps' && canBeAiConnection(c, ask, cardById(board, c.from.cardId)))
      if (wire && !changes.has(wire.id)) {
        changes.set(wire.id, { ...wire, meta: { ...wire.meta, aiParticipant: wire.meta?.aiParticipant ?? {
          model: seat.model, ...(seat.provider ? { provider: seat.provider } : {}),
          ...(seat.reasoningEffort ? { reasoningEffort: seat.reasoningEffort } : {}),
        } } })
      } else {
        const { noteId: _, ...detached } = seat
        standaloneParticipants.push(detached)
      }
    }
    return { ...ask, meta: writeAskV3Meta(ask.meta, { ...state, standaloneParticipants }) }
  })
  const next = { cards, connections: changes.size ? board.connections.map((c) => changes.get(c.id) ?? c) : board.connections }
  const marked = cards.map((ask) => {
    if (ask.kind !== 'askAi') return ask
    const room = readAskV3State(ask.meta)
    return room.ownAiRemoved || roomParticipants(next, ask, room).some(p => p.id === 'default') ? ask
      : { ...ask, meta: writeAskV3Meta(ask.meta, { ...room, ownAiRemoved: true }) }
  })
  return marked.every((c, i) => c === board.cards[i]) ? board : { ...board, ...next, cards: marked }
}

export function isSingleAnswer(board: RoomBoard, ask: Card): boolean {
  const state = readAskV3State(ask.meta)
  return state.mode === 'answer' && roomParticipants(board, ask, state).length === 1
}

export function remapAskV3MetaCardIds(
  meta: Record<string, unknown> | undefined,
  remapCardId: (cardId: string) => string,
  remapConnectionId?: (connectionId: string) => string | undefined,
): Record<string, unknown> | undefined {
  if (!meta) return meta
  const raw = meta[ASK_V3_META_KEY]
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return meta
  const ask = raw as Record<string, unknown>
  let changed = false
  const nextAsk: Record<string, unknown> = { ...ask }

  function remapSeat(value: unknown): unknown {
    if (!value || typeof value !== 'object') return value
    const entry = value as Record<string, unknown>
    const noteId = typeof entry.noteId === 'string' ? remapCardId(entry.noteId) : entry.noteId
    let participantId = entry.participantId
    if (remapConnectionId && typeof participantId === 'string' && participantId.startsWith('wire:')) {
      const nextId = remapConnectionId(participantId.slice(5))
      participantId = nextId ? 'wire:' + nextId : 'former:' + participantId.slice(5)
    }
    const delivery = entry.delivery as RoomDelivery | undefined
    const receipt = delivery?.receipt ? remapRoomContextReceipt(delivery.receipt, remapCardId) : undefined
    if (noteId === entry.noteId && participantId === entry.participantId && receipt === delivery?.receipt) return value
    changed = true
    return {
      ...entry,
      ...(noteId !== entry.noteId ? { noteId } : {}),
      ...(participantId !== entry.participantId ? { participantId } : {}),
      ...(receipt ? { delivery: { ...delivery, receipt } } : {}),
    }
  }
  for (const key of ['debateParticipants', 'standaloneParticipants', 'debateMessages']) {
    const values = ask[key]
    if (Array.isArray(values)) nextAsk[key] = values.map(remapSeat)
  }
  if (Array.isArray(ask.names)) {
    nextAsk.names = ask.names.map((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || !(entry as RoomName).card || typeof (entry as RoomName).owner !== 'string') return entry
      const owner = remapCardId((entry as RoomName).owner)
      if (owner === (entry as RoomName).owner) return entry
      changed = true
      return { ...entry, owner }
    })
  }
  for (const key of ['versions', 'answerVersions']) {
    const versions = ask[key]
    if (!Array.isArray(versions)) continue
    nextAsk[key] = versions.map((version) => {
      if (!version || typeof version !== 'object' || Array.isArray(version)) return version
      const entry = version as Record<string, unknown>
      const messages = Array.isArray(entry.messages) ? entry.messages.map(remapSeat) : undefined
      let entryChanged = false
      let nextSourceContext = entry.sourceContext
      const sourceContext = entry.sourceContext
      if (sourceContext && typeof sourceContext === 'object' && !Array.isArray(sourceContext)) {
        const snapshot = sourceContext as Record<string, unknown>
        if (Array.isArray(snapshot.sources)) {
          let sourcesChanged = false
          const mappedSources = snapshot.sources.map((source) => {
            if (!source || typeof source !== 'object' || Array.isArray(source)) return source
            const fp = source as Record<string, unknown>
            if (typeof fp.cardId !== 'string' || !fp.cardId) return source
            const mappedId = remapCardId(fp.cardId)
            if (mappedId === fp.cardId) return source
            sourcesChanged = true
            return { ...fp, cardId: mappedId }
          })
          if (sourcesChanged) {
            entryChanged = true
            nextSourceContext = { ...snapshot, sources: mappedSources }
          }
        }
      }
      let nextTopology = entry.contextTopology
      if (Array.isArray(entry.contextTopology)) {
        let topologyChanged = false
        const mappedTopology = entry.contextTopology.map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return item
          const topo = item as Record<string, unknown>
          if (typeof topo.cardId !== 'string' || !topo.cardId) return item
          const mappedId = remapCardId(topo.cardId)
          if (mappedId === topo.cardId) return item
          topologyChanged = true
          return { ...topo, cardId: mappedId }
        })
        if (topologyChanged) {
          entryChanged = true
          nextTopology = mappedTopology
        }
      }
      if (!entryChanged && !messages) return version
      changed = true
      return {
        ...entry,
        ...(messages ? { messages } : {}),
        ...(nextSourceContext !== entry.sourceContext ? { sourceContext: nextSourceContext } : {}),
        ...(nextTopology !== entry.contextTopology ? { contextTopology: nextTopology } : {}),
      }
    })
  }

  return changed ? { ...meta, [ASK_V3_META_KEY]: nextAsk } : meta
}

let hoveredDebateNoteId: string | null = null
const hoverListeners = new Set<() => void>()

export function setHoveredDebateNoteId(noteId: string | null): void {
  if (hoveredDebateNoteId === noteId) return
  hoveredDebateNoteId = noteId
  for (const listener of hoverListeners) listener()
}

export function useIsDebatePairedHighlight(cardId: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      hoverListeners.add(listener)
      return () => hoverListeners.delete(listener)
    },
    () => hoveredDebateNoteId === cardId,
    () => false,
  )
}
