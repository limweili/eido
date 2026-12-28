import { useGraph } from '../graph/store'
import { ensureCompactionSummaries } from './contextCompaction'
import { AiError, ContextOverflowError } from './openRouter'
import type { CompletionStream } from './runEngine'
import type { BoardAiSettings } from '../graph/types'

export type AbortRegistry = {
  add(key: string, controller: AbortController): void
  remove(key: string, controller: AbortController): void
  abort(key: string): void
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
    has(key) {
      return active.has(key)
    },
  }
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
  'bad-key': 'errCouldNotReach',
  unreachable: 'errCouldNotReach',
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
  'no-key': 'errCouldNotReach',
}

export function plainError(err: unknown): string {
  if (err instanceof ContextOverflowError) return 'errTooLong'
  return (err instanceof AiError && ERROR_WORDS[err.message]) || 'errGeneric'
}

export class ContextChangedMeanwhile extends Error {
  constructor(readonly editedCardId?: string) { super('context-changed') }
}

export async function compileUnderBudget<T>(
  compile: (summaries: Map<string, string>) => { compiled: T; compactionInputs: Record<string, string> },
  opts: { stream: CompletionStream; signal?: AbortSignal; settings?: BoardAiSettings; shouldContinue?: () => boolean },
): Promise<T> {
  const first = compile(new Map())
  if (Object.keys(first.compactionInputs).length === 0) return first.compiled
  const changesSinceStart = () => {
    const current = compile(new Map()).compactionInputs
    return Object.entries(first.compactionInputs)
      .filter(([cardId, text]) => current[cardId] !== text)
      .map(([cardId]) => ({ cardId, edited: cardId in current }))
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
  if (changes.length) throw new ContextChangedMeanwhile(changes.find(({ edited }) => edited)?.cardId)
  return compiled
}
