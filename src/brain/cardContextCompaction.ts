import type { AiProvider } from './aiProviderTypes'
import type { FollowUpMessage } from '../graph/types'
import { newId } from '../shared/ids'
import { estimateTokens } from '../shared/tokenEstimate'
import {
  COMPACTION_THRESHOLD_SHARE,
  compactionMaterialFloor,
  compactionTailBudget,
} from './conversationCompaction'
import { settledFollowUpMessages } from './followUpThread'
import { contextWindowFor } from './modelWindows'
import { calibratedTokens } from './tokenCalibration'

export const CARD_FRAMING_TOKENS = 120

export function cardContextTokens(
  instruction: string,
  systemPrompt: string,
  model: string,
): number {
  const estimated =
    estimateTokens(instruction) + estimateTokens(systemPrompt) + CARD_FRAMING_TOKENS
  return calibratedTokens(model, estimated)
}

export function cardCompactionThreshold(
  model: string,
  provider: AiProvider = 'openrouter',
): number {
  return Math.floor(contextWindowFor(model, provider) * COMPACTION_THRESHOLD_SHARE)
}

export type ThreadTurn = Readonly<{
  messages: readonly FollowUpMessage[]
  tokens: number
  materialTokens: number
}>

export function estimateFollowUpTokens(message: FollowUpMessage): number {
  return estimateTokens(message.text) + 4
}

export function estimateFollowUpMaterialTokens(message: FollowUpMessage): number {
  const text = message.text.trim()
  if (text.startsWith(CARD_HANDOFF_PREAMBLE)) return 0
  let material = text
  for (const step of message.toolSteps ?? []) {
    if (step.kind === 'compaction') continue
    material += `\n${step.kind} ${step.detail}`
  }
  return estimateTokens(material) + 4
}

export function splitThread(messages: readonly FollowUpMessage[]): ThreadTurn[] {
  const turns: ThreadTurn[] = []
  let current: FollowUpMessage[] = []
  for (const message of settledFollowUpMessages([...messages])) {
    if (message.role === 'user' && current.length > 0) {
      turns.push(sealTurn(current))
      current = []
    }
    current.push(message)
  }
  if (current.length > 0) turns.push(sealTurn(current))
  return turns
}

function sealTurn(messages: readonly FollowUpMessage[]): ThreadTurn {
  return {
    messages: [...messages],
    tokens: messages.reduce((total, message) => total + estimateFollowUpTokens(message), 0),
    materialTokens: messages.reduce(
      (total, message) => total + estimateFollowUpMaterialTokens(message),
      0,
    ),
  }
}

export type ThreadCompactionPlan = Readonly<{
  summarize: readonly ThreadTurn[]
  tail: readonly ThreadTurn[]
  materialTokens: number
}>

export function planThreadCompaction(
  messages: readonly FollowUpMessage[],
  thresholdTokens: number,
): ThreadCompactionPlan | null {
  const turns = splitThread(messages)
  if (turns.length === 0) return null
  const tailBudget = compactionTailBudget(thresholdTokens)

  const tail: ThreadTurn[] = []
  let tailTokens = 0
  for (let index = turns.length - 1; index > 0; index -= 1) {
    const turn = turns[index]
    if (tailTokens + turn.tokens > tailBudget) break
    tail.unshift(turn)
    tailTokens += turn.tokens
  }

  const summarize = turns.slice(0, turns.length - tail.length)
  const materialTokens = summarize.reduce((total, turn) => total + turn.materialTokens, 0)
  if (materialTokens < compactionMaterialFloor(thresholdTokens)) return null
  return { summarize, tail, materialTokens }
}

export const CARD_COMPACTION_SYSTEM_PROMPT =
  'You are writing the summary of a discussion so that it can carry on. The next reply will have ' +
  'your summary as the only record of everything said before it, because the rest is being ' +
  'discarded. Write for whoever reads it next.\n\n' +
  'Be complete rather than brief. Copy every number, name, date, quotation and web address exactly ' +
  "as it appeared; a detail you paraphrase is a detail that has to be found again. Keep the " +
  "reader's own words for anything they asked for or decided. Never add a fact, a source, or a " +
  'conclusion that is not in the discussion. Reply with the summary only. No preamble, no sign-off.'

export function buildThreadNoteInstruction(material: string): string {
  return (
    'Here is the earlier part of a discussion about one result. Write the summary under these ' +
    'exact headings.\n\n' +
    'What is being worked out\n' +
    '  One or two sentences. What the reader is trying to get to, as it stands now rather than as ' +
    'it was first phrased.\n\n' +
    'What has been answered\n' +
    '  Every point that was settled, each with the numbers, names, dates and web addresses exactly ' +
    'as they appeared. This is the bulk of the summary.\n\n' +
    'What has been ruled out\n' +
    '  Anything asked, checked, or suggested that did not work out, so that it is not offered ' +
    'again.\n\n' +
    'What is still open\n' +
    '  The questions this discussion has not answered yet.\n\n' +
    '--- discussion begins ---\n\n' +
    material +
    '\n\n--- discussion ends ---'
  )
}

export const CARD_HANDOFF_PREAMBLE =
  'This discussion has run long enough that its earlier turns no longer fit. Those turns have been ' +
  'replaced by the summary below, which is now the only record of them. Treat the summary as ' +
  'established fact, answer the new follow-up using it, and do not start over or ask the reader to ' +
  'repeat anything it already covers.'

export function renderThreadMaterial(
  turns: readonly ThreadTurn[],
  previousNote?: string,
): string {
  const parts: string[] = []
  if (previousNote?.trim()) {
    parts.push(`Summary of the earlier part of this same discussion:\n\n${previousNote.trim()}`)
  }
  for (const turn of turns) {
    for (const message of turn.messages) {
      const text = message.text.trim()
      if (text.startsWith(CARD_HANDOFF_PREAMBLE)) continue
      const steps = message.toolSteps ?? []
      if (message.role === 'user') {
        if (text) parts.push(`The reader asked:\n${text}`)
        continue
      }
      for (const step of steps) {
        if (step.kind === 'compaction') continue
        if (step.detail.trim()) parts.push(`The reply used ${step.kind}: ${step.detail.trim()}`)
      }
      const ended = message.status === 'stopped' ? ' (stopped early)' : ''
      if (text) parts.push(`The reply${ended}:\n${text}`)
    }
  }
  return parts.join('\n\n')
}

export function handoffNoteMessage(note: string): FollowUpMessage {
  return {
    id: newId('fu'),
    role: 'user',
    text: `${CARD_HANDOFF_PREAMBLE}\n\n${note.trim()}`,
    createdAt: new Date().toISOString(),
    status: 'complete',
  }
}

export function compactedThread(
  plan: ThreadCompactionPlan,
  note: string,
): FollowUpMessage[] {
  return [handoffNoteMessage(note), ...plan.tail.flatMap((turn) => [...turn.messages])]
}

export function coveredMessageIds(plan: ThreadCompactionPlan): string[] {
  return plan.summarize.flatMap((turn) => turn.messages.map((message) => message.id))
}
