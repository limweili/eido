import type { RendererProfileProjection } from '../../electron/profileBridgeContract'
import { captureProfileGuiInertJson } from '../persistence/profileGuiSaveScheduler'
import { versionToGoBackTo } from './graphHelpers'
import type { Card, Output, SavedBoard } from './types'

export type ProfileRendererAuthorityState = Readonly<{
  projection: RendererProfileProjection
  boards: Readonly<Record<string, SavedBoard>>
}>

export function mergeLiveProfileAuthority(
  base: ProfileRendererAuthorityState,
  held: ProfileRendererAuthorityState,
  authoritative: ProfileRendererAuthorityState,
): ProfileRendererAuthorityState {
  const mergedUserModTemplates = mergeUserModTemplateArray(
    base.projection.userModTemplates,
    held.projection.userModTemplates,
    authoritative.projection.userModTemplates,
  )
  const mergedBoards = mergeBoardMap(
    base.boards,
    held.boards,
    authoritative.boards,
  )
  const mergedProjection = preserveAuthoritativeIdeaTimestamps(mergeValue(
    base.projection,
    held.projection,
    authoritative.projection,
  ) as RendererProfileProjection, authoritative.projection)
  const ideaIds = new Set(mergedProjection.ideas.map((idea) => idea.id))
  const completeBoards = preserveAuthoritativeBoardTimestamps(
    Object.fromEntries(Object.entries(mergedBoards)
      .filter(([ideaId]) => ideaIds.has(ideaId))),
    authoritative.boards,
  )
  for (const ideaId of ideaIds) {
    if (!completeBoards[ideaId]) {
      throw new Error(`Live Profile merge has no Board for Idea ${ideaId}`)
    }
  }
  const boardReplacements = Object.fromEntries(Object.entries(completeBoards)
    .filter(([ideaId, board]) => !sameValue(board, authoritative.boards[ideaId])))
  return Object.freeze({
    projection: captureProfileGuiInertJson({
      ...mergedProjection,
      userModTemplates: mergedUserModTemplates,
      boardReplacements,
    }, '$liveProfileMergedProjection'),
    boards: captureProfileGuiInertJson(completeBoards, '$liveProfileMergedBoards'),
  })
}

function preserveAuthoritativeIdeaTimestamps(
  merged: RendererProfileProjection,
  authoritative: RendererProfileProjection,
): RendererProfileProjection {
  const authoritativeById = new Map(authoritative.ideas.map((idea) => [idea.id, idea]))
  return {
    ...merged,
    ideas: merged.ideas.map((idea) => {
      const nativeIdea = authoritativeById.get(idea.id)
      if (!nativeIdea) return idea
      return {
        ...idea,
        createdAt: nativeIdea.createdAt,
        updatedAt: latestTimestamp(idea.updatedAt, nativeIdea.updatedAt),
        lastOpenedAt: latestTimestamp(idea.lastOpenedAt, nativeIdea.lastOpenedAt),
      }
    }),
  }
}

function preserveAuthoritativeBoardTimestamps(
  merged: Readonly<Record<string, SavedBoard>>,
  authoritative: Readonly<Record<string, SavedBoard>>,
): Readonly<Record<string, SavedBoard>> {
  return Object.fromEntries(Object.entries(merged).map(([ideaId, board]) => {
    const nativeBoard = authoritative[ideaId]
    return [ideaId, nativeBoard
      ? { ...board, updatedAt: latestTimestamp(board.updatedAt, nativeBoard.updatedAt) }
      : board]
  }))
}

function latestTimestamp(left: string, right: string): string {
  return Date.parse(left) >= Date.parse(right) ? left : right
}

const ABSENT = Symbol('live-profile-absent')
type MergeValue = unknown | typeof ABSENT

const OPTIONAL_EMPTY_ARRAY_BOARD_FIELDS = new Set([
  'intentLog',
  'highlights',
  'highlightTags',
  'compactionSummaries',
])

function mergeBoardMap(
  base: Readonly<Record<string, SavedBoard>>,
  held: Readonly<Record<string, SavedBoard>>,
  authoritative: Readonly<Record<string, SavedBoard>>,
): Readonly<Record<string, SavedBoard>> {
  const keys = [...new Set([
    ...Object.keys(authoritative),
    ...Object.keys(held),
    ...Object.keys(base),
  ])]
  const result: Record<string, SavedBoard> = {}
  for (const key of keys) {
    const baseBoard = Object.prototype.hasOwnProperty.call(base, key) ? base[key] : ABSENT
    const heldBoard = Object.prototype.hasOwnProperty.call(held, key) ? held[key] : ABSENT
    const authoritativeBoard = Object.prototype.hasOwnProperty.call(authoritative, key)
      ? authoritative[key]
      : ABSENT
    const merged = mergeBoard(baseBoard, heldBoard, authoritativeBoard)
    if (merged !== ABSENT) {
      result[key] = merged === heldBoard || merged === authoritativeBoard
        ? merged as SavedBoard
        : withoutBrokenLinks(
            withTextsOfBothSides(merged as SavedBoard, baseBoard, heldBoard, authoritativeBoard),
            [heldBoard, authoritativeBoard],
          )
    }
  }
  return result
}

const wholeCharacters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const charactersOf = (text: string) => Array.from(wholeCharacters.segment(text), ({ segment }) => segment)

function changedPart(before: readonly string[], after: readonly string[]) {
  const shortest = Math.min(before.length, after.length)
  let from = 0
  while (from < shortest && before[from] === after[from]) from += 1
  let sameAtEnd = 0
  while (sameAtEnd < shortest - from
    && before[before.length - 1 - sameAtEnd] === after[after.length - 1 - sameAtEnd]) sameAtEnd += 1
  const end = after.length - sameAtEnd
  return {
    from,
    to: before.length - sameAtEnd,
    textBefore: after.slice(0, from).join(''),
    text: after.slice(from, end).join(''),
    textAfter: after.slice(end).join(''),
  }
}

function textOfBothSides(separator: string, base = '', held = '', authoritative = ''): string {
  if (held === base) return authoritative
  if (authoritative === base || held === authoritative) return held
  const before = charactersOf(base)
  const typed = changedPart(before, charactersOf(held))
  const written = changedPart(before, charactersOf(authoritative))
  const overlap = typed.to > written.from && written.to > typed.from
  const newWordsAtSamePlace = typed.from === written.to && written.from === typed.to
    && !/\s$/.test(typed.text) && !/^\s/.test(written.text)
  if (overlap || newWordsAtSamePlace) {
    const typedParagraph = typed.textBefore.split(separator).pop()! + typed.text + typed.textAfter.split(separator)[0]
    return [authoritative, typedParagraph].filter(Boolean).join(separator)
  }
  const [first, second] = typed.to <= written.from ? [typed, written] : [written, typed]
  return first.textBefore + first.text + before.slice(first.to, second.from).join('') + second.text + second.textAfter
}

function withTextsOfBothSides(
  board: SavedBoard,
  ...sides: readonly [base: MergeValue, held: MergeValue, authoritative: MergeValue]
): SavedBoard {
  const cardsOfSides = sides.map((side) => new Map(
    side === ABSENT ? [] : (side as SavedBoard).cards.map((card) => [card.id, card] as const),
  ))
  return {
    ...board,
    cards: board.cards.map((card) => {
      const [base, held, authoritative] = cardsOfSides.map((cards) => cards.get(card.id))
      if (!base || !held || !authoritative || card.kind === 'result' || card.kind === 'mod') return card
      const textOfField = (separator: string, read: (side: Card) => string | undefined) => (
        textOfBothSides(separator, read(base), read(held), read(authoritative))
      )
      const title = textOfField(' ', (side) => side.title)
      const compressionPrompt = textOfField('\n\n', (side) => side.compressionPrompt)
      return {
        ...card,
        ...(title ? { title } : {}),
        ...(compressionPrompt ? { compressionPrompt } : {}),
        blocks: card.blocks.map((block) => ({
          ...block,
          text: textOfField('\n\n', (side) => side.blocks.find(({ id }) => id === block.id)?.text),
        })),
      }
    }),
  }
}

function withoutBrokenLinks(board: SavedBoard, sides: readonly (SavedBoard | typeof ABSENT)[]): SavedBoard {
  const cardIds = new Set(board.cards.map((card) => card.id))
  const tagIds = new Set((board.highlightTags ?? []).map((tag) => tag.id))
  return {
    ...board,
    cards: board.cards.map((card) => {
      if (card.groupId === undefined || cardIds.has(card.groupId)) return card
      const { groupId: _missingGroupId, ...ungrouped } = card
      return ungrouped
    }),
    connections: board.connections.filter(({ from, to }) => cardIds.has(from.cardId) && cardIds.has(to.cardId)),
    outputs: board.outputs.filter(({ resultCardId }) => cardIds.has(resultCardId)).map((output) => withExistingChosenVersion(output, sides)),
    ...(board.highlights ? {
      highlights: board.highlights.filter(({ cardId, tagId }) => cardIds.has(cardId) && tagIds.has(tagId)),
    } : {}),
  }
}

function withExistingChosenVersion(output: Output, sides: readonly (SavedBoard | typeof ABSENT)[]): Output {
  const { chosenVersionId, ...unchosen } = output
  const exists = (versionId: string | undefined) => output.versions.some(({ id }) => id === versionId)
  if (chosenVersionId === undefined || exists(chosenVersionId)) return output
  const chosenOnEachSide = sides.map((side) => side === ABSENT
    ? undefined
    : side.outputs.find(({ id }) => id === output.id)?.chosenVersionId)
  const fallback = versionToGoBackTo(output, chosenOnEachSide.find(exists))
  return fallback ? { ...output, chosenVersionId: fallback.id } : unchosen
}

function mergeBoard(
  base: MergeValue,
  held: MergeValue,
  authoritative: MergeValue,
): MergeValue {
  if (sameValue(held, base)) return authoritative
  if (sameValue(authoritative, base)) return held
  if (sameValue(held, authoritative)) return authoritative
  if (held === ABSENT) return ABSENT
  if (authoritative === ABSENT) return held
  if (isPlainRecord(held) && isPlainRecord(authoritative)) {
    const baseRecord = isPlainRecord(base) ? base : {}
    const keys = [...new Set([
      ...Object.keys(authoritative),
      ...Object.keys(held),
      ...Object.keys(baseRecord),
    ])]
    const result: Record<string, unknown> = {}
    for (const key of keys) {
      const merged = mergeValue(
        Object.prototype.hasOwnProperty.call(baseRecord, key) ? baseRecord[key] : ABSENT,
        Object.prototype.hasOwnProperty.call(held, key) ? held[key] : ABSENT,
        Object.prototype.hasOwnProperty.call(authoritative, key) ? authoritative[key] : ABSENT,
        key,
        true,
      )
      if (merged !== ABSENT) result[key] = merged
    }
    return result
  }
  return held
}

function mergeValue(
  base: MergeValue,
  held: MergeValue,
  authoritative: MergeValue,
  field?: string,
  isTopLevelBoardField = false,
): MergeValue {
  const isOptionalEmptyArrayField = isTopLevelBoardField
    && field !== undefined
    && OPTIONAL_EMPTY_ARRAY_BOARD_FIELDS.has(field)
  const effectiveBase = isOptionalEmptyArrayField && base === ABSENT ? [] : base
  const effectiveHeld = isOptionalEmptyArrayField && held === ABSENT ? [] : held
  const effectiveAuthoritative = isOptionalEmptyArrayField && authoritative === ABSENT
    ? []
    : authoritative

  if (sameValue(effectiveHeld, effectiveBase)) return authoritative
  if (sameValue(effectiveAuthoritative, effectiveBase)) return held
  if (sameValue(effectiveHeld, effectiveAuthoritative)) return authoritative
  if (effectiveHeld === ABSENT) return ABSENT
  if (effectiveAuthoritative === ABSENT) return held
  if (Array.isArray(effectiveHeld) && Array.isArray(effectiveAuthoritative)) {
    if (Array.isArray(effectiveBase)
      && identityArray(effectiveBase, effectiveHeld, effectiveAuthoritative)) {
      if (isTopLevelBoardField && field === 'intentLog') {
        return mergeAppendOnlyIdentityArray(effectiveBase, effectiveHeld, effectiveAuthoritative)
      }
      return mergeIdentityArray(effectiveBase, effectiveHeld, effectiveAuthoritative)
    }
    return held
  }
  if (isPlainRecord(held) && isPlainRecord(authoritative)) {
    const baseRecord = isPlainRecord(base) ? base : {}
    const keys = [...new Set([
      ...Object.keys(authoritative),
      ...Object.keys(held),
      ...Object.keys(baseRecord),
    ])]
    const result: Record<string, unknown> = {}
    for (const key of keys) {
      const merged = mergeValue(
        Object.prototype.hasOwnProperty.call(baseRecord, key) ? baseRecord[key] : ABSENT,
        Object.prototype.hasOwnProperty.call(held, key) ? held[key] : ABSENT,
        Object.prototype.hasOwnProperty.call(authoritative, key) ? authoritative[key] : ABSENT,
        key,
        false,
      )
      if (merged !== ABSENT) result[key] = merged
    }
    return result
  }
  return held
}

function mergeUserModTemplateArray<Template extends Readonly<{ templateId: string }>>(
  base: readonly Template[],
  held: readonly Template[],
  authoritative: readonly Template[],
): readonly Template[] {
  const toUniqueMap = (templates: readonly Template[]) => {
    const mapped = new Map<string, Template>()
    for (const template of templates) {
      if (!isPlainRecord(template)
        || typeof template.templateId !== 'string'
        || template.templateId.length === 0
        || mapped.has(template.templateId)) {
        throw new Error('Live Profile Mod template catalog is ambiguous')
      }
      mapped.set(template.templateId, template)
    }
    return mapped
  }
  const baseById = toUniqueMap(base)
  const heldById = toUniqueMap(held)
  const authoritativeById = toUniqueMap(authoritative)
  const ids = [...new Set([
    ...authoritativeById.keys(),
    ...heldById.keys(),
    ...baseById.keys(),
  ])]
  const result: Template[] = []
  for (const id of ids) {
    const baseTemplate = baseById.get(id) ?? ABSENT
    const heldTemplate = heldById.get(id) ?? ABSENT
    const authoritativeTemplate = authoritativeById.get(id) ?? ABSENT
    const heldChanged = !sameValue(heldTemplate, baseTemplate)
    const authoritativeChanged = !sameValue(authoritativeTemplate, baseTemplate)
    if (heldChanged
      && authoritativeChanged
      && !sameValue(heldTemplate, authoritativeTemplate)) {
      throw new Error(`Live Profile Mod template ${id} changed concurrently and cannot be reconciled`)
    }
    const selected = heldChanged
      ? heldTemplate
      : authoritativeChanged
        ? authoritativeTemplate
        : baseTemplate
    if (selected !== ABSENT) result.push(selected)
  }
  return result
}

function mergeAppendOnlyIdentityArray(
  base: readonly unknown[],
  held: readonly unknown[],
  authoritative: readonly unknown[],
): readonly unknown[] {
  const authoritativeIds = new Set(authoritative.map(identity))
  const heldIds = new Set(held.map(identity))
  const suffix = [
    ...held.filter((item) => !authoritativeIds.has(identity(item))),
    ...base.filter((item) => !authoritativeIds.has(identity(item)) && !heldIds.has(identity(item))),
  ]
  return [
    ...authoritative,
    ...rebaseAppendOnlyOrdering(authoritative, suffix),
  ]
}

function rebaseAppendOnlyOrdering(
  authoritative: readonly unknown[],
  suffix: readonly unknown[],
): readonly unknown[] {
  let previousSeq = 0
  for (const item of authoritative) {
    const seq = isPlainRecord(item) ? item.seq : undefined
    if (typeof seq === 'number' && Number.isFinite(seq)) {
      previousSeq = Math.max(previousSeq, seq)
    }
  }
  const authoritativeTail = authoritative[authoritative.length - 1]
  let previousAt = isPlainRecord(authoritativeTail) && typeof authoritativeTail.at === 'string'
    ? authoritativeTail.at
    : undefined
  let previousAtMillis = previousAt === undefined ? Number.NEGATIVE_INFINITY : Date.parse(previousAt)

  return suffix.map((item) => {
    if (!isPlainRecord(item)) return item
    previousSeq += 1
    const candidateAt = typeof item.at === 'string' ? item.at : undefined
    const candidateAtMillis = candidateAt === undefined ? Number.NaN : Date.parse(candidateAt)
    const at = Number.isFinite(candidateAtMillis) && candidateAtMillis >= previousAtMillis
      ? candidateAt
      : previousAt
    if (at !== undefined) {
      previousAt = at
      previousAtMillis = Date.parse(at)
    }
    return {
      ...item,
      ...(at === undefined ? {} : { at }),
      seq: previousSeq,
    }
  })
}

function mergeIdentityArray(
  base: readonly unknown[],
  held: readonly unknown[],
  authoritative: readonly unknown[],
): readonly unknown[] {
  const baseById = new Map(base.map((item) => [identity(item), item]))
  const heldById = new Map(held.map((item) => [identity(item), item]))
  const authoritativeById = new Map(authoritative.map((item) => [identity(item), item]))
  const baseOrder = [...baseById.keys()]
  const heldOrder = [...heldById.keys()]
  const authoritativeOrder = [...authoritativeById.keys()]
  const heldChangedOrder = JSON.stringify(heldOrder) !== JSON.stringify(baseOrder)
  const ids = [...new Set([
    ...(heldChangedOrder ? heldOrder : authoritativeOrder),
    ...(heldChangedOrder ? authoritativeOrder : heldOrder),
    ...baseOrder,
  ])]
  const result: unknown[] = []
  for (const id of ids) {
    const merged = mergeValue(
      baseById.has(id) ? baseById.get(id) : ABSENT,
      heldById.has(id) ? heldById.get(id) : ABSENT,
      authoritativeById.has(id) ? authoritativeById.get(id) : ABSENT,
    )
    if (merged !== ABSENT) result.push(merged)
  }
  return result
}

function identityArray(...arrays: readonly unknown[][]): boolean {
  const values = arrays.flat()
  if (values.length === 0) return false
  for (const array of arrays) {
    const ids = array.map(identity)
    if (ids.some((id) => id === undefined) || new Set(ids).size !== ids.length) return false
  }
  return true
}

function identity(candidate: unknown): string | undefined {
  return isPlainRecord(candidate) && typeof candidate.id === 'string'
    ? candidate.id
    : undefined
}

function sameValue(left: unknown, right: unknown): boolean {
  if (left === ABSENT || right === ABSENT) return left === right
  return JSON.stringify(left) === JSON.stringify(right)
}

function isPlainRecord(candidate: unknown): candidate is Record<string, unknown> {
  return Boolean(candidate)
    && typeof candidate === 'object'
    && !Array.isArray(candidate)
    && (Object.getPrototypeOf(candidate) === Object.prototype
      || Object.getPrototypeOf(candidate) === null)
}
