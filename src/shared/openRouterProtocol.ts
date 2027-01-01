import type { ReasoningEffort } from '../graph/types'

export type OpenRouterCompletionAsset = Readonly<{
  kind: 'image' | 'file'
  name: string
  mimeType: string
  dataUrl: string
}>

export type OpenRouterCompletionOptions = Readonly<{
  model: string
  reasoningEffort: ReasoningEffort
  systemPrompt: string
  roomRules?: string
  variationNote?: string
  purpose?: 'summary'
  assets?: readonly OpenRouterCompletionAsset[]
  temperature?: number
}>

type TextContentPart = { type: 'text'; text: string }
type ImageContentPart = { type: 'image_url'; image_url: { url: string } }
type FileContentPart = { type: 'file'; file: { filename: string; file_data: string } }
type ContentPart = TextContentPart | ImageContentPart | FileContentPart

export function buildOpenRouterCompletionBody(
  instruction: string,
  options: OpenRouterCompletionOptions,
): string {
  const content: string | ContentPart[] = options.assets?.length
    ? [
        { type: 'text', text: instruction },
        ...options.assets.map((asset): ImageContentPart | FileContentPart => (
          asset.kind === 'image'
            ? { type: 'image_url', image_url: { url: asset.dataUrl } }
            : { type: 'file', file: { filename: asset.name, file_data: asset.dataUrl } }
        )),
      ]
    : instruction

  const plugins = options.assets?.some((asset) => asset.kind === 'file')
    ? [{ id: 'file-parser', pdf: { engine: 'cloudflare-ai' } }]
    : undefined

  return JSON.stringify({
    model: options.model,
    stream: true,
    temperature: options.temperature,
    reasoning: { effort: options.reasoningEffort === 'veryHigh' ? 'xhigh' : options.reasoningEffort },
    ...(plugins ? { plugins } : {}),
    messages: [
      ...(options.purpose === 'summary' ? [] : [{ role: 'system', content: eidoSystemPrompt(options) }]),
      { role: 'user', content },
    ],
  })
}

export const EIDO_SYSTEM_PROMPT = [
  'You are thinking with the user on their whiteboard. When things conflict, follow this order: '
    + "Mods, Task, the user's standing guidance, Strong Cards, Light Cards.",
  'Mods are controls the user sets by hand to shape your answer. Users name and scale them in their own words, '
    + 'so read for intent and blend them. They can change at any time. '
    + 'Only the most recent Mods are current; older replies may reflect old settings.',
  'Strong Cards are the main material. Light Cards are background to borrow from, not requirements. '
    + 'Avoid Cards are directions already ruled out.',
  'Do not mention Mods, Cards or their strength in your reply unless the user does.',
].join('\n\n')

export function eidoSystemPrompt(
  options: Pick<OpenRouterCompletionOptions, 'systemPrompt' | 'roomRules' | 'variationNote'>,
): string {
  const guidance = options.systemPrompt.trim()
  return [
    EIDO_SYSTEM_PROMPT,
    options.roomRules?.trim(),
    guidance ? `The user's standing guidance:\n${guidance}` : '',
    options.variationNote?.trim(),
  ].filter(Boolean).join('\n\n')
}
