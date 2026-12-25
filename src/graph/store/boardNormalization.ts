import { settleInterruptedFollowUps } from '../../brain/followUpThread'
import { settleInterruptedAsk } from '../../brain/askMode'
import { normalizeMod } from '../../mods'
import type { Card, IntentLogEvent, Output, SavedBoard } from '../types'

export function settleBoardFollowUps(outputs: Output[]): Output[] {
  let changed = false
  const settled = outputs.map((output) => {
    let versionChanged = false
    const versions = output.versions.map((version) => {
      const thread = version.followUpThread
      if (!thread) return version
      const messages = settleInterruptedFollowUps(thread.messages)
      if (messages === thread.messages) return version
      versionChanged = true
      return { ...version, followUpThread: { ...thread, messages } }
    })
    if (!versionChanged) return output
    changed = true
    return { ...output, versions }
  })
  return changed ? settled : outputs
}

export function settleBoardSnapshotForDuplicate(board: SavedBoard): SavedBoard {
  const outputs = settleBoardFollowUps(board.outputs)
  const cards = board.cards.map(card => settleInterruptedAsk(card))
  const changed = cards.some((card, i) => card !== board.cards[i])
  return outputs === board.outputs && !changed ? board : { ...board, cards: changed ? cards : board.cards, outputs }
}

function normalizeCardMod(card: Card): Card {
  if (card.modV2 === undefined) return card
  const modV2 = normalizeMod(card.modV2)
  if (modV2 === card.modV2) return card
  const { modV2: _invalidMod, ...withoutMod } = card
  return modV2 === undefined ? withoutMod : { ...withoutMod, modV2 }
}

export function normalizeCardMods(cards: Card[]): Card[] {
  let changed = false
  const normalized = cards.map((card) => {
    const normalizedCard = normalizeCardMod(card)
    if (normalizedCard === card) return card
    changed = true
    return normalizedCard
  })
  return changed ? normalized : cards
}

export function normalizeIntentLogCardMods(events: IntentLogEvent[]): IntentLogEvent[] {
  let changed = false
  const normalized = events.map((event) => {
    if (event.type !== 'card.created' && event.type !== 'group.created' && event.type !== 'card.deleted') {
      return event
    }
    const card = normalizeCardMod(event.data.card)
    if (card === event.data.card) return event
    changed = true
    return { ...event, data: { ...event.data, card } } as IntentLogEvent
  })
  return changed ? normalized : events
}
