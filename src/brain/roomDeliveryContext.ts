import { cardById, membersOf } from '../graph/graphHelpers'
import type { Card, SavedBoard } from '../graph/types'
import { stableContentHash } from '../shared/stableHash'
import type { DebateParticipant, RoomMessage } from './askMode'
import {
  DEBATE_SHARED_CONTEXT_HEADING, debateSharedBoard, debateSpeakerBrief, debateSpeakerSeat, type AskPrompt,
} from './askV3Prompt'
import { renderInstructionContext, type CompiledInstruction } from './compiler'
import { groupDigestCacheKey } from './groupDigestFreshness'
import { validRoomContextReceipt, type RoomContextReceipt } from './roomContextReceipt'

export type { RoomContextReceipt } from './roomContextReceipt'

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

function inventory({ board, cardId, speaker, participants, compiled }: Input, brief: string): RoomContextReceipt {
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
    for (const member of membersOf(safe, parent.id)) sources.add(member.id)
  }
  if (note) {
    for (const upstream of [...privateNotes, ...mods]) sources.add(upstream.id)
    const own = debateSharedBoard(board, participants.filter(p => p.id !== speaker.id), cardId)
    if (note.kind === 'group') trackMembers(own, note)
    const compact = note.kind === 'group'
      && own.connections.some(c => 'wire:' + c.id === speaker.id && c.meta?.groupMode === 'compress')
    track(note.id, compact
      ? ['brief', note.title, groupKey(own, note), privateNotes.map(c => [c.title, c.blocks]),
        ...(mods.length ? [mods.map(c => c.modV2)] : [])]
      : ['brief', brief])
  }
  for (const mod of compiled.preview.mods) track(mod.cardId, ['mod', mod.markdown])
  for (const entry of compiled.preview.context) {
    if (entry.budgetStatus === 'dropped') continue
    const card = cardById(shared, entry.cardId)
    if (!card) continue
    const compact = card.kind === 'group' && entry.groupMode === 'compress'
    if (!entry.text.trim() && !entry.assets.length && (!compact || !membersOf(shared, card.id).length)) continue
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
  const receipt = inventory(input, brief)
  const previous = previousAnswer(input)
  const last = previous?.delivery?.receipt
  const visible = new Set(receipt.sourceIds)
  const reset = Boolean(previous && (!validRoomContextReceipt(last) || last.seat !== receipt.seat
    || last.sourceIds.some(id => !visible.has(id))))
  const old = new Map(!reset && last ? last.parts.map(p => [p.cardId, p.fingerprint]) : [])
  const changedIds = receipt.parts.filter(p => old.get(p.cardId) !== p.fingerprint).map(p => p.cardId)
  const changed = new Set(changedIds)

  const prompt = (update: boolean): AskPrompt => {
    const { sections, assets } = compiled
    const include = (entry: { cardId: string }) => changed.has(entry.cardId)
    const shared = renderInstructionContext(update ? {
      mods: compiled.preview.mods.filter(include).map(mod => mod.context),
      buildOn: sections.buildOn.filter(include),
      influences: sections.influences.filter(include),
      alreadyExplored: sections.alreadyExplored.filter(include),
      ...(changed.size && sections.leftOut ? { leftOut: sections.leftOut } : {}),
    } : sections)
    const own = !update || (receipt.seat && changed.has(receipt.seat)) ? brief : ''
    const context = [own, group && shared ? DEBATE_SHARED_CONTEXT_HEADING + '\n' + shared : shared]
      .filter(Boolean).join('\n\n')
    return {
      instruction: update && context ? 'Context update · Use these copies in place of earlier revisions.\n\n' + context : context,
      assets: update ? assets.filter(include) : assets,
    }
  }
  const current = prompt(false)
  const delta = previous && !reset ? prompt(true) : current
  return { current, delta, receipt, reset, changedIds }
}
