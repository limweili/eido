import { providerOf } from './aiProviderTypes'
import type { AiAccessGrant } from './aiAccess'
import type {
  AiExecutionPlan,
  AiProviderCallManifestItem,
} from './executionPlan'

export type AiExecutionBatchErrorCode =
  | 'batch-finished'
  | 'batch-terminal'
  | 'provider-plan-mismatch'

export class AiExecutionBatchError extends Error {
  constructor(readonly code: AiExecutionBatchErrorCode) {
    super(code)
  }
}

export type AiExecutionBatch = Readonly<{
  readonly grant: AiAccessGrant
  providerCallsStarted(): number
  runProvider<Result>(
    occurrence: AiProviderCallManifestItem,
    work: () => Promise<Result>,
  ): Promise<Result>
  completeOutput(): Promise<boolean>
  release(outcome: 'failed' | 'cancelled'): Promise<boolean>
  finish(): Promise<boolean>
}>

export function createAiExecutionBatch(
  grant: AiAccessGrant,
  plan: AiExecutionPlan,
): AiExecutionBatch {
  if (!validPlan(plan)) throw new AiExecutionBatchError('provider-plan-mismatch')

  let providerCursor = 0
  let providerCallsStartedCount = 0
  let nextVisibleOutput = 1
  let terminalRelease = false
  let finished = false
  let blocked: AiExecutionBatchErrorCode | undefined

  const assertProviderMayRun = (occurrence: AiProviderCallManifestItem): void => {
    if (blocked) throw new AiExecutionBatchError(blocked)
    if (finished) throw new AiExecutionBatchError('batch-finished')
    if (terminalRelease) throw new AiExecutionBatchError('batch-terminal')
    while (plan.providerCallManifest[providerCursor]?.optional
      && !sameOccurrence(plan.providerCallManifest[providerCursor]!, occurrence)) {
      providerCursor += 1
    }
    const expected = plan.providerCallManifest[providerCursor]
    if (!expected || !sameOccurrence(expected, occurrence)) {
      blocked = 'provider-plan-mismatch'
      throw new AiExecutionBatchError(blocked)
    }
    providerCursor += 1
    providerCallsStartedCount += 1
  }

  const record = async (outcome: 'finalized' | 'failed' | 'cancelled'): Promise<boolean> => {
    if (blocked || finished || nextVisibleOutput > plan.visibleTurns) return false
    nextVisibleOutput += 1
    if (outcome !== 'finalized') terminalRelease = true
    return true
  }

  return Object.freeze({
    grant,
    providerCallsStarted: () => providerCallsStartedCount,
    async runProvider<Result>(
      occurrence: AiProviderCallManifestItem,
      work: () => Promise<Result>,
    ): Promise<Result> {
      assertProviderMayRun(occurrence)
      return work()
    },
    async completeOutput() {
      return record('finalized')
    },
    async release(outcome) {
      if (plan.visibleTurns === 0) {
        if (blocked || finished || terminalRelease) return false
        terminalRelease = true
        return true
      }
      return record(outcome)
    },
    async finish() {
      if (blocked || finished) return false
      finished = true
      return true
    },
  })
}

function validPlan(plan: AiExecutionPlan): boolean {
  return plan.version === 1
    && Number.isSafeInteger(plan.visibleTurns)
    && plan.visibleTurns >= 0
    && Number.isSafeInteger(plan.providerCalls)
    && plan.providerCalls >= plan.visibleTurns
    && Array.isArray(plan.providerCallManifest)
    && plan.providerCallManifest.length === plan.providerCalls
    && plan.providerCallManifest.every((item) => (
      typeof item.providerModelId === 'string'
      && item.providerModelId.length > 0
      && (item.optional === undefined || item.optional === true)
      && (item.optional !== true
        || item.callClass === 'context-compaction'
        || item.callClass === 'speaker-name')
    ))
}

function sameOccurrence(
  left: AiProviderCallManifestItem,
  right: AiProviderCallManifestItem,
): boolean {
  return left.callClass === right.callClass
    && left.providerModelId === right.providerModelId
    && providerOf(left) === providerOf(right)
}
