import { describe, expect, it } from 'vitest'

const CARD_KIND_COMPARISON = /kind\s*(===|!==)\s*'(note|askAi|result|mod|group|conversation|title)'/

const WHOLE_FILES = import.meta.glob(
  [
    '../graph/contextQuery.ts',
    '../graph/resultRouting.ts',
    '../brain/compiler.ts',
    '../brain/conversationCompiler.ts',
    '../canvas/connections/ConnectionEdge.tsx',
  ],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>

const STORE = import.meta.glob('../graph/store.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

describe('connection behavior branches only inside the contract registry', () => {
  it('covers every scoped consumer file', () => {
    expect(Object.keys(WHOLE_FILES)).toHaveLength(5)
    expect(Object.keys(STORE)).toHaveLength(1)
  })

  it.each(Object.entries(WHOLE_FILES))('%s has no direct card-kind comparison', (_file, text) => {
    expect(text).not.toMatch(CARD_KIND_COMPARISON)
  })

  it('the store connection actions have no direct card-kind comparison', () => {
    const text = Object.values(STORE)[0]!
    const start = text.indexOf('    addConnection: (')
    const end = text.indexOf('    ...createUndoActions(')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    expect(text.slice(start, end)).not.toMatch(CARD_KIND_COMPARISON)
  })
})
