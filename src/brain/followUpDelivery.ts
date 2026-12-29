import type { FollowUpInput, FollowUpMessage, RunRecord } from '../graph/types'
import type { AiHarnessConversation } from '../../electron/aiHarnessBridgeContract'
import type { AiProvider } from './aiProviderTypes'

export type ReplayPreview = {
  provider: AiProvider
  model: string
  instruction: string
  files: string[]
  priorCopies?: string[]
  folder?: string
  signal: AbortSignal
}

export function followUpContent(question: string, inputs?: readonly FollowUpInput[]): string {
  if (!inputs?.length) return question
  const sections = inputs.map(input => [
    `### ${input.replaces ? 'Use this revision instead of the earlier one' : 'Included Card'} · ${input.title}`,
    input.text,
    ...(input.assets ?? []).map(asset => `Attached file · ${asset.name}`),
  ].join('\n'))
  return ['## Additional source material for this turn', ...sections, '## Question', question].join('\n\n')
}

export function completedDiscussion(messages: FollowUpMessage[]): FollowUpMessage[] {
  const result: FollowUpMessage[] = []
  for (let i = 0; i < messages.length - 1; i++) {
    const question = messages[i]
    const answer = messages[i + 1]
    if (question.role !== 'user' || question.status !== 'complete'
      || answer.role !== 'assistant' || answer.status !== 'complete' || !answer.text.trim()) continue
    result.push(question, answer)
    i++
  }
  return result
}

export function replayedInputs(messages: FollowUpMessage[]): FollowUpInput[] {
  return completedDiscussion(messages).flatMap(message => message.inputs ?? [])
}

export function discussionForReplay(messages: FollowUpMessage[]): FollowUpMessage[] {
  return messages.map(message => message.role === 'user' && message.inputs?.length
    ? { ...message, text: followUpContent(message.text, message.inputs) }
    : message)
}

export function visibleHistory(run: RunRecord, answer: string, discussion: FollowUpMessage[]): AiHarnessConversation['history'] {
  return [
    { role: 'user', text: run.compiledInstruction },
    { role: 'assistant', text: answer },
    ...discussionForReplay(discussion).map(({ role, text }) => ({ role, text })),
  ]
}

const checkpoints = new WeakMap<FollowUpMessage, { before: string; after: string }>()
const initial = new WeakMap<RunRecord, { answer: string; after: string }>()
export async function extendCheckpoint(before: string, role: 'user' | 'assistant', text: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([before, role, text]))
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function visibleCheckpoint(run: RunRecord, answer: string, discussion: FollowUpMessage[]): Promise<string> {
  const cached = initial.get(run)
  let after = cached?.answer === answer
    ? cached.after
    : await extendCheckpoint(await extendCheckpoint('', 'user', run.compiledInstruction), 'assistant', answer)
  initial.set(run, { answer, after })
  for (const message of discussion) {
    const before = after
    const previous = checkpoints.get(message)
    if (previous?.before === before) {
      after = previous.after
      continue
    }
    const content = message.role === 'user' ? followUpContent(message.text, message.inputs) : message.text
    after = await extendCheckpoint(before, message.role, content)
    checkpoints.set(message, { before, after })
  }
  return after
}
