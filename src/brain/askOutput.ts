import { cardTextFromBlocks, chosenVersion, outputForResultCard, producingAskFor, resultCardFor, runById } from '../graph/graphHelpers'
import type { Card, OutputVersion, SavedBoard } from '../graph/types'
import {
  activeVersion, outputVersion, roomKind, roomParticipants,
  readAskV3State,
  type AskV3State,
  type DebateParticipant,
  type InlineAnswerVersion,
  type InlineChatMessage,
  type InlineDebateMessage,
  type RoomMessage,
} from './askMode'
import { followUpDiscussionSection } from './followUpThread'
import { modelLabel } from './models'
import { singleLineName } from './modScope'
import { catalogDisplayName, getOpenRouterCatalogSnapshot } from './openRouterCatalog'

export function modelShortName(slug: string): string {
  const snap = getOpenRouterCatalogSnapshot()
  return catalogDisplayName(slug, snap.byId) || modelLabel(slug)
}

export function chosenInlineAnswer(
  state: Pick<AskV3State, 'answerVersions' | 'chosenAnswerVersionId'>,
): InlineAnswerVersion | undefined {
  return (
    state.answerVersions.find((version) => version.id === state.chosenAnswerVersionId)
    ?? state.answerVersions[state.answerVersions.length - 1]
  )
}

export function outputInlineAnswer(
  state: Pick<AskV3State, 'answerVersions' | 'chosenAnswerVersionId'>,
): InlineAnswerVersion | undefined {
  return state.answerVersions.find((version) => version.accepted) ?? chosenInlineAnswer(state)
}

export function debateSpeakerPublicLabel(
  _participant: DebateParticipant,
  noteCard: Card | undefined,
  index: number,
): string | undefined {
  if (!noteCard) return undefined
  const title = noteCard.title?.trim()
  if (title) return title
  return `Speaker ${index + 1}`
}

const BODY_NAME_CHARS = 40

function cardExplicitOrBodyName(card: Card): string | undefined {
  const title = card.title?.trim()
  if (title) return title
  const line = cardTextFromBlocks(card.blocks)
    .replace(/[#*_`~>[\]()]+/g, ' ')
    .split('\n').map(text => text.trim().replace(/\s+/g, ' ')).find(Boolean)
  if (!line || line.length <= BODY_NAME_CHARS) return line
  const cut = line.slice(0, BODY_NAME_CHARS)
  return cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : undefined) + '…'
}

export function aiCardDisplayName(
  card: Card | undefined,
  peerCards?: readonly (Card | undefined)[],
): string | undefined {
  if (!card) return undefined
  const direct = cardExplicitOrBodyName(card)
  if (direct) return direct
  const fallback = card.kind === 'group' ? 'Group' : card.kind === 'askAi' ? 'Ask AI' : 'Note'
  if (!peerCards?.length) return fallback
  const uniquePeers = new Map<string, Card>()
  for (const peer of peerCards) {
    if (!peer || peer.kind !== card.kind || cardExplicitOrBodyName(peer)) continue
    uniquePeers.set(peer.id, peer)
  }
  uniquePeers.set(card.id, card)
  if (uniquePeers.size <= 1) return fallback
  const ordered = [...uniquePeers.values()].sort(
    (a, b) => (a.position.y - b.position.y) || (a.position.x - b.position.x) || a.id.localeCompare(b.id),
  )
  const slot = ordered.findIndex((candidate) => candidate.id === card.id)
  return slot >= 0 ? `${fallback} ${slot + 1}` : fallback
}

export function debateRosterIndex(
  participants: readonly DebateParticipant[],
  participantId: string | undefined,
  noteId: string | undefined,
): number {
  const byParticipant = participantId
    ? participants.findIndex((participant) => participant.id === participantId)
    : -1
  if (byParticipant >= 0) return byParticipant
  return noteId ? participants.findIndex((participant) => participant.noteId === noteId) : -1
}

function publicSeatLabel(
  message: InlineDebateMessage,
  board: Pick<SavedBoard, 'cards'>,
  participants: readonly DebateParticipant[],
): string | undefined {
  if (!message.noteId) return undefined
  const title = board.cards.find((card) => card.id === message.noteId)?.title?.trim()
  if (title) return title
  const index = debateRosterIndex(participants, message.participantId, message.noteId)
  return index >= 0 ? `Speaker ${index + 1}` : undefined
}

const GROUNDED_IN_BRIDGE = ' grounded in '

function usesLegacyPresetBranch(label: string): boolean {
  const lower = label.toLowerCase()
  return lower.includes('growth') || lower.includes('qa') || lower.includes('facts')
}

function matchesLegacyLabelPrefix(rest: string, label: string): boolean {
  if (label.startsWith(rest)) return true
  if (rest.startsWith(label)) {
    const tail = rest.slice(label.length)
    return (
      tail === ''
      || tail.startsWith(':')
      || GROUNDED_IN_BRIDGE.startsWith(tail)
      || tail.startsWith(GROUNDED_IN_BRIDGE)
    )
  }
  return false
}

function isLegacySimulatedReply(message: InlineDebateMessage): boolean {
  if (message.source === 'provider' || message.source === 'simulated') return false
  if (!message.noteId) return false
  const text = message.text
  if (!text.startsWith('Speaking from ')) return false
  const rest = text.slice('Speaking from '.length)
  if (!rest) return false
  const rawStoredLabel = message.noteTitle ?? ''
  if (!rawStoredLabel.trim()) return true
  if (usesLegacyPresetBranch(rawStoredLabel)) return false
  return matchesLegacyLabelPrefix(rest, rawStoredLabel)
}

export function legacySimulatedReplyReplacement(publicLabel: string | undefined): string {
  return publicLabel
    ? `Speaking from ${singleLineName(publicLabel)}: raised a constraint from their brief to resolve before locking the final decision.`
    : 'Raised a constraint from their brief to resolve before locking the final decision.'
}

export function publicDebateMessages(
  messages: readonly InlineDebateMessage[],
  board: Pick<SavedBoard, 'cards' | 'connections'>,
  participants: readonly DebateParticipant[],
): InlineDebateMessage[] {
  return settledDebateMessages(messages).map((message) => publicRoomMessage(message, board, participants))
}

export function publicRoomMessage<T extends RoomMessage>(
  message: T,
  board: Pick<SavedBoard, 'cards'>,
  participants: readonly DebateParticipant[],
): T {
  if (message.role !== 'speaker') return message
  const noteTitle = publicSeatLabel(message, board, participants)
  const text = isLegacySimulatedReply(message) ? legacySimulatedReplyReplacement(noteTitle) : message.text
  if (noteTitle === message.noteTitle && text === message.text) return message
  return { ...message, noteTitle, text }
}

export function publicChatHistory(
  state: AskV3State,
  board: Pick<SavedBoard, 'cards'>,
  participants: readonly DebateParticipant[],
): InlineChatMessage[] {
  const history = (activeVersion(state)?.messages ?? []).filter(message =>
    !message.streaming && !message.provisional && !message.error)
  return history.map((message) => ({
    ...publicRoomMessage(message, board, participants),
    role: message.role === 'user' ? 'user' : 'assistant',
  }))
}

function debateTurnText(message: InlineDebateMessage): string {
  if (message.role === 'user') return `You: ${message.text}`
  const model = message.model ? modelShortName(message.model) : ''
  const name = singleLineName(message.noteTitle ?? '')
  const label = name
    ? model ? `${name} (${model})` : name
    : model || 'AI'
  return `${label}: ${message.text}`
}

export function debateTranscript(messages: readonly InlineDebateMessage[], pending: string): string {
  const draft = pending.trim()
  const history: InlineDebateMessage[] = draft
    ? [...messages, { id: 'pending', role: 'user', text: draft, createdAt: '' }]
    : [...messages]
  return history
    .filter((message) => message.text.trim())
    .map(debateTurnText)
    .join('\n\n')
}

export function chatTranscript(messages: readonly InlineChatMessage[], pending: string): string {
  const draft = pending.trim()
  return [
    ...messages.map((message) => `${message.role === 'user' ? 'User' : 'Assistant'}: ${message.text}`),
    ...(draft ? [`User: ${draft}`] : []),
  ].join('\n\n')
}

export function isSettledInlineAnswer(
  version: InlineAnswerVersion | undefined,
): version is InlineAnswerVersion {
  return Boolean(
    version
    && !version.streaming
    && !version.error
    && !version.provisional
    && version.text.trim().length > 0,
  )
}

function settledChatMessages(messages: readonly InlineChatMessage[]): InlineChatMessage[] {
  return messages.filter(
    (message) => !message.streaming && !message.error && !message.provisional && message.text.trim().length > 0,
  )
}

function settledDebateMessages(messages: readonly InlineDebateMessage[]): InlineDebateMessage[] {
  return messages.filter(
    (message) => !message.streaming && !message.error && !message.provisional && message.text.trim().length > 0,
  )
}

function isSettledLegacyOutputVersion(
  board: Partial<Pick<SavedBoard, 'runs'>>,
  version: OutputVersion | undefined,
): version is OutputVersion {
  if (!version || version.provisional || !version.text.trim()) return false
  const run = board.runs ? runById(board as SavedBoard, version.fromRunId) : undefined
  if (run && run.status !== 'done') return false
  return true
}

function legacyResultOutputEntry(
  board: Pick<SavedBoard, 'cards' | 'connections' | 'outputs'> & Partial<Pick<SavedBoard, 'runs'>>,
  resultCardId: string,
): { version: OutputVersion; text: string } | undefined {
  const output = outputForResultCard(board, resultCardId)
  const chosen = chosenVersion(output)
  if (!isSettledLegacyOutputVersion(board, chosen)) return undefined
  const answer = chosen.text.trim()
  const discussion = followUpDiscussionSection(chosen.followUpThread?.messages ?? [])
  const text = [answer, discussion].filter(Boolean).join('\n\n')
  return text ? { version: chosen, text } : undefined
}

function isNewerTimestamp(candidate: string | undefined, baseline: string | undefined): boolean {
  if (!candidate) return false
  if (!baseline) return true
  const a = Date.parse(candidate)
  const b = Date.parse(baseline)
  if (Number.isFinite(a) && Number.isFinite(b)) return a > b
  return candidate > baseline
}

function outputVersionKind(state: AskV3State): 'answer' | 'chat' | 'debate' {
  return roomKind(outputVersion(state)?.messages ?? [])
}

function outputMessagesForChat(state: AskV3State): InlineChatMessage[] {
  const out = outputVersion(state)
  if (!out) return state.chatMessages
  return out.messages.map((m) => ({ ...m, role: m.role === 'user' ? 'user' : 'assistant' }))
}

function outputMessagesForDebate(state: AskV3State): InlineDebateMessage[] {
  const out = outputVersion(state)
  if (!out) return state.debateMessages
  return out.messages.map((m) => ({ ...m, role: m.role === 'user' ? 'user' : 'speaker' }))
}

export function resolvedLegacyResultOutput(
  board: Pick<SavedBoard, 'cards' | 'connections' | 'outputs'> & Partial<Pick<SavedBoard, 'runs'>>,
  resultCardId: string,
): { source: 'inline'; version: InlineAnswerVersion; text: string } | { source: 'result'; version: OutputVersion; text: string } | undefined {
  const legacy = legacyResultOutputEntry(board, resultCardId)
  const producer = producingAskFor(board, resultCardId)
  if (producer?.kind === 'askAi') {
    const state = readAskV3State(producer.meta)
    if (outputVersionKind(state) === 'answer') {
      const inline = outputInlineAnswer(state)
      if (isSettledInlineAnswer(inline) && (!legacy || isNewerTimestamp(inline.createdAt, legacy.version.createdAt))) {
        return { source: 'inline', version: inline, text: inline.text.trim() }
      }
    }
  }
  return legacy ? { source: 'result', version: legacy.version, text: legacy.text } : undefined
}

export function resolvedAskAnswerInfo(
  board: Pick<SavedBoard, 'cards' | 'connections' | 'outputs'> & Partial<Pick<SavedBoard, 'runs'>>,
  card: Card,
): { source: 'inline' | 'result'; prompt?: string; text: string } | undefined {
  const state = readAskV3State(card.meta)
  if (outputVersionKind(state) !== 'answer') return undefined
  const chosen = outputInlineAnswer(state)
  const settledInline = isSettledInlineAnswer(chosen) ? chosen : undefined
  const legacyResult = resultCardFor(board, card.id)
  const legacy = legacyResult ? legacyResultOutputEntry(board, legacyResult.id) : undefined
  if (settledInline && legacy && isNewerTimestamp(legacy.version.createdAt, settledInline.createdAt)) {
    return { source: 'result', text: legacy.text }
  }
  if (settledInline) {
    return {
      source: 'inline',
      ...(settledInline.prompt !== undefined ? { prompt: settledInline.prompt.trim() } : {}),
      text: settledInline.text.trim(),
    }
  }
  if (legacy) {
    return { source: 'result', text: legacy.text }
  }
  return undefined
}

export function askInlineOutputText(
  board: Pick<SavedBoard, 'cards' | 'connections' | 'outputs'> & Partial<Pick<SavedBoard, 'runs'>>,
  card: Card,
): string {
  const state = readAskV3State(card.meta)
  const participants = roomParticipants(board, card, state)
  const kind = outputVersionKind(state)
  if (kind === 'chat') {
    const settled = settledChatMessages(outputMessagesForChat(state))
    return settled.length ? chatTranscript(settled, '') : ''
  }
  if (kind === 'debate') {
    const settled = settledDebateMessages(outputMessagesForDebate(state))
    if (!settled.length) return ''
    return debateTranscript(publicDebateMessages(settled, board, participants), '')
  }
  return resolvedAskAnswerInfo(board, card)?.text ?? ''
}

export function askOutputMessageCount(card: Card): number {
  const state = readAskV3State(card.meta)
  const kind = outputVersionKind(state)
  return kind === 'answer' ? 0
    : kind === 'chat' ? settledChatMessages(outputMessagesForChat(state)).length
      : settledDebateMessages(outputMessagesForDebate(state)).length
}

export function hasSettledAskOutput(
  board: Pick<SavedBoard, 'cards' | 'connections' | 'outputs'> & Partial<Pick<SavedBoard, 'runs'>>,
  card: Card,
): boolean {
  return askInlineOutputText(board, card).length > 0
}

export function askOutputPayloadForFingerprint(
  board: Pick<SavedBoard, 'cards' | 'connections' | 'outputs'> & Partial<Pick<SavedBoard, 'runs'>>,
  card: Card,
): unknown {
  const state = readAskV3State(card.meta)
  const participants = roomParticipants(board, card, state)
  const kind = outputVersionKind(state)
  if (kind === 'chat') {
    const settled = settledChatMessages(outputMessagesForChat(state))
    if (!settled.length) return null
    return {
      mode: 'chat',
      messages: settled.map((message) => ({ role: message.role, text: message.text })),
    }
  }
  if (kind === 'debate') {
    const settled = settledDebateMessages(outputMessagesForDebate(state))
    if (!settled.length) return null
    return {
      mode: 'debate',
      messages: publicDebateMessages(settled, board, participants).map((message) => ({
        role: message.role,
        noteTitle: message.noteTitle,
        model: message.model,
        text: message.text,
      })),
    }
  }
  const chosen = outputInlineAnswer(state)
  const settledInline = isSettledInlineAnswer(chosen) ? chosen : undefined
  const legacyResult = resultCardFor(board, card.id)
  const legacy = legacyResult ? legacyResultOutputEntry(board, legacyResult.id) : undefined
  if (settledInline && legacy && isNewerTimestamp(legacy.version.createdAt, settledInline.createdAt)) {
    return {
      mode: 'answer',
      versionId: legacy.version.id,
      text: legacy.text,
    }
  }
  if (settledInline) {
    return {
      mode: 'answer',
      versionId: settledInline.id,
      text: settledInline.text,
    }
  }
  if (legacy) {
    return {
      mode: 'answer',
      versionId: legacy.version.id,
      text: legacy.text,
    }
  }
  return null
}
