import {
  ASK_V3_META_KEY,
  activeVersion,
  readAskV3State,
  writeAskV3Meta,
  type AskRoom,
  type RoomMessage,
  type RoomVersion,
} from '../../brain/askMode'
import { newId } from '../../shared/ids'
import {
  UNDO_RING_LIMIT,
  isSendUndoEntry,
  type BoardCommitState,
  type ReplyFields,
  type SendUndoEntry,
  type SentOnCard,
  type SentVersion,
  type UndoEntry,
} from '../commitFunnel'
import type { Card, Output } from '../types'
import { mergeOrder } from './agentSteps'

type UndoStacks = { undoStack: UndoEntry[]; redoStack: UndoEntry[] }

export type Send = {
  readonly id: string
  readonly answeredBy?: string
  recorded: boolean
  stacks?: { before: UndoStacks; after: UndoEntry[]; outputs: readonly Output[] }
}

export const SEND_TAKEN_BACK = new DOMException('The Send was taken back', 'AbortError')

const takenBack = new Set<string>()

const waitingSends = new Map<string, Send>()

export const waitingSend = (sendId: string) => waitingSends.get(sendId)

export function noteWaitingSend(send: Send, isWaiting: boolean): void {
  if (isWaiting) waitingSends.set(send.id, send)
  else waitingSends.delete(send.id)
}

export const newSend = (answeredBy?: string): Send => ({
  id: newId('send'),
  ...(answeredBy ? { answeredBy } : {}),
  recorded: false,
})

export const isSendTakenBack = (sendId: string) => takenBack.has(sendId)

export function markSendTakenBack(sendId: string): void {
  takenBack.add(sendId)
}

const idsOf = (messages: readonly RoomMessage[]) => messages.map(({ id }) => id)

const finishedReplies = (messages: readonly RoomMessage[]) => (
  idsOf(messages.filter(({ role, streaming }) => role !== 'user' && !streaming))
)

function splitReplyFields(version: RoomVersion): { reply: ReplyFields; rest: RoomVersion } {
  const { model, provider, sourceContext, contextTopology, ...rest } = version
  return {
    rest,
    reply: {
      ...(model === undefined ? {} : { model }),
      ...(provider === undefined ? {} : { provider }),
      ...(sourceContext === undefined ? {} : { sourceContext }),
      ...(contextTopology === undefined ? {} : { contextTopology }),
    },
  }
}

function sentOnCard(recorded: SentOnCard | undefined, before: Card, after: Card): SentOnCard | null {
  const roomBefore = readAskV3State(before.meta)
  const versions = new Map(recorded?.versions.map((version) => [version.id, version]))
  let added = false
  for (const version of readAskV3State(after.meta).versions) {
    const earlier = roomBefore.versions.find(({ id }) => id === version.id)
    const known = new Set(idsOf(earlier?.messages ?? []))
    const newIds = idsOf(version.messages).filter((id) => !known.has(id))
    if (earlier && !newIds.length) continue
    added = true
    const sent = versions.get(version.id)
    versions.set(version.id, sent
      ? { ...sent, messageIds: [...sent.messageIds, ...newIds] }
      : {
          id: version.id,
          isNew: !earlier,
          previousId: activeVersion(roomBefore)?.id,
          messageIds: newIds,
          replyBefore: earlier ? splitReplyFields(earlier).reply : {},
          repliesBefore: finishedReplies(earlier?.messages ?? []),
        })
  }
  if (!added) return null
  return {
    cardId: after.id,
    hadRoom: recorded?.hadRoom ?? before.meta?.[ASK_V3_META_KEY] !== undefined,
    versions: [...versions.values()],
  }
}

export function undoStacksWithOpenSend(
  { undoStack, redoStack }: UndoStacks,
  send: Send,
  outputs: readonly Output[],
): UndoStacks {
  if (send.recorded) return { undoStack, redoStack }
  const withSend = [...undoStack, {
    kind: 'send' as const,
    id: send.id,
    label: 'Send',
    createdAt: new Date().toISOString(),
    ...(send.answeredBy ? { answeredBy: send.answeredBy } : {}),
    cards: [],
  }].slice(-UNDO_RING_LIMIT)
  send.recorded = true
  send.stacks = { before: { undoStack, redoStack }, after: withSend, outputs }
  return { undoStack: withSend, redoStack: [] }
}

export function undoStacksWithSend(
  { undoStack, redoStack }: UndoStacks,
  send: Send,
  before: Card,
  after: Card,
  outputs: readonly Output[],
): UndoStacks {
  const entry = undoStack.filter(isSendUndoEntry).find(({ id }) => id === send.id)
  if (!entry && send.recorded) return { undoStack, redoStack }
  const sent = sentOnCard(entry?.cards.find(({ cardId }) => cardId === after.id), before, after)
  if (!sent) return { undoStack, redoStack }
  const opened = undoStacksWithOpenSend({ undoStack, redoStack }, send, outputs)
  const withSent = opened.undoStack.map((item) => (
    isSendUndoEntry(item) && item.id === send.id
      ? { ...item, cards: [...item.cards.filter(({ cardId }) => cardId !== after.id), sent] }
      : item
  ))
  if (send.stacks?.after === opened.undoStack) send.stacks = { ...send.stacks, after: withSent }
  return { undoStack: withSent, redoStack: opened.redoStack }
}

export function undoStacksWithoutUnsentSend(stacks: UndoStacks, send: Send, board: BoardCommitState): UndoStacks {
  const entry = stacks.undoStack.filter(isSendUndoEntry).find(({ id }) => id === send.id)
  if (!entry || takeSendBack(board, entry).entry) return stacks
  return send.stacks?.after === stacks.undoStack && send.stacks.outputs === board.outputs
    ? send.stacks.before
    : { undoStack: stacks.undoStack.filter((item) => item !== entry), redoStack: stacks.redoStack }
}

export const isSendUnwritten = ({ undoStack }: UndoStacks, send: Send) => (
  undoStack.some((entry) => isSendUndoEntry(entry) && entry.id === send.id && !entry.cards.length)
)

function cardWithRoom(card: Card, room: AskRoom, hadRoom: boolean): Card {
  if (hadRoom || room.versions.length || room.standaloneParticipants.length || room.names?.length || room.ownAiRemoved) {
    return { ...card, meta: writeAskV3Meta(card.meta, room) }
  }
  const { meta, ...rest } = card
  const { [ASK_V3_META_KEY]: _room, ...otherMeta } = meta ?? {}
  return Object.keys(otherMeta).length ? { ...rest, meta: otherMeta } : rest
}

type RoomChange = { room: AskRoom; version: SentVersion }

export type SendNotice = 'undoKeptAnswer' | 'redoDidNotAsk'

export type SendReplay = { next: BoardCommitState; entry: SendUndoEntry | null; notice?: SendNotice }

function replaySend(
  board: BoardCommitState,
  entry: SendUndoEntry,
  change: (room: AskRoom, version: SentVersion) => RoomChange | null,
): SendReplay {
  const sentCards = new Map(entry.cards.map((sent) => [sent.cardId, sent]))
  let anyChanged = false
  const cards = board.cards.map((card) => {
    const sent = sentCards.get(card.id)
    if (!sent || card.kind !== 'askAi') return card
    let room: AskRoom = readAskV3State(card.meta)
    let changed = false
    const versions = sent.versions.map((version) => {
      const result = change(room, version)
      if (!result) return version
      changed = true
      room = result.room
      return result.version
    })
    if (!changed) return card
    anyChanged = true
    sentCards.set(card.id, { ...sent, versions })
    return cardWithRoom(card, room, sent.hadRoom)
  })
  return anyChanged
    ? { next: { ...board, cards }, entry: { ...entry, cards: [...sentCards.values()] } }
    : { next: board, entry: null }
}

const stopped = (message: RoomMessage): RoomMessage => (
  message.streaming ? { ...message, streaming: false, provisional: true } : message
)

export function takeSendBack(board: BoardCommitState, entry: SendUndoEntry): SendReplay {
  let keepsAnswer = false
  const replay = replaySend(board, entry, (room, sent) => {
    const live = room.versions.find(({ id }) => id === sent.id)
    if (!live) return null
    const own = new Set(sent.messageIds)
    const messages = live.messages.filter(({ id }) => !own.has(id))
    const isGone = sent.isNew && !messages.length
    if (messages.length === live.messages.length && !isGone) return null
    keepsAnswer ||= messages.some(({ id, role, replyTo }) => (
      id === entry.answeredBy || (role !== 'user' && replyTo && own.has(replyTo.id))
    ))
    const wasActive = room.activeVersionId === live.id
    const version = { ...sent, taken: { version: { ...live, messages: live.messages.map(stopped) }, wasActive } }
    if (isGone) {
      const versions = room.versions.filter((item) => item !== live)
      const previousId = versions.some(({ id }) => id === sent.previousId) ? sent.previousId : versions[versions.length - 1]?.id
      return { version, room: { ...room, versions, activeVersionId: wasActive ? previousId : room.activeVersionId } }
    }
    const { reply, rest } = splitReplyFields(live)
    const earlier = new Set(sent.repliesBefore)
    const isLatestReplyOwn = finishedReplies(messages).every((id) => earlier.has(id))
    const left = { ...rest, ...(isLatestReplyOwn ? sent.replyBefore : reply), messages }
    return { version, room: { ...room, versions: room.versions.map((item) => item === live ? left : item) } }
  })
  return keepsAnswer ? { ...replay, notice: 'undoKeptAnswer' } : replay
}

export function putSendBack(board: BoardCommitState, entry: SendUndoEntry): SendReplay {
  let isUnanswered = false
  const noteAnswers = (returned: readonly RoomMessage[], messages: readonly RoomMessage[], own: ReadonlySet<string>) => {
    isUnanswered ||= returned.some(({ role }) => role === 'user') && !messages.some(({ id, role, replyTo }) => (
      role !== 'user' && (own.has(id) || id === entry.answeredBy || (replyTo && own.has(replyTo.id)))
    ))
  }
  const replay = replaySend(board, entry, (room, { taken, ...sent }) => {
    if (!taken) return null
    const own = new Set(sent.messageIds)
    const activeVersionId = taken.wasActive ? sent.id : room.activeVersionId
    const live = room.versions.find(({ id }) => id === sent.id)
    if (!live) {
      if (!sent.isNew) return null
      const numbers = room.versions.map(({ number }) => number)
      const number = numbers.includes(taken.version.number) ? Math.max(...numbers) + 1 : taken.version.number
      const version = {
        ...taken.version,
        number,
        ...(room.versions.some(({ accepted }) => accepted) ? { accepted: false } : {}),
        messages: taken.version.messages.filter(({ id }) => own.has(id)),
      }
      noteAnswers(version.messages, version.messages, own)
      return {
        version: sent,
        room: { ...room, activeVersionId, versions: [...room.versions, version].sort((a, b) => a.number - b.number) },
      }
    }
    const present = new Set(idsOf(live.messages))
    const returning = taken.version.messages.filter(({ id }) => own.has(id) && !present.has(id))
    if (!returning.length) return null
    const takenIds = idsOf(taken.version.messages)
    const byId = new Map([...live.messages, ...returning].map((message) => [message.id, message]))
    const order = mergeOrder(takenIds.filter((id) => !own.has(id)), takenIds, idsOf(live.messages))
    const { reply, rest } = splitReplyFields(live)
    const known = new Set(finishedReplies(taken.version.messages))
    const isNewestReplyOwn = finishedReplies(live.messages).every((id) => known.has(id))
    const version = {
      ...rest,
      ...(isNewestReplyOwn ? splitReplyFields(taken.version).reply : reply),
      messages: order.flatMap((id) => byId.get(id) ?? []),
    }
    noteAnswers(returning, version.messages, own)
    return {
      version: sent,
      room: { ...room, activeVersionId, versions: room.versions.map((item) => item === live ? version : item) },
    }
  })
  return isUnanswered ? { ...replay, notice: 'redoDidNotAsk' } : replay
}
