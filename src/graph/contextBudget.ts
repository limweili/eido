import type { CompactionMode } from './types'

export const COMPACTION_TARGET_CHARS = 600

export type BudgetEntryInput = {
  cardId: string
  strength: 'strong' | 'weak'
  orderIndex: number
  fullTokens: number
  compactTokens: number
}

export type ContextBudgetPlan = {
  budgetTokens: number
  estimatedTokens: number
  finalTokens: number
  compact: string[]
  drop: string[]
}

function trimOrder(entries: BudgetEntryInput[]): BudgetEntryInput[] {
  return [...entries].sort((a, b) => {
    if (a.strength !== b.strength) return a.strength === 'weak' ? -1 : 1
    if (a.orderIndex !== b.orderIndex) return b.orderIndex - a.orderIndex
    return a.cardId < b.cardId ? -1 : 1
  })
}

export function planContextBudget(
  entries: BudgetEntryInput[],
  fixedTokens: number,
  budgetTokens: number,
  mode: CompactionMode,
): ContextBudgetPlan {
  const compact: string[] = []
  const drop: string[] = []
  let total = fixedTokens + entries.reduce((sum, entry) => sum + entry.fullTokens, 0)
  const estimatedTokens = total
  const order = trimOrder(entries)

  if (mode === 'eager') {
    for (const entry of order) {
      if (entry.strength !== 'weak') continue
      compact.push(entry.cardId)
      total -= entry.fullTokens - entry.compactTokens
    }
  }

  if (mode !== 'never') {
    for (const entry of order) {
      if (total <= budgetTokens) break
      if (compact.includes(entry.cardId)) continue
      compact.push(entry.cardId)
      total -= entry.fullTokens - entry.compactTokens
    }
  }

  for (const entry of order) {
    if (total <= budgetTokens) break
    drop.push(entry.cardId)
    total -= compact.includes(entry.cardId) ? entry.compactTokens : entry.fullTokens
  }

  const compactKept = compact.filter((cardId) => !drop.includes(cardId))

  return {
    budgetTokens,
    estimatedTokens,
    finalTokens: total,
    compact: compactKept,
    drop,
  }
}
