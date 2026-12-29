import { CARD_AI_PROVIDER_SETTING } from '../../brain/cardAiSettings'
import { readSetting } from '../../persistence/settingsEnvelope'
import { LINK_PREVIEW_ATTEMPTED_URLS_SETTING, LINK_PREVIEW_EXTRAS_SETTING } from '../../shared/linkPreview'
import { ATTACHMENT_PANELS_GROWN_SETTING } from '../attachmentPanelGrowth'
import {
  keepUnchangedCollections,
  type AgentUndoEntry,
  type BoardCommitState,
  type BoardStep,
  type CollectionStep,
  type StepSide,
} from '../commitFunnel'
import type { Card, Connection, Output } from '../types'
import { withoutRevivedAnswers } from './runEndings'
import { withoutMissingGroups } from './stepReplay'

type Direction = 'undo' | 'redo'
type Fields = Record<string, unknown>
type Item = { id?: string; cardId?: string }

export const BOARD_COLLECTIONS = [
  'cards',
  'connections',
  'outputs',
  'runs',
  'highlights',
  'highlightTags',
  'compactionSummaries',
] as const satisfies readonly (keyof BoardCommitState)[]

const WHOLE_FIELDS: ReadonlySet<string> = new Set(['position', 'size', 'modV2'])

const CARD_CHOICES: readonly { fields: readonly ('headerColor' | 'headerFill' | 'model')[]; of: (card: Card) => readonly unknown[] }[] = [
  { fields: ['headerColor', 'headerFill'], of: (card) => [card.headerColor, card.headerFill] },
  { fields: ['model'], of: (card) => [card.model, readSetting(card, CARD_AI_PROVIDER_SETTING)] },
]

const CARD_FIELDS_WITHOUT_WORK: ReadonlySet<string> = new Set([
  'createdBy', 'groupId', 'lastModifiedBy', 'linkPreview', 'position', 'size', 'zIndex',
])

const SETTINGS_WITHOUT_WORK: ReadonlySet<string> = new Set([
  CARD_AI_PROVIDER_SETTING.key,
  ATTACHMENT_PANELS_GROWN_SETTING.key,
  LINK_PREVIEW_ATTEMPTED_URLS_SETTING.key,
  LINK_PREVIEW_EXTRAS_SETTING.key,
])

const idOf = (item: unknown): string | undefined => {
  const { id, cardId } = (item ?? {}) as Item
  return id ?? cardId
}

const itemsOf = (board: BoardCommitState, collection: keyof BoardCommitState) => board[collection] as unknown[]

const idsOf = (items: readonly unknown[]) => items.map((item) => idOf(item) ?? '')

function isFields(value: unknown): value is Fields {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function omitFields(value: Fields, omitted: ReadonlySet<string>): Fields {
  return Object.fromEntries(Object.entries(value).filter(([field]) => !omitted.has(field)))
}

const AUTHORSHIP: ReadonlySet<string> = new Set(['createdBy', 'lastModifiedBy'])

function sameValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => sameValue(item, right[index]))
  }
  return isFields(left) && isFields(right)
    && Object.keys({ ...left, ...right }).every((field) => sameValue(left[field], right[field]))
}

function sameContent(left: unknown, right: unknown): boolean {
  if (left === right) return true
  const content = (value: unknown) => isFields(value) ? omitFields(value, AUTHORSHIP) : value
  return sameValue(content(left), content(right))
}

const ENDING: ReadonlySet<string> = new Set(['provisional', 'provisionalReason'])

function sameAnswer(left: unknown, right: unknown): boolean {
  const content = (value: unknown): unknown => {
    if (!isFields(value)) return value
    const { versions, ...rest } = omitFields(value, ENDING)
    return Array.isArray(versions) ? { ...rest, versions: versions.map(content) } : rest
  }
  return sameContent(content(left), content(right))
}

function sameWork(left: Card, right: Card): boolean {
  const work = (card: Card) => {
    const meta = omitFields(card.meta ?? {}, SETTINGS_WITHOUT_WORK)
    return omitFields({ ...card, meta: Object.keys(meta).length ? meta : undefined }, CARD_FIELDS_WITHOUT_WORK)
  }
  return sameValue(work(left), work(right))
}

function collectionStep(before: readonly unknown[], after: readonly unknown[]): CollectionStep | null {
  if (before === after) return null
  const beforeById = new Map(before.map((item) => [idOf(item) ?? '', item]))
  const afterById = new Map(after.map((item) => [idOf(item) ?? '', item]))
  const order = { before: [...beforeById.keys()], after: [...afterById.keys()] }
  const sameOrder = sameValue(order.before, order.after)
  const step: CollectionStep = {
    before: { items: new Map(), order: order.before },
    after: { items: new Map(), order: sameOrder ? order.before : order.after },
  }
  for (const id of new Set([...beforeById.keys(), ...afterById.keys()])) {
    const previous = beforeById.get(id)
    const next = afterById.get(id)
    if (sameContent(previous, next)) continue
    if (previous !== undefined) step.before.items.set(id, previous)
    if (next !== undefined) step.after.items.set(id, next)
  }
  return !sameOrder || step.before.items.size || step.after.items.size ? step : null
}

export function boardStepBetween(before: BoardCommitState, after: BoardCommitState): BoardStep | null {
  const step: BoardStep = {}
  for (const collection of BOARD_COLLECTIONS) {
    const change = collectionStep(itemsOf(before, collection), itemsOf(after, collection))
    if (change) step[collection] = change
  }
  return Object.keys(step).length ? step : null
}

function sidesOf(step: CollectionStep, direction: Direction): { from: StepSide; to: StepSide } {
  return direction === 'undo'
    ? { from: step.after, to: step.before }
    : { from: step.before, to: step.after }
}

const without = (ids: readonly string[], other: ReadonlySet<string>) => ids.filter((id) => other.has(id)).join('\n')

export function mergeOrder(from: readonly string[], to: readonly string[], live: readonly string[]): readonly string[] {
  if (from === to) return live
  const [fromIds, toIds, liveIds] = [new Set(from), new Set(to), new Set(live)]
  const stepReordered = without(from, toIds) !== without(to, fromIds)
  const liveReordered = without(from, liveIds) !== without(live, fromIds)
  const [main, extra] = stepReordered && !liveReordered ? [to, live] : [live, to]
  const placed = new Set(main)
  const followers = new Map<string | undefined, string[]>()
  let previous: string | undefined
  for (const id of extra) {
    if (placed.has(id)) previous = id
    else followers.set(previous, [...(followers.get(previous) ?? []), id])
  }
  return [...(followers.get(undefined) ?? []), ...main.flatMap((id) => [id, ...(followers.get(id) ?? [])])]
}

function replayItems(
  live: readonly unknown[],
  from: StepSide,
  to: StepSide,
  keepsRemoved: (item: unknown, recorded: unknown) => boolean,
  change: (recorded: unknown, target: unknown, item: unknown) => unknown,
): unknown[] {
  const next = new Map<string, unknown>()
  for (const item of live) {
    const id = idOf(item) ?? ''
    const recorded = from.items.get(id)
    const target = to.items.get(id)
    if (recorded === undefined) next.set(id, item)
    else if (target !== undefined) next.set(id, change(recorded, target, item))
    else if (keepsRemoved(item, recorded)) next.set(id, item)
  }
  for (const [id, target] of to.items) {
    if (!from.items.has(id) && !next.has(id)) next.set(id, target)
  }
  return mergeOrder(from.order, to.order, idsOf(live)).flatMap((id) => next.has(id) ? [next.get(id)] : [])
}

function listSide(value: unknown): StepSide | null {
  const items = value === undefined ? [] : value
  if (!Array.isArray(items)) return null
  const byId = new Map(items.map((item) => [idOf(item), item as unknown]))
  return byId.size === items.length && !byId.has(undefined)
    ? { items: byId as Map<string, unknown>, order: [...byId.keys()] as string[] }
    : null
}

function changeUnlessEditedLater(from: unknown, to: unknown, live: unknown): unknown {
  if (sameContent(from, to)) return live
  if (sameContent(from, live)) return to
  if (isFields(from) && isFields(to) && isFields(live) && idOf(from) === idOf(to) && idOf(from) === idOf(live)) {
    const next = { ...live }
    for (const field of new Set([...Object.keys(from), ...Object.keys(to)])) {
      const value = WHOLE_FIELDS.has(field) && !sameContent(from[field], live[field])
        ? live[field]
        : changeUnlessEditedLater(from[field], to[field], live[field])
      if (value === undefined) delete next[field]
      else next[field] = value
    }
    return next
  }
  const [fromList, toList, liveList] = [from, to, live].map(listSide)
  if (Array.isArray(live) && fromList && toList && liveList) {
    return replayItems(
      live, fromList, toList, (item, recorded) => !sameContent(item, recorded), changeUnlessEditedLater,
    )
  }
  return live
}

function changeCard(from: Card, to: Card, live: Card, keptCards: ReadonlySet<string>): Card {
  const next = { ...changeUnlessEditedLater(from, to, live) as Card }
  const chosen = CARD_CHOICES.flatMap(({ fields, of }) => sameValue(of(from), of(live)) ? [] : fields)
  for (const field of chosen) {
    if (live[field] === undefined) delete next[field]
    else Object.assign(next, { [field]: live[field] })
  }
  return live.groupId !== undefined && keptCards.has(live.groupId) 
    ? { ...next, groupId: live.groupId, position: live.position }
    : next
}

function withChosenVersion(output: Output, live: Output | undefined): Output {
  const exists = (id: string | undefined) => id === undefined || output.versions.some((version) => version.id === id)
  if (exists(output.chosenVersionId)) return output
  const { chosenVersionId: _chosenVersionId, ...rest } = output
  return live?.chosenVersionId !== undefined && exists(live.chosenVersionId)
    ? { ...rest, chosenVersionId: live.chosenVersionId }
    : rest
}

const endsOf = ({ from, to }: Connection) => `${from.cardId}\n${to.cardId}`

function withoutRepeatedConnections(
  connections: Connection[],
  live: readonly Connection[],
  restored: readonly string[] = [],
): Connection[] {
  const [liveIds, restoredIds] = [new Set(idsOf(live)), new Set(restored)]
  const connected = new Set(connections.flatMap((connection) => (
    liveIds.has(connection.id) && !restoredIds.has(connection.id) ? endsOf(connection) : []
  )))
  return connections.filter((connection) => liveIds.has(connection.id) || !connected.has(endsOf(connection)))
}

function cardsWithLaterWork(board: BoardCommitState, step: BoardStep, direction: Direction): Set<string> {
  const { from, to } = step.cards ? sidesOf(step.cards, direction) : { from: undefined, to: undefined }
  const removed = new Map(board.cards.flatMap((card) => {
    const recorded = from?.items.get(card.id)
    return recorded && !to?.items.has(card.id) ? [[card.id, { card, recorded: recorded as Card }]] : []
  }))
  const kept = new Set<string>()
  if (!removed.size) return kept
  for (const [id, { card, recorded }] of removed) {
    if (!sameWork(card, recorded)) kept.add(id)
  }
  const isLater = (collection: 'connections' | 'outputs' | 'highlights', item: Item) => {
    const change = step[collection]
    return !change || !sameAnswer(sidesOf(change, direction).from.items.get(item.id!), item)
  }
  const keep = (...ids: (string | undefined)[]) => {
    for (const id of ids) if (id !== undefined && removed.has(id)) kept.add(id)
  }
  for (const wire of board.connections) if (isLater('connections', wire)) keep(wire.from.cardId, wire.to.cardId)
  for (const output of board.outputs) if (isLater('outputs', output)) keep(output.resultCardId)
  for (const highlight of board.highlights) if (isLater('highlights', highlight)) keep(highlight.cardId)
  for (const card of board.cards) {
    const recorded = from?.items.get(card.id) as Card | undefined
    if (card.groupId !== undefined && card.groupId !== recorded?.groupId) keep(card.groupId)
  }
  return kept
}

export function replayBoardStep(
  board: BoardCommitState,
  step: BoardStep,
  direction: Direction,
  { keepLaterWork = true }: { keepLaterWork?: boolean } = {},
): BoardCommitState {
  const keptCards = keepLaterWork ? cardsWithLaterWork(board, step, direction) : new Set<string>()
  const change = (collection: keyof BoardCommitState) => (from: unknown, to: unknown, live: unknown) => {
    if (!keepLaterWork) return to
    return collection === 'cards'
      ? changeCard(from as Card, to as Card, live as Card, keptCards)
      : changeUnlessEditedLater(from, to, live)
  }
  const replay = <Collection extends keyof BoardCommitState>(
    collection: Collection,
    keepsRemoved: (item: BoardCommitState[Collection][number]) => boolean,
  ): BoardCommitState[Collection] => {
    const changes = step[collection]
    if (!changes) return board[collection]
    const { from, to } = sidesOf(changes, direction)
    return replayItems(
      board[collection],
      from,
      to,
      (item, recorded) => keepsRemoved(item as BoardCommitState[Collection][number])
        || (keepLaterWork && collection !== 'cards' && !sameContent(item, recorded)),
      change(collection),
    ) as BoardCommitState[Collection]
  }

  const cards = withoutMissingGroups(replay('cards', ({ id }) => keptCards.has(id))) as Card[]
  const present = new Set(cards.map(({ id }) => id))
  const outputs = new Map(board.outputs.map((output) => [output.id, output]))
  const highlightTags = replay('highlightTags', () => false)
  const tagIds = new Set(highlightTags.map(({ id }) => id))
  return keepUnchangedCollections(board, {
    cards,
    connections: withoutRepeatedConnections(
      replay('connections', ({ from, to }) => keptCards.has(from.cardId) || keptCards.has(to.cardId))
        .filter(({ from, to }) => present.has(from.cardId) && present.has(to.cardId)),
      board.connections,
      step.connections && sidesOf(step.connections, direction).to.order,
    ),
    outputs: replay('outputs', ({ resultCardId }) => keptCards.has(resultCardId))
      .filter(({ resultCardId }) => present.has(resultCardId))
      .map((output) => withChosenVersion(output, outputs.get(output.id))),
    runs: replay('runs', () => false),
    highlights: replay('highlights', ({ cardId }) => keptCards.has(cardId))
      .filter(({ cardId, tagId }) => present.has(cardId) && tagIds.has(tagId)),
    highlightTags,
    compactionSummaries: replay('compactionSummaries', () => false),
  })
}

export function sameItems(left: BoardCommitState, right: BoardCommitState): boolean {
  return BOARD_COLLECTIONS.every((collection) => (
    sameValue(idsOf(itemsOf(left, collection)), idsOf(itemsOf(right, collection)))
  ))
}

export function replayAgentEntry(
  board: BoardCommitState,
  entry: AgentUndoEntry,
  direction: Direction,
): { next: BoardCommitState; expected: BoardCommitState; entry: AgentUndoEntry | null } {
  const next = withoutRevivedAnswers(board, replayBoardStep(board, entry.step, direction))
  const expected = replayBoardStep(board, entry.step, direction, { keepLaterWork: false })
  const step = direction === 'undo' ? boardStepBetween(next, board) : boardStepBetween(board, next)
  return { next, expected, entry: step && { ...entry, step } }
}
