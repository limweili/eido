import type { IntentLogEvent, RunRecord } from './types'

const END_STATUS = { 'run.completed': 'done', 'run.failed': 'failed', 'run.canceled': 'canceled' } as const

export function recordedRunEnd(
  run: RunRecord,
  log: readonly IntentLogEvent[] = [],
  hasText: boolean,
): RunRecord | null {
  for (let index = log.length - 1; index >= 0; index -= 1) {
    const event = log[index]!
    if (!('runId' in event) || event.runId !== run.id) continue
    if (event.type === 'run.started' || event.type === 'run.continued') return null
    if (event.type !== 'run.completed' && event.type !== 'run.failed' && event.type !== 'run.canceled') continue
    const status = END_STATUS[event.type]
    if (status === 'done' && !hasText) return null
    const { finishedAt, errorMessage } = event.data.run
    return { ...run, status, finishedAt: finishedAt ?? event.at, ...(errorMessage === undefined ? {} : { errorMessage }) }
  }
  return null
}
