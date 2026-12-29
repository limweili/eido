import { cardById, membersOf, resultCardFor } from '../graph/graphHelpers'
import type { Card, SavedBoard } from '../graph/types'
import { stableContentHash } from '../shared/stableHash'
import type { DebateParticipant, RoomMessage } from './askMode'
import { resolvedAskAnswerInfo } from './askOutput'
import {
  debateSeatBoard, debateSharedBoard, debateSpeakerAssets, debateSpeakerBrief, debateSpeakerMods, debateSpeakerSeat, SHARED_CARDS_HEADING, withOwnAssets,
  type MessageParts,
} from './askV3Prompt'
import { CARDS_HEADING, renderCardsBlock } from './cardBlock'
import { contextEntryForCard, type CompiledAsset, type CompiledInstruction } from './compiler'
import { groupContentMembers, groupDigestCacheKey } from './groupDigestFreshness'
import { renderModBlockEntry, renderModsBlock } from './modBlock'
import { validRoomContextReceipt, type RoomContextReceipt } from './roomContextReceipt'

export type { RoomContextReceipt } from './roomContextReceipt'

const CONTEXT_UPDATE_NOTE = 'Context update · Use these copies in place of earlier revisions.'
const NO_MODS_NOW = '## MODS\nNone are set now. Earlier Mods no longer apply.'

export type RoomContextPrompt = Pick<MessageParts, 'lead' | 'cards' | 'mods'> & Readonly<{ assets: CompiledAsset[] }>

type Input = {
  board: SavedBoard
  cardId: string
  participants: readonly DebateParticipant[]
  speaker: DebateParticipant
  history: readonly RoomMessage[]
  compiled: CompiledInstruction
  addressed?: unknown
}

function groupKey(board: SavedBoard, card: Card) {
  return groupDigestCacheKey(board, card, membersOf(board, card.id), card.model || board.aiSettings?.model)
}

function inventory({ board, cardId, speaker, participants, compiled }: Input, brief: string, ownAssets: CompiledAsset[]): RoomContextReceipt {
  const group = participants.length > 1
  const shared = group ? debateSharedBoard(board, participants, cardId) : board
  const { note, privateNotes, mods } = group ? debateSpeakerSeat(speaker, board, participants)
    : { note: undefined, privateNotes: [], mods: [] }
  const parts: RoomContextReceipt['parts'] = []
  const sources = new Set<string>()
  const track = (id: string, material: unknown) => {
    sources.add(id)
    parts.push({ cardId: id, fingerprint: stableContentHash(material) })
  }
  const trackMembers = (safe: SavedBoard, parent: Card) => {
    for (const member of membersOf(safe, parent.id)) if (member.kind !== 'mod') sources.add(member.id)
  }
  if (note) {
    for (const upstream of privateNotes) sources.add(upstream.id)
    const own = debateSeatBoard(board, participants, speaker, cardId)
    for (const source of [note, ...privateNotes]) if (source.kind === 'group') trackMembers(own, source)
    for (const id of [note.id, ...sources]) {
      const source = cardById(own, id)
      const reply = source?.kind === 'askAi' && resolvedAskAnswerInfo(own, source)?.source === 'result' && resultCardFor(own, id)
      if (reply) sources.add(reply.id)
    }
    const compact = note.kind === 'group'
      && own.connections.some(c => 'wire:' + c.id === speaker.id && c.meta?.groupMode === 'compress')
    const files = ownAssets.length ? [ownAssets] : []
    track(note.id, compact
      ? ['brief', note.title, groupKey(own, note), privateNotes.map(c => [c.title, contextEntryForCard(own, { card: c }).text]), ...files]
      : ['brief', brief, ...files])
    const contexts = debateSpeakerMods({ board, participants, participant: speaker })
    mods.forEach((mod, index) => track(mod.id, ['mod', renderModBlockEntry(contexts[index]!)]))
  }
  for (const mod of compiled.preview.mods) track(mod.cardId, ['mod', mod.markdown])
  for (const entry of compiled.preview.context) {
    if (entry.budgetStatus === 'dropped') continue
    const card = cardById(shared, entry.cardId)
    if (!card) continue
    const compact = card.kind === 'group' && entry.groupMode === 'compress'
    if (!entry.text.trim() && !entry.assets.length && (!compact || !groupContentMembers(membersOf(shared, card.id)).length)) continue
    if (card.kind === 'group') trackMembers(shared, card)
    const source = compact ? groupKey(shared, card) : compiled.compactionInputs?.[card.id] ?? entry.text
    track(card.id, [entry.relation, entry.label, source, entry.groupMode, entry.assets,
      entry.relation === 'avoid' ? entry.reason : undefined])
  }
  return { version: 2, ...(note ? { seat: note.id } : {}), parts, sourceIds: [...sources] }
}

function previousAnswer({ history, speaker }: Input) {
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i]
    if (message.role !== 'user' && (message.participantId ?? 'default') === speaker.id
      && !message.streaming && !message.provisional && !message.error && message.text.trim()) return message
  }
}

export function roomDeliveryContext(input: Input) {
  const { board, participants, speaker, compiled } = input
  const group = participants.length > 1
  const brief = group ? debateSpeakerBrief({ board, participants, participant: speaker, addressed: !!input.addressed }) : ''
  const ownAssets = group ? debateSpeakerAssets({ board, participants, participant: speaker }) : []
  const receipt = inventory(input, brief, ownAssets)
  const previous = previousAnswer(input)
  const last = previous?.delivery?.receipt
  const visible = new Set(receipt.sourceIds)
  const reset = Boolean(previous && (!validRoomContextReceipt(last) || last.seat !== receipt.seat
    || last.sourceIds.some(id => !visible.has(id))))
  const old = new Map(!reset && last ? last.parts.map(p => [p.cardId, p.fingerprint]) : [])
  const changedIds = receipt.parts.filter(p => old.get(p.cardId) !== p.fingerprint).map(p => p.cardId)
  const changed = new Set(changedIds)

  const modContexts = [
    ...compiled.sections.mods,
    ...(group ? debateSpeakerMods({ board, participants, participant: speaker }) : []),
  ]
  const prompt = (update: boolean): RoomContextPrompt => {
    const { sections, assets } = compiled
    const include = (entry: { cardId: string }) => changed.has(entry.cardId)
    const cards = renderCardsBlock(update ? {
      buildOn: sections.buildOn.filter(include),
      influences: sections.influences.filter(include),
      alreadyExplored: sections.alreadyExplored.filter(include),
      ...(changed.size ? { leftOut: sections.leftOut, omitted: sections.omitted } : {}),
    } : sections, group ? SHARED_CARDS_HEADING : CARDS_HEADING)
    const sendsOwn = !update || (receipt.seat !== undefined && changed.has(receipt.seat))
    const own = sendsOwn ? brief : ''
    return {
      lead: [update && (own || cards) ? CONTEXT_UPDATE_NOTE : '', own].filter(Boolean).join('\n\n'),
      cards,
      mods: renderModsBlock(modContexts, update) ?? (update && modContexts.length ? NO_MODS_NOW : ''),
      assets: withOwnAssets(sendsOwn ? ownAssets : [], update ? assets.filter(include) : assets),
    }
  }
  const current = prompt(false)
  const delta = previous && !reset ? prompt(true) : current
  return { current, delta, receipt, reset, changedIds }
}
