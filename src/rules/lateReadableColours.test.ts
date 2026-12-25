import { describe, expect, it } from 'vitest'
import { designTokensForTheme, type DesignTokenName } from '../ui/tokens'

type Rgb = readonly [number, number, number]

const READABLE_TEXT = 4.5
const VISIBLE_EDGE = 3
const TEXT_SURFACES = [
  '--e-surface-recessed', '--e-surface-ground', '--e-surface-panel', '--e-surface-card',
  '--e-surface-floating', '--e-surface-field', '--e-field-bg', '--e-field-hover',
] as const satisfies readonly DesignTokenName[]
const COLOURED_TEXT_SURFACES = TEXT_SURFACES.filter((name) => name !== '--e-surface-recessed')

function parse(value: string): { rgb: Rgb; alpha: number } {
  const hex = /^#([0-9a-f]{6})$/i.exec(value)
  if (hex) {
    const channel = (at: number) => Number.parseInt(hex[1].slice(at, at + 2), 16)
    return { rgb: [channel(0), channel(2), channel(4)], alpha: 1 }
  }
  const parts = /^rgba\(([^)]+)\)$/.exec(value)?.[1].split(',').map(Number)
  if (parts?.length !== 4 || parts.some(Number.isNaN)) throw new Error(`Unsupported colour ${value}`)
  return { rgb: [parts[0], parts[1], parts[2]], alpha: parts[3] }
}

function blend(top: Rgb, share: number, under: Rgb): Rgb {
  const mix = (at: 0 | 1 | 2) => top[at] * share + under[at] * (1 - share)
  return [mix(0), mix(1), mix(2)]
}

function luminance(rgb: Rgb): number {
  const [red, green, blue] = rgb.map((raw) => {
    const channel = raw / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return red * 0.2126 + green * 0.7152 + blue * 0.0722
}

function contrast(first: Rgb, second: Rgb): number {
  const [darker, lighter] = [luminance(first), luminance(second)].sort((a, b) => a - b)
  return (lighter + 0.05) / (darker + 0.05)
}

describe.each(['light', 'dark'] as const)('%s theme colours a person can read', (theme) => {
  const tokens = designTokensForTheme(theme)
  const solid = (name: DesignTokenName) => parse(tokens[name]).rgb

  it.each(['--e-ink', '--e-ink-soft'] as const)('%s reads on every surface', (ink) => {
    for (const surface of TEXT_SURFACES) {
      expect(contrast(solid(ink), solid(surface)), surface).toBeGreaterThanOrEqual(READABLE_TEXT)
    }
  })

  it.each(['go', 'avoid', 'mod', 'convo', 'attention'] as const)('%s text reads on paper and on its own tint', (meaning) => {
    const ink = solid(`--e-${meaning}-ink`)
    for (const surface of COLOURED_TEXT_SURFACES) {
      expect(contrast(ink, solid(surface)), surface).toBeGreaterThanOrEqual(READABLE_TEXT)
    }
    for (const share of meaning === 'attention' ? [0.18] : [0.12, 0.2]) {
      const tint = blend(solid(`--e-${meaning}`), share, solid('--e-wash-base'))
      expect(contrast(ink, tint), `${share} tint`).toBeGreaterThanOrEqual(READABLE_TEXT)
    }
  })

  it('labels read on filled buttons and on active keys', () => {
    for (const fill of ['--e-go', '--e-avoid', '--e-mod', '--e-convo'] as const) {
      expect(contrast(solid('--e-on-solid'), solid(fill)), fill).toBeGreaterThanOrEqual(READABLE_TEXT)
    }
    expect(contrast(solid('--e-ink-on-bright'), solid('--e-attention'))).toBeGreaterThanOrEqual(READABLE_TEXT)
    expect(contrast(solid('--e-active-ink'), solid('--e-active-bg'))).toBeGreaterThanOrEqual(READABLE_TEXT)
  })

  it('edges of controls stay visible', () => {
    const line = parse(tokens['--e-line-strong'])
    for (const surface of TEXT_SURFACES) {
      const under = solid(surface)
      expect(contrast(blend(line.rgb, line.alpha, under), under), surface).toBeGreaterThanOrEqual(VISIBLE_EDGE)
    }
  })
})
