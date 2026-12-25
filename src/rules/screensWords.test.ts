import { expect, it } from 'vitest'
import { buildOpenRouterCompletionBody } from '../shared/openRouterProtocol'
import { words } from '../shared/words'

it('never tells the model which app is asking, so an answer cannot repeat it', () => {
  const body = JSON.parse(buildOpenRouterCompletionBody('Compare two tea shops.', {
    model: 'vendor/model',
    reasoningEffort: 'medium',
    systemPrompt: '',
    variationNote: 'Offer a different direction.',
  })) as { messages: { role: string; content: string }[] }
  const guidance = body.messages.filter(message => message.role === 'system')

  expect(guidance).toHaveLength(1)
  expect(guidance[0]!.content).not.toMatch(/\b(?:eido|apps?|boards?|cards?|canvas)\b/i)
})

it('speaks to people without the words that only describe the code', () => {
  const internal = /\b(?:nodes?|edges?|graphs?|compilers?|executions?|persistence)\b/i
  const found = Object.entries(words).filter(([, text]) => internal.test(text))

  expect(found).toEqual([])
})
