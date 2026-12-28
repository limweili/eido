import type { OutputVersion, RunRecord, RunStatus } from '../../graph/types'

type ProvisionalReason = NonNullable<OutputVersion['provisionalReason']>

export type CompactionRun = Readonly<{ id: string; status: RunStatus; errorMessage?: string }>

export type CompactionLaunch =
  | { kind: 'none' }
  | { kind: 'starting'; baselineRunId: string | null }
  | { kind: 'refused'; baselineRunId: string | null }

export type CompactionView =
  | { kind: 'empty' }
  | { kind: 'none' }
  | { kind: 'running' }
  | { kind: 'failed'; errorMessage?: string }
  | { kind: 'provisional'; reason: ProvisionalReason | undefined }
  | { kind: 'ready' }

export type CompactionViewInput = Readonly<{
  members: number
  versions: number
  latestRun: CompactionRun | undefined
  launch: CompactionLaunch
  chosen: Readonly<{ provisional?: boolean; provisionalReason?: ProvisionalReason }> | undefined
}>

export const NO_LAUNCH: CompactionLaunch = { kind: 'none' }

export function latestCompactionRun(runs: readonly RunRecord[]): CompactionRun | undefined {
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index]!
    if (run.kind !== 'conversation') return { id: run.id, status: run.status, errorMessage: run.errorMessage }
  }
  return undefined
}

export function startLaunch(latestRun: CompactionRun | undefined): CompactionLaunch {
  return { kind: 'starting', baselineRunId: latestRun?.id ?? null }
}

export function settleLaunch(launch: CompactionLaunch, refused: boolean): CompactionLaunch {
  if (launch.kind === 'none' || !refused) return NO_LAUNCH
  return { kind: 'refused', baselineRunId: launch.baselineRunId }
}

export function deriveCompactionView(input: CompactionViewInput): CompactionView {
  const { launch, latestRun, chosen, versions } = input
  const intent = launch.kind !== 'none' && (latestRun?.id ?? null) === launch.baselineRunId
    ? launch.kind
    : 'none'
  if (intent === 'starting' || latestRun?.status === 'running') return { kind: 'running' }
  if (intent === 'refused') return { kind: 'failed' }
  if (latestRun?.status === 'failed') return { kind: 'failed', errorMessage: latestRun.errorMessage }
  if (chosen?.provisional && chosen.provisionalReason === 'failed') return { kind: 'failed' }
  if (chosen?.provisional && versions <= 1) return { kind: 'provisional', reason: chosen.provisionalReason }
  if (versions > 0) return { kind: 'ready' }
  return input.members === 0 ? { kind: 'empty' } : { kind: 'none' }
}
