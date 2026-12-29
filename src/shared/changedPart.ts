const wholeCharacters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
export const charactersOf = (text: string) => Array.from(wholeCharacters.segment(text), ({ segment }) => segment)

export function changedPart(before: readonly string[], after: readonly string[]) {
  const shortest = Math.min(before.length, after.length)
  let from = 0
  while (from < shortest && before[from] === after[from]) from += 1
  let sameAtEnd = 0
  while (sameAtEnd < shortest - from
    && before[before.length - 1 - sameAtEnd] === after[after.length - 1 - sameAtEnd]) sameAtEnd += 1
  const end = after.length - sameAtEnd
  return {
    from,
    to: before.length - sameAtEnd,
    textBefore: after.slice(0, from).join(''),
    text: after.slice(from, end).join(''),
    textAfter: after.slice(end).join(''),
  }
}
