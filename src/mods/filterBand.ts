import type { FilterLane, FilterMode } from './model'
import { snap } from './prompt'

const SPAN_EPSILON = 1e-9

export function minFilterBetweenSpan(steps: number): number {
  return steps >= 2 ? 100 / steps : 5
}

export function filterLaneHolds(lane: Pick<FilterLane, 'mode' | 'lo' | 'hi'>, steps: number): boolean {
  if (!(lane.lo <= lane.hi)) return false
  if (lane.mode === 'no-more-than') return lane.lo === 0
  if (lane.mode === 'at-least') return lane.hi === 100
  return lane.hi - lane.lo >= minFilterBetweenSpan(steps) - SPAN_EPSILON
}

export function settleFilterBand(
  mode: FilterMode,
  lo: number,
  hi: number,
  steps: number,
  hold: 'lo' | 'hi' = 'lo',
): Readonly<{ lo: number; hi: number }> {
  const finite = (value: number, fallback: number) => (Number.isFinite(value) ? value : fallback)
  let low = snap(finite(lo, 0), steps)
  let high = snap(finite(hi, 100), steps)
  if (mode === 'no-more-than') return { lo: 0, hi: high }
  if (mode === 'at-least') return { lo: low, hi: 100 }
  if (low > high) [low, high] = [high, low]
  const span = minFilterBetweenSpan(steps)
  if (high - low >= span - SPAN_EPSILON) return { lo: low, hi: high }
  if (hold === 'lo') {
    high = snap(low + span, steps)
    if (high - low < span - SPAN_EPSILON || low + span > 100 + SPAN_EPSILON) {
      high = 100
      low = snap(100 - span, steps)
    }
  } else {
    low = snap(high - span, steps)
    if (high - low < span - SPAN_EPSILON || high - span < -SPAN_EPSILON) {
      low = 0
      high = snap(span, steps)
    }
  }
  return { lo: low, hi: high }
}

export function nextFilterMode(
  lane: Pick<FilterLane, 'mode' | 'lo' | 'hi'>,
  steps: number,
): Readonly<{ mode: FilterMode; lo: number; hi: number }> {
  if (lane.mode === 'no-more-than') {
    return { mode: 'at-least', ...settleFilterBand('at-least', lane.hi, 100, steps) }
  }
  if (lane.mode === 'at-least') {
    return { mode: 'between', ...settleFilterBand('between', lane.lo, 100, steps, 'lo') }
  }
  return { mode: 'no-more-than', ...settleFilterBand('no-more-than', 0, lane.hi, steps) }
}
