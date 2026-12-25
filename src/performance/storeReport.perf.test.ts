import { describe, expect, it } from 'vitest'
import { measureStorePerformance, slowestStoreOperations, STORE_PERFORMANCE_CASES, storeResultRows } from './storePerformance'

const LARGE_BUDGET_MS: Record<string, number> = {
  setCardText: 11,
  appendVersionText: 8,
  appendTranscriptChunk: 7,
  moveCard: 17,
  moveGroup: 17,
  addConnection: 12,
  deleteConnection: 14,
  addCard: 31,
  deleteCard: 32,
  beginRun: 12,
  undo: 14,
  redo: 14,
}

describe('store operation performance report', () => {
  it(
    'reports baseline timings for high-risk Board store operations',
    () => {
      const results = STORE_PERFORMANCE_CASES.map(measureStorePerformance)

      expect(results).toHaveLength(STORE_PERFORMANCE_CASES.length)
      for (const result of results) {
        expect(result.measurements.map((measurement) => measurement.operation)).toEqual([
          'setCardText',
          'appendVersionText',
          'appendTranscriptChunk',
          'moveCard',
          'moveGroup',
          'addConnection',
          'deleteConnection',
          'addCard',
          'deleteCard',
          'beginRun',
          'undo',
          'redo',
        ])
      }

      console.log('\nStore operation performance report')
      console.table(storeResultRows(results))
      console.log('\nSlowest store operations')
      console.table(slowestStoreOperations(results))

      const large = results.find((result) => result.caseName === 'large')
      expect(large).toBeDefined()
      for (const measurement of large!.measurements) {
        const budget = LARGE_BUDGET_MS[measurement.operation]
        expect(budget, `no budget declared for ${measurement.operation}`).toBeDefined()
        expect(
          measurement.ms,
          `large-board ${measurement.operation} took ${measurement.ms.toFixed(2)}ms \u2014 budget ${budget}ms`,
        ).toBeLessThanOrEqual(budget)
      }

      for (const [caseName, ceiling] of [['smoke', 1], ['medium', 5]] as const) {
        const result = results.find((entry) => entry.caseName === caseName)
        expect(result, `missing ${caseName} fixture`).toBeDefined()
        for (const measurement of result!.measurements) {
          expect(
            measurement.ms,
            `${caseName}-board ${measurement.operation} took ${measurement.ms.toFixed(2)}ms \u2014 ceiling ${ceiling}ms`,
          ).toBeLessThanOrEqual(ceiling)
        }
      }
    },
    120_000,
  )
})
