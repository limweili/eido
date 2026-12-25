import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useGraph } from '../graph/store'
import type { Card } from '../graph/types'
import { ensureCompactionSummaries } from './contextCompaction'
import type { CompletionStream } from './runEngine'

const note = (id: string): Card => ({
  id, kind: 'note', blocks: [{ id: `${id}-b`, text: `Words of ${id}` }], position: { x: 0, y: 0 },
})

beforeEach(() => {
  useGraph.setState({
    cards: [note('one'), note('two')],
    connections: [], outputs: [], runs: [], compactionSummaries: [], currentIdeaId: null,
    settings: { apiKey: 'test-key', model: 'default/model', models: ['default/model'], reasoningEffort: 'medium' },
  })
})

describe('ensureCompactionSummaries', () => {
  it('skips a card summary that the Board refuses and still writes the next one', async () => {
    const record = vi.fn(useGraph.getState().recordCompactionSummary)
      .mockImplementationOnce(() => { throw new Error('refused') })
    useGraph.setState({ recordCompactionSummary: record })
    const stream: CompletionStream = async (_text, options) => {
      options.onChunk('Short')
      return 'Short'
    }
    const summaries = await ensureCompactionSummaries({ one: 'Long one', two: 'Long two' }, { stream })
    expect([...summaries]).toEqual([['two', 'Short']])
    expect(record).toHaveBeenCalledTimes(2)
  })
})
