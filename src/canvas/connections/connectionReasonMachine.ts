export type ReasonDraft =
  | { kind: 'clean'; baseline: string }
  | { kind: 'dirty'; baseline: string; text: string }

export type ReasonEvent =
  | { type: 'type'; text: string }
  | { type: 'committed'; value: string }
  | { type: 'storeChanged'; value: string }

export function initialReasonDraft(value: string): ReasonDraft {
  return { kind: 'clean', baseline: value }
}

export function reasonTransition(s: ReasonDraft, e: ReasonEvent): ReasonDraft {
  switch (e.type) {
    case 'type':
      return e.text === s.baseline
        ? { kind: 'clean', baseline: s.baseline }
        : { kind: 'dirty', baseline: s.baseline, text: e.text }
    case 'committed':
      return { kind: 'clean', baseline: e.value }
    case 'storeChanged':
      if (e.value === s.baseline) return s
      return { kind: 'clean', baseline: e.value }
    default: {
      const never: never = e
      return never
    }
  }
}

export function reasonText(s: ReasonDraft): string {
  return s.kind === 'dirty' ? s.text : s.baseline
}

export function reasonToCommit(s: ReasonDraft, storeValue: string): string | null {
  if (s.kind !== 'dirty') return null
  if (storeValue !== s.baseline) return null
  return s.text
}
