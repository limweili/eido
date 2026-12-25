import type { ReasoningEffort } from '../graph/types'
import { estimateTokens } from '../shared/tokenEstimate'
import type { RunToolStep } from './agenticRun'
import type { ChatMessage } from './openRouter'

export const COMPACTION_THRESHOLD_SHARE = 0.8

export const COMPACTION_TAIL_KEEP_TOKENS = 12_000

export const COMPACTION_MIN_MATERIAL_TOKENS = 8_000

export function compactionTailBudget(thresholdTokens: number): number {
  return Math.min(COMPACTION_TAIL_KEEP_TOKENS, Math.floor(thresholdTokens / 2))
}

export function compactionMaterialFloor(thresholdTokens: number): number {
  return Math.min(COMPACTION_MIN_MATERIAL_TOKENS, Math.floor(thresholdTokens / 4))
}

export const COMPACTION_STEP_KEEP_CHARS = 2_000

export const COMPACTION_REASONING_EFFORT: ReasoningEffort = 'low'

export const COMPACTION_FAILURE_LIMIT = 2

export function messageText(message: ChatMessage): string {
  const content = (message as { content?: unknown }).content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => {
      const entry = part as { type?: unknown; text?: unknown; file?: { filename?: unknown } }
      if (entry.type === 'text' && typeof entry.text === 'string') return entry.text
      if (entry.type === 'file' && typeof entry.file?.filename === 'string') return entry.file.filename
      return ''
    })
    .filter(Boolean)
    .join('\n')
}

export function estimateMessageTokens(message: ChatMessage): number {
  let text = messageText(message)
  if (message.role === 'assistant') {
    for (const call of message.tool_calls ?? []) {
      text += `\n${call.function.name}\n${call.function.arguments}`
    }
    for (const entry of message.reasoning_details ?? []) {
      if (typeof entry === 'object' && entry !== null) {
        for (const value of Object.values(entry as Record<string, unknown>)) {
          if (typeof value === 'string') text += `\n${value}`
        }
      }
    }
  }
  return estimateTokens(text) + 4
}

export function estimateConversationTokens(messages: readonly ChatMessage[]): number {
  return messages.reduce((total, message) => total + estimateMessageTokens(message), 0)
}

export type ConversationBlock = Readonly<{ messages: readonly ChatMessage[]; tokens: number }>

export function splitConversation(
  messages: readonly ChatMessage[],
): { prefix: readonly ChatMessage[]; blocks: readonly ConversationBlock[] } {
  const firstUser = messages.findIndex((message) => message.role === 'user')
  if (firstUser === -1) return { prefix: messages, blocks: [] }
  const prefix = messages.slice(0, firstUser + 1)
  const blocks: ConversationBlock[] = []
  let current: ChatMessage[] = []
  for (const message of messages.slice(firstUser + 1)) {
    if (message.role === 'tool' && current.length > 0) {
      current.push(message)
      continue
    }
    if (current.length > 0) blocks.push(sealBlock(current))
    current = [message]
  }
  if (current.length > 0) blocks.push(sealBlock(current))
  return { prefix, blocks }
}

function sealBlock(messages: readonly ChatMessage[]): ConversationBlock {
  return { messages: [...messages], tokens: estimateConversationTokens(messages) }
}

export type CompactionPlan = Readonly<{
  prefix: readonly ChatMessage[]
  summarize: readonly ConversationBlock[]
  tail: readonly ConversationBlock[]
  materialTokens: number
}>

export function planCompaction(
  messages: readonly ChatMessage[],
  thresholdTokens: number,
): CompactionPlan | null {
  const { prefix, blocks } = splitConversation(messages)
  if (blocks.length === 0) return null
  const tailBudget = compactionTailBudget(thresholdTokens)

  const tail: ConversationBlock[] = []
  let tailTokens = 0
  for (let index = blocks.length - 1; index > 0; index -= 1) {
    const block = blocks[index]
    if (tailTokens + block.tokens > tailBudget) break
    tail.unshift(block)
    tailTokens += block.tokens
  }

  const summarize = blocks.slice(0, blocks.length - tail.length)
  const materialTokens = summarize.reduce((total, block) => total + block.tokens, 0)
  if (materialTokens < compactionMaterialFloor(thresholdTokens)) return null
  return { prefix, summarize, tail, materialTokens }
}

export const COMPACTION_SYSTEM_PROMPT =
  'You are writing a handoff note. Another run is about to continue this work with your note ' +
  'as the only record of everything that came before it. The full history is being discarded. ' +
  'Write for that reader.\n\n' +
  'Be complete over being brief. Copy every number, name, date, quotation and web address exactly ' +
  'as it appeared; a detail you paraphrase is a detail the next run has to pay to look up again. ' +
  'Never invent a finding, a source, or a conclusion that is not in the material. ' +
  'Reply with the note only. No preamble, no sign-off.'

export function buildCompactionInstruction(material: string): string {
  return (
    'Here is the record of a run in progress. Write the handoff note under these exact headings.\n\n' +
    'What this run was asked for\n' +
    '  One or two sentences. The task as it stands, not as it was first phrased.\n\n' +
    'What has been established\n' +
    '  Every finding so far, each with the web address it came from. This is the bulk of the note.\n\n' +
    'What did not work\n' +
    '  Searches that returned nothing, pages that could not be read, lines of enquiry ruled out. ' +
    'Say so plainly, so the next run does not spend money repeating them.\n\n' +
    'What is still open\n' +
    '  The questions the run has not answered yet.\n\n' +
    'What to do next\n' +
    '  The immediate next step the run was about to take.\n\n' +
    '--- record begins ---\n\n' +
    material +
    '\n\n--- record ends ---'
  )
}

export const COMPACTION_HANDOFF_PREAMBLE =
  'This run has been going long enough that its earlier history no longer fits. That history has ' +
  'been replaced by the handoff note below, which is now the only record of it. Treat the note as ' +
  'established fact, keep working on the original task above, and do not start over or ask any ' +
  'questions. Carry on from where the note leaves off.'

export function renderCompactionMaterial(
  blocks: readonly ConversationBlock[],
  previousSummary?: string,
): string {
  const parts: string[] = []
  if (previousSummary?.trim()) {
    parts.push(`Handoff note from earlier in this same run:\n\n${previousSummary.trim()}`)
  }
  for (const block of blocks) {
    for (const message of block.messages) {
      const text = messageText(message).trim()
      if (text.startsWith(COMPACTION_HANDOFF_PREAMBLE)) continue
      if (message.role === 'assistant') {
        if (text) parts.push(`The run said:\n${text}`)
        for (const call of message.tool_calls ?? []) {
          parts.push(`The run used ${call.function.name} with: ${call.function.arguments}`)
        }
        continue
      }
      if (message.role === 'tool') {
        parts.push(`That returned:\n${text || '(nothing)'}`)
        continue
      }
      if (text) parts.push(text)
    }
  }
  return parts.join('\n\n')
}

export function rebuildConversation(
  plan: CompactionPlan,
  summary: string,
): ChatMessage[] {
  return [
    ...plan.prefix,
    { role: 'user', content: `${COMPACTION_HANDOFF_PREAMBLE}\n\n${summary.trim()}` },
    ...plan.tail.flatMap((block) => [...block.messages]),
  ]
}

export function compactionStep(summary: string): RunToolStep {
  const whole = summary.trim()
  if (whole.length <= COMPACTION_STEP_KEEP_CHARS) return { kind: 'compaction', detail: whole }
  const head = whole.slice(0, COMPACTION_STEP_KEEP_CHARS)
  const lastBreak = head.lastIndexOf(' ')
  const kept = lastBreak > COMPACTION_STEP_KEEP_CHARS - 200 ? head.slice(0, lastBreak) : head
  return { kind: 'compaction', detail: `${kept.trimEnd()} …` }
}

export const CONTEXT_EXHAUSTED_NOTE =
  'This run has filled the space available to it and cannot look anything else up. Make no more ' +
  'tool calls. Answer with what you already have, and say plainly if something important could ' +
  'not be checked.'
