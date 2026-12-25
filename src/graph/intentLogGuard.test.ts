import { describe, expect, it } from 'vitest'

const MUTATOR_PATTERN =
  /\bintentLog\s*\.\s*(push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin|concat)\s*\(/

const ASSIGN_PATTERN = /(?<!\b(?:const|let|var)\s{1,4})\bintentLog\s*=(?![=>])/

const APPEND_PATTERN = /\.\.\.[A-Za-z_$][\w$]*\.intentLog/

const STORE_APPEND_COUNT = 1

const PROPERTY_PATTERN = /\bintentLog\??:/
const PROPERTY_PINS: Record<string, number> = {
  './store.ts': 6,
  './save.ts': 1,
  './types.ts': 1,
  '../performance/browserInteraction.perf.ts': 2,
  '../performance/browserPerformanceRuntime.ts': 1,
  '../performance/dragEventStorm.perf.ts': 1,
  '../performance/resizePainterReplay.perf.ts': 3,
  '../performance/storePerformance.ts': 1,
  '../persistence/fixtures/profileFixtureCorpus.ts': 3,
  '../persistence/fixtures/profileLogicalProjectionFixture.ts': 2,
  '../persistence/profileIdeaIdentityRemap.ts': 1,
  '../persistence/profileAgentCommandPlan.ts': 1,
  '../persistence/profileGuiProjection.ts': 1,
}

const sources = import.meta.glob('../**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const nonTestSources = Object.entries(sources).filter(
  ([path]) => !/\.test\.(ts|tsx)$/.test(path),
)

const STORE_PATH = './store.ts'

function countMatches(source: string, pattern: RegExp): number {
  return source.match(new RegExp(pattern.source, 'g'))?.length ?? 0
}

describe('commit funnel bypass guard', () => {
  it('no source file mutates an intentLog array in place', () => {
    const offenders = nonTestSources
      .filter(([, source]) => MUTATOR_PATTERN.test(source))
      .map(([path]) => path)
    expect(offenders).toEqual([])
  })

  it('no source file assigns to an intentLog property', () => {
    const offenders = nonTestSources
      .filter(([, source]) => ASSIGN_PATTERN.test(source))
      .map(([path]) => path)
    expect(offenders).toEqual([])
  })

  it('no file outside store.ts appends to the Intent Log', () => {
    const offenders = nonTestSources
      .filter(([path]) => path !== STORE_PATH)
      .filter(([, source]) => APPEND_PATTERN.test(source))
      .map(([path]) => path)
    expect(offenders).toEqual([])
  })

  it('store.ts direct appends only ever decrease (migrate through commit(), then lower the pin)', () => {
    const [, store] = nonTestSources.find(([path]) => path === STORE_PATH) ?? []
    expect(store).toBeTruthy()
    expect(countMatches(store ?? '', APPEND_PATTERN)).toBe(STORE_APPEND_COUNT)
  })

  it('every intentLog property occurrence is accounted for, per file', () => {
    const actual: Record<string, number> = {}
    for (const [path, source] of nonTestSources) {
      const count = countMatches(source, PROPERTY_PATTERN)
      if (count > 0) actual[path] = count
    }
    expect(actual).toEqual(PROPERTY_PINS)
  })
})
