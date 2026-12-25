import { expect, it } from 'vitest'

it('keeps no inline result-card scan in the split store files', () => {
  const sources = import.meta.glob(['./*.ts', '!./*.test.ts'], {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>

  expect(Object.keys(sources)).toEqual(expect.arrayContaining(['./runs.ts', './conversationRuns.ts']))
  const scanning = Object.keys(sources).filter((file) => (
    /kind === 'result'|cardsByKind\('result'\)\.find\(/.test(sources[file])
  ))
  expect(scanning).toEqual([])
})
