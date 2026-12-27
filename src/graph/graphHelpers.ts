import { words } from '../shared/words'
import type { Card, Connection, Output, OutputVersion, RunRecord, SavedBoard } from './types'
import { unreadableCard } from './unreadable'

type CardLookupIndex = {
  length: number
  byId: Map<string, Card>
  membersByGroupId: Map<string, Card[]>
}

type ConnectionAdjacencyIndex = {
  length: number
  incoming: Map<string, Connection[]>
  outgoing: Map<string, Connection[]>
}

type OutputLookupIndex = {
  length: number
  byResultCardId: Map<string, Output>
}

type RunLookupIndex = {
  length: number
  byId: Map<string, RunRecord>
}

const EMPTY_CONNECTIONS: readonly Connection[] = []

const cardLookupCache = new WeakMap<readonly Card[], CardLookupIndex>()
const connectionAdjacencyCache = new WeakMap<readonly Connection[], ConnectionAdjacencyIndex>()
const outputLookupCache = new WeakMap<readonly Output[], OutputLookupIndex>()
const runLookupCache = new WeakMap<readonly RunRecord[], RunLookupIndex>()

let connectionAdjacencyBuildCount = 0

export function connectionAdjacencyBuildCountForTests(): number {
  return connectionAdjacencyBuildCount
}

export function resetConnectionAdjacencyBuildCountForTests(): void {
  connectionAdjacencyBuildCount = 0
}

function cardLookupFor(cards: readonly Card[]): CardLookupIndex {
  const cached = cardLookupCache.get(cards)
  if (cached && cached.length === cards.length) return cached
  const byId = new Map<string, Card>()
  const membersByGroupId = new Map<string, Card[]>()
  for (const card of cards) {
    if (!byId.has(card.id)) byId.set(card.id, card)
    if (card.groupId && card.kind !== 'group' && card.kind !== 'title') {
      const bucket = membersByGroupId.get(card.groupId)
      if (bucket) bucket.push(card)
      else membersByGroupId.set(card.groupId, [card])
    }
  }
  const index: CardLookupIndex = { length: cards.length, byId, membersByGroupId }
  cardLookupCache.set(cards, index)
  return index
}

function connectionAdjacencyFor(connections: readonly Connection[]): ConnectionAdjacencyIndex {
  const cached = connectionAdjacencyCache.get(connections)
  if (cached && cached.length === connections.length) return cached
  connectionAdjacencyBuildCount += 1
  const incoming = new Map<string, Connection[]>()
  const outgoing = new Map<string, Connection[]>()
  for (const connection of connections) {
    const outBucket = outgoing.get(connection.from.cardId)
    if (outBucket) outBucket.push(connection)
    else outgoing.set(connection.from.cardId, [connection])

    const inBucket = incoming.get(connection.to.cardId)
    if (inBucket) inBucket.push(connection)
    else incoming.set(connection.to.cardId, [connection])
  }
  const index: ConnectionAdjacencyIndex = { length: connections.length, incoming, outgoing }
  connectionAdjacencyCache.set(connections, index)
  return index
}

function outputLookupFor(outputs: readonly Output[]): OutputLookupIndex {
  const cached = outputLookupCache.get(outputs)
  if (cached && cached.length === outputs.length) return cached
  const byResultCardId = new Map<string, Output>()
  for (const output of outputs) {
    if (!byResultCardId.has(output.resultCardId)) {
      byResultCardId.set(output.resultCardId, output)
    }
  }
  const index: OutputLookupIndex = { length: outputs.length, byResultCardId }
  outputLookupCache.set(outputs, index)
  return index
}

function runLookupFor(runs: readonly RunRecord[]): RunLookupIndex {
  const cached = runLookupCache.get(runs)
  if (cached && cached.length === runs.length) return cached
  const byId = new Map<string, RunRecord>()
  for (const run of runs) {
    if (!byId.has(run.id)) byId.set(run.id, run)
  }
  const index: RunLookupIndex = { length: runs.length, byId }
  runLookupCache.set(runs, index)
  return index
}

export function cardById(board: Pick<SavedBoard, 'cards'>, id: string): Card | undefined {
  return cardLookupFor(board.cards).byId.get(id)
}

export function incomingConnections(board: Pick<SavedBoard, 'connections'>, cardId: string): Connection[] {
  const bucket = connectionAdjacencyFor(board.connections).incoming.get(cardId)
  return bucket ? [...bucket] : []
}

export function membersOf(board: Pick<SavedBoard, 'cards'>, groupId: string): Card[] {
  const bucket = cardLookupFor(board.cards).membersByGroupId.get(groupId)
  return bucket ? [...bucket] : []
}

export function outputForResultCard(
  board: Pick<SavedBoard, 'outputs'>,
  resultCardId: string,
): Output | undefined {
  return outputLookupFor(board.outputs).byResultCardId.get(resultCardId)
}

export function runById(board: Pick<SavedBoard, 'runs'>, runId: string): RunRecord | undefined {
  return runLookupFor(board.runs).byId.get(runId)
}

export function resultCardFor(
  board: Pick<SavedBoard, 'cards' | 'connections'>,
  askAiCardId: string,
): Card | undefined {
  const out = connectionAdjacencyFor(board.connections).outgoing.get(askAiCardId) ?? EMPTY_CONNECTIONS
  if (!out.length) return undefined
  const cardsById = cardLookupFor(board.cards).byId
  for (const conn of out) {
    const target = cardsById.get(conn.to.cardId)
    if (target?.kind === 'result') return target
  }
  return undefined
}

export function producingAskFor(
  board: Pick<SavedBoard, 'cards' | 'connections'>,
  resultCardId: string,
): Card | undefined {
  const incoming = connectionAdjacencyFor(board.connections).incoming.get(resultCardId) ?? EMPTY_CONNECTIONS
  if (!incoming.length) return undefined
  const cardsById = cardLookupFor(board.cards).byId
  for (const conn of incoming) {
    const source = cardsById.get(conn.from.cardId)
    if (source?.kind === 'askAi') return source
  }
  return undefined
}

export function chosenVersion(output: Output | undefined): OutputVersion | undefined {
  if (!output) return undefined
  const chosenId = output.chosenVersionId ?? output.versions[output.versions.length - 1]?.id
  return output.versions.find((version) => version.id === chosenId)
}

export function isCutOffVersion(version: OutputVersion | undefined): boolean {
  return Boolean(version?.provisional && version.provisionalReason === 'failed' && !version.transcript)
}

export function isWithheldVersion(output: Output | undefined, version: OutputVersion | undefined): boolean {
  if (!output || !version || !isCutOffVersion(version) || version.accepted) return false
  const chosenByUser = version.id === chosenVersion(output)?.id && !output.versions.every(isCutOffVersion)
  return !chosenByUser
}

export function versionAfterFailure(output: Output, chosenBeforeId: string | undefined): OutputVersion | undefined {
  const { versions } = output
  const before = versions.find((version) => version.id === chosenBeforeId)
  if (before && !isWithheldVersion({ ...output, chosenVersionId: before.id }, before)) return before
  const whole = versions.filter((version) => !isCutOffVersion(version))
  return whole[whole.length - 1] ?? versions[versions.length - 1]
}

export function cardText(card: Card): string {
  return cardTextFromBlocks(card.blocks).trim()
}

let cardTextProjectionBuildCount = 0
const cardTextProjectionCache = new WeakMap<Card['blocks'], string>()
let textHasContentScanCount = 0

export function textHasContent(text: string): boolean {
  textHasContentScanCount += 1
  return Boolean(text.trim())
}

export function textHasContentScanCountForTests(): number {
  return textHasContentScanCount
}

export function resetTextHasContentScanCountForTests(): void {
  textHasContentScanCount = 0
}

export function cardTextFromBlocks(blocks: Card['blocks']): string {
  const cached = cardTextProjectionCache.get(blocks)
  if (cached !== undefined) return cached
  cardTextProjectionBuildCount += 1
  const text = blocks.map((block) => block.text).join('\n')
  cardTextProjectionCache.set(blocks, text)
  return text
}

export function cardTextProjectionBuildCountForTests(): number {
  return cardTextProjectionBuildCount
}

export function resetCardTextProjectionBuildCountForTests(): void {
  cardTextProjectionBuildCount = 0
}

type CardLabelCacheEntry = {
  modTitle: string | undefined
  cardTitle: string | undefined
  label: string
}
type CardLabelCacheByKind = Map<Card['kind'], CardLabelCacheEntry>

const cardLabelCache = new WeakMap<Card['blocks'], CardLabelCacheByKind>()

let cardLabelBodyScanCount = 0

export function cardLabelBodyScanCountForTests(): number {
  return cardLabelBodyScanCount
}

export function resetCardLabelBodyScanCountForTests(): void {
  cardLabelBodyScanCount = 0
}

function firstBodyLineLabel(blocks: Card['blocks']): string | null {
  cardLabelBodyScanCount += 1
  let started = false
  let line = ''
  let lineLength = 0

  const hasNonWhitespace = (text: string, start = 0): boolean => {
    for (let offset = start; offset < text.length;) {
      const codePoint = text.codePointAt(offset)
      if (codePoint === undefined) break
      const character = String.fromCodePoint(codePoint)
      if (!/\s/u.test(character)) return true
      offset += character.length
    }
    return false
  }

  const hasLaterContent = (blockIndex: number, offset: number): boolean =>
    hasNonWhitespace(blocks[blockIndex]?.text ?? '', offset) ||
    blocks.slice(blockIndex + 1).some((later) => hasNonWhitespace(later.text))

  for (const [blockIndex, block] of blocks.entries()) {
    for (let offset = 0; offset < block.text.length;) {
      const codePoint = block.text.codePointAt(offset)
      if (codePoint === undefined) break
      const character = String.fromCodePoint(codePoint)
      if (!started) {
        if (/\s/u.test(character)) {
          offset += character.length
          continue
        }
        started = true
      } else if (character === '\n') {
        return hasLaterContent(blockIndex, offset + character.length)
          ? line
          : line.trimEnd()
      }

      if (lineLength < 61) line += character
      lineLength += character.length
      offset += character.length
      if (lineLength >= 61) return `${line.slice(0, 57)}…`
    }
    if (started) {
      return hasLaterContent(blockIndex, block.text.length + 1) ? line : line.trimEnd()
    }
  }

  return started ? line.trimEnd() : null
}

export function cardLabel(card: Card): string {
  if (card.meta && unreadableCard(card)) return card.title?.trim() || words.unreadableCard
  const byKind = cardLabelCache.get(card.blocks) ?? new Map<Card['kind'], CardLabelCacheEntry>()
  cardLabelCache.set(card.blocks, byKind)

  const modTitle = card.kind === 'mod' ? card.modV2?.title : undefined
  const cardTitle = card.title
  const cached = byKind.get(card.kind)
  if (cached && cached.modTitle === modTitle && cached.cardTitle === cardTitle) return cached.label

  const explicitLabel = modTitle?.trim() || cardTitle?.trim()
  const label = explicitLabel || firstBodyLineLabel(card.blocks) || (() => {
    switch (card.kind) {
      case 'note':
        return 'Untitled note'
      case 'askAi':
        return 'Ask AI'
      case 'result':
        return 'Result'
      case 'mod':
        return 'Mod'
      case 'group':
        return 'Group'
      case 'conversation':
        return 'Conversation'
      case 'title':
        return 'Title'
    }
  })()
  byKind.set(card.kind, { modTitle, cardTitle, label })
  return label
}
