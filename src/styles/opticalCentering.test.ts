import { readFileSync, readdirSync } from 'node:fs'
import postcss, { type Rule } from 'postcss'
import { describe, expect, it } from 'vitest'
// @ts-expect-error
import { scanCssOpticalCentering } from '../../scripts/ci/design-system-drift.mjs'

const sheets = readdirSync('src/styles').filter(name => name.endsWith('.css')).sort().map(name => {
  const path = `src/styles/${name}`
  return { path, root: postcss.parse(readFileSync(path, 'utf8'), { from: path }) }
})

const rules = new Map<string, Rule[]>()
for (const { root } of sheets) {
  root.walkRules(rule => {
    for (const selector of rule.selectors) {
      const key = selector.replace(/\s+/g, ' ')
      const matches = rules.get(key) ?? []
      matches.push(rule)
      rules.set(key, matches)
    }
  })
}

function expectDeclaration(selector: string, property: string, expected: string) {
  const matches = rules.get(selector) ?? []
  const declarations = matches.flatMap(rule => rule.nodes.filter(node =>
    node.type === 'decl' && node.prop === property,
  ))
  const label = `${selector} ${property}`
  expect(declarations.some(node => node.parent?.parent?.type === 'root'), label).toBe(true)
  for (const node of declarations) {
    if (node.type === 'decl') expect(node.value, `${label} at line ${node.source?.start?.line}`).toBe(expected)
  }
}

const centered = [
  '.e-button',
  '.e-segmented__option',
  '.e-chip',
  '.e-badge',
  '.e-model-picker__tab',
  '.e-model-picker__foot-action',
  '.ver-chip',
  '.mod-face--count .count-mode',
  '.mod-face--count .i-count-step',
  '.mod-face--filter .e-chip-key',
  '.e-stepper button',
  '.playback-asset-count',
]

const rows = [
  '.mod-face--select :is(.i-seg-cell, .i-stack-row)',
  '.mod-library-row',
  '.connection-pill',
]

describe('symmetric optical centering', () => {
  it.each([
    ...centered.filter(selector => selector !== '.e-button'),
    '.e-button:not(.e-icon-button)',
    '.e-tooltip',
    '.e-picker--compact',
    '.e-context-row-boundary span',
    '.mod-face--radar .rd-lbl',
    '.settings-nav button strong',
    ...rows,
  ])('%s uses a unit line height', selector => {
    expectDeclaration(selector, 'line-height', '1')
  })

  it.each([
    '.e-picker',
    '.e-picker__option',
    '.e-menu__item',
    '.idea-pill span',
    '.dock-menu button',
    '.e-acc-head',
    '.connection-popover .line-swatch',
    '.tag-menu-create-chip',
    '.web-source-chip',
  ])('%s keeps mixed-case text at 1.2', selector => {
    expectDeclaration(selector, 'line-height', '1.2')
  })

  it.each([...centered, '.e-tooltip', ...rows])('%s centers its contents vertically', selector => {
    const block = rows.includes(selector) || selector === '.e-tooltip'
    expectDeclaration(selector, 'display', block ? 'flex' : 'inline-flex')
    expectDeclaration(selector, 'align-items', 'center')
    if (centered.includes(selector) || selector === '.e-tooltip') {
      expectDeclaration(selector, 'justify-content', 'center')
    }
  })

  it.each(sheets)('$path keeps control padding symmetric and uppercase line heights tight', ({ path, root }) => {
    expect(scanCssOpticalCentering(path, root)).toEqual([])
  })
})
