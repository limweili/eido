import { useGraph } from '../graph/store'
import { holdUnsentText } from '../shared/unsentWork'
import { updateWords } from '../shared/updateWords'
import { cardChangedMeanwhile, groupNotCompacted, words } from '../shared/words'
import {
  makeConversationVariations,
  runConversation,
  type ConversationOutcome,
  type ConversationRunOptions,
} from './conversationRunner'

export type ConversationStart = Readonly<{
  conversationCardId: string
  startedFrom: string
  active: boolean
  error?: string
}>

type MessageHold = Readonly<{ isCardDeleted: () => boolean; release: () => void }>
type CardOnBoard = Readonly<{ ideaId: string | null; cardId: string }>

const starts = new Map<string, ConversationStart>()
const returnedMessages = new Map<string, Readonly<{ text: string; hold: MessageHold }>>()
const listeners = new Set<() => void>()

const keyOf = ({ ideaId, cardId }: CardOnBoard) => JSON.stringify([ideaId, cardId])

function changed(): void {
  for (const listener of listeners) listener()
}

export function subscribeToConversationStarts(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function conversationStart(
  ideaId: string | null,
  conversationCardId: string | undefined,
  shownOn: string,
): ConversationStart | undefined {
  const own = conversationCardId === undefined ? undefined : starts.get(keyOf({ ideaId, cardId: conversationCardId }))
  if (own) return own
  return [...starts].find(([key, { conversationCardId: cardId, startedFrom, active }]) => (
    startedFrom === shownOn && (active || conversationCardId === undefined) && key === keyOf({ ideaId, cardId })
  ))?.[1]
}

export function returnedConversationMessage(ideaId: string | null, cardId: string): string | undefined {
  return returnedMessages.get(keyOf({ ideaId, cardId }))?.text
}

export function takeReturnedConversationMessage(ideaId: string | null, cardId: string): string | undefined {
  const key = keyOf({ ideaId, cardId })
  const returned = returnedMessages.get(key)
  if (!returned) return undefined
  returned.hold.release()
  returnedMessages.delete(key)
  changed()
  return returned.text
}

function holdMessage(
  { ideaId, cardId }: CardOnBoard,
  text: string,
  outOfView?: string,
  earlierHold?: MessageHold,
): MessageHold {
  let cardDeleted = earlierHold?.isCardDeleted() ?? false
  const lookAtCard = () => {
    const { currentIdeaId, cards } = useGraph.getState()
    if (currentIdeaId === ideaId) cardDeleted = !cards.some(({ id }) => id === cardId)
  }
  const isDeleted = () => {
    const { currentIdeaId, ideas } = useGraph.getState()
    return cardDeleted || (currentIdeaId !== ideaId && !ideas.some(({ id }) => id === ideaId))
  }
  lookAtCard()
  const stopLooking = useGraph.subscribe((state, before) => { if (state.cards !== before.cards) lookAtCard() })
  const release = holdUnsentText(() => isDeleted() ? [] : [text], () => isDeleted() ? undefined : outOfView)
  return {
    isCardDeleted: () => cardDeleted,
    release: () => {
      stopLooking()
      release()
    },
  }
}

function giveBack(card: CardOnBoard, message: string, hold?: MessageHold): void {
  const key = keyOf(card)
  const earlier = returnedMessages.get(key)
  const text = earlier ? `${earlier.text} ${message}` : message
  returnedMessages.set(key, { text, hold: holdMessage(card, text, updateWords.unsentInConversation, hold ?? earlier?.hold) })
  earlier?.hold.release()
  changed()
}

function failureText(outcome: Extract<ConversationOutcome, { ok: false }>): string {
  if ('group' in outcome && outcome.group) return groupNotCompacted(outcome.group.label, outcome.group.cause)
  if ('changedCard' in outcome && outcome.changedCard) return cardChangedMeanwhile(outcome.changedCard)
  return words[outcome.message as keyof typeof words] ?? words.errGeneric
}

async function start(
  conversationCardId: string,
  startedFrom: string,
  message: string | undefined,
  run: (onMessageSaved: () => void) => Promise<ConversationOutcome>,
): Promise<void> {
  const ideaId = useGraph.getState().currentIdeaId
  const key = keyOf({ ideaId, cardId: conversationCardId })
  const sender = { ideaId, cardId: startedFrom }
  if (starts.get(key)?.active) {
    if (message !== undefined) giveBack(sender, message)
    return
  }
  let unsaved = message
  const hold = message === undefined ? undefined : holdMessage(sender, message)
  starts.set(key, { conversationCardId, startedFrom, active: true })
  changed()
  let error: string | undefined
  try {
    const outcome = await run(() => {
      unsaved = undefined
      hold?.release()
    })
    if (!outcome.ok) {
      if (outcome.reason === 'no-key' && useGraph.getState().currentIdeaId === ideaId) useGraph.getState().setKeyPromptOpen(true)
      else error = failureText(outcome)
    }
  } catch {
    error = words.errGeneric
  }
  if (error === undefined) starts.delete(key)
  else starts.set(key, { conversationCardId, startedFrom, active: false, error })
  if (unsaved !== undefined) giveBack(sender, unsaved, hold)
  hold?.release()
  changed()
}

export function startConversation(
  conversationCardId: string,
  startedFrom: string,
  options: Pick<ConversationRunOptions, 'continueInVersionId' | 'leadingUserMessage' | 'rounds'> = {},
): Promise<void> {
  return start(conversationCardId, startedFrom, options.leadingUserMessage, onMessageSaved => (
    runConversation(conversationCardId, { ...options, onMessageSaved })
  ))
}

export function startConversationVariations(
  conversationCardId: string,
  startedFrom: string,
  count: number,
): Promise<void> {
  return start(conversationCardId, startedFrom, undefined, () => makeConversationVariations(conversationCardId, count))
}
