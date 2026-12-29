import { useGraph } from '../graph/store'
import { ensureCompactionSummaries } from './contextCompaction'
import { AiError, ContextOverflowError, InterruptedAnswerError } from './openRouter'
import type { CompletionStream } from './runEngine'
import type { BoardAiSettings } from '../graph/types'

let isEidoClosing = false

export function refuseNewRuns(): void {
  isEidoClosing = true
}

export function allowNewRuns(): void {
  isEidoClosing = false
}

export function mayStartRun(): boolean {
  return !isEidoClosing
}

export type AbortRegistry = {
  add(key: string, controller: AbortController): void
  remove(key: string, controller: AbortController): void
  abort(key: string): void
  abortAll(): void
  has(key: string): boolean
}

export function createAbortRegistry(): AbortRegistry {
  const active = new Map<string, Set<AbortController>>()
  return {
    add(key, controller) {
      const controllers = active.get(key) ?? new Set<AbortController>()
      controllers.add(controller)
      active.set(key, controllers)
    },
    remove(key, controller) {
      const controllers = active.get(key)
      if (!controllers) return
      controllers.delete(controller)
      if (controllers.size === 0) active.delete(key)
    },
    abort(key) {
      for (const controller of active.get(key) ?? []) controller.abort()
    },
    abortAll() {
      for (const controllers of active.values()) for (const controller of controllers) controller.abort()
    },
    has(key) {
      return active.has(key)
    },
  }
}

type LiveGraph = ReturnType<ReturnType<typeof useGraph.getState>['graph']>

export function abortWhenTakenBack(
  controller: AbortController,
  ideaId: string | null,
  isOnBoard: (graph: LiveGraph) => boolean,
): () => void {
  return useGraph.subscribe((state, previous) => {
    if (state.currentIdeaId !== ideaId || (state.runs === previous.runs && state.outputs === previous.outputs)) return
    if (!isOnBoard(state.graph())) controller.abort()
  })
}

export function abortWhenRunIsTakenBack(controller: AbortController, runId: string, ideaId: string | null): () => void {
  return abortWhenTakenBack(controller, ideaId, (graph) => (graph.runById(runId)?.status ?? 'canceled') !== 'canceled')
}

export function isRunCanceled(
  runId: string,
  signal: AbortSignal,
  targetIdeaId?: string | null,
): boolean {
  if (signal.aborted) return true
  const state = useGraph.getState()
  if (targetIdeaId !== undefined && state.currentIdeaId !== targetIdeaId) return false
  return state.runs.find((run) => run.id === runId)?.status === 'canceled'
}

const ERROR_WORDS: Readonly<Record<string, string>> = {
  'bad-key': 'errKeyRefused',
  'key-blocked': 'errRequestBlocked',
  'http-402: in_flight_budget': 'errRateLimited',
  'answer-cut-off': 'errAnswerCutOff',
  'connection-lost': 'errConnectionLost',
  'answer-silent': 'errAnswerSilent',
  unreachable: 'errNoConnection',
  'harness-unavailable': 'errHarnessUnavailable',
  'harness-paused': 'errHarnessPaused',
  'unknown-skill': 'errUnknownSkill',
  'harness-attachments': 'errHarnessAttachments',
  'workspace-unavailable': 'errWorkspaceUnavailable',
  'replay-declined': 'errReplayDeclined',
  busy: 'errHarnessBusy',
  failed: 'errHarnessFailed',
  repeating: 'errHarnessRepeating',
  'read-only-unsupported': 'errHarnessReadOnly',
  'still-running': 'errHarnessStillRunning',
  'incompatible-output': 'errHarnessIncompatible',
  'research-not-started': 'errResearchNotStarted',
  'research-interrupted': 'errResearchInterrupted',
  'research-uncertain': 'errResearchUncertain',
  'research-failed': 'errResearchFailed',
  'research-no-linkup-key': 'errResearchNoLinkupKey',
  'plan-changed': 'chainPlanChanged',
  'research-bad-key': 'webSearchErrorBadKey',
  'research-out-of-credit': 'webSearchErrorOutOfCredit',
  'research-no-key': 'webSearchErrorNoKey',
  'no-key': 'errNoKey',
}

function httpErrorWord(message: string): string | undefined {
  const status = Number(/^http-(\d{3})\b/.exec(message)?.[1])
  if (status === 402) return 'errOutOfCredit'
  if (status === 429) return 'errRateLimited'
  if (status === 408 || status >= 500) return 'errProviderTrouble'
}

export function plainError(err: unknown): string {
  if (err instanceof ContextOverflowError) return 'errTooLong'
  return (err instanceof AiError && (ERROR_WORDS[err.message] || httpErrorWord(err.message))) || 'errGeneric'
}

export function interruptedText(error: unknown): string | undefined {
  return error instanceof InterruptedAnswerError && error.text.trim() ? error.text : undefined
}

export class ContextChangedMeanwhile extends Error {
  constructor(readonly cardIds: readonly string[]) { super('context-changed') }
}

export async function compileUnderBudget<T>(
  compile: (summaries: Map<string, string>) => { compiled: T; compactionInputs: Record<string, string> },
  opts: { stream: CompletionStream; signal?: AbortSignal; settings?: BoardAiSettings; shouldContinue?: () => boolean; ideaId?: string | null },
): Promise<T> {
  const first = compile(new Map())
  if (Object.keys(first.compactionInputs).length === 0) return first.compiled
  const changesSinceStart = () => {
    const current = compile(new Map()).compactionInputs
    return Object.keys(first.compactionInputs).filter((cardId) => current[cardId] !== first.compactionInputs[cardId])
  }
  const isStillSent = () => {
    try {
      return !changesSinceStart().length
    } catch {
      return false
    }
  }
  const summaries = await ensureCompactionSummaries(first.compactionInputs, { ...opts, isStillSent })
  const { compiled } = compile(summaries)
  if (opts.signal?.aborted) return compiled
  const changes = changesSinceStart()
  if (changes.length) throw new ContextChangedMeanwhile(changes)
  return compiled
}
