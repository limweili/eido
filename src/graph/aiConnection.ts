import { unreadableCard } from './unreadable'
import type { AiProvider, Card, Connection, ReasoningEffort } from './types'

type Endpoint = Pick<Card, 'kind' | 'meta'>

export function canBeAiConnection(conn: Connection, target?: Endpoint, source?: Endpoint): boolean {
  return conn.role === 'feeds' && target?.kind === 'askAi'
    && !!source && source.kind !== 'mod' && source.kind !== 'title'
    && !unreadableCard(source)
}

export function isAiConnection(conn: Connection, target?: Endpoint, source?: Endpoint): boolean {
  const model = conn.meta?.aiParticipant?.model
  return canBeAiConnection(conn, target, source) && conn.polarity === 'helps'
    && typeof model === 'string' && model.trim().length > 0
}

export type WireRole =
  | { kind: 'helps' }
  | { kind: 'avoid' }
  | { kind: 'ai'; model: string; provider?: AiProvider; reasoningEffort?: ReasoningEffort }

export function withoutAiParticipant(connection: Connection): Connection {
  if (!connection.meta?.aiParticipant) return connection
  const { aiParticipant: _, ...meta } = connection.meta
  return { ...connection, meta }
}

export function cardIdentityColor(card: Pick<Card, 'kind' | 'headerColor'> | undefined): string {
  if (card?.headerColor) return card.headerColor
  if (card?.kind === 'conversation') return 'var(--e-convo)'
  return 'var(--e-ink)'
}
