import { describe, expect, it } from 'vitest'
import { filterLaneHolds, minFilterBetweenSpan, nextFilterMode, settleFilterBand } from './filterBand'

describe('the Filter band rule', () => {
  it('needs one stop of width when stepped and 5% when smooth', () => {
    expect(minFilterBetweenSpan(4)).toBe(25)
    expect(minFilterBetweenSpan(10)).toBe(10)
    expect(minFilterBetweenSpan(0)).toBe(5)
  })

  it('rejects a zero-width between band and accepts float-snapped thirds', () => {
    expect(filterLaneHolds({ mode: 'between', lo: 75, hi: 75 }, 4)).toBe(false)
    expect(filterLaneHolds({ mode: 'between', lo: 50, hi: 60 }, 4)).toBe(false)
    expect(filterLaneHolds({ mode: 'between', lo: 50, hi: 75 }, 4)).toBe(true)
    expect(filterLaneHolds({ mode: 'between', lo: 100 / 3, hi: 200 / 3 }, 3)).toBe(true)
    expect(filterLaneHolds({ mode: 'between', lo: 40, hi: 44 }, 0)).toBe(false)
    expect(filterLaneHolds({ mode: 'no-more-than', lo: 0, hi: 0 }, 4)).toBe(true)
    expect(filterLaneHolds({ mode: 'at-least', lo: 100, hi: 100 }, 4)).toBe(true)
  })

  it('widens a collapsed band from the held end and slides it inside 0..100', () => {
    expect(settleFilterBand('between', 75, 75, 4, 'lo')).toEqual({ lo: 75, hi: 100 })
    expect(settleFilterBand('between', 100, 100, 4, 'lo')).toEqual({ lo: 75, hi: 100 })
    expect(settleFilterBand('between', 50, 50, 4, 'hi')).toEqual({ lo: 25, hi: 50 })
    expect(settleFilterBand('between', 0, 0, 4, 'hi')).toEqual({ lo: 0, hi: 25 })
    expect(settleFilterBand('between', 98, 99, 0, 'lo')).toEqual({ lo: 95, hi: 100 })
    expect(settleFilterBand('between', 60, 40, 0)).toEqual({ lo: 40, hi: 60 })
  })

  it('pins the fixed end of the one-sided modes', () => {
    expect(settleFilterBand('no-more-than', 40, 63, 4)).toEqual({ lo: 0, hi: 75 })
    expect(settleFilterBand('at-least', 63, 80, 4)).toEqual({ lo: 75, hi: 100 })
  })

  it('carries the threshold across the mode cycle and never opens a spike', () => {
    expect(nextFilterMode({ mode: 'no-more-than', lo: 0, hi: 50 }, 4)).toEqual({ mode: 'at-least', lo: 50, hi: 100 })
    expect(nextFilterMode({ mode: 'at-least', lo: 100, hi: 100 }, 4)).toEqual({ mode: 'between', lo: 75, hi: 100 })
    expect(nextFilterMode({ mode: 'at-least', lo: 25, hi: 100 }, 4)).toEqual({ mode: 'between', lo: 25, hi: 100 })
    expect(nextFilterMode({ mode: 'between', lo: 25, hi: 50 }, 4)).toEqual({ mode: 'no-more-than', lo: 0, hi: 50 })
    const fromZero = nextFilterMode(nextFilterMode({ mode: 'no-more-than', lo: 0, hi: 0 }, 0), 0)
    expect(fromZero).toEqual({ mode: 'between', lo: 0, hi: 100 })
  })
})
