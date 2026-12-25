import { newId } from '../../shared/ids'
import { remapModPartIdentities } from '../../mods'
import { availableProfileModTemplates } from '../../persistence/profileBuiltInMods'
import { unreadableCard } from '../unreadable'
import type { Card } from '../types'
import { placeCreatedCard } from '../cardPlacement'
import type { SetGraph, GetGraph } from './types'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import { cloneForLog } from './cardHelpers'
import { packagedProfilePersistence, stageProfileModOrigin } from './profileSession'

export type ModActions = {
  addMod: (toAskAiCardId: string, libraryId?: string) => string | null
  addModFromLibrary: (libraryId: string, position: { x: number; y: number }) => string | null
}

export function createModActions(
  set: SetGraph,
  get: GetGraph,
  { profileMutationAdmitted, planCardInsertion, commit }: BoardSaving & BoardCommits,
): ModActions {
  return {
    addMod: (toAskAiCardId, libraryId) => {
      if (!profileMutationAdmitted()) return null
      const ask = get().cards.find((c) => c.id === toAskAiCardId)
      if (ask && unreadableCard(ask)) return null
      const existingMods = get().connections.filter(
        (c) => c.to.cardId === toAskAiCardId && c.role === 'modifies',
      ).length
      const modWidth = libraryId === 'builtin-mod-radar' || libraryId === 'builtin-mod-pad' ? 400 : 300
      const pos = ask
        ? {
            x: ask.position.x - modWidth - 96,
            y: ask.position.y + existingMods * 160,
          }
        : { x: 0, y: 0 }
      const modId = libraryId ? get().addModFromLibrary(libraryId, pos) : get().addCard('mod', pos)
      if (!modId) return null
      get().addConnection(modId, toAskAiCardId)
      return modId
    },

    addModFromLibrary: (libraryId, position) => {
      if (!profileMutationAdmitted()) return null
      const id = newId('mod')
      let modV2: Card['modV2']
      const profilePersistence = packagedProfilePersistence()
      if (profilePersistence) {
        try {
          const companion = profilePersistence.stampModTemplate(libraryId)
          modV2 = companion.mod
          stageProfileModOrigin(id, companion)
        } catch {
          set({ saveState: 'failed' })
          return null
        }
      } else {
        const source = availableProfileModTemplates(get().settings.profileModLibrary)
          .find((template) => template.templateId === libraryId)
        if (!source) return null
        modV2 = remapModPartIdentities(
          source.mod,
          ({ role }) => newId(`mod-${role}`),
        ).value
      }
      const beforeCards = get().cards
      const card = placeCreatedCard(beforeCards, {
        id,
        kind: 'mod',
        blocks: [{ id: newId('blk'), text: '' }],
        position,
        modV2,
        ...(modV2 && (modV2.kind === 'radar' || modV2.kind === 'pad')
          ? { size: { width: 400, height: 350 } }
          : {}),
      })
      const insertCards = planCardInsertion(beforeCards, [card])
      commit(
        'Add Mod from library',
        insertCards,
        [{ type: 'card.created', cardId: id, data: { card: cloneForLog(card) } }],
      )
      return id
    },
  }
}
