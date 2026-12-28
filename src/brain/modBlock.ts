import { sentSentences, type ModContext } from '../mods/prompt'

export function renderModBlockEntry(context: ModContext): string {
  const sentences = sentSentences(context)
  if (!sentences.length) return ''
  return [
    `### ${context.title.trim() || 'Mod'}${context.scope ? ` (only for how you use ${context.scope})` : ''}`,
    `How to read it: ${context.treatment}`,
    ...sentences.map(({ text }) => `- ${text}`),
  ].join('\n')
}

export function renderModsBlock(contexts: readonly ModContext[]): string | undefined {
  const entries = contexts.map(renderModBlockEntry).filter(Boolean)
  return entries.length ? ['## MODS', ...entries].join('\n\n') : undefined
}
