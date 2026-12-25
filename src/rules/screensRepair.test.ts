import { readFileSync } from 'node:fs'
import postcss from 'postcss'
import { expect, it } from 'vitest'

it('lets a person scroll to every saved copy and button on the repair screen', () => {
  const used = readFileSync('src/App.tsx', 'utf8')
  const sheet = postcss.parse(readFileSync('src/styles/030-empty-state.css', 'utf8'))
  const style: Record<string, string> = {}
  sheet.walkRules('.empty--recovery', rule => rule.walkDecls(({ prop, value }) => { style[prop] = value }))

  expect(used).toContain('empty--recovery')
  expect(style).toMatchObject({
    'overflow-y': 'auto',
    'pointer-events': 'auto',
    'justify-content': 'safe center',
  })
})
