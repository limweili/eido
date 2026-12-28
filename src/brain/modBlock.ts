import { sentSentences, type ModContext } from '../mods/prompt'
import { oneLine } from './modScope'

export const MODS_REPLACE_EARLIER = 'These replace all earlier Mods.'

export function renderModBlockEntry(context: ModContext): string {
  const sentences = sentSentences(context)
  if (!sentences.length) return ''
  return [
    `### ${oneLine(context.title) || 'Mod'}${context.scope ? ` (only for how you use ${context.scope})` : ''}`,
    `How to read it: ${oneLine(context.treatment)}`,
    ...sentences.map(({ text }) => `- ${oneLine(text)}`),
  ].join('\n')
}

export function renderModsBlock(contexts: readonly ModContext[], replacesEarlier = false): string | undefined {
  const entries = contexts.map(renderModBlockEntry).filter(Boolean)
  return entries.length ? [replacesEarlier ? `## MODS\n${MODS_REPLACE_EARLIER}` : '## MODS', ...entries].join('\n\n') : undefined
}
