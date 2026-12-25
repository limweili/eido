import { chosenVersion } from './graphHelpers'
import type { Card, CardKind, Connection, Output, OutputVersion, RunRecord, SavedBoard } from './types'

export { chosenVersion }

export type GraphIndexBoard = Pick<SavedBoard, 'cards' | 'connections' | 'outputs' | 'runs'>

export type OutputVersionLookup = {
  output: Output
  version: OutputVersion
}

export type BoardGraphIndex = {
  cardById: (cardId: string) => Card | undefined
  cardOrder: (cardId: string) => number | undefined
  cardsByKind: (kind: CardKind) => readonly Card[]
  connectionById: (connectionId: string) => Connection | undefined
  incomingConnections: (cardId: string) => readonly Connection[]
  outgoingConnections: (cardId: string) => readonly Connection[]
  connectionsForCard: (cardId: string) => readonly Connection[]
  connectionsAmong: (cardIds: ReadonlySet<string> | readonly string[]) => Connection[]
  membersOf: (groupId: string) => readonly Card[]
  outputById: (outputId: string) => Output | undefined
  outputForResultCard: (resultCardId: string) => Output | undefined
  chosenVersionForResultCard: (resultCardId: string) => OutputVersion | undefined
  versionById: (versionId: string) => OutputVersionLookup | undefined
  runById: (runId: string) => RunRecord | undefined
  runsForCard: (cardId: string) => readonly RunRecord[]
  runForVersion: (versionId: string) => RunRecord | undefined
  resultCardFor: (askAiCardId: string) => Card | undefined
  producingAskFor: (resultCardId: string) => Card | undefined
}

export type GraphIndexCache = {
  get: (board: GraphIndexBoard) => BoardGraphIndex
  stats: () => GraphIndexCacheStats
}

export type GraphIndexCacheStats = {
  hits: number
  misses: number
  fullBuilds: number
  partialBuilds: number
  rebuildsByCause: GraphIndexRebuildCauseCounts
  subIndexBuilds: GraphIndexSubIndexCounts
  subIndexReuses: GraphIndexSubIndexCounts
}

export type GraphIndexRebuildCauseCounts = {
  initial: number
  cards: number
  connections: number
  outputs: number
  runs: number
}

export type GraphIndexSubIndexCounts = {
  cards: number
  connections: number
  outputs: number
  runs: number
}

type GraphCardIndex = {
  cardById: (id: string) => Card | undefined
  cardOrderById: Map<string, number>
  cardsByKind: Map<CardKind, Card[]>
  membersByGroupId: Map<string, Card[]>
}

type GraphConnectionIndex = {
  connectionById: (id: string) => Connection | undefined
  incomingConnectionsByCardId: Map<string, Connection[]>
  outgoingConnectionsByCardId: Map<string, Connection[]>
  connectionsByCardId: Map<string, Connection[]>
  connectionOrderById: Map<string, number>
}

type GraphOutputIndex = {
  outputsById: Map<string, Output>
  outputsByResultCardId: Map<string, Output>
  versionsById: Map<string, OutputVersionLookup>
}

type GraphRunIndex = {
  runsById: Map<string, RunRecord>
  runsByCardId: Map<string, RunRecord[]>
  runsByProducedVersionId: Map<string, RunRecord>
}

type GraphIndexParts = {
  cards: GraphCardIndex
  connections: GraphConnectionIndex
  outputs: () => GraphOutputIndex
  runs: () => GraphRunIndex
}

const sharedGraphIndexCache = createGraphIndexCache()

const EMPTY_CONNECTIONS: readonly Connection[] = []
const EMPTY_CARDS: readonly Card[] = []
const EMPTY_RUNS: readonly RunRecord[] = []

export function createGraphIndexCache(): GraphIndexCache {
  let previousCards: GraphIndexBoard['cards'] | undefined
  let previousConnections: GraphIndexBoard['connections'] | undefined
  let previousOutputs: GraphIndexBoard['outputs'] | undefined
  let previousRuns: GraphIndexBoard['runs'] | undefined
  let previousIndex: BoardGraphIndex | undefined
  let previousParts: GraphIndexParts | undefined
  let hits = 0
  let misses = 0
  let fullBuilds = 0
  let partialBuilds = 0
  const rebuildsByCause: GraphIndexRebuildCauseCounts = {
    initial: 0,
    cards: 0,
    connections: 0,
    outputs: 0,
    runs: 0,
  }
  const subIndexBuilds: GraphIndexSubIndexCounts = emptySubIndexCounts()
  const subIndexReuses: GraphIndexSubIndexCounts = emptySubIndexCounts()

  return {
    get(board) {
      if (
        previousIndex &&
        previousCards === board.cards &&
        previousConnections === board.connections &&
        previousOutputs === board.outputs &&
        previousRuns === board.runs
      ) {
        hits += 1
        return previousIndex
      }

      misses += 1
      recordGraphIndexRebuildCauses(rebuildsByCause, {
        previousIndex,
        previousCards,
        previousConnections,
        previousOutputs,
        previousRuns,
        board,
      })
      const nextParts = nextGraphIndexParts({
        previousParts,
        previousCards,
        previousConnections,
        previousOutputs,
        previousRuns,
        board,
        subIndexBuilds,
        subIndexReuses,
      })
      if (previousParts && hasReusedSubIndex(previousParts, nextParts)) {
        partialBuilds += 1
      } else {
        fullBuilds += 1
      }
      previousCards = board.cards
      previousConnections = board.connections
      previousOutputs = board.outputs
      previousRuns = board.runs
      previousParts = nextParts
      previousIndex = createGraphIndexFromParts(nextParts)
      return previousIndex
    },
    stats() {
      return {
        hits,
        misses,
        fullBuilds,
        partialBuilds,
        rebuildsByCause: { ...rebuildsByCause },
        subIndexBuilds: { ...subIndexBuilds },
        subIndexReuses: { ...subIndexReuses },
      }
    },
  }
}

export function graphIndexForBoard(board: GraphIndexBoard): BoardGraphIndex {
  return sharedGraphIndexCache.get(board)
}

export function createGraphIndex(board: GraphIndexBoard): BoardGraphIndex {
  return createGraphIndexFromParts(createGraphIndexParts(board))
}

function createGraphIndexParts(board: GraphIndexBoard): GraphIndexParts {
  return {
    cards: buildCardIndex(board.cards),
    connections: buildConnectionIndex(board.connections),
    outputs: onDemand(board.outputs, buildOutputIndex),
    runs: onDemand(board.runs, buildRunIndex),
  }
}

function positionsById(records: readonly { id: string }[]) {
  const order = new Map<string, number>()
  for (let i = 0; i < records.length; i++) order.set(records[i].id, i)
  return order
}

function buildCardIndex(cards: GraphIndexBoard['cards'], retainedOrder?: Map<string, number>): GraphCardIndex {
  const cardOrderById = retainedOrder ?? positionsById(cards)
  let byKind: Map<CardKind, Card[]> | undefined
  let members: Map<string, Card[]> | undefined
  return {
    cardById(id) {
      const index = cardOrderById.get(id)
      return index === undefined ? undefined : cards[index]
    },
    cardOrderById,
    get cardsByKind() {
      if (!byKind) {
        byKind = new Map()
        for (const card of cards) push(byKind, card.kind, card)
      }
      return byKind
    },
    get membersByGroupId() {
      if (!members) {
        members = new Map()
        for (const card of cards) {
          if (card.groupId && card.kind !== 'group' && card.kind !== 'title') push(members, card.groupId, card)
        }
      }
      return members
    },
  }
}

function buildConnectionIndex(connections: GraphIndexBoard['connections']): GraphConnectionIndex {
  let order: Map<string, number> | undefined
  let incoming: Map<string, Connection[]> | undefined
  let outgoing: Map<string, Connection[]> | undefined
  let incident: Map<string, Connection[]> | undefined
  function adjacency(direction: 'from' | 'to' | 'both') {
    const byCard = new Map<string, Connection[]>()
    for (const connection of connections) {
      if (direction !== 'to') push(byCard, connection.from.cardId, connection)
      if (direction === 'to' || (direction === 'both' && connection.to.cardId !== connection.from.cardId)) {
        push(byCard, connection.to.cardId, connection)
      }
    }
    return byCard
  }

  return {
    connectionById(id) {
      const index = this.connectionOrderById.get(id)
      return index === undefined ? undefined : connections[index]
    },
    get incomingConnectionsByCardId() { return incoming ??= adjacency('to') },
    get outgoingConnectionsByCardId() { return outgoing ??= adjacency('from') },
    get connectionsByCardId() { return incident ??= adjacency('both') },
    get connectionOrderById() { return order ??= positionsById(connections) },
  }
}

function onDemand<T, I>(records: T, build: (records: T) => I) {
  let index: I | undefined
  return () => index ??= build(records)
}

function buildOutputIndex(outputs: GraphIndexBoard['outputs']): GraphOutputIndex {
  const outputsById = new Map<string, Output>()
  const outputsByResultCardId = new Map<string, Output>()
  const versionsById = new Map<string, OutputVersionLookup>()

  for (const output of outputs) {
    outputsById.set(output.id, output)
    if (!outputsByResultCardId.has(output.resultCardId)) {
      outputsByResultCardId.set(output.resultCardId, output)
    }
    for (const version of output.versions) {
      versionsById.set(version.id, { output, version })
    }
  }

  return {
    outputsById,
    outputsByResultCardId,
    versionsById,
  }
}

function buildRunIndex(runs: GraphIndexBoard['runs']): GraphRunIndex {
  const runsById = new Map<string, RunRecord>()
  const runsByCardId = new Map<string, RunRecord[]>()
  const runsByProducedVersionId = new Map<string, RunRecord>()

  for (const run of runs) {
    runsById.set(run.id, run)
    push(runsByCardId, run.askAiCardId, run)
    if (run.producedVersionId) runsByProducedVersionId.set(run.producedVersionId, run)
  }

  return {
    runsById,
    runsByCardId,
    runsByProducedVersionId,
  }
}

function createGraphIndexFromParts({
  cards,
  connections,
  outputs,
  runs,
}: GraphIndexParts): BoardGraphIndex {
  return {
    cardById(cardId) {
      return cards.cardById(cardId)
    },
    cardOrder(cardId) {
      return cards.cardOrderById.get(cardId)
    },
    cardsByKind(kind) {
      return cards.cardsByKind.get(kind) ?? EMPTY_CARDS
    },
    connectionById(connectionId) {
      return connections.connectionById(connectionId)
    },
    incomingConnections(cardId) {
      return connections.incomingConnectionsByCardId.get(cardId) ?? EMPTY_CONNECTIONS
    },
    outgoingConnections(cardId) {
      return connections.outgoingConnectionsByCardId.get(cardId) ?? EMPTY_CONNECTIONS
    },
    connectionsForCard(cardId) {
      return connections.connectionsByCardId.get(cardId) ?? EMPTY_CONNECTIONS
    },
    connectionsAmong(cardIds) {
      const ids = cardIds instanceof Set ? cardIds : new Set(cardIds)
      const candidates = new Map<string, Connection>()
      for (const cardId of ids) {
        for (const connection of connections.connectionsByCardId.get(cardId) ?? EMPTY_CONNECTIONS) {
          if (ids.has(connection.from.cardId) && ids.has(connection.to.cardId)) {
            candidates.set(connection.id, connection)
          }
        }
      }
      return [...candidates.values()].sort(
        (a, b) =>
          (connections.connectionOrderById.get(a.id) ?? 0) - (connections.connectionOrderById.get(b.id) ?? 0),
      )
    },
    membersOf(groupId) {
      return cards.membersByGroupId.get(groupId) ?? EMPTY_CARDS
    },
    outputById(outputId) {
      return outputs().outputsById.get(outputId)
    },
    outputForResultCard(resultCardId) {
      return outputs().outputsByResultCardId.get(resultCardId)
    },
    chosenVersionForResultCard(resultCardId) {
      return chosenVersion(outputs().outputsByResultCardId.get(resultCardId))
    },
    versionById(versionId) {
      return outputs().versionsById.get(versionId)
    },
    runById(runId) {
      return runs().runsById.get(runId)
    },
    runsForCard(cardId) {
      return runs().runsByCardId.get(cardId) ?? EMPTY_RUNS
    },
    runForVersion(versionId) {
      return runs().runsByProducedVersionId.get(versionId)
    },
    resultCardFor(askAiCardId) {
      for (const connection of connections.outgoingConnectionsByCardId.get(askAiCardId) ?? EMPTY_CONNECTIONS) {
        const target = cards.cardById(connection.to.cardId)
        if (target?.kind === 'result') return target
      }
      return undefined
    },
    producingAskFor(resultCardId) {
      for (const connection of connections.incomingConnectionsByCardId.get(resultCardId) ?? EMPTY_CONNECTIONS) {
        const source = cards.cardById(connection.from.cardId)
        if (source?.kind === 'askAi') return source
      }
      return undefined
    },
  }
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const bucket = map.get(key)
  if (bucket) bucket.push(value)
  else map.set(key, [value])
}

function nextGraphIndexParts({
  previousParts,
  previousCards,
  previousConnections,
  previousOutputs,
  previousRuns,
  board,
  subIndexBuilds,
  subIndexReuses,
}: {
  previousParts: GraphIndexParts | undefined
  previousCards: GraphIndexBoard['cards'] | undefined
  previousConnections: GraphIndexBoard['connections'] | undefined
  previousOutputs: GraphIndexBoard['outputs'] | undefined
  previousRuns: GraphIndexBoard['runs'] | undefined
  board: GraphIndexBoard
  subIndexBuilds: GraphIndexSubIndexCounts
  subIndexReuses: GraphIndexSubIndexCounts
}): GraphIndexParts {
  return {
    cards: reusableSubIndex(previousParts?.cards, previousCards, board.cards, 'cards', subIndexReuses)
      ?? countedSubIndexBuild('cards', subIndexBuilds, () => {
        const sameOrder = previousCards?.length === board.cards.length
          && previousCards.every((card, i) => card.id === board.cards[i].id)
        return buildCardIndex(board.cards, sameOrder ? previousParts?.cards.cardOrderById : undefined)
      }),
    connections: reusableSubIndex(
      previousParts?.connections,
      previousConnections,
      board.connections,
      'connections',
      subIndexReuses,
    )
      ?? countedSubIndexBuild('connections', subIndexBuilds, () => buildConnectionIndex(board.connections)),
    outputs: reusableSubIndex(previousParts?.outputs, previousOutputs, board.outputs, 'outputs', subIndexReuses)
      ?? countedSubIndexBuild('outputs', subIndexBuilds, () => onDemand(board.outputs, buildOutputIndex)),
    runs: reusableSubIndex(previousParts?.runs, previousRuns, board.runs, 'runs', subIndexReuses)
      ?? countedSubIndexBuild('runs', subIndexBuilds, () => onDemand(board.runs, buildRunIndex)),
  }
}

function reusableSubIndex<T>(
  previousSubIndex: T | undefined,
  previousRecords: readonly unknown[] | undefined,
  nextRecords: readonly unknown[],
  part: keyof GraphIndexSubIndexCounts,
  counts: GraphIndexSubIndexCounts,
): T | undefined {
  if (!previousSubIndex || previousRecords !== nextRecords) return undefined
  counts[part] += 1
  return previousSubIndex
}

function countedSubIndexBuild<T>(
  part: keyof GraphIndexSubIndexCounts,
  counts: GraphIndexSubIndexCounts,
  build: () => T,
): T {
  counts[part] += 1
  return build()
}

function hasReusedSubIndex(previousParts: GraphIndexParts, nextParts: GraphIndexParts): boolean {
  return (
    previousParts.cards === nextParts.cards ||
    previousParts.connections === nextParts.connections ||
    previousParts.outputs === nextParts.outputs ||
    previousParts.runs === nextParts.runs
  )
}

function emptySubIndexCounts(): GraphIndexSubIndexCounts {
  return {
    cards: 0,
    connections: 0,
    outputs: 0,
    runs: 0,
  }
}

function recordGraphIndexRebuildCauses(
  counts: GraphIndexRebuildCauseCounts,
  {
    previousIndex,
    previousCards,
    previousConnections,
    previousOutputs,
    previousRuns,
    board,
  }: {
    previousIndex: BoardGraphIndex | undefined
    previousCards: GraphIndexBoard['cards'] | undefined
    previousConnections: GraphIndexBoard['connections'] | undefined
    previousOutputs: GraphIndexBoard['outputs'] | undefined
    previousRuns: GraphIndexBoard['runs'] | undefined
    board: GraphIndexBoard
  },
) {
  if (!previousIndex) {
    counts.initial += 1
    return
  }
  if (previousCards !== board.cards) counts.cards += 1
  if (previousConnections !== board.connections) counts.connections += 1
  if (previousOutputs !== board.outputs) counts.outputs += 1
  if (previousRuns !== board.runs) counts.runs += 1
}
