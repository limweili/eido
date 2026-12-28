import { contractFor } from './contextContracts'
import { cardById, incomingConnections, membersOf } from './graphHelpers'
import type { BoardGraphIndex } from './graphIndex'
import type { Connection, ConnectionGroupMode, SavedBoard } from './types'

export type ContextPolicy = {
  name: string
  version: 1
  secondHop: boolean
  secondHopWeakToo: boolean
  maxHops?: number
  requireExplicitModifiesRoleForDials?: boolean
}

export const CONNECTED_THOUGHT_POLICY: ContextPolicy = {
  name: 'connected-thought',
  version: 1,
  secondHop: true,
  secondHopWeakToo: false,
}

export const PARTICIPANT_PRIVATE_CONTEXT_POLICY: ContextPolicy = {
  ...CONNECTED_THOUGHT_POLICY,
  name: 'participant-private-context',
  requireExplicitModifiesRoleForDials: true,
}

export function deepThoughtPolicy(maxHops: number, weakToo = false): ContextPolicy {
  const hops = Math.max(1, Math.floor(maxHops))
  return {
    name: `connected-thought-${hops}-hops${weakToo ? '-weak' : ''}`,
    version: 1,
    secondHop: hops >= 2,
    secondHopWeakToo: weakToo,
    maxHops: hops,
  }
}

export type ContextRelation = 'feeds-strong' | 'feeds-weak' | 'constrains' | 'modifies'

export type ContextSelectionEntry = {
  cardId: string
  connectionId: string
  relation: ContextRelation
  hop: number
  groupMode?: ConnectionGroupMode
}

export type ContextSelection = {
  rootCardId: string
  policy: { name: string; version: number }
  entries: ContextSelectionEntry[]
  usedCardIds: string[]
  usedConnectionIds: string[]
}

export function orderedIncomingConnections(
  board: Pick<SavedBoard, 'connections'>,
  cardId: string,
  graph?: BoardGraphIndex,
): Connection[] {
  const incoming = graph ? graph.incomingConnections(cardId) : incomingConnections(board, cardId)
  if (incoming.length <= 1) return incoming.length ? [incoming[0]!] : []
  return incoming
    .map((conn, index) => ({ conn, index }))
    .sort((a, b) => contextOrder(a.conn, a.index) - contextOrder(b.conn, b.index))
    .map(({ conn }) => conn)
}

export function contextOrder(conn: { meta?: Record<string, unknown> }, fallback: number): number {
  return typeof conn.meta?.contextOrder === 'number' ? conn.meta.contextOrder : fallback
}

export function gatherContext(
  board: Pick<SavedBoard, 'cards' | 'connections'>,
  rootCardId: string,
  policy: ContextPolicy = CONNECTED_THOUGHT_POLICY,
  graph?: BoardGraphIndex,
): ContextSelection {
  const resolveCard = (id: string) => (graph ? graph.cardById(id) : cardById(board, id))
  const resolveMembers = (groupId: string) => (graph ? graph.membersOf(groupId) : membersOf(board, groupId))
  const entries: ContextSelectionEntry[] = []
  const usedCardIds = new Set<string>()
  const usedConnectionIds = new Set<string>()
  const seen = new Set<string>([rootCardId])
  const maxHops = policy.maxHops ?? Number.POSITIVE_INFINITY

  const addMods = (cardId: string, hop: number) => {
    const readers = [cardId, ...resolveMembers(cardId).filter(member => contractFor(member.kind).traversal.through).map(member => member.id)]
    for (const wire of readers.flatMap(id => orderedIncomingConnections(board, id, graph))) {
      const mod = resolveCard(wire.from.cardId)
      if (!mod || seen.has(mod.id) || wire.role !== 'modifies' || wire.polarity !== 'helps'
        || contractFor(mod.kind).contributes !== 'dials') continue
      seen.add(mod.id)
      usedCardIds.add(mod.id)
      usedConnectionIds.add(wire.id)
      entries.push({ cardId: mod.id, connectionId: wire.id, relation: 'modifies', hop })
    }
  }
  const walkUpstream = (startCardId: string, startHop: number, weakToo = policy.secondHopWeakToo) => {
    if (startHop > maxHops) return
    const stack: Array<{ conns: readonly Connection[]; index: number; hop: number }> = [
      { conns: orderedIncomingConnections(board, startCardId, graph), index: 0, hop: startHop },
    ]
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!
      if (frame.index >= frame.conns.length) {
        stack.pop()
        continue
      }
      const up = frame.conns[frame.index++]!
      if (up.polarity !== 'helps') continue
      if (!weakToo && up.strength !== 'strong') continue
      const upSource = resolveCard(up.from.cardId)
      if (!upSource || seen.has(upSource.id)) continue
      const upContract = contractFor(upSource.kind)
      if (!upContract.traversal.upstream) continue
      seen.add(upSource.id)
      usedCardIds.add(upSource.id)
      usedConnectionIds.add(up.id)
      const groupMode = upContract.contributes === 'groupContent' ? up.meta?.groupMode ?? 'full' : undefined
      if (groupMode === 'full') {
        for (const member of resolveMembers(upSource.id)) usedCardIds.add(member.id)
      }
      entries.push({
        cardId: upSource.id,
        connectionId: up.id,
        relation: 'feeds-weak',
        hop: frame.hop,
        ...(groupMode ? { groupMode } : {}),
      })
      if (upContract.traversal.through || groupMode) addMods(upSource.id, frame.hop)
      if (upContract.traversal.through && frame.hop + 1 <= maxHops) {
        stack.push({
          conns: orderedIncomingConnections(board, upSource.id, graph),
          index: 0,
          hop: frame.hop + 1,
        })
      }
    }
  }

  const firstHop = orderedIncomingConnections(board, rootCardId, graph).flatMap((conn) => {
    const source = resolveCard(conn.from.cardId)
    if (!source) return []
    const contract = contractFor(source.kind)
    if (contract.contributes === 'nothing') return []

    const isDial = contract.contributes === 'dials'
    const isModifier =
      conn.polarity === 'helps' &&
      (conn.role === 'modifies' || (isDial && !policy.requireExplicitModifiesRoleForDials))
    if (isDial && !isModifier) return []
    if (!isModifier || isDial) seen.add(source.id)
    return [{ conn, source, contract, isModifier }]
  })

  for (const { conn, source, contract, isModifier } of firstHop) {
    if (isModifier) {
      usedCardIds.add(source.id)
      usedConnectionIds.add(conn.id)
      entries.push({ cardId: source.id, connectionId: conn.id, relation: 'modifies', hop: 1 })
      continue
    }

    usedCardIds.add(source.id)
    usedConnectionIds.add(conn.id)
    const groupMode = contract.contributes === 'groupContent' ? conn.meta?.groupMode ?? 'full' : undefined
    if (groupMode === 'full') {
      for (const member of resolveMembers(source.id)) usedCardIds.add(member.id)
    }

    const relation: ContextRelation =
      conn.polarity === 'pushesAgainst'
        ? 'constrains'
        : conn.strength === 'strong'
          ? 'feeds-strong'
          : 'feeds-weak'
    entries.push({ cardId: source.id, connectionId: conn.id, relation, hop: 1, groupMode })

    if (policy.secondHop && conn.polarity === 'helps' && (contract.traversal.through || groupMode)) {
      addMods(source.id, 2)
      const alone = !!conn.meta?.aiParticipant
      if (contract.traversal.through || alone) walkUpstream(source.id, 2, alone || policy.secondHopWeakToo)
      if (groupMode && alone) for (const member of resolveMembers(source.id)) {
        if (contractFor(member.kind).traversal.through) walkUpstream(member.id, 2, true)
      }
    }
  }

  return {
    rootCardId,
    policy: { name: policy.name, version: policy.version },
    entries,
    usedCardIds: [...usedCardIds],
    usedConnectionIds: [...usedConnectionIds],
  }
}

export function strongChainCardIds(
  board: SavedBoard,
  selection: ContextSelection,
  graph?: BoardGraphIndex,
): Set<string> {
  const resolveCard = (id: string) => (graph ? graph.cardById(id) : cardById(board, id))
  const resolveMembers = (groupId: string) => (graph ? graph.membersOf(groupId) : membersOf(board, groupId))
  const used = new Set(selection.entries.filter((entry) => entry.hop > 1 && entry.relation === 'feeds-weak').map((entry) => entry.cardId))
  const strong = new Set<string>()
  if (!used.size) return strong
  const readable = (id: string) => {
    const card = resolveCard(id)
    return card !== undefined && contractFor(card.kind).traversal.through
  }
  const perspectives = new Set(board.connections.filter((wire) => wire.meta?.aiParticipant).map((wire) => wire.id))
  const pending = selection.entries
    .filter((entry) => entry.hop === 1 && entry.relation === 'feeds-strong')
    .flatMap((entry) => {
      if (!entry.groupMode) return [entry.cardId].filter(readable)
      if (!perspectives.has(entry.connectionId)) return []
      return [entry.cardId, ...resolveMembers(entry.cardId).map((member) => member.id).filter(readable)]
    })
  const visited = new Set<string>()
  while (pending.length > 0) {
    const id = pending.pop()!
    if (visited.has(id)) continue
    visited.add(id)
    for (const wire of orderedIncomingConnections(board, id, graph)) {
      const source = wire.from.cardId
      if (wire.polarity !== 'helps' || wire.strength !== 'strong' || !used.has(source)) continue
      strong.add(source)
      if (readable(source)) pending.push(source)
    }
  }
  return strong
}
