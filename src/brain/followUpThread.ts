import type { FollowUpMessage } from '../graph/types'

export const FOLLOW_UP_DISCUSSION_LABEL = 'Follow-up discussion on this result:'

export function settledFollowUpMessages(messages: FollowUpMessage[]): FollowUpMessage[] {
  return messages.filter(
    (message) =>
      message.text.trim() && message.status !== 'failed' && message.status !== 'streaming',
  )
}

export function settleInterruptedFollowUps(messages: FollowUpMessage[]): FollowUpMessage[] {
  if (!messages.some((message) => message.status === 'streaming')) return messages
  return messages.map((message) =>
    message.status === 'streaming' ? { ...message, status: 'stopped' } : message,
  )
}

export function flattenFollowUpThread(messages: FollowUpMessage[]): string {
  return settledFollowUpMessages(messages)
    .map((message) => {
      const speaker = message.role === 'user' ? 'User' : 'Assistant'
      const marker = message.status === 'stopped' ? ' (stopped early)' : ''
      return `${speaker}${marker}: ${message.text.trim()}`
    })
    .join('\n\n')
}

export function followUpDiscussionSection(messages: FollowUpMessage[]): string {
  const flattened = flattenFollowUpThread(messages)
  return flattened ? `${FOLLOW_UP_DISCUSSION_LABEL}\n${flattened}` : ''
}
