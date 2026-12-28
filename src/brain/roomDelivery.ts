import { withReplyContext } from './roomReplies'
import { addressedTranscript, roomGuidance, type RoomAddress } from './roomMentions'
import type { SavedBoard } from '../graph/types'
import { stableContentHash } from '../shared/stableHash'
import type { AiProvider } from './aiProviderTypes'
import type { DebateParticipant, RoomMessage } from './askMode'
import { publicRoomMessage } from './askOutput'
import {
  answerPrompt, CHAT_TRANSCRIPT_HEADING, chatTranscript, DEBATE_TURN_DIRECTIVE,
  debateTranscript, type AskPrompt,
} from './askV3Prompt'
import type { CompiledInstruction } from './compiler'
import { extendCheckpoint } from './followUpDelivery'
import { AiError, type StreamOptions } from './openRouter'
import { roomDeliveryContext, type RoomContextReceipt } from './roomDeliveryContext'

export type RoomDelivery = Readonly<{
  checkpoint: string
  historyHash: string
  seenThrough?: string
  guidanceHash?: string
  receipt: RoomContextReceipt
}>

export type RoomTurnInput = Readonly<{
  board: SavedBoard
  cardId: string
  participants: readonly DebateParticipant[]
  speaker: DebateParticipant
  history: readonly RoomMessage[]
  compiled: CompiledInstruction
  task: string
  followUp: boolean
  provider: AiProvider
  pending?: string
  addressed?: { roster: readonly RoomAddress[]; triggers: readonly string[]; known?: readonly RoomAddress[] }
}>

export function publicTurnHistory(
  history: readonly RoomMessage[],
  board: SavedBoard,
  participants: readonly DebateParticipant[],
  continueQuestion = false,
  working: readonly RoomMessage[] = [],
  triggers: readonly string[] = [],
): RoomMessage[] {
  const kept = new Set([...triggers, ...[...history, ...working].flatMap(m =>
    m.role !== 'user' && m.replyTo && !m.error && !m.provisional ? [m.replyTo.id] : [])])
  const messages: RoomMessage[] = []
  let pending: RoomMessage[] = []
  for (const [index, message] of history.entries()) {
    if (message.role === 'user') {
      if (history[index - 1]?.role !== 'user') pending = pending.filter(m => kept.has(m.id))
      pending.push(message)
      continue
    }
    if (message.error || message.provisional || message.streaming || !message.text.trim()) {
      if (message.role !== 'speaker') pending = message.replyTo ? pending.filter(m => m.id !== message.replyTo?.id) : []
      continue
    }
    messages.push(...pending)
    pending = []
    messages.push(publicRoomMessage(message, board, participants))
  }
  if (history[history.length - 1]?.role === 'user' || (continueQuestion && participants.length > 1)) {
    messages.push(...pending)
  } else messages.push(...pending.filter(m => triggers.includes(m.id)))
  return messages
}

function previousSpeakerIndex(history: readonly RoomMessage[], speakerId: string): number {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]
    if (m.role !== 'user' && (m.participantId ?? 'default') === speakerId) return i
  }
  return -1
}

function publicHash(history: readonly RoomMessage[]): string {
  return stableContentHash(history.map(m => [m.id, m.role, m.participantId, m.provider, m.model, m.text, m.attachmentNames, ...(m.replyTo ? [m.replyTo] : [])]))
}

export function roomTurnPrompt(input: RoomTurnInput) {
  const { board, participants, speaker, pending = '', followUp, compiled } = input
  const group = participants.length > 1
  const history = publicTurnHistory(input.history, board, participants, false, [], input.addressed?.triggers)
  const index = previousSpeakerIndex(history, speaker.id)
  const previous = history[index]
  const delivery = previous?.delivery
  const guidance = group && input.addressed ? roomGuidance(input.addressed.roster, speaker.id) : ''
  const guidanceHash = guidance ? stableContentHash(guidance) : undefined
  const through = delivery?.seenThrough
  const seen = through ? history.findIndex(m => m.id === through) : index - 1
  const prefix = through && previous ? [...history.slice(0, seen + 1), previous] : history.slice(0, index + 1)
  const context = roomDeliveryContext({ ...input, history })
  const reset = context.reset || Boolean(previous && (
    !delivery || !/^[a-f0-9]{64}$/.test(delivery.checkpoint)
    || previous.provider !== input.provider || previous.model !== speaker.model
    || previous.role !== (group ? 'speaker' : 'assistant')
    || (through !== undefined && (seen < 0 || seen >= index))
    || delivery.historyHash !== publicHash(prefix)
  ))
  const prompt = (context: AskPrompt, messages: RoomMessage[], resumed: boolean): AskPrompt => {
    if (!group && !followUp && !previous) return answerPrompt(compiled)
    const body = withReplyContext(messages, history)
    if (group && input.addressed) {
      const transcript = addressedTranscript(body, input.addressed.roster, input.addressed.triggers, pending, input.addressed.known)
      const update = resumed && guidanceHash !== delivery?.guidanceHash ? guidance : ''
      return { instruction: [update, context.instruction, transcript].filter(Boolean).join('\n\n'), assets: context.assets }
    }
    const transcript = group
      ? debateTranscript(messages.map(m => ({ ...m, role: m.role === 'user' ? 'user' : 'speaker' })), pending)
      : resumed ? pending || body.find(m => m.role === 'user' && m.replyTo)?.text || input.task : chatTranscript(body.map(m => ({
        ...m, role: m.role === 'user' ? 'user' : 'assistant',
      })), pending)
    const heading = group ? 'Debate so far:' : CHAT_TRANSCRIPT_HEADING
    const question = resumed || !transcript ? transcript : heading + '\n' + transcript
    const directive = group && (!resumed || !transcript) ? DEBATE_TURN_DIRECTIVE : ''
    return {
      instruction: [context.instruction, question, directive].filter(Boolean).join('\n\n'),
      assets: context.assets,
    }
  }
  const current = prompt(context.current, history, false)
  const unread = history.slice(seen + 1).filter(m => m !== previous)
  const delta = delivery && !reset ? prompt(context.delta, unread, true) : current
  const changedIds = reset ? context.receipt.parts.map(part => part.cardId) : context.changedIds
  const seenThrough = group && input.addressed ? history[history.length - 1]?.id : undefined
  const checkpoint = reset ? undefined : delivery?.checkpoint
  return {
    ...context, current, delta, reset, changedIds, history, seenThrough, guidanceHash, checkpoint,
    guidance: checkpoint ? '' : guidance,
    unread: unread.filter(m => !input.addressed?.triggers.includes(m.id)),
  }
}

type DeliveryOptions = {
  ideaId: string | null
  cardId: string
  versionId: string
  speakerId: string
  workKey: string
  task: string
  workspaceId?: string
  signal: AbortSignal
  assertValid: () => void
  assertWorkspace?: () => Promise<void>
  restore: () => Promise<ReturnType<typeof roomTurnPrompt>>
}

export async function prepareRoomDelivery(
  turn: ReturnType<typeof roomTurnPrompt>,
  options: DeliveryOptions,
) {
  const { ideaId, cardId, versionId, speakerId, workKey, task, workspaceId } = options
  const key = JSON.stringify(['room', ideaId, cardId, versionId, speakerId])
  let sent = turn
  let message = turn.delta.instruction
  let before = turn.checkpoint ?? ''
  const conversation: StreamOptions['conversation'] = {
    key, message, history: [], ...(before ? { checkpoint: before } : {}),
  }
  const validate = async () => {
    options.assertValid()
    await options.assertWorkspace?.()
    if (options.signal.aborted) throw new AiError('canceled')
    options.assertValid()
  }
  options.assertValid()
  const cli: StreamOptions['cli'] = {
    workKey, cardId, task, workspaceId,
    async recover() {
      await validate()
      sent = await options.restore()
      await validate()
      before = ''
      message = sent.current.instruction
      return { ...sent.current, message, history: [] }
    },
  }
  return {
    conversation,
    cli,
    async settle(answer: RoomMessage, additionalInputs: readonly RoomMessage[] = []): Promise<RoomDelivery> {
      let head = await extendCheckpoint(before, 'user', message)
      const inputs = withReplyContext(additionalInputs, [...sent.history, ...additionalInputs])
      for (const input of inputs) head = await extendCheckpoint(head, 'user', input.text)
      return {
        checkpoint: await extendCheckpoint(head, 'assistant', answer.text),
        historyHash: publicHash([...sent.history, ...additionalInputs, answer]),
        ...(sent.seenThrough ? { seenThrough: sent.seenThrough } : {}),
        ...(sent.guidanceHash ? { guidanceHash: sent.guidanceHash } : {}),
        receipt: sent.receipt,
      }
    },
  }
}
