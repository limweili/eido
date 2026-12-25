const MIN_SAMPLE_TOKENS = 1_000

const MIN_RATIO = 0.5
const MAX_RATIO = 3

const ratios = new Map<string, number>()

export function recordTokenCalibration(model: string, estimated: number, actual: number): void {
  if (!model) return
  if (!Number.isFinite(estimated) || estimated < MIN_SAMPLE_TOKENS) return
  if (!Number.isFinite(actual) || actual <= 0) return
  const ratio = actual / estimated
  if (ratio < MIN_RATIO || ratio > MAX_RATIO) return
  ratios.set(model, ratio)
}

export function calibratedTokens(model: string, estimated: number): number {
  const ratio = ratios.get(model)
  return ratio ? Math.ceil(estimated * ratio) : estimated
}

export function resetTokenCalibrationForTests(): void {
  ratios.clear()
}
