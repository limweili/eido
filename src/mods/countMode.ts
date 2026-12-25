import type { CountMode, Mod } from './model'
import { countModCap, normalizeTreatmentOverride } from './prompt'

export function setCountMode(mod: Mod<'count'>, mode: CountMode): boolean {
  if (mod.state.mode === mode) return false
  const oldCap = countModCap(mod)
  mod.state.mode = mode
  const newCap = countModCap(mod)
  for (const item of mod.state.items) {
    item.n = Math.max(0, Math.min(newCap, Math.round(item.n / oldCap * newCap)))
  }
  mod.treatOverride = normalizeTreatmentOverride(mod, mod.treatOverride ?? '')
  return true
}

export type CountShareMemory = Map<string, number>

export function setCountScale(
  mod: Mod<'count'>,
  steps: number,
  memory: CountShareMemory = new Map(),
): boolean {
  if (mod.state.steps === steps) return false
  const oldCap = countModCap(mod)
  mod.state.steps = steps
  const newCap = countModCap(mod)
  const rescale = mod.state.mode === 'percent'
  for (const item of mod.state.items) {
    let n = item.n
    if (rescale) {
      const remembered = memory.get(item.id)
      const share = remembered !== undefined && Math.round(remembered * oldCap) === item.n
        ? remembered
        : item.n / oldCap
      memory.set(item.id, share)
      n = Math.round(share * newCap)
    }
    item.n = Math.max(0, Math.min(newCap, n))
  }
  mod.treatOverride = normalizeTreatmentOverride(mod, mod.treatOverride ?? '')
  return true
}
