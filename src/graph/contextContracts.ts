import type { CardKind, ConnectionRole } from './types'

export type ContextContribution =
  | 'body'
  | 'chosenOutput'
  | 'askOutput'
  | 'groupContent'
  | 'dials'
  | 'nothing'

export type ConversationInput = 'participant' | 'shared' | 'guidance' | 'none'

export type ContextContract = {
  canConsume: boolean
  contributes: ContextContribution
  conversationInput: ConversationInput
  traversal: {
    upstream: boolean
    through: boolean
  }
  connectionDefaults: {
    connectable: boolean
    sourceRole: ConnectionRole
    routing: 'direct' | 'throughResult'
  }
  presentation: {
    groupModeToggle: boolean
  }
}

const STANDARD_DEFAULTS: ContextContract['connectionDefaults'] = {
  connectable: true,
  sourceRole: 'feeds',
  routing: 'direct',
}

const NO_TOGGLES: ContextContract['presentation'] = { groupModeToggle: false }

export const CONTEXT_CONTRACTS: Record<CardKind, ContextContract> = {
  note: {
    canConsume: false,
    contributes: 'body',
    conversationInput: 'shared',
    traversal: { upstream: true, through: true },
    connectionDefaults: STANDARD_DEFAULTS,
    presentation: NO_TOGGLES,
  },
  askAi: {
    canConsume: true,
    contributes: 'askOutput',
    conversationInput: 'participant',
    traversal: { upstream: true, through: false },
    connectionDefaults: STANDARD_DEFAULTS,
    presentation: NO_TOGGLES,
  },
  result: {
    canConsume: false,
    contributes: 'chosenOutput',
    conversationInput: 'shared',
    traversal: { upstream: true, through: false },
    connectionDefaults: STANDARD_DEFAULTS,
    presentation: NO_TOGGLES,
  },
  mod: {
    canConsume: false,
    contributes: 'dials',
    conversationInput: 'guidance',
    traversal: { upstream: false, through: false },
    connectionDefaults: { connectable: true, sourceRole: 'modifies', routing: 'direct' },
    presentation: NO_TOGGLES,
  },
  group: {
    canConsume: false,
    contributes: 'groupContent',
    conversationInput: 'shared',
    traversal: { upstream: true, through: false },
    connectionDefaults: STANDARD_DEFAULTS,
    presentation: { groupModeToggle: true },
  },
  conversation: {
    canConsume: true,
    contributes: 'body',
    conversationInput: 'shared',
    traversal: { upstream: true, through: true },
    connectionDefaults: STANDARD_DEFAULTS,
    presentation: NO_TOGGLES,
  },
  title: {
    canConsume: false,
    contributes: 'nothing',
    conversationInput: 'none',
    traversal: { upstream: false, through: false },
    connectionDefaults: { connectable: false, sourceRole: 'feeds', routing: 'direct' },
    presentation: NO_TOGGLES,
  },
}

export function contractFor(kind: CardKind): ContextContract {
  return CONTEXT_CONTRACTS[kind]
}

export function routesThroughResult(kind: CardKind): boolean {
  return CONTEXT_CONTRACTS[kind].connectionDefaults.routing === 'throughResult'
}

export function exposesOutputVersion(kind: CardKind): boolean {
  return CONTEXT_CONTRACTS[kind].contributes === 'askOutput'
}

export function sharesCompactedGroup(kind: CardKind, groupMode: unknown): boolean {
  return CONTEXT_CONTRACTS[kind].contributes === 'groupContent' && groupMode === 'compress'
}
