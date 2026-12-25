export type TextRange = {
  start: number
  end: number
}

type NormalizedText = {
  normalized: string
  rawIndexAt: number[]
}

function normalizeWithMap(raw: string): NormalizedText {
  let normalized = ''
  const rawIndexAt: number[] = []
  let pendingSpace = false

  for (let i = 0; i < raw.length; i += 1) {
    const char = raw[i]
    if (/\s/.test(char)) {
      if (normalized.length > 0) pendingSpace = true
      continue
    }
    if (pendingSpace) {
      normalized += ' '
      rawIndexAt.push(i)
      pendingSpace = false
    }
    normalized += char
    rawIndexAt.push(i)
  }

  return { normalized, rawIndexAt }
}

export function normalizeMatchText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

export function findNthMatch(raw: string, needle: string, occurrence: number): TextRange | null {
  const target = normalizeMatchText(needle)
  if (!target || occurrence < 0) return null

  const { normalized, rawIndexAt } = normalizeWithMap(raw)
  let from = 0
  for (let found = 0; ; found += 1) {
    const at = normalized.indexOf(target, from)
    if (at === -1) return null
    if (found === occurrence) {
      return { start: rawIndexAt[at], end: rawIndexAt[at + target.length - 1] + 1 }
    }
    from = at + 1
  }
}

export function countMatchesBefore(raw: string, needle: string, rawIndex: number): number {
  const target = normalizeMatchText(needle)
  if (!target) return 0

  const { normalized, rawIndexAt } = normalizeWithMap(raw)
  let count = 0
  let from = 0
  for (;;) {
    const at = normalized.indexOf(target, from)
    if (at === -1 || rawIndexAt[at] >= rawIndex) return count
    count += 1
    from = at + 1
  }
}
