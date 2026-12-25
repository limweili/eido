import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync('src/styles/090-dock.css', 'utf8')

describe('bottom dock design-system stylesheet', () => {
  it('uses machined semantic surfaces for the stationary dock and attached tray', () => {
    expect(css).toMatch(
      /\.canvas-toolbox\s*\{[^}]*background:\s*var\(--e-surface-panel\);[^}]*border:\s*1px solid var\(--e-line-strong\);[^}]*border-radius:\s*var\(--e-r-well\);[^}]*box-shadow:\s*none;/s,
    )
    expect(css).toMatch(
      /\.dock-context-tray\s*\{[^}]*background:\s*var\(--e-surface-panel\);[^}]*border:\s*1px solid var\(--e-line-strong\);[^}]*border-bottom:\s*0;[^}]*transition:\s*transform var\(--e-t-move\) var\(--e-ease-settle\);/s,
    )
    expect(css).toMatch(
      /\.mod-library-menu\s*\{[^}]*border-radius:\s*var\(--e-r-well\);[^}]*background:\s*var\(--e-surface-panel\);[^}]*box-shadow:\s*none;/s,
    )
    expect(css).toMatch(
      /@media \(max-width:\s*720px\)[\s\S]*?\.canvas-toolbox\s*\{[^}]*overflow-x:\s*auto;/,
    )
    expect(css).not.toMatch(/var\(--(?:paper|ink|ink-soft|ink-faint|line|line-strong|accent|accent-soft|warn|warn-soft|mod|mod-soft|shadow|radius)\)/)
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|backdrop-filter/i)
  })

  it('clears the open tray and sizes the stepper to the dock keys', () => {
    expect(css).toMatch(
      /\.bottom-dock:has\(\.dock-context-tray\.open\) > \.mod-library-menu,\s*\.bottom-dock:has\(\.dock-context-tray\.open\) > \.highlighter-pen-bar\s*\{\s*margin-bottom: calc\(var\(--e-sp-6\) \+ var\(--e-sp-2\)\);/,
    )
    expect(css).toMatch(/\.dock-stepper\s*\{[^}]*\bheight: 26px;/)
    expect(css).not.toMatch(/\.(?:seg|mod-library-item|mod-library-actions)\b/)
  })

  it('lays out compact Mod columns, live preview pane, and dock options', () => {
    expect(css).toMatch(/\.mod-library-list \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/)
    expect(css).toMatch(/\.mod-library-row \{[^}]*line-height: 1;/)
    expect(css).toMatch(/\.mod-library-preview \{[^}]*border-left: 1px solid var\(--e-line\);/)
    expect(css).toMatch(/\.canvas-toolbox \.dock-mod-key \{[^}]*color: var\(--e-mod-ink\);/)
    expect(css).toMatch(/\.dock-menu button \{[^}]*line-height: 1\.2;/)
  })

  it('draws flush focus rings on both ordinary and active group options', () => {
    for (const [state, token] of [['', 'go'], ['.active', 'active-ink']]) {
      const rule = css.split(`.dock-menu button${state}:focus-visible {`)[1]?.split('}')[0]
      expect(rule).toContain(`border-color: var(--e-${token});`)
      expect(rule).toContain(`box-shadow: inset 0 0 0 1px var(--e-${token});`)
    }
  })
})
