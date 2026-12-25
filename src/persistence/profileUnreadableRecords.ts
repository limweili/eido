import {
  readUnreadable,
  UNREADABLE_KEY,
  type UnreadableContent,
  type UnreadableRecord,
} from '../graph/unreadable'
import { readProfileLogicalAssetPayload } from './profileAssetKernel'
import {
  STRICT_CONTENT_SURFACE,
  validateProfileLogicalDocument,
  type ProfileLogicalDocument,
  type ProfileLogicalRecordSpec,
} from './profileLogicalProjection'
import { PROFILE_CONTRACT_VERSIONS } from './profileServiceContract'

export type SavedProfileRecords = Readonly<{
  head: ProfileLogicalDocument['head']
  records: readonly UnreadableRecord[]
}>

type Unit = readonly UnreadableRecord[]
type Json = Record<string, unknown>

const CARD_CHILD_KINDS = new Set(['block', 'logical-asset', 'mod-instance'])
const FIXED_KINDS = new Set(['profile', 'compatibility-state'])
const LATER_KINDS = [
  'connection', 'run', 'intent-event', 'board-settings', 'highlight-tag', 'highlight', 'compaction-summary',
]

const isJson = (value: unknown): value is Json => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)
const payloadOf = (record: UnreadableRecord | undefined): Json => (
  isJson(record?.payload) ? record.payload : {}
)
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isDate = (value: unknown): value is string => (
  typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
)
const byOrdinal = (left: UnreadableRecord, right: UnreadableRecord) => left.ordinal - right.ordinal

export function setAsideUnreadableRecords(saved: SavedProfileRecords): ProfileLogicalDocument {
  const reader = createReader(saved.head)
  const fixed = saved.records.filter((record) => FIXED_KINDS.has(record.kind))
  const byOwner = new Map<string, UnreadableRecord[]>()
  for (const record of saved.records) push(byOwner, record.ownerId, record)
  const ideaRecords = saved.records.filter((record) => record.kind === 'idea').sort(byOrdinal)
  const boardRecords = new Map(saved.records
    .filter((record) => record.kind === 'board')
    .map((record) => [record.recordId, record] as const))
  const ideaIds = [...new Set([
    ...ideaRecords.map((record) => record.recordId),
    ...[...boardRecords.keys()].filter((id) => id.startsWith('board:')).map((id) => id.slice('board:'.length)),
  ])]
  if (ideaIds.length === 0) throw new Error('Profile has no Board to keep unreadable records in')

  const boards = ideaIds.map((ideaId, ordinal) => {
    const boardId = `board:${ideaId}`
    const idea = ideaRecords.find((record) => record.recordId === ideaId)
    const board = boardRecords.get(boardId)
    const roots = readableRoots(reader, fixed, saved.head.profileId, ideaId, idea, board, ordinal)
    return readBoard(reader, [...fixed, ...roots], byOwner.get(boardId) ?? [])
  })

  const consumed = new Set([...fixed, ...ideaRecords, ...boardRecords.values()])
  for (const id of ideaIds) for (const record of byOwner.get(`board:${id}`) ?? []) consumed.add(record)
  const first = boards[0]!
  const profileRecords: UnreadableRecord[] = []
  const profileAside: UnreadableRecord[] = []
  const base = [...fixed, ...first.roots]
  const accepted = [...base]
  reader.accept(
    accepted,
    saved.records.filter((record) => !consumed.has(record)).sort(byOrdinal).map((record) => [record]),
    (unit) => profileAside.push(...unit),
  )
  profileRecords.push(...accepted.slice(base.length))

  const activeIdeaId = ideaIds.includes(saved.head.activeIdeaId) ? saved.head.activeIdeaId : ideaIds[0]!
  boards[ideaIds.indexOf(activeIdeaId)]!.aside.push(...profileAside)
  return reader.document(activeIdeaId, [
    ...fixed,
    ...profileRecords,
    ...boards.flatMap((board) => [...withAside(board.roots, board.aside), ...board.records]),
  ])
}

export function readDocumentSettingAside(
  candidate: unknown,
): Readonly<{ document: ProfileLogicalDocument; setAside: boolean }> {
  try {
    return { document: validateProfileLogicalDocument(candidate), setAside: false }
  } catch (error) {
    if (!isSavedProfileRecords(candidate)) throw error
    try {
      return { document: setAsideUnreadableRecords(candidate), setAside: true }
    } catch {
      throw error
    }
  }
}

function isSavedProfileRecords(candidate: unknown): candidate is SavedProfileRecords {
  return isJson(candidate) && isJson(candidate.head) && typeof candidate.head.profileId === 'string'
    && Array.isArray(candidate.records) && candidate.records.every((record) => (
      isJson(record)
      && typeof record.recordId === 'string'
      && typeof record.kind === 'string'
      && typeof record.ownerId === 'string'
      && (record.parentId === null || typeof record.parentId === 'string')
      && finite(record.ordinal)
      && finite(record.recordVersion)
      && 'payload' in record && !('unparsed' in record)
    ))
}

export function restoreReadableRecords(
  document: ProfileLogicalDocument,
): ProfileLogicalDocument | undefined {
  const reader = createReader(document.head)
  const fixed = document.records.filter((record) => FIXED_KINDS.has(record.kind))
  let records: UnreadableRecord[] = [...document.records]
  let changed = false

  for (const { recordId: boardId, ownerId: ideaId } of document.records.filter((record) => record.kind === 'board')) {
    const root = (kind: string, id: string) => records.find((record) => record.kind === kind && record.recordId === id)!
    const roots = () => [...fixed, root('idea', ideaId), root('board', boardId)]
    const kept = readUnreadable(settingsOf(root('board', boardId)))
    const standIns = records.filter((record) => (
      record.kind === 'card' && record.ownerId === boardId && unreadableIn(record)
    ))
    if (!kept && standIns.length === 0) continue
    const readableWith = (next: readonly UnreadableRecord[]) => (
      reader.readable([...roots(), ...next.filter((record) => record.ownerId === boardId)])
    )

    for (const standIn of standIns) {
      const separated = withWritingInItsOwnNote(standIn, records)
      if (!separated || !readableWith(separated)) continue
      records = separated
      changed = true
    }

    const trialRoots = [...fixed, root('idea', ideaId), withKept(root('board', boardId), undefined)]
    const originals = standIns.flatMap((standIn) => {
      const original = originalCard(standIn, records)
      return original && reader.readable([...trialRoots, ...original.map(withoutGroup)])
        ? [[standIn.recordId, original] as const] : []
    })
    const bringBack = (cards: typeof originals): void => {
      if (cards.length === 0) return
      const ids = new Set(cards.map(([id]) => id))
      const next = [
        ...records.filter((record) => ![record.recordId, record.parentId].some((id) => (
          id !== null && ids.has(id) && inCard(record, id)
        ))),
        ...cards.flatMap(([, original]) => original),
      ]
      if (readableWith(next)) {
        records = next
        changed = true
      } else if (cards.length > 1) {
        bringBack(cards.slice(0, cards.length >> 1))
        bringBack(cards.slice(cards.length >> 1))
      }
    }
    bringBack(originals)

    if (!kept) continue
    const returned = new Set<UnreadableRecord>()
    for (const saved of kept.records) {
      const current = roots().find((record) => record.kind === saved.kind && record.recordId === saved.recordId)
      if (!current || !isJson(saved.payload)) continue
      const settings = { ...settingsOf(saved), ...settingsOf(current) }
      const whole = {
        ...current,
        payload: {
          ...saved.payload, ...payloadOf(current), ...(Object.keys(settings).length === 0 ? {} : { settings }),
        },
      }
      if (!reader.readable(roots().map((record) => (record === current ? whole : record)))) continue
      records = records.map((record) => (record === current ? whole : record))
      returned.add(saved)
    }

    const profileId = document.head.profileId
    const accepted = [...roots(), ...records.filter((record) => (
      record.ownerId === boardId || (record.ownerId === profileId && record.kind !== 'idea' && !FIXED_KINDS.has(record.kind))
    ))]
    const known = new Map<string, UnreadableRecord[]>()
    const remember = (record: UnreadableRecord) => {
      const id = CARD_CHILD_KINDS.has(record.kind) && record.parentId !== null ? record.parentId : record.recordId
      push(known, id, withoutGroup(record))
    }
    accepted.slice(roots().length).forEach(remember)
    const readableUnits = groupUnits(kept.records.filter((record) => !returned.has(record))).filter((unit) => {
      const named = namesIn(unit.map((record) => record.payload))
      if (!reader.readable([...trialRoots, ...[...named].flatMap((id) => known.get(id) ?? []), ...unit])) return false
      unit.forEach(remember)
      return true
    })
    const before = accepted.length
    reader.accept(accepted, readableUnits, () => undefined)
    for (const record of accepted.slice(before)) {
      records.push(record)
      returned.add(record)
    }
    if (returned.size === 0) continue
    changed = true
    const remaining = kept.records.filter((record) => !returned.has(record))
    records = records.map((record) => {
      if (record.kind !== 'board' || record.recordId !== boardId) return record
      return withKept(record, remaining.length > 0 ? { ...kept, records: remaining } : undefined)
    })
  }
  return changed ? reader.document(document.head.activeIdeaId, records) : undefined
}

function withKept(board: UnreadableRecord, kept: UnreadableContent | undefined): UnreadableRecord {
  const { settings: _previous, ...payload } = payloadOf(board)
  const { [UNREADABLE_KEY]: _kept, ...others } = settingsOf(board)
  const settings = kept ? { ...others, [UNREADABLE_KEY]: kept } : others
  return { ...board, payload: { ...payload, ...(Object.keys(settings).length === 0 ? {} : { settings }) } }
}

function withWritingInItsOwnNote(
  standIn: UnreadableRecord, records: readonly UnreadableRecord[],
): UnreadableRecord[] | undefined {
  const isWriting = (record: UnreadableRecord) => record.kind === 'block' && record.parentId === standIn.recordId
  const blocks = records.filter(isWriting)
  if (blocks.length === 0) return undefined
  const taken = new Set(records.map((record) => record.recordId))
  let noteId = `${standIn.recordId}:written`
  while (taken.has(noteId)) noteId += '+'
  const { position, groupId } = payloadOf(standIn)
  const place = position as { x: number; y: number }
  return [
    ...records.filter((record) => !isWriting(record)),
    {
      ...standIn,
      recordId: noteId,
      ordinal: Math.max(...records.filter((record) => record.kind === 'card').map((record) => record.ordinal)) + 1,
      payload: {
        id: noteId,
        kind: 'note',
        position: { x: place.x + 40, y: place.y + 40 },
        ...(groupId === undefined ? {} : { groupId }),
      },
    },
    ...blocks.map((block) => ({ ...block, parentId: noteId })),
  ]
}

function createReader(head: ProfileLogicalDocument['head']) {
  const document = (activeIdeaId: string, records: readonly UnreadableRecord[]) => (
    validateProfileLogicalDocument({ head: { ...head, activeIdeaId }, records: inOrder(records) })
  )
  const readable = (records: readonly UnreadableRecord[]): boolean => {
    if (records.some((record) => record.unparsed !== undefined)) return false
    const idea = records.find((record) => record.kind === 'idea')
    if (!idea) return false
    try {
      document(idea.recordId, records)
      return true
    } catch {
      return false
    }
  }
  const accept = (accepted: UnreadableRecord[], units: readonly Unit[], refuse: (unit: Unit) => void): void => {
    if (units.length === 0) return
    const together = units.flat()
    if (readable([...accepted, ...together])) {
      accepted.push(...together)
      return
    }
    if (units.length === 1) {
      refuse(units[0]!)
      return
    }
    const middle = units.length >> 1
    accept(accepted, units.slice(0, middle), refuse)
    accept(accepted, units.slice(middle), refuse)
  }
  return { document, readable, accept }
}

type Reader = ReturnType<typeof createReader>

function readBoard(
  reader: Reader,
  base: readonly UnreadableRecord[],
  children: readonly UnreadableRecord[],
): { roots: UnreadableRecord[]; records: UnreadableRecord[]; aside: UnreadableRecord[] } {
  const roots = base.filter((record) => record.kind === 'idea' || record.kind === 'board')
  const aside: UnreadableRecord[] = []
  if (reader.readable([...base, ...children])) return { roots, records: [...children], aside }

  const cards = new Map(children
    .filter((record) => record.kind === 'card')
    .map((record) => [record.recordId, record] as const))
  const childrenOf = new Map<string, UnreadableRecord[]>()
  for (const record of children) if (record.parentId !== null) push(childrenOf, record.parentId, record)
  const outputsOf = new Map<unknown, UnreadableRecord[]>()
  for (const output of children.filter((record) => record.kind === 'output')) {
    const versions = (childrenOf.get(output.recordId) ?? []).filter((record) => record.kind === 'output-version')
    const named = namesIn(output.payload)
    const cardId = [payloadOf(output).resultCardId as string, ...cards.keys()].find((id) => cards.has(id) && (
      named.has(id) || output.unparsed?.includes(JSON.stringify(id))
    ))
    for (const record of [output, ...versions, ...versions.flatMap(({ recordId }) => childrenOf.get(recordId) ?? [])]) {
      push(outputsOf, cardId, record)
    }
  }

  const groupIds = new Set<unknown>()
  const isGroup = (id: unknown): boolean => {
    const target = cards.get(id as string)
    if (!target) return false
    const kind = payloadOf(target).kind
    return kind === 'group' || !(STRICT_CONTENT_SURFACE.closedValues.cardKind as readonly unknown[]).includes(kind)
  }
  const units = [...cards.values()].map((card): Unit => {
    const groupId = payloadOf(card).groupId
    const grouped = groupId !== undefined && groupId !== card.recordId && isGroup(groupId)
    if (grouped) groupIds.add(groupId)
    return [
      groupId === undefined || grouped ? card : withoutGroup(card),
      ...(childrenOf.get(card.recordId) ?? []).filter((record) => CARD_CHILD_KINDS.has(record.kind)),
      ...(outputsOf.get(card.recordId) ?? []),
    ]
  })
  const depth = (card: UnreadableRecord | undefined, seen = new Set<unknown>()): number => {
    const groupId = payloadOf(card).groupId
    if (!card || groupId === undefined || seen.has(card)) return 0
    seen.add(card)
    return 1 + depth(cards.get(groupId as string), seen)
  }
  units.sort((left, right) => depth(left[0]) - depth(right[0]) || byOrdinal(left[0]!, right[0]!))

  const accepted = [...base]
  const savedAs = new Map<Unit, Unit>()
  const standIns = (unit: Unit) => standInCandidates(unit, groupIds.has(unit[0]!.recordId))
  const readableUnits = units.map((unit): Unit => {
    const alone = (candidate: Unit) => reader.readable([...base, ...candidate.map(withoutGroup)])
    const readable = alone(unit) ? unit : standIns(unit).find(alone) ?? unit
    savedAs.set(readable, unit)
    return readable
  })
  reader.accept(accepted, readableUnits, (refused) => {
    const unit = savedAs.get(refused)!
    const standIn = standIns(unit).find((candidate) => reader.readable([...accepted, ...candidate]))
    if (standIn) accepted.push(...standIn)
    else aside.push(...unit)
  })

  const used = new Set<UnreadableRecord>([...cards.values(), ...units.flat()])
  const cardUnits = new Map<string, UnreadableRecord[]>()
  for (const record of accepted) {
    if (record.kind === 'card') push(cardUnits, record.recordId, withoutGroup(record))
    else if (CARD_CHILD_KINDS.has(record.kind) && record.parentId !== null) push(cardUnits, record.parentId, record)
  }
  for (const kind of LATER_KINDS) {
    const earlier = accepted.filter((record) => LATER_KINDS.includes(record.kind))
    const alone = (record: UnreadableRecord) => {
      const named = namesIn(record.payload)
      return reader.readable([
        ...base,
        ...[...named].flatMap((id) => cardUnits.get(id) ?? []),
        ...earlier.filter(({ recordId }) => named.has(recordId)),
        record,
      ])
    }
    const later = children.filter((record) => record.kind === kind).sort(byOrdinal)
    later.forEach((record) => used.add(record))
    const together = reader.readable([...accepted, ...later])
    const candidates = together ? later : later.filter(alone)
    aside.push(...later.filter((record) => !candidates.includes(record)))
    reader.accept(accepted, candidates.map((record) => [record]), (unit) => aside.push(...unit))
  }
  aside.push(...children.filter((record) => !used.has(record)))
  return { roots, records: accepted.slice(base.length), aside }
}

function namesIn(value: unknown, names = new Set<string>()): Set<string> {
  if (typeof value === 'string') names.add(value)
  else if (Array.isArray(value)) for (const item of value) namesIn(item, names)
  else if (isJson(value)) for (const item of Object.values(value)) namesIn(item, names)
  return names
}

function standInCandidates(unit: Unit, containsCards: boolean): Unit[] {
  const card = unit[0]!
  const saved = payloadOf(card)
  const isKeptAsset = (record: UnreadableRecord) => (
    record.kind === 'logical-asset' && readProfileLogicalAssetPayload(record.payload)?.id === record.recordId
  )
  const wanted = Array.isArray(saved.assetIds) ? saved.assetIds : []
  const place = (record: UnreadableRecord) => {
    const index = wanted.indexOf(record.recordId)
    return index < 0 ? wanted.length : index
  }
  const assets = unit.filter(isKeptAsset).sort((left, right) => place(left) - place(right) || byOrdinal(left, right))
  const position = isJson(saved.position) && finite(saved.position.x) && finite(saved.position.y)
    ? { x: saved.position.x, y: saved.position.y }
    : { x: card.ordinal * 40, y: card.ordinal * 40 }
  const looksWhole = unit.every((record) => record.unparsed === undefined && isJson(record.payload))
    && isJson(saved.position) && saved.id === card.recordId
  const build = (kept: readonly UnreadableRecord[], details: Json): Unit => {
    const content: UnreadableContent = {
      reason: looksWhole ? 'unsupported' : 'damaged',
      records: unit.filter((record) => !kept.includes(record)),
    }
    const { unparsed: _unparsed, ...record } = card
    return [{
      ...record,
      recordVersion: PROFILE_CONTRACT_VERSIONS.record,
      payload: {
        id: card.recordId,
        kind: containsCards || saved.kind === 'group' ? 'group' : 'note',
        position,
        ...details,
        ...(kept.length === 0 ? {} : { assetIds: kept.map((record) => record.recordId) }),
        meta: { [UNREADABLE_KEY]: content },
      },
    }, ...kept]
  }
  const details = {
    ...(typeof saved.title === 'string' ? { title: saved.title } : {}),
    ...(isJson(saved.size) && finite(saved.size.width) && finite(saved.size.height)
      ? { size: { width: saved.size.width, height: saved.size.height } }
      : {}),
    ...(finite(saved.zIndex) ? { zIndex: saved.zIndex } : {}),
    ...(typeof saved.groupId === 'string' ? { groupId: saved.groupId } : {}),
  }
  return [build(assets, details), build([], details), build([], {})]
}

function originalCard(standIn: UnreadableRecord, records: readonly UnreadableRecord[]): Unit | undefined {
  const kept = unreadableIn(standIn)!.records
  const saved = kept.find((record) => record.kind === 'card')
  if (!saved || !isJson(saved.payload)) return undefined
  const current = payloadOf(standIn)
  const assets = records.filter((record) => record.kind === 'logical-asset' && record.parentId === standIn.recordId)
    .sort(byOrdinal)
  const ids = new Map<string, string>()
  if (saved.recordId !== standIn.recordId || saved.ownerId !== standIn.ownerId) {
    for (const record of kept) ids.set(record.recordId, `${standIn.recordId}:${record.recordId}`)
    ids.set(saved.recordId, standIn.recordId)
    ids.set(saved.ownerId, standIn.ownerId)
  }
  const wanted = Array.isArray(saved.payload.assetIds) ? saved.payload.assetIds : []
  wanted.filter((id) => !kept.some((record) => record.recordId === id))
    .forEach((id, index) => { if (assets[index]) ids.set(id as string, assets[index].recordId) })
  const relinked = relink(kept, ids) as UnreadableRecord[]
  return [...relinked.map((record): UnreadableRecord => {
    if (record.kind !== 'card') return record
    const { groupId: _groupId, zIndex: _zIndex, ...payload } = payloadOf(record)
    const listed = Array.isArray(payload.assetIds) ? payload.assetIds : []
    const added = assets.map(({ recordId }) => recordId).filter((id) => !listed.includes(id))
    return {
      ...record,
      ordinal: standIn.ordinal,
      payload: {
        ...payload,
        position: current.position,
        ...(current.groupId === undefined ? {} : { groupId: current.groupId }),
        ...(current.zIndex === undefined ? {} : { zIndex: current.zIndex }),
        ...(typeof current.title === 'string' ? { title: current.title } : {}),
        ...(added.length > 0 ? { assetIds: [...listed, ...added] } : {}),
      },
    }
  }), ...assets]
}

function relink(value: unknown, ids: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') return ids.get(value) ?? value
  if (Array.isArray(value)) return value.map((item) => relink(item, ids))
  if (!isJson(value)) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, relink(item, ids)]))
}

function readableRoots(
  reader: Reader,
  fixed: readonly UnreadableRecord[],
  profileId: string,
  ideaId: string,
  idea: UnreadableRecord | undefined,
  board: UnreadableRecord | undefined,
  ordinal: number,
): UnreadableRecord[] {
  const boardId = `board:${ideaId}`
  const savedIdea = payloadOf(idea)
  const savedBoard = payloadOf(board)
  const date = [savedBoard.updatedAt, savedIdea.updatedAt, savedIdea.createdAt].find(isDate) ?? new Date().toISOString()
  const blankBoard = plain(boardId, 'board', ideaId, 0, { version: 1, updatedAt: date })
  const blankIdea = plain(ideaId, 'idea', profileId, ordinal, {
    id: ideaId,
    name: typeof savedIdea.name === 'string' && savedIdea.name ? savedIdea.name : 'Recovered Board',
    createdAt: isDate(savedIdea.createdAt) ? savedIdea.createdAt : date,
    updatedAt: isDate(savedIdea.updatedAt) ? savedIdea.updatedAt : date,
    lastOpenedAt: isDate(savedIdea.lastOpenedAt) ? savedIdea.lastOpenedAt : date,
  })
  const refused: UnreadableRecord[] = []
  const pick = (saved: UnreadableRecord | undefined, blank: UnreadableRecord, others: UnreadableRecord[]) => {
    if (saved && reader.readable([...fixed, ...others, saved])) return saved
    if (saved) refused.push(saved)
    return blank
  }
  const readableIdea = pick(idea, blankIdea, [blankBoard])
  const readableBoard = pick(board, blankBoard, [readableIdea])
  return withAside([readableIdea, readableBoard], refused)
}

function plain(
  recordId: string, kind: string, parentId: string, ordinal: number, payload: Json,
): UnreadableRecord {
  return { recordId, kind, ownerId: parentId, parentId, ordinal, recordVersion: PROFILE_CONTRACT_VERSIONS.record, payload }
}

function withAside(roots: UnreadableRecord[], aside: readonly UnreadableRecord[]): UnreadableRecord[] {
  if (aside.length === 0) return roots
  return roots.map((record) => {
    if (record.kind !== 'board') return record
    const settings = settingsOf(record)
    const content: UnreadableContent = {
      reason: 'damaged',
      records: [...(readUnreadable(settings)?.records ?? []), ...aside],
    }
    return { ...record, payload: { ...payloadOf(record), settings: { ...settings, [UNREADABLE_KEY]: content } } }
  })
}

function settingsOf(board: UnreadableRecord): Json {
  const settings = payloadOf(board).settings
  return isJson(settings) ? settings : {}
}

function unreadableIn(card: UnreadableRecord): UnreadableContent | undefined {
  const meta = payloadOf(card).meta
  return isJson(meta) ? readUnreadable(meta) : undefined
}

function inCard(record: UnreadableRecord, cardId: string): boolean {
  return (record.kind === 'card' && record.recordId === cardId)
    || (CARD_CHILD_KINDS.has(record.kind) && record.parentId === cardId)
}

function withoutGroup(card: UnreadableRecord): UnreadableRecord {
  if (card.kind !== 'card' || !isJson(card.payload)) return card
  const { groupId: _groupId, ...payload } = card.payload
  return { ...card, payload }
}

function groupUnits(records: readonly UnreadableRecord[]): UnreadableRecord[][] {
  const unitOf = new Map<string, UnreadableRecord[]>()
  const units: UnreadableRecord[][] = []
  for (const record of records) {
    const parent = record.parentId === null ? undefined : unitOf.get(record.parentId)
    const unit = parent ?? []
    if (!parent) units.push(unit)
    unit.push(record)
    unitOf.set(record.recordId, unit)
  }
  return units
}

function inOrder(records: readonly UnreadableRecord[]): ProfileLogicalRecordSpec[] {
  const assetOrder = new Map<string, number>()
  for (const record of records) {
    const assetIds = record.kind === 'card' ? payloadOf(record).assetIds : undefined
    if (Array.isArray(assetIds)) assetIds.forEach((id, index) => assetOrder.set(id as string, index))
  }
  const collections = new Map<string, UnreadableRecord[]>()
  for (const record of records) push(collections, JSON.stringify([record.kind, record.ownerId, record.parentId]), record)
  return [...collections.values()].flatMap((collection) => collection
    .sort((left, right) => (
      (assetOrder.get(left.recordId) ?? left.ordinal) - (assetOrder.get(right.recordId) ?? right.ordinal)
    ))
    .map((record, ordinal) => ({
      recordId: record.recordId,
      kind: record.kind,
      ownerId: record.ownerId,
      parentId: record.parentId,
      ordinal,
      recordVersion: record.recordVersion,
      payload: record.payload,
    }) as ProfileLogicalRecordSpec))
}

function push<Key, Value>(map: Map<Key, Value[]>, key: Key, value: Value): void {
  const values = map.get(key)
  if (values) values.push(value)
  else map.set(key, [value])
}
