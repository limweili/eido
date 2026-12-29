import { newId } from '../../shared/ids'
import { cardTextFromBlocks } from '../graphHelpers'
import type { Card, SavedBoard } from '../types'
import { unreadableCard } from '../unreadable'
import type { BackgroundWrites } from './backgroundWrites'
import type { BoardCommits } from './boardCommits'
import type { BoardSaving } from './boardSaving'
import { packagedProfilePersistence } from './profileSession'
import { shared, waitingTexts, type WaitingText } from './sharedState'
import type { GetGraph, SetGraph } from './types'

type TextField = WaitingText['field']

export type ShownWaitingText = Readonly<Record<string, Readonly<{ title?: string; blocks?: Card['blocks'] }>>>

const textOf = (card: Card, field: TextField) => (
  field === 'title' ? card.title ?? '' : cardTextFromBlocks(card.blocks)
)

const blocksWith = (card: Card, text: string): Card['blocks'] => [{ id: card.blocks[0]?.id ?? newId('blk'), text }]

function withWaitingText(card: Card, { field, before, text }: WaitingText): Card {
  const current = textOf(card, field)
  if (current === text) return card
  const separator = field === 'title' ? ' ' : '\n\n'
  const kept = current === before ? text : `${current}${separator}${text}`
  return field === 'title' ? { ...card, title: kept } : { ...card, blocks: blocksWith(card, kept) }
}

export function createWaitingText(
  set: SetGraph,
  get: GetGraph,
  {
    profileMutationAdmitted,
    writeUserCardEdit,
    withIdeaLock,
    runBackgroundBoardWriteUnlocked,
  }: Pick<BoardSaving, 'profileMutationAdmitted'>
    & Pick<BoardCommits, 'writeUserCardEdit'>
    & Pick<BackgroundWrites, 'withIdeaLock' | 'runBackgroundBoardWriteUnlocked'>,
) {
  const showWaitingText = () => {
    const shown: Record<string, { title?: string; blocks?: Card['blocks'] }> = {}
    for (const { cardId, field, text, blocks } of waitingTexts.values()) {
      shown[cardId] = { ...shown[cardId], ...(field === 'title' ? { title: text } : { blocks }) }
    }
    set({ waitingText: shown })
  }

  const takeWaitingTexts = (ideaId: string): WaitingText[] => {
    const taken = [...waitingTexts].filter(([, waiting]) => waiting.ideaId === ideaId)
    for (const [key] of taken) waitingTexts.delete(key)
    showWaitingText()
    return taken.map(([, waiting]) => waiting)
  }

  const saveInClosedBoard = (board: SavedBoard, ideaId: string): SavedBoard | null => {
    const texts = takeWaitingTexts(ideaId)
    if (!texts.length) return null
    return {
      ...board,
      cards: board.cards.map((card) => texts.filter(({ cardId }) => cardId === card.id).reduce(withWaitingText, card)),
    }
  }

  const saveWaitingText = () => {
    if (!profileMutationAdmitted()) return
    shared.boardsReplacedWhileBusy = false
    const { currentIdeaId, ideas } = get()
    for (const ideaId of new Set([...waitingTexts.values()].map((waiting) => waiting.ideaId))) {
      if (ideaId === currentIdeaId) {
        for (const waiting of takeWaitingTexts(ideaId)) {
          writeUserCardEdit(waiting.cardId, (card) => withWaitingText(card, waiting))
        }
      } else if (ideas.some(({ id }) => id === ideaId)) {
        void withIdeaLock(ideaId, () => (
          runBackgroundBoardWriteUnlocked(ideaId, saveWaitingText, (board) => saveInClosedBoard(board, ideaId))
        )).catch(() => undefined)
      } else takeWaitingTexts(ideaId)
    }
  }

  const holdTextWhileBoardIsBusy = (cardId: string, field: TextField, text: string): boolean => {
    if (profileMutationAdmitted()) {
      saveWaitingText()
      return false
    }
    const { currentIdeaId: ideaId, profileStartupState } = get()
    if (!packagedProfilePersistence()
      || profileStartupState !== 'ready'
      || !ideaId
      || shared.profileRendererMutationAdmissionFrozen
      || shared.boardsReplacedWhileBusy) return false
    const card = get().graph().cardById(cardId)
    if (!card || unreadableCard(card)) return false
    const key = JSON.stringify([cardId, field])
    waitingTexts.set(key, {
      ideaId,
      cardId,
      field,
      before: waitingTexts.get(key)?.before ?? textOf(card, field),
      text,
      blocks: blocksWith(card, text),
    })
    showWaitingText()
    return true
  }
  shared.saveWaitingText = saveWaitingText

  return { holdTextWhileBoardIsBusy }
}

export type WaitingTexts = ReturnType<typeof createWaitingText>
