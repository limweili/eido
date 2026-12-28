import { describe, expect, it } from 'vitest'
import type { RunRecord } from '../../graph/types'
import {
  NO_LAUNCH,
  deriveCompactionView,
  latestCompactionRun,
  settleLaunch,
  startLaunch,
  type CompactionViewInput,
} from './groupCompactionMachine'

const base: CompactionViewInput = {
  members: 2,
  versions: 0,
  latestRun: undefined,
  launch: NO_LAUNCH,
  chosen: undefined,
}

const view = (patch: Partial<CompactionViewInput>) => deriveCompactionView({ ...base, ...patch })

function run(id: string, status: RunRecord['status'], kind?: RunRecord['kind']): RunRecord {
  return {
    id,
    startedAt: '2026-12-20T00:00:00.000Z',
    askAiCardId: 'group',
    model: 'm',
    usedCardIds: [],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
    compiledInstruction: '',
    status,
    ...(kind ? { kind } : {}),
  }
}

describe('latestCompactionRun', () => {
  it('reads the newest digest run and skips Conversation runs', () => {
    expect(latestCompactionRun([])).toBeUndefined()
    expect(latestCompactionRun([
      run('a', 'done', 'groupDigest'),
      run('b', 'failed', 'groupDigest'),
      run('c', 'running', 'conversation'),
    ])).toEqual({ id: 'b', status: 'failed' })
  })
})

describe('launch intent', () => {
  it('starts against the newest run and settles to none or refused', () => {
    const started = startLaunch({ id: 'r1', status: 'done' })
    expect(started).toEqual({ kind: 'starting', baselineRunId: 'r1' })
    expect(startLaunch(undefined)).toEqual({ kind: 'starting', baselineRunId: null })
    expect(settleLaunch(started, false)).toEqual(NO_LAUNCH)
    expect(settleLaunch(started, true)).toEqual({ kind: 'refused', baselineRunId: 'r1' })
    expect(settleLaunch(NO_LAUNCH, true)).toEqual(NO_LAUNCH)
  })
})

describe('deriveCompactionView', () => {
  it('reads empty and none before any digest', () => {
    expect(view({ members: 0 })).toEqual({ kind: 'empty' })
    expect(view({})).toEqual({ kind: 'none' })
  })

  it('runs from the store record or from a press that has no record yet', () => {
    expect(view({ latestRun: { id: 'r', status: 'running' } })).toEqual({ kind: 'running' })
    expect(view({ launch: { kind: 'starting', baselineRunId: null } })).toEqual({ kind: 'running' })
    expect(view({
      launch: { kind: 'starting', baselineRunId: null },
      latestRun: { id: 'new', status: 'done' },
      versions: 1,
    })).toEqual({ kind: 'ready' })
  })

  it('shows a refusal with no run record until the store records a newer run', () => {
    const refused = { kind: 'refused', baselineRunId: 'old' } as const
    expect(view({ launch: refused, latestRun: { id: 'old', status: 'done' }, versions: 1 }))
      .toEqual({ kind: 'failed' })
    expect(view({ launch: refused, latestRun: { id: 'new', status: 'done' }, versions: 2 }))
      .toEqual({ kind: 'ready' })
  })

  it('a failed store run reads as failed with no local state, even with several versions', () => {
    expect(view({ latestRun: { id: 'r', status: 'failed' }, versions: 3 })).toEqual({ kind: 'failed' })
    expect(view({ latestRun: { id: 'r', status: 'failed' } })).toEqual({ kind: 'failed' })
  })

  it('a canceled run settles to its provisional version or to the kept versions', () => {
    expect(view({
      latestRun: { id: 'r', status: 'canceled' },
      versions: 1,
      chosen: { provisional: true, provisionalReason: 'canceled' },
    })).toEqual({ kind: 'provisional', reason: 'canceled' })
    expect(view({
      latestRun: { id: 'r', status: 'canceled' },
      versions: 2,
      chosen: { provisional: true, provisionalReason: 'canceled' },
    })).toEqual({ kind: 'ready' })
  })

  it('a lone provisional failed version reads as failed', () => {
    expect(view({ versions: 1, chosen: { provisional: true, provisionalReason: 'failed' } }))
      .toEqual({ kind: 'failed' })
  })

  it('a failed version reads as failed beside other versions too', () => {
    expect(view({ versions: 2, chosen: { provisional: true, provisionalReason: 'failed' } }))
      .toEqual({ kind: 'failed' })
  })

  it('running wins over an older failure', () => {
    expect(view({
      launch: { kind: 'starting', baselineRunId: 'r' },
      latestRun: { id: 'r', status: 'failed' },
    })).toEqual({ kind: 'running' })
  })
})
