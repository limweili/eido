const WINDOW = 40_000
const CHECK_EVERY = 2_000
const SAMPLE = 400
const LONGEST_UNIT = 2_000

export function createRepeatGuard() {
  let tail = ''
  let unchecked = 0
  return (delta: string) => {
    tail = (tail + delta).slice(-WINDOW)
    unchecked += delta.length
    if (tail.length < WINDOW || unchecked < CHECK_EVERY) return false
    unchecked = 0
    const last = WINDOW - SAMPLE
    const unit = last - tail.lastIndexOf(tail.slice(last), last - 1)
    return unit <= LONGEST_UNIT && tail.slice(unit) === tail.slice(0, -unit)
  }
}
