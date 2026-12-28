import { useGraph } from '../graph/store'
import { holdUnsentText } from '../shared/unsentWork'
import { updateWords } from '../shared/updateWords'
import { groupNotCompacted, words } from '../shared/words'
import {
  makeConversationVariations,
  runConversation,
  type ConversationOutcome,
  type ConversationRunOptions,
} from './conversationRunner'

export type ConversationStart = Readonly<{
  startedFrom: string
  active: boolean
  message?: string
  error?: string
}>

type StartedConversation = Readonly<{ ideaId: string | null; conversationCardId: string }>

const starts = new Map<string, ConversationStart>()
const messageHolds = new Map<string, () => void>()
const listeners = new Set<() => void>()

const startKey = ({ ideaId, conversationCardId }: StartedConversation) => JSON.stringify([ideaId, conversationCardId])

const onOpenBoard = (conversationCardId: string): StartedConversation => (
  { ideaId: useGraph.getState().currentIdeaId, conversationCardId }
)

export function conversationStart(
  ideaId: string | null,
  conversationCardId: string | undefined,
): ConversationStart | undefined {
  return conversationCardId === undefined ? undefined : starts.get(startKey({ ideaId, conversationCardId }))
}

export function subscribeToConversationStarts(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function setStart(conversation: StartedConversation, start: ConversationStart): void {
  const key = startKey(conversation)
  const { startedFrom, active, message, error } = start
  if (active || message !== undefined || error !== undefined) starts.set(key, start)
  else starts.delete(key)
  messageHolds.get(key)?.()
  messageHolds.delete(key)
  if (message !== undefined) {
    const deleted = () => {
      const store = useGraph.getState()
      return store.currentIdeaId === conversation.ideaId && !store.graph().cardById(startedFrom)
    }
    messageHolds.set(key, holdUnsentText(
      () => deleted() ? [] : [message],
      () => active || deleted() ? undefined : updateWords.unsentInConversation,
    ))
  }
  for (const listener of listeners) listener()
}

export function takeBackConversationMessage(conversationCardId: string): string | undefined {
  const conversation = onOpenBoard(conversationCardId)
  const start = starts.get(startKey(conversation))
  if (!start || start.active || start.message === undefined) return undefined
  setStart(conversation, { ...start, message: undefined })
  return start.message
}

function failureText(outcome: Extract<ConversationOutcome, { ok: false }>): string {
  if ('group' in outcome && outcome.group) return groupNotCompacted(outcome.group.label, outcome.group.cause)
  return words[outcome.message as keyof typeof words] ?? words.errGeneric
}

async function start(
  conversationCardId: string,
  startedFrom: string,
  message: string | undefined,
  run: (onMessageSaved: () => void) => Promise<ConversationOutcome>,
): Promise<void> {
  const conversation = onOpenBoard(conversationCardId)
  const key = startKey(conversation)
  if (starts.get(key)?.active) return
  setStart(conversation, { startedFrom, active: true, message })
  let error: string | undefined
  try {
    const outcome = await run(() => setStart(conversation, { startedFrom, active: true }))
    if (!outcome.ok) {
      if (outcome.reason === 'no-key') useGraph.getState().setKeyPromptOpen(true)
      else error = failureText(outcome)
    }
  } catch {
    error = words.errGeneric
  }
  setStart(conversation, { startedFrom, active: false, message: starts.get(key)?.message, error })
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
