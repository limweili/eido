import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Card, IntentLogEvent } from './types'
import { useGraph } from './store'

function normalizeLog(log: IntentLogEvent[]): unknown {
  const raw = JSON.stringify(log, null, 2)

  const idRe = /"([a-z]+_[A-Za-z0-9_-]{8})"/g
  const prefixCounters = new Map<string, number>()
  const idAliases = new Map<string, string>()

  let m: RegExpExecArray | null
  while ((m = idRe.exec(raw)) !== null) {
    const full = m[1]
    if (!idAliases.has(full)) {
      const prefix = full.slice(0, full.indexOf('_'))
      const n = (prefixCounters.get(prefix) ?? 0) + 1
      prefixCounters.set(prefix, n)
      idAliases.set(full, `${prefix}_${String(n).padStart(3, '0')}`)
    }
  }

  const tsRe = /"(\d{4}-\d{2}-\d{2}T[^"]+)"/g
  const tsAliases = new Map<string, string>()
  let tsCount = 0
  while ((m = tsRe.exec(raw)) !== null) {
    const ts = m[1]
    if (!tsAliases.has(ts)) tsAliases.set(ts, `T${tsCount++}`)
  }

  let result = raw
  for (const [id, alias] of idAliases) result = result.split(`"${id}"`).join(`"${alias}"`)
  for (const [ts, alias] of tsAliases) result = result.split(`"${ts}"`).join(`"${alias}"`)

  return JSON.parse(result)
}

function card(id: string, kind: Card['kind'], position = { x: 100, y: 100 }): Card {
  return {
    id,
    kind,
    blocks: [{ id: `${id}-blk`, text: '' }],
    position,
  }
}

function resetStore() {
  useGraph.setState({
    cards: [],
    connections: [],
    outputs: [],
    runs: [],
    intentLog: [],
    selection: null,
    selectedCardIds: [],
    undoStack: [],
    redoStack: [],
    saveState: 'saved',
    hydrated: false,
    currentIdeaId: null,
    keyPromptOpen: false,
    ideaManagerOpen: false,
  })
}

const RICH_COMPILED = {
  text: 'Characterization test instruction with rich context.',
  model: 'claude-test',
  usedCardIds: ['ask-1', 'note-1', 'note-2'] as string[],
  usedConnectionIds: ['conn-n1-ask', 'conn-n2-ask'] as string[],
  usedGroupDigests: [{ groupCardId: 'group-1', versionId: 'gd-ver-1', connectionId: 'conn-grp-ask' }],
  modIds: ['mod-1'] as string[],
  appliedMods: [{ modCardId: 'mod-1', controlValues: { novelty: 7 } as Record<string, unknown>, appliedInstructions: ['Be creative.'] }],
  contextBudget: {
    budgetTokens: 4000,
    estimatedTokens: 3500,
    finalTokens: 3500,
    compactedCardIds: [] as string[],
    droppedCardIds: [] as string[],
    mode: 'when-needed' as const,
  },
}

const LEAN_COMPILED = {
  text: 'Characterization test instruction.',
  model: 'claude-test',
  usedCardIds: ['ask-1'] as string[],
  usedConnectionIds: [] as string[],
  modIds: [] as string[],
  appliedMods: [] as [],
}

describe('Intent Log characterization - byte-stable snapshots', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    resetStore()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('scenario 1 - representative run end-to-end', () => {
    useGraph.setState({
      cards: [
        card('ask-1', 'askAi'),
        card('note-1', 'note'),
        card('note-2', 'note'),
      ],
    })

    const { runId, versionId } = useGraph.getState().beginRun('ask-1', RICH_COMPILED)

    useGraph.getState().appendVersionText(versionId, 'Hello world')

    vi.advanceTimersByTime(100)

    useGraph.getState().finishRun(runId)

    expect(normalizeLog(useGraph.getState().intentLog)).toMatchSnapshot()
  })

  it('scenario 2 - cancel mid-stream', () => {
    useGraph.setState({ cards: [card('ask-2', 'askAi')] })

    const compiled = { ...LEAN_COMPILED, usedCardIds: ['ask-2'] as string[] }
    const { runId, versionId } = useGraph.getState().beginRun('ask-2', compiled)

    useGraph.getState().appendVersionText(versionId, 'Partial...')

    vi.advanceTimersByTime(100)

    useGraph.getState().cancelRun(runId)

    expect(normalizeLog(useGraph.getState().intentLog)).toMatchSnapshot()
  })

  it('scenario 3 - no-op structural update emits nothing', () => {
    useGraph.setState({ cards: [card('note-1', 'note', { x: 50, y: 50 })] })

    useGraph.getState().moveCard('note-1', { x: 50, y: 50 })

    expect(useGraph.getState().intentLog).toHaveLength(0)
    expect(useGraph.getState().undoStack).toHaveLength(0)
  })

  it('scenario 4 - chained run (two runs on same card)', () => {
    useGraph.setState({ cards: [card('ask-1', 'askAi')] })

    const { runId: runId1 } = useGraph.getState().beginRun('ask-1', LEAN_COMPILED)

    vi.advanceTimersByTime(100)
    useGraph.getState().finishRun(runId1)

    vi.advanceTimersByTime(100)
    const { runId: runId2 } = useGraph.getState().beginRun('ask-1', LEAN_COMPILED)

    vi.advanceTimersByTime(100)
    useGraph.getState().finishRun(runId2)

    expect(normalizeLog(useGraph.getState().intentLog)).toMatchSnapshot()
  })

  it('scenario 5 - undo/redo does not mutate the Intent Log', () => {
    useGraph.setState({ cards: [card('note-1', 'note', { x: 0, y: 0 })] })

    useGraph.getState().moveCard('note-1', { x: 200, y: 200 })

    const logBaseline = structuredClone(useGraph.getState().intentLog)
    expect(logBaseline).toHaveLength(1)
    expect(logBaseline[0].type).toBe('card.moved')

    useGraph.getState().undo()
    expect(useGraph.getState().intentLog).toHaveLength(1)
    expect(useGraph.getState().intentLog).toStrictEqual(logBaseline)
    expect(useGraph.getState().cards.find((c) => c.id === 'note-1')?.position).toEqual({ x: 0, y: 0 })

    useGraph.getState().redo()
    expect(useGraph.getState().intentLog).toHaveLength(1)
    expect(useGraph.getState().intentLog).toStrictEqual(logBaseline)
    expect(useGraph.getState().cards.find((c) => c.id === 'note-1')?.position).toEqual({ x: 200, y: 200 })

    expect(normalizeLog(useGraph.getState().intentLog)).toMatchSnapshot()
  })
})
