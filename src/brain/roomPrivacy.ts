import { membersOf } from '../graph/graphHelpers'
import type { Card, Connection, SavedBoard } from '../graph/types'
import type { DebateParticipant } from './askMode'
import { isV2ModCard } from '../mods/card'

export function assignedSeatNoteIds(participants: readonly DebateParticipant[]): Set<string> {
  return new Set(
    participants.map((participant) => participant.noteId).filter((id): id is string => Boolean(id)),
  )
}

export function debatePrivateCardIds(
  board: Pick<SavedBoard, 'cards' | 'connections'>,
  participants: readonly DebateParticipant[],
  askAiCardId: string,
): Set<string> {
  const privateIds = assignedSeatNoteIds(participants)
  if (!privateIds.size) return privateIds
  const wiredToAsk = new Set(
    board.connections
      .filter((connection) => connection.to.cardId === askAiCardId)
      .map((connection) => connection.from.cardId),
  )
  for (const participant of participants) {
    const { privateNotes, mods } = debateSpeakerSeat(participant, board, participants, askAiCardId)
    for (const note of [...privateNotes, ...mods]) {
      if (!wiredToAsk.has(note.id)) privateIds.add(note.id)
    }
  }
  privateIds.delete(askAiCardId)
  for (const member of board.cards) {
    if (member.groupId && privateIds.has(member.groupId) && !wiredToAsk.has(member.id)) privateIds.add(member.id)
  }
  return privateIds
}

export function debateTaintedGroupIds(
  board: Pick<SavedBoard, 'cards'>,
  privateIds: ReadonlySet<string>,
): Set<string> {
  const groupIds = new Set<string>()
  for (const card of board.cards) {
    if (card.groupId && card.kind !== 'mod' && privateIds.has(card.id)) groupIds.add(card.groupId)
  }
  return groupIds
}

export function debateSharedBoard(
  board: SavedBoard,
  participants: readonly DebateParticipant[],
  askAiCardId: string,
): SavedBoard {
  return withoutPrivateCards(board, debatePrivateCardIds(board, participants, askAiCardId))
}

export function debateSeatBoard(
  board: SavedBoard,
  participants: readonly DebateParticipant[],
  participant: DebateParticipant,
  askAiCardId: string | undefined,
): SavedBoard {
  const others = participants.filter((other) => other.id !== participant.id)
  const { hiddenIds } = debateSpeakerSeat(participant, board, participants, askAiCardId)
  const privateIds = debatePrivateCardIds(board, others, askAiCardId ?? '')
  return withoutPrivateCards(board, new Set(board.cards
    .filter((card) => privateIds.has(card.id) && (card.kind === 'mod' || hiddenIds.has(card.id)))
    .map((card) => card.id)))
}

function withoutPrivateCards(board: SavedBoard, privateIds: ReadonlySet<string>): SavedBoard {
  if (!privateIds.size) return board
  const taintedGroupIds = debateTaintedGroupIds(board, privateIds)
  const touchesPrivate = (connection: Connection) =>
    privateIds.has(connection.from.cardId) || privateIds.has(connection.to.cardId)
  return {
    ...board,
    cards: board.cards.filter((card) => !privateIds.has(card.id)),
    connections: board.connections
      .filter((connection) => !touchesPrivate(connection))
      .map((connection) => (
        taintedGroupIds.has(connection.from.cardId) && connection.meta?.groupMode === 'compress'
          ? { ...connection, meta: { ...connection.meta, groupMode: 'full' as const } }
          : connection
      )),
    outputs: taintedGroupIds.size
      ? board.outputs.filter((output) => !taintedGroupIds.has(output.resultCardId))
      : board.outputs,
    ...(board.compactionSummaries
      ? { compactionSummaries: board.compactionSummaries.filter((summary) => !privateIds.has(summary.cardId)) }
      : {}),
  }
}

export function gatherUpstreamNotes(
  noteId: string,
  cards: readonly Card[],
  connections: readonly Connection[],
  blockedCardIds?: ReadonlySet<string>,
  visited = new Set<string>(),
): Card[] {
  if (visited.has(noteId)) return []
  visited.add(noteId)
  const byId = new Map(cards.map((card) => [card.id, card] as const))
  const incomingByTarget = new Map<string, Connection[]>()
  for (const conn of connections) {
    if (conn.role !== 'feeds' || conn.polarity !== 'helps') continue
    const list = incomingByTarget.get(conn.to.cardId)
    if (list) list.push(conn)
    else incomingByTarget.set(conn.to.cardId, [conn])
  }
  const found: Card[] = []
  const stack: Array<{ conns: readonly Connection[]; index: number }> = [
    { conns: incomingByTarget.get(noteId) ?? [], index: 0 },
  ]
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!
    if (frame.index >= frame.conns.length) {
      stack.pop()
      continue
    }
    const conn = frame.conns[frame.index++]!
    if (blockedCardIds?.has(conn.from.cardId)) continue
    const source = byId.get(conn.from.cardId)
    if (!source || source.kind === 'title' || source.kind === 'mod' || visited.has(source.id)) continue
    visited.add(source.id)
    found.push(source)
    if (source.kind === 'askAi' || source.kind === 'result') continue
    const nextConns = incomingByTarget.get(source.id)
    if (nextConns?.length) stack.push({ conns: nextConns, index: 0 })
  }
  return found
}

export type DebateSpeakerSeat = Readonly<{
  note?: Card
  privateNotes: Card[]
  mods: Card[]
  readableIds: ReadonlySet<string>
  hiddenIds: ReadonlySet<string>
}>

type SeatBoard = Pick<SavedBoard, 'cards' | 'connections'>

function seatReading(participant: DebateParticipant, board: SeatBoard, participants: readonly DebateParticipant[]) {
  const note = participant.noteId
    ? board.cards.find((card) => card.id === participant.noteId)
    : undefined
  const blocked = assignedSeatNoteIds(participants)
  if (note) blocked.delete(note.id)
  if (!note || note.kind === 'askAi' || note.kind === 'result') {
    return { note, privateNotes: [], blocked, read: new Set<string>() }
  }
  const visited = new Set<string>()
  const privateNotes = gatherUpstreamNotes(note.id, board.cards, board.connections, blocked, visited)
  if (note.kind === 'group') {
    for (const member of board.cards) {
      if (member.groupId !== note.id || blocked.has(member.id) || member.kind === 'askAi' || member.kind === 'result') continue
      privateNotes.push(...gatherUpstreamNotes(member.id, board.cards, board.connections, blocked, visited))
    }
  }
  return { note, privateNotes, blocked, read: new Set([note, ...privateNotes].map((card) => card.id)) }
}

function roomAskId(participant: DebateParticipant, board: SeatBoard, participants: readonly DebateParticipant[]) {
  const wireIds = new Set([participant, ...participants].map((candidate) => candidate.id))
  return board.connections.find((wire) => wireIds.has('wire:' + wire.id))?.to.cardId
}

export function debateSpeakerSeat(
  participant: DebateParticipant,
  board: SeatBoard,
  participants: readonly DebateParticipant[] = [],
  askAiCardId = roomAskId(participant, board, participants),
): DebateSpeakerSeat {
  const { note, privateNotes, blocked, read } = seatReading(participant, board, participants)
  const askWires = board.connections.filter((wire) => wire.to.cardId === askAiCardId)
  const wiredToAsk = new Set(askWires.map((wire) => wire.from.cardId))
  const helpsAsk = new Set(askWires.filter((wire) => wire.polarity === 'helps').map((wire) => wire.from.cardId))
  const seatIds = assignedSeatNoteIds([participant, ...participants])
  const shared = (id: string) => wiredToAsk.has(id) && !seatIds.has(id)
  const othersRead = new Set(participants
    .filter((other) => other.id !== participant.id)
    .flatMap((other) => [...seatReading(other, board, participants).read]))
  const ownMembers = new Set(note?.kind === 'group'
    ? membersOf(board, note.id).map((card) => card.id).filter((id) => !blocked.has(id))
    : [])
  const hidden = (card: Card) => !read.has(card.id) && !ownMembers.has(card.id) && !shared(card.id) && (blocked.has(card.id) || othersRead.has(card.id)
    || (card.groupId !== undefined && othersRead.has(card.groupId) && !read.has(card.groupId)))
  const hiddenIds = new Set(board.cards.filter(hidden).map((card) => card.id))
  if (!note) return { note, privateNotes, mods: [], readableIds: read, hiddenIds }

  const visible = board.cards.filter((card) => card.kind !== 'askAi' && card.kind !== 'result' && !hiddenIds.has(card.id))
  const inReach = (ids: (id: string) => boolean) => visible
    .filter((card) => ids(card.id) || (card.groupId !== undefined && ids(card.groupId)))
    .map((card) => card.id)
  const tuned = new Set(inReach((id) => read.has(id)))

  const readByAny = (id: string | undefined) => id !== undefined && (seatIds.has(id) || read.has(id) || othersRead.has(id))
  const owned = (id: string | undefined) => id !== undefined && readByAny(id) && !shared(id)
  const sentToAll = (card: Card) => !owned(card.id) && !owned(card.groupId)
    && (helpsAsk.has(card.id) || (card.groupId !== undefined && helpsAsk.has(card.groupId)))
  const openToAll = (mod: Card, targets: readonly Card[]) => !owned(mod.groupId) && targets.some(sentToAll)
    && targets.every((card) => sentToAll(card) || !(readByAny(card.id) || readByAny(card.groupId)))

  const mods = board.cards.filter((card) => {
    if (!isV2ModCard(card) || wiredToAsk.has(card.id)) return false
    const targetIds = new Set(board.connections
      .filter((wire) => wire.from.cardId === card.id && wire.role === 'modifies' && wire.polarity === 'helps')
      .map((wire) => wire.to.cardId))
    const targets = board.cards.filter((target) => targetIds.has(target.id))
    if (openToAll(card, targets)) return false
    const reachesAll = targets.some(sentToAll) || (card.groupId !== undefined && shared(card.groupId) && helpsAsk.has(card.groupId))
    if (reachesAll && targets.some((target) => target.id === note.id || (read.has(target.id) && owned(target.id)))) return true
    return targets.some((target) => tuned.has(target.id)) || (card.groupId !== undefined && read.has(card.groupId)
      && !(shared(card.groupId) && helpsAsk.has(card.groupId)) && !targets.some((target) => hiddenIds.has(target.id)))
  })
  const upstreamOfAsk = new Set(askAiCardId
    ? gatherUpstreamNotes(askAiCardId, board.cards, board.connections).map((card) => card.id)
    : [])
  return {
    note, privateNotes, mods, hiddenIds,
    readableIds: new Set([...tuned, ...inReach((id) => shared(id) || upstreamOfAsk.has(id))]),
  }
}
