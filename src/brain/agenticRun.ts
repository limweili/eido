import { cardAiProvider } from './cardAiSettings'

import type { Card } from '../graph/types'
import type { AiProvider } from './aiProviderTypes'
import { reachModeOf } from './reachMode'

export type RunToolStep = Readonly<{
  kind: string
  detail: string
  title?: string
}>

export const DECLARED_SERVER_TOOLS = [
  {
    declaration: { type: 'openrouter:web_search', parameters: { engine: 'auto' } },
    matches: (name: string) => name.includes('search'),
    kind: 'search',
    detailKeys: ['query', 'q'],
  },
  {
    declaration: { type: 'openrouter:web_fetch', parameters: { engine: 'openrouter' } },
    matches: (name: string) => name.includes('fetch'),
    kind: 'read',
    detailKeys: ['url'],
  },
] as const

export type DeclaredServerTool = (typeof DECLARED_SERVER_TOOLS)[number]

export function declaredServerToolFor(name: string): DeclaredServerTool | null {
  return DECLARED_SERVER_TOOLS.find((tool) => tool.matches(name)) ?? null
}

export type EidoToolOutcome = Readonly<{
  resultText: string
  step?: RunToolStep
  waitSeconds?: number
  failed?: boolean
  terminalError?: string
}>

export type EidoExecutedTool = Readonly<{
  declaration: Readonly<{
    type: 'function'
    function: Readonly<{ name: string; description: string; parameters: Record<string, unknown> }>
  }>
  matches: (name: string) => boolean
  execute: (
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
    announce?: (step: RunToolStep) => void,
  ) => Promise<EidoToolOutcome>
}>

export type EidoToolSet = Readonly<{
  tools: readonly EidoExecutedTool[]
  promptReserveTokens: number
  brief: string
  requireFirstCall?: string
  endToolsAfterRequiredCall?: boolean
}>

export const THINKING_STEP_KEEP_CHARS = 2000

export function thinkingStepFrom(reasoningDetails: readonly unknown[]): RunToolStep | null {
  const passages: string[] = []
  for (const raw of reasoningDetails) {
    if (typeof raw !== 'object' || raw === null) continue
    const entry = raw as Record<string, unknown>
    for (const field of ['text', 'summary'] as const) {
      const value = entry[field]
      if (typeof value === 'string' && value.trim()) passages.push(value.trim())
    }
  }
  const whole = passages.join('\n\n')
  if (!whole) return null
  if (whole.length <= THINKING_STEP_KEEP_CHARS) return { kind: 'thinking', detail: whole }
  const head = whole.slice(0, THINKING_STEP_KEEP_CHARS)
  const lastBreak = head.lastIndexOf(' ')
  const kept = lastBreak > THINKING_STEP_KEEP_CHARS - 200 ? head.slice(0, lastBreak) : head
  return { kind: 'thinking', detail: `${kept.trimEnd()} …` }
}

export type AgenticReach = 'declared' | 'provider-owned'

export function agenticReachFor(provider: AiProvider): AgenticReach {
  return provider === 'openrouter' ? 'declared' : 'provider-owned'
}

export type PaidResearchSettings = Readonly<{
  provider?: AiProvider
  linkupKey?: string
  linkupKeyPresent?: boolean
}>

export type EffectiveCardReach =
  | 'off'
  | 'provider-owned'
  | 'linkup-web'
  | 'linkup-research'
  | 'openrouter-web'
  | 'research-unavailable'

export function effectiveCardReach(
  card: Pick<Card, 'agentic' | 'meta'> | undefined,
  settings: PaidResearchSettings | undefined,
): EffectiveCardReach {
  if (!settings || card?.agentic !== true) return 'off'
  const provider = cardAiProvider(card, settings)
  if (agenticReachFor(provider) !== 'declared') return 'provider-owned'
  const hasKey = Boolean(settings.linkupKeyPresent) || Boolean(settings.linkupKey?.trim())
  const mode = reachModeOf(card)
  if (mode === 'research') return hasKey ? 'linkup-research' : 'research-unavailable'
  return hasKey ? 'linkup-web' : 'openrouter-web'
}

export function cardUsesPaidResearch(
  card: Pick<Card, 'agentic' | 'meta'> | undefined,
  settings: PaidResearchSettings | undefined,
): boolean {
  return effectiveCardReach(card, settings) === 'linkup-research'
}

export function toolStepKey(step: RunToolStep): string {
  return `${step.kind}:${step.detail}`
}

export function createToolStepCollector(): {
  add: (step: RunToolStep) => RunToolStep | null
  steps: () => RunToolStep[]
} {
  const seen = new Set<string>()
  const collected: RunToolStep[] = []
  return {
    add: (step) => {
      const key = toolStepKey(step)
      if (seen.has(key)) return null
      seen.add(key)
      collected.push(step)
      return step
    },
    steps: () => [...collected],
  }
}
