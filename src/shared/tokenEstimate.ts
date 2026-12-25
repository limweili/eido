export function estimateTokens(text: string): number {
  let printable = 0
  let other = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0x20 && code <= 0x7e) printable += 1
    else other += 1
  }
  return Math.ceil(printable / 4) + other
}
