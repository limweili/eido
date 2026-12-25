import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import * as bundled from './highlightSymbols'

it('has every value the highlight syntax package reads, as the library defines it', async () => {
  const source = readFileSync('node_modules/micromark-extension-highlight-mark/lib/index.js', 'utf8')
  expect(source).toContain('import { codes, constants, types } from "micromark-util-symbol"')
  const used = [...source.matchAll(/\b(codes|constants|types)\.(\w+)/g)].map(match => match[1] + '.' + match[2])
  const ours = Object.entries(bundled).flatMap(([group, values]) => Object.keys(values).map(key => group + '.' + key))
  expect([...new Set(used)].sort()).toEqual(ours.sort())

  const library = await import('micromark-util-symbol' as string)
  for (const [group, values] of Object.entries(bundled)) expect(library[group], group).toMatchObject(values)
})
