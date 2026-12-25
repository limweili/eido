const PASSIVE_MARKDOWN_PREVIEW_CHARS = 1200

export function markdownPreviewText(text: string, expanded: boolean, hasExplicitHeight = false): string {
  if (expanded || hasExplicitHeight || text.length <= PASSIVE_MARKDOWN_PREVIEW_CHARS) return text
  return `${text.slice(0, PASSIVE_MARKDOWN_PREVIEW_CHARS).trimEnd()}\n\n...`
}
