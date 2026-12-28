import { gatherContext } from '../graph/contextQuery'
import { membersOf, resultCardFor } from '../graph/graphHelpers'
import type { Card, Connection, SavedBoard } from '../graph/types'
import { unreadableCard } from '../graph/unreadable'
import type { DebateParticipant } from './askMode'
import { resolvedAskAnswerInfo } from './askOutput'
import { buildGroupDigestInstruction } from './groupDigestFreshness'
import { isV2ModCard } from '../mods/card'
import { readModContext } from '../mods/prompt'
import { renderModBlockEntry } from './modBlock'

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
  for (const member of board.cards) {
    if (member.groupId && privateIds.has(member.groupId) && !wiredToAsk.has(member.id)) privateIds.add(member.id)
  }
  privateIds.delete(askAiCardId)
  return privateIds
}

function debateTaintedGroupIds(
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

function summaryDiffers(board: SavedBoard, safe: SavedBoard, groupId: string): boolean {
  const [before, after] = [board, safe].map((view) => {
    const group = view.cards.find((card) => card.id === groupId)
    return group?.kind === 'group' ? buildGroupDigestInstruction(view, group, membersOf(view, groupId)) : ''
  })
  return before !== after
}

function changedGroupIds(
  board: SavedBoard,
  safe: SavedBoard,
  privateIds: ReadonlySet<string>,
  groupIds: readonly string[],
): Set<string> {
  const changed = debateTaintedGroupIds(board, privateIds)
  for (const id of groupIds) if (!changed.has(id) && summaryDiffers(board, safe, id)) changed.add(id)
  return changed
}

export function debateChangedGroupIds(
  board: SavedBoard,
  participants: readonly DebateParticipant[],
  askAiCardId: string,
  groupIds: readonly string[],
): Set<string> {
  const privateIds = debatePrivateCardIds(board, participants, askAiCardId)
  if (!privateIds.size) return privateIds
  return changedGroupIds(board, withoutPrivateCards(board, privateIds), privateIds, groupIds)
}

function withoutPrivateCards(board: SavedBoard, privateIds: ReadonlySet<string>): SavedBoard {
  if (!privateIds.size) return board
  const touchesPrivate = (connection: Connection) =>
    privateIds.has(connection.from.cardId) || privateIds.has(connection.to.cardId)
  const safe = {
    ...board,
    cards: board.cards.filter((card) => !privateIds.has(card.id)),
    connections: board.connections.filter((connection) => !touchesPrivate(connection)),
  }
  const taintedGroupIds = changedGroupIds(board, safe, privateIds, safe.connections
    .filter((connection) => connection.meta?.groupMode === 'compress')
    .map((connection) => connection.from.cardId))
  return {
    ...safe,
    connections: safe.connections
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
  heldBackMods: Card[]
  readableIds: ReadonlySet<string>
  hiddenIds: ReadonlySet<string>
}>

export function debateHeldBackCards(
  participant: DebateParticipant,
  board: SeatBoard & Pick<SavedBoard, 'outputs'>,
  participants: readonly DebateParticipant[],
): Map<string, Card[]> {
  const { note, privateNotes, heldBackMods, hiddenIds } = debateSpeakerSeat(participant, board, participants)
  const heldBack = new Map<string, Card[]>()
  if (!note) return heldBack
  for (const holder of [note, ...privateNotes]) {
    const grouped = holder.kind === 'group'
    const ids = new Set(grouped ? membersOf(board, holder.id).map((member) => member.id) : [])
    const inside = grouped ? board.cards.filter((card) => card.groupId === holder.id && !hiddenIds.has(card.id)) : []
    for (const source of [holder, ...inside]) {
      if (source.kind === 'askAi') {
        if (source !== holder && unreadableCard(source)) continue
        const reply = resolvedAskAnswerInfo(board, source)?.source === 'result' && resultCardFor(board, source.id)
        if (reply) ids.add(reply.id)
      } else if (source.kind !== 'result' && (source === holder || holder === note)) {
        for (const wire of board.connections) {
          if (wire.to.cardId === source.id && wire.role === 'feeds' && wire.polarity === 'helps') ids.add(wire.from.cardId)
        }
      }
    }
    const cards = board.cards.filter((card) => card.kind === 'mod'
      ? card.groupId === holder.id && heldBackMods.includes(card)
      : ids.has(card.id) && hiddenIds.has(card.id) && card.kind !== 'title')
    if (cards.length) heldBack.set(holder.id, cards)
  }
  return heldBack
}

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
  const seatIds = assignedSeatNoteIds([participant, ...participants])
  const shared = (id: string) => wiredToAsk.has(id) && !seatIds.has(id)
  const otherReads = participants
    .filter((other) => other.id !== participant.id)
    .map((other) => seatReading(other, board, participants).read)
  const othersRead = new Set(otherReads.flatMap((ids) => [...ids]))
  const heldBack = ({ id, groupId }: Card) => groupId !== undefined && read.has(groupId)
    && otherReads.some((ids) => ids.has(groupId) && ids.has(id))
  const members = [...(note ? [note] : []), ...privateNotes]
    .flatMap((card) => (card.kind === 'group' ? membersOf(board, card.id) : []))
    .filter((card) => !heldBack(card))
  const answers = [...(note ? [note] : []), ...privateNotes, ...members]
    .filter((card) => card.kind === 'askAi' && !blocked.has(card.id))
    .flatMap((card) => resultCardFor(board, card.id) ?? [])
    .filter((card) => !heldBack(card))
  const own = new Set([...members, ...answers].map((card) => card.id).filter((id) => !blocked.has(id)))
  const hidden = (card: Card) => !read.has(card.id) && !own.has(card.id) && !shared(card.id) && (blocked.has(card.id) || othersRead.has(card.id)
    || (card.groupId !== undefined && othersRead.has(card.groupId) && !read.has(card.groupId) && !shared(card.groupId)))
  const hiddenIds = new Set(board.cards.filter(hidden).map((card) => card.id))
  if (!note) return { note, privateNotes, mods: [], heldBackMods: [], readableIds: read, hiddenIds }

  const visible = board.cards.filter((card) => card.kind !== 'askAi' && card.kind !== 'result' && !hiddenIds.has(card.id))
  const inReach = (ids: (id: string) => boolean) => visible
    .filter((card) => ids(card.id) || (card.groupId !== undefined && ids(card.groupId)))
    .map((card) => card.id)
  const tuned = new Set(inReach((id) => read.has(id)))

  const readByAny = (id: string | undefined) => id !== undefined && (seatIds.has(id) || read.has(id) || othersRead.has(id))
  const owned = (id: string | undefined) => id !== undefined && readByAny(id) && !shared(id)
  const open = board.cards.filter((card) => !owned(card.id) && (shared(card.id) || !owned(card.groupId)))
  const reached = new Set(askAiCardId
    ? gatherContext({ cards: open, connections: board.connections }, askAiCardId).entries
      .filter((entry) => entry.relation === 'feeds-strong' || entry.relation === 'feeds-weak')
      .map((entry) => entry.cardId)
    : [])
  const sentToAll = (card: Card) => reached.has(card.id)
    || (card.groupId !== undefined && reached.has(card.groupId) && !owned(card.id))
  const reads = (card: Card) => read.has(card.id)
    || (card.groupId !== undefined && read.has(card.groupId) && !hiddenIds.has(card.id))
  const mine = (card: Card) => card.id === note.id || (reads(card)
    && (owned(card.id) || (owned(card.groupId) && !shared(card.id))))
  const openToAll = (mod: Card, targets: readonly Card[]) => !owned(mod.groupId) && targets.some(sentToAll)
    && targets.every((card) => sentToAll(card) || !(readByAny(card.id) || readByAny(card.groupId)))

  const heldBackMods: Card[] = []
  const mods = board.cards.filter((card) => {
    if (!isV2ModCard(card) || wiredToAsk.has(card.id)) return false
    const targetIds = new Set(board.connections
      .filter((wire) => wire.from.cardId === card.id && wire.role === 'modifies' && wire.polarity === 'helps')
      .map((wire) => wire.to.cardId))
    const targets = board.cards.filter((target) => targetIds.has(target.id))
    if (openToAll(card, targets) || (hiddenIds.has(card.id) && !targets.some(mine))) return false
    const inReachedGroup = card.groupId !== undefined && reached.has(card.groupId)
    if ((inReachedGroup || targets.some(sentToAll)) && targets.some(mine)) return true
    if (targets.some((target) => tuned.has(target.id))) return true
    if (card.groupId === undefined || !read.has(card.groupId)) return false
    if (!targets.some((target) => hiddenIds.has(target.id))) return !inReachedGroup
    if (renderModBlockEntry(readModContext(card.modV2))) heldBackMods.push(card)
    return false
  })
  return {
    note, privateNotes, mods, heldBackMods, hiddenIds,
    readableIds: new Set([...tuned, ...inReach((id) => shared(id) || reached.has(id))]),
  }
}
