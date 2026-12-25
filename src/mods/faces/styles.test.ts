import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (name: string) => readFileSync(`src/styles/${name}`, 'utf8')

type Rule = Readonly<{ selectors: string[]; body: string }>

function splitSelectors(list: string): string[] {
  const selectors: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < list.length; index += 1) {
    const char = list[index]
    if (char === '(') depth += 1
    else if (char === ')') depth -= 1
    else if (char === ',' && depth === 0) {
      selectors.push(list.slice(start, index))
      start = index + 1
    }
  }
  selectors.push(list.slice(start))
  return selectors.map((selector) => selector.replace(/\s+/g, ' ').trim()).filter(Boolean)
}

function rules(css: string): Rule[] {
  const found: Rule[] = []
  const pattern = /([^{}]+)\{([^{}]*)\}/g
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const match of source.matchAll(pattern)) {
    found.push({ selectors: splitSelectors(match[1]!), body: match[2]! })
  }
  return found
}

function declarations(css: string, selector: string): string {
  const matches = rules(css).filter((rule) => rule.selectors.includes(selector))
  expect(matches.length, `missing rule ${selector}`).toBeGreaterThan(0)
  return matches.map((rule) => rule.body).join('\n')
}

function expectDeclarations(css: string, selector: string, expected: Record<string, string>) {
  const body = declarations(css, selector)
  for (const [property, value] of Object.entries(expected)) {
    const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')
    expect(body, `${selector} ${property}`).toMatch(
      new RegExp(`(?:^|[;{\\s])${property}\\s*:\\s*${escaped}\\s*(?:;|$)`, 'm'),
    )
  }
}

function settingsStudio(): string {
  const sheet = read('056-mod-face-chrome.css')
  const marker = sheet.indexOf('.mod-settings-popover [hidden] {')
  expect(marker).toBeGreaterThan(0)
  return sheet.slice(marker)
}

describe('v2 Mod face stylesheet ownership', () => {
  it('predeclares one ordered sheet per parallel face family', () => {
    const entry = readFileSync('src/styles.css', 'utf8')
    for (const name of [
      '051-mod-face-foundation.css',
      '052-mod-face-rows.css',
      '053-mod-face-options.css',
      '054-mod-face-wells.css',
      '055-mod-face-complex.css',
      '056-mod-face-chrome.css',
    ]) {
      expect(entry).toContain(`@import './styles/${name}';`)
      expect(read(name)).toBeTruthy()
    }
  })

  it('keeps inline editing and removal in the shared foundation recipe', () => {
    const styles = read('051-mod-face-foundation.css')
    expect(styles).toMatch(/\.e-edit\s*\{[^}]*border-bottom:\s*1px solid transparent/s)
    expect(styles).toMatch(/\.e-edit:focus\s*\{[^}]*border-bottom-color:\s*var\(--e-go\)/s)
    expect(styles).toMatch(/\.row-x\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px/s)
    expect(styles).not.toContain('.mod-add')
  })

  it('keeps slider drag paint clip-only and makes the fixed inner rail the geometry seam', () => {
    const styles = read('052-mod-face-rows.css')
    expect(styles).toMatch(/\.mod-face--slider \.i-track\s*\{[^}]*touch-action:\s*none/s)
    expect(styles).toMatch(/\.mod-face--slider \.i-rail\s*\{[^}]*position:\s*absolute/s)
    expect(styles).toMatch(/\.mod-face--slider \.i-fill\s*\{[^}]*clip-path:\s*inset\(/s)
    expect(styles).toMatch(/\.mod-face--slider \.i-travel\s*\{[^}]*transform:\s*translateX\(calc\(var\(--e-mod-face-ratio\) \* 100%\)\)/s)
    expect(styles).not.toMatch(/\.i-(?:fill|travel)\s*\{[^}]*(?:width|left):\s*calc\([^}]var\(--e-mod-face-ratio\)/s)
  })

  it('keeps option-family pointer geometry open and order previews transform-only', () => {
    const styles = read('053-mod-face-options.css')
    expect(styles).toMatch(/\.mod-face--select \.i-seg\s*\{[^}]*touch-action:\s*none/s)
    expect(styles).toMatch(/\.mod-face--select \.i-seg\s*\{[^}]*height:\s*32px/s)
    expect(styles).not.toMatch(/\.mod-face--select \.i-seg\s*\{[^}]*overflow:\s*hidden/s)
    expect(styles).toMatch(/\.mod-face--select \.i-seg-slot:first-child \.i-seg-cell\s*\{[^}]*border-radius:\s*999px 0 0 999px/s)
    expect(styles).toMatch(/\.i-seg-slot \+ \.i-seg-slot \.i-seg-cell\s*\{[^}]*border-left:\s*1px solid var\(--e-line\)/s)
    expect(styles).toMatch(/\.mod-face--select \.i-stack\s*\{[^}]*touch-action:\s*none/s)
    expect(styles).toMatch(/\.mod-face--select :is\(\.i-seg-cell, \.i-stack-row\)\.is-picked\s*\{[^}]*background:\s*var\(--e-mod-face-accent/s)
    expect(styles).toMatch(/\.mod-face--order \.i-order-list\s*\{[^}]*touch-action:\s*none/s)
    expect(styles).toMatch(/\.mod-face--order \.i-order-token\s*\{[^}]*transform:\s*translateY\(calc\(var\(--e-mod-face-order-shift, 0\) \* 100%\)\)/s)
    expect(styles).not.toMatch(/\.mod-face--order \.i-order-token\s*\{[^}]*(?:top|left):\s*var\(--e-mod-face-order-shift/s)
    expect(styles).not.toContain('.mod-add-select-option')
    expect(styles).not.toContain('.mod-add-order-token')
    expect(styles).not.toMatch(/:is\(\.i-seg-cell, \.i-stack-row\)\s*\{[^}]*(?:font-size|font-weight|letter-spacing):/s)
    expect(styles).not.toMatch(/\.i-order-token\s*\{[^}]*(?:font-size|font-weight|letter-spacing):/s)
  })

  it('uses semantic roles rather than raw or legacy colour aliases', () => {
    const styles = [
      read('051-mod-face-foundation.css'),
      read('052-mod-face-rows.css'),
      read('053-mod-face-options.css'),
      read('054-mod-face-wells.css'),
      read('055-mod-face-complex.css'),
      read('056-mod-face-chrome.css'),
    ].join('\n').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(styles).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
    expect(styles).not.toMatch(/var\(--(?:paper|ink|line|accent|shadow|radius|font)\)/)
  })
})

describe('Mod Settings sheet styles', () => {
  it('docks Settings at a fixed 344px with one inset hairline and one scroller', () => {
    const chrome = read('057-mod-cross-kind-chrome.css')
    expectDeclarations(chrome, '.e-popover[data-fixed-width]:has(> .mod-settings-popover)', {
      'box-sizing': 'border-box',
      width: '344px',
      'max-width': 'calc(100vw - 24px)',
      'min-width': '0',
      border: '0',
      overflow: 'hidden',
      'box-shadow': 'inset 0 0 0 1px color-mix(in srgb, var(--e-ink) 10%, transparent), var(--e-shadow-lift)',
    })
    expectDeclarations(chrome, '.e-popover:has(> .mod-context-popover)', {
      'border-color': 'color-mix(in srgb, var(--e-ink) 10%, transparent)',
      'box-shadow': 'var(--e-shadow-lift)',
    })
    const sheet = rules(chrome).filter((rule) => (
      rule.selectors.length === 1 && rule.selectors[0] === '.mod-settings-popover'
    ))
    expect(sheet).toHaveLength(1)
    expectDeclarations(chrome, '.mod-settings-popover', {
      'box-sizing': 'border-box',
      width: '344px',
      'max-width': 'min(100%, calc(100vw - 24px))',
      'max-height': 'inherit',
      padding: 'var(--e-sp-4)',
      'overflow-x': 'hidden',
      'overflow-y': 'auto',
      'overflow-anchor': 'none',
      'overscroll-behavior': 'contain',
    })
    expectDeclarations(chrome, '.mod-context-popover', {
      width: '308px',
      gap: 'var(--e-sp-3)',
      padding: 'var(--e-sp-4)',
    })
  })

  it('draws Context like the Context card: a quiet title, plain sentences and one borderless well', () => {
    const chrome = read('057-mod-cross-kind-chrome.css')
    expectDeclarations(chrome, '.mod-context-popover__heading', {
      color: 'var(--e-ink-soft)',
      'font-weight': '600',
    })
    expectDeclarations(chrome, '.mod-context-popover__note', {
      padding: 'var(--e-sp-3) var(--e-sp-4)',
      border: '0',
      'border-radius': 'var(--e-r-well)',
      background: 'var(--e-wash)',
    })
    expectDeclarations(chrome, '.mod-context-popover__badge', {
      border: '0',
      background: 'color-mix(in srgb, var(--e-mod-face-accent, var(--e-mod)) 14%, transparent)',
    })
    expectDeclarations(read('056-mod-face-chrome.css'), '.mod-context-popover__sentence b', {
      background: 'color-mix(in srgb, var(--e-mod-face-accent, var(--e-mod)) 12%, transparent)',
      'font-weight': '500',
    })
    for (const { selectors, body } of rules(chrome)) {
      if (!selectors.some((selector) => selector.startsWith('.mod-context-popover'))) continue
      expect(body, selectors.join(', ')).not.toMatch(/(?:^|[;{\s])border(?:-top|-bottom)?\s*:\s*1px/m)
    }
  })

  it('rings the focusable Settings sheet for the keyboard only', () => {
    const chrome = read('057-mod-cross-kind-chrome.css')
    expectDeclarations(chrome, '.mod-settings-popover:focus:not(:focus-visible)', { outline: 'none' })
    expectDeclarations(chrome, '.mod-context-popover:focus', { outline: 'none' })
    expectDeclarations(chrome, '.mod-settings-popover:focus-visible', {
      outline: '2px solid var(--e-go)',
      'outline-offset': '-2px',
    })
    const selectors = rules(chrome).flatMap((rule) => rule.selectors)
    expect(selectors).not.toContain('.mod-settings-popover:focus')
    expect(declarations(chrome, '.mod-settings-popover:focus-visible')).not.toMatch(/outline\s*:\s*none/)
  })

  it('never restyles a shared primitive outside the Settings sheet', () => {
    const chrome = read('057-mod-cross-kind-chrome.css')
    const popoverSelectors = rules(chrome)
      .flatMap((rule) => rule.selectors)
      .filter((selector) => /\.e-popover\b/.test(selector))
    expect(popoverSelectors).toEqual([
      '.e-popover:has(> .mod-context-popover)',
      '.e-popover[data-fixed-width]:has(> .mod-settings-popover)',
    ])

    const primitive = /\.e-(?:popover|field|stepper|acc|edit|segmented|chip)\b/
    for (const { selectors } of rules(settingsStudio())) {
      for (const selector of selectors) {
        if (primitive.test(selector)) expect(selector, selector).toContain('.mod-settings-popover ')
      }
    }
    for (const { selectors } of rules(chrome)) {
      for (const selector of selectors) {
        if (/\.e-(?:field|stepper|acc|segmented)\b/.test(selector)) {
          expect(selector, selector).toContain('.mod-settings-popover')
        }
      }
    }
    expect(read('005-primitives.css')).not.toMatch(/\.mod-(?:settings|live|token|script|restore|grip|guide)/)
  })

  it('draws live prose, value pills and restore chips from semantic tokens', () => {
    const studio = settingsStudio()
    expectDeclarations(studio, '.mod-settings-popover [hidden]', { display: 'none' })
    expectDeclarations(studio, '.mod-live-prose', {
      display: 'block',
      'min-width': '0',
      'min-height': '34px',
      width: '100%',
      flex: '1 0 100%',
      'margin-inline': '0',
      padding: '6px 10px',
      border: '1px solid var(--e-line)',
      'border-radius': 'var(--e-r-chip)',
      background: 'var(--e-field-bg)',
      cursor: 'text',
      'user-select': 'text',
      'caret-color': 'var(--e-go)',
      'white-space': 'pre-wrap',
      'overflow-wrap': 'anywhere',
      color: 'var(--e-ink)',
    })
    expectDeclarations(studio, '.mod-live-prose[data-mode="automatic"]', { color: 'var(--e-ink-soft)' })
    expectDeclarations(studio, '.mod-live-prose:focus', {
      'border-color': 'var(--e-go)',
      'box-shadow': '0 0 0 2px color-mix(in srgb, var(--e-go) 14%, transparent)',
      background: 'var(--e-field-bg)',
    })
    expect(studio).not.toContain('var(--e-surface-field)')
    expect(studio).not.toMatch(/data-restore="append"\][^{]*\.mod-live-prose/)
    expectDeclarations(studio, '.mod-live-prose[data-empty="true"]::before', {
      content: 'attr(aria-placeholder)',
      'pointer-events': 'none',
      color: 'var(--e-ink-soft)',
    })
    expectDeclarations(studio, '.mod-live-prose .mod-token', {
      display: 'inline',
      padding: 'var(--e-card-border-width) 6px',
      'border-radius': 'var(--e-r-inner)',
      background: 'color-mix(in srgb, var(--e-mod-face-accent, var(--e-mod)) 12%, transparent)',
      'font-weight': '500',
      'line-height': 'inherit',
      'white-space': 'normal',
      'box-decoration-break': 'clone',
      '-webkit-box-decoration-break': 'clone',
      cursor: 'grab',
      'user-select': 'none',
    })
    expect(declarations(studio, '.mod-live-prose .mod-token')).not.toMatch(/display:\s*inline-(?:flex|block)/)
    expectDeclarations(studio, '.mod-live-prose .mod-token[data-armed="true"]', {
      outline: 'none',
      'box-shadow': 'inset 0 0 0 1px var(--e-avoid)',
      color: 'var(--e-avoid-ink)',
    })
    expect(declarations(studio, '.mod-live-prose .mod-token[data-armed="true"]')).not.toMatch(/outline-offset/)
    expectDeclarations(studio, '.mod-token[data-dragging="true"]', { opacity: '0.55', cursor: 'grabbing' })
    expectDeclarations(studio, '.mod-restore', {
      display: 'inline-flex',
      'max-width': '100%',
      gap: '4px',
      border: '1px solid var(--e-line)',
      'border-radius': 'var(--e-r-chip)',
      background: 'var(--e-wash)',
      color: 'var(--e-ink-soft)',
    })
    expect(declarations(studio, '.mod-restore')).not.toMatch(/dashed/)
    expectDeclarations(studio, '.mod-restore:hover:not(:disabled)', { color: 'var(--e-go-ink)' })
    for (const selector of [
      '.mod-settings-popover .mod-pad-ends input.e-field',
      '.mod-settings-popover .mod-settings-stops__row input.e-field',
      '.mod-settings-popover .mod-settings-levels__row input.e-field',
      '.mod-settings-popover textarea.mod-guide-text',
    ]) {
      expectDeclarations(studio, selector, {
        border: '1px solid var(--e-line)',
        'border-radius': 'var(--e-r-chip)',
        background: 'var(--e-field-bg)',
        'font-size': 'var(--e-fs-ui)',
      })
    }
    expectDeclarations(studio, '.mod-settings-popover .mod-settings-stops__row input.e-field', { height: '32px' })
    expectDeclarations(studio, '.mod-settings-stops__row', {
      'grid-template-columns': '38px minmax(0, 1fr)',
      gap: 'var(--e-sp-2)',
    })
    expectDeclarations(studio, '.mod-restore[data-kind="optional"]', {
      background: 'color-mix(in srgb, var(--e-attention) 18%, var(--e-wash-base))',
      color: 'var(--e-attention-ink)',
    })
    expectDeclarations(studio, '.mod-radar-readout', {
      overflow: 'hidden',
      'text-overflow': 'ellipsis',
      'white-space': 'nowrap',
    })
  })

  it('keeps grips and Resets bare, keyboard visible and at least 3:1 at rest, and lifts rows directly', () => {
    const studio = settingsStudio()
    expectDeclarations(studio, '.mod-grip', {
      width: '24px',
      'margin-inline-start': 'calc(-1 * (var(--e-sp-1) + var(--e-card-border-width)))',
      'touch-action': 'none',
      'user-select': 'none',
      cursor: 'grab',
      opacity: '1',
    })
    expectDeclarations(studio, '.mod-grip', { color: 'var(--e-ink-soft)' })
    expect(declarations(studio, '.mod-grip')).not.toMatch(/opacity:\s*0?\.\d/)
    expectDeclarations(studio, '.mod-script-row:focus-within .mod-grip:not(:disabled)', { color: 'var(--e-ink)' })
    expectDeclarations(studio, '.mod-script-row[data-lifted="true"] .mod-grip', { color: 'var(--e-ink)' })
    for (const { selectors, body } of rules(studio)) {
      if (selectors.some((selector) => /\.mod-grip\b/.test(selector))) {
        expect(body, selectors.join(', ')).not.toMatch(/opacity:\s*0?\.\d/)
      }
    }
    expectDeclarations(studio, '.mod-grip', { 'min-width': '24px', 'min-height': '24px', height: '28px' })
    expectDeclarations(studio, '.mod-row-reset', {
      width: '24px',
      'min-width': '24px',
      'min-height': '24px',
      height: '28px',
      'margin-inline-end': 'calc(-1 * (var(--e-sp-1) + var(--e-card-border-width)))',
    })
    expectDeclarations(studio, '.mod-row-reset', { 'line-height': '1', background: 'transparent' })
    expectDeclarations(studio, '.mod-guide-reset', { 'min-height': '24px' })
    expectDeclarations(studio, '.mod-grip > svg', { width: '14px', height: '14px' })
    expectDeclarations(studio, '.mod-grip:focus-visible', { outline: '1.5px solid var(--e-go)' })
    expectDeclarations(studio, '.mod-row-reset:focus-visible', { outline: '1.5px solid var(--e-go)' })
    expectDeclarations(studio, '.mod-settings-popover .mod-script-row', {
      'grid-template-columns': '20px minmax(0, 1fr)',
      gap: 'calc(var(--e-sp-3) / 2)',
      padding: '2px 0',
      background: 'transparent',
    })
    expectDeclarations(studio, '.mod-settings-popover .mod-script-row[data-lifted="true"]', {
      background: 'var(--e-surface-floating)',
      'box-shadow': 'var(--e-shadow-lift)',
      cursor: 'grabbing',
      transition: 'none',
    })
    expectDeclarations(studio, '.mod-settings-popover .mod-script-row[data-shifting="true"]', {
      transition: 'transform var(--e-t-fast) var(--e-ease-out)',
    })
    expectDeclarations(studio, '.mod-reorder-marker', {
      position: 'absolute',
      height: '2px',
      background: 'var(--e-go)',
      'pointer-events': 'none',
    })
    expectDeclarations(studio, '.mod-settings-popover .mod-part-title.e-edit', {
      height: '22px',
      'field-sizing': 'content',
      padding: '0',
      background: 'transparent',
      'text-overflow': 'ellipsis',
    })
    expectDeclarations(studio, '.mod-settings-popover .mod-settings-stepper-row .e-stepper', {
      width: '122px',
      'min-width': '112px',
      height: '32px',
      border: '1px solid var(--e-line)',
      'border-radius': 'var(--e-r-chip)',
      background: 'var(--e-field-bg)',
    })
    expectDeclarations(studio, '.mod-settings-popover .mod-settings-stepper-row .e-stepper:hover:has(button:enabled)', {
      'border-color': 'var(--e-line-strong)',
    })
    expectDeclarations(studio, '.mod-settings-popover .mod-settings-stepper-row .e-stepper:has(button:focus-visible)', {
      'border-color': 'var(--e-go)',
      'box-shadow': '0 0 0 2px color-mix(in srgb, var(--e-go) 14%, transparent)',
    })
    expectDeclarations(studio, '.mod-settings-popover .mod-settings-stepper-row .e-stepper button:focus-visible', {
      outline: 'none',
      background: 'var(--e-wash)',
    })
    expectDeclarations(studio, '.mod-settings-popover .mod-settings-stepper-row .e-stepper button:disabled', {
      color: 'var(--e-ink-faint)',
    })
    expectDeclarations(studio, ':root[data-theme="dark"] .mod-settings-popover .mod-settings-stepper-row .e-stepper', {
      background: 'var(--e-surface-floating)',
    })
    expectDeclarations(studio, '.mod-settings-popover .mod-settings-stepper-row .e-stepper .val', {
      'text-transform': 'none',
      'font-family': 'var(--e-sans)',
      'font-size': 'var(--e-fs-ui)',
    })
    expectDeclarations(studio, '.mod-settings-section + .mod-settings-section', {
      'padding-top': 'var(--e-sp-4)',
      'border-top': '1px solid color-mix(in srgb, var(--e-ink) 7%, transparent)',
    })
    expectDeclarations(studio, '.mod-settings-heading', {
      color: 'var(--e-ink-soft)',
      'font-weight': '600',
    })
    expectDeclarations(studio, '.mod-settings-popover .mod-script-row', {
      'border-top': '1px solid color-mix(in srgb, var(--e-ink) 7%, transparent)',
    })
    expectDeclarations(studio, '.mod-settings-popover textarea.mod-guide-text', {
      resize: 'none',
      overflow: 'hidden',
    })
  })

  it('stops motion through the app reduced-motion switch only', () => {
    const sheet = read('056-mod-face-chrome.css')
    const studio = settingsStudio()
    expect(sheet).not.toMatch(/prefers-reduced-motion/)
    for (const selector of [
      ':root[data-reduced-motion="true"] .mod-settings-popover .mod-script-row',
      ':root[data-reduced-motion="true"] .mod-guide-chevron > svg',
    ]) {
      expectDeclarations(studio, selector, { transition: 'none' })
    }
    expectDeclarations(studio, '.mod-settings-popover .mod-script-row[data-shifting="true"]', {
      transition: 'transform var(--e-t-fast) var(--e-ease-out)',
    })
    expectDeclarations(studio, '.mod-guide-chevron > svg', {
      transition: 'transform var(--e-t-fast) var(--e-ease-out)',
    })
  })

  it('enlarges grips and Resets to 40px in both directions for coarse pointers', () => {
    const studio = settingsStudio()
    const coarse = studio.slice(studio.indexOf('@media (pointer: coarse)'))
    expect(coarse.length).toBeGreaterThan(0)
    expectDeclarations(coarse, '.mod-grip', {
      width: '40px',
      'min-width': '40px',
      height: '40px',
      'min-height': '40px',
    })
    expectDeclarations(coarse, '.mod-row-reset', {
      width: '40px',
      'min-width': '40px',
      height: '40px',
      'min-height': '40px',
    })
    expectDeclarations(coarse, '.mod-settings-popover .mod-script-row', {
      'grid-template-columns': '40px minmax(0, 1fr)',
    })
  })

  it('gives the Restore chip a 24px target, and 40px for coarse pointers, as a border box', () => {
    const studio = settingsStudio()
    const marker = studio.indexOf('@media (pointer: coarse)')
    expect(marker).toBeGreaterThan(0)
    const desktop = studio.slice(0, marker)
    const coarse = studio.slice(marker)
    expectDeclarations(desktop, '.mod-restore', {
      'box-sizing': 'border-box',
      'min-height': '24px',
    })
    expect(declarations(desktop, '.mod-restore[data-kind="optional"]')).not.toMatch(/(?:^|[;{\s])(?:min-)?height\s*:/m)
    expectDeclarations(coarse, '.mod-restore', { 'min-height': '40px' })
  })

  it('shows a refused save as a visible avoid callout pinned in the sheet', () => {
    const studio = settingsStudio()
    expectDeclarations(studio, '.mod-settings-popover .mod-settings-error', {
      '--callout-base': 'var(--e-surface-floating)',
      position: 'sticky',
      bottom: '0',
    })
    expectDeclarations(studio, '.mod-settings-error__body', { display: 'flex', 'flex-wrap': 'wrap' })
    expectDeclarations(studio, '.mod-settings-error__actions', { display: 'inline-flex', gap: '4px' })
    const clipped = rules(studio).find((rule) => rule.selectors.includes('.mod-settings-popover .mod-settings-status'))!
    expect(clipped.selectors.some((selector) => selector.includes('mod-settings-error'))).toBe(false)
    expect(declarations(studio, '.mod-settings-popover .mod-settings-error')).not.toMatch(/clip-path|width:\s*1px/)
  })

  it('mutes only automatic prose, never custom words on an Off or unpicked row', () => {
    const studio = settingsStudio()
    for (const { selectors, body } of rules(studio)) {
      if (!/color:\s*var\(--e-ink-soft\)/.test(body)) continue
      for (const selector of selectors) {
        if (!/\.mod-live-prose(?![-\w])/.test(selector) || /::before$/.test(selector)) continue
        expect(selector, selector).toContain('[data-mode="automatic"]')
      }
    }
    expect(studio).not.toMatch(/data-muted="true"\][^{]*\.mod-live-prose/)
  })

  it('retires the old studio accordions, previews, hints and action strip', () => {
    const chrome = read('056-mod-face-chrome.css')
    for (const retired of [
      '.mod-settings-preview',
      '.mod-settings-accordions',
      '.mod-settings-actions',
      '.mod-settings-action',
      '.mod-settings-hint',
      '.mod-settings-warn',
      '.mod-settings-treatment',
      '.mod-settings-stepper-row__subtitle',
    ]) {
      expect(chrome, retired).not.toContain(retired)
    }
    expect(chrome).toContain('.mod-context-popover__sentence b')
  })

  it('uses semantic roles in the cross-kind Mod chrome too', () => {
    const chrome = read('057-mod-cross-kind-chrome.css').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(chrome).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  })
})
