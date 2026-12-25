exports.flatten = (functions, shift = 0) => {
  const edges = functions.flatMap(({ ranges }) => ranges).filter(({ startOffset, endOffset }) => endOffset > startOffset)
    .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset)
  const open = []
  const reached = []
  let at = 0
  const upTo = (end) => {
    if (end > at && open.at(-1)?.count > 0) {
      const last = reached.at(-1)
      if (last?.[1] === at - shift) last[1] = end - shift; else reached.push([Math.max(0, at - shift), end - shift])
    }
    at = Math.max(at, end)
  }
  for (const range of edges) {
    while (open.length && open.at(-1).endOffset <= range.startOffset) { upTo(open.at(-1).endOffset); open.pop() }
    upTo(range.startOffset)
    open.push(range)
  }
  while (open.length) { upTo(open.at(-1).endOffset); open.pop() }
  return reached
}
