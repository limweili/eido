export type ThemeId = 'light' | 'dark'

export const DEFAULT_THEME: ThemeId = 'light'

export const DESIGN_TIMING_MS = Object.freeze({
  exit: 140,
  intent: 600,
  reducedFade: 80,
  toastDismiss: 4_200,
})

export const BOARD_SEARCH_PANEL_METRICS = Object.freeze({
  defaultWidth: 360,
  minWidth: 280,
  maxWidth: 720,
  keyboardStep: 16,
  viewportInset: 64,
})

export const SIDE_PREVIEW_METRICS = Object.freeze({
  minWidth: 330,
  maxDefaultWidth: 720,
  defaultShare: 0.42,
  defaultBoardWidth: 630,
  minBoardWidth: 384,
  keyboardStep: 16,
})

export const UPDATE_NOTICE_METRICS = Object.freeze({ width: 272 })

export const RENDERER_COUNTERS_OVERLAY_METRICS = Object.freeze({
  width: 320,
})

export const CARD_SHELL_METRICS = Object.freeze({
  radius: 8,
})

export const GROUP_CARD_SURFACE_OPACITY = Object.freeze({
  resting: 0.45,
  selected: 0.55,
})

export const CONNECTOR_NODE_METRICS = Object.freeze({
  diameter: 13,
  maxDiameter: 24,
  hitDiameter: 24,
  stroke: 1.5,
  focusRing: 1,
})

export const CONNECTION_ARROW_METRICS = Object.freeze({
  tipExtension: 3,
  heightRatio: 0.72,
})

export const CANVAS_CARD_LAYER_CEILING = 9000

export const REACT_FLOW_SELECTED_NODE_LIFT = 1000

export const CANVAS_CARD_LAYER_MAX =
  CANVAS_CARD_LAYER_CEILING - REACT_FLOW_SELECTED_NODE_LIFT - 1

const LIGHT_TOKENS = Object.freeze({
  '--e-surface-recessed': '#dcd7cc',
  '--e-surface-ground': '#e8e4dc',
  '--e-surface-panel': '#f1eee8',
  '--e-surface-card': '#f8f6f1',
  '--e-surface-floating': '#fcfaf6',
  '--e-surface-field': '#e9e5dd',
  '--e-field-bg': '#fcfaf6',
  '--e-field-hover': '#e9e5dd',
  '--e-active-bg': '#232019',
  '--e-active-ink': '#f8f6f1',
  '--e-active-border': '#232019',
  '--e-veil': 'rgba(35,32,25,.32)',
  '--e-veil-deep': 'rgba(35,32,25,.78)',
  '--e-ink': '#232019',
  '--e-ink-soft': '#5f594c',
  '--e-ink-faint': '#847d70',
  '--e-line': 'rgba(35,32,25,.16)',
  '--e-line-surface': 'rgba(35,32,25,.52)',
  '--e-line-strong': 'rgba(35,32,25,.52)',
  '--e-dot': 'rgba(35,32,25,.26)',
  '--e-wash': 'rgba(35,32,25,.07)',
  '--e-grid-dot': 'rgba(35,32,25,.11)',
  '--e-pad-dot': 'rgba(35,32,25,.14)',
  '--e-ink-on-bright': '#232019',
  '--e-go': '#2f6f5e',
  '--e-go-ink': '#2b6656',
  '--e-avoid': '#bb4326',
  '--e-avoid-ink': '#9f3b21',
  '--e-mod': '#6a4fb0',
  '--e-mod-ink': '#664ca9',
  '--e-convo': '#3466c2',
  '--e-convo-ink': '#2f5cb0',
  '--e-attention': '#e9a820',
  '--e-attention-ink': '#805b06',
  '--e-agent-unadopted-accent': '#805b06',
  '--e-on-solid': '#f8f6f1',
  '--e-wash-base': '#f8f6f1',
  '--e-brand-green': '#2f6f5e',
  '--e-brand-blue': '#3568c6',
  '--e-brand-amber': '#eca23b',
  '--e-hl-yellow': '#f9eaa6',
  '--e-hl-yellow-dot': '#dfb93a',
  '--e-hl-green': '#d8efc4',
  '--e-hl-green-dot': '#74b74a',
  '--e-hl-blue': '#cfe6fb',
  '--e-hl-blue-dot': '#5a9bdd',
  '--e-hl-pink': '#fbd9ea',
  '--e-hl-pink-dot': '#e178b0',
  '--e-hl-orange': '#fcdfbd',
  '--e-hl-orange-dot': '#e99a45',
  '--e-hl-purple': '#e4dcf9',
  '--e-hl-purple-dot': '#9a7edb',
  '--e-hl-teal': '#c8eee6',
  '--e-hl-teal-dot': '#41ac99',
  '--e-hl-red': '#fbd6cf',
  '--e-hl-red-dot': '#dd6d5c',
  '--e-hl-brown': '#e9dccd',
  '--e-hl-brown-dot': '#a3805e',
  '--e-hl-gray': '#e4e1d8',
  '--e-hl-gray-dot': '#8d897c',
  '--e-mono': '"JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, monospace',
  '--e-sans': '"Open Sans", system-ui, "Segoe UI", Helvetica, Arial, sans-serif',
  '--e-fs-micro': '11px',
  '--e-fs-label': '12px',
  '--e-fs-ui': '13px',
  '--e-fs-title': '14px',
  '--e-fs-display': '16px',
  '--e-fs-title-canvas': '24px',
  '--e-tracking-caps-s': '.08em',
  '--e-tracking-caps': '.06em',
  '--e-tracking-mono': '.04em',
  '--e-tracking-display': '.02em',
  '--e-fs-prose-s': '14px',
  '--e-fs-prose-m': '15px',
  '--e-fs-prose-l': '18px',
  '--e-fs-prose-xl': '22px',
  '--e-fs-prose-2xl': '28px',
  '--e-fs-prose-3xl': '34px',
  '--e-fs-editorial-h3': '16px',
  '--e-fs-editorial-h2': '20px',
  '--e-fs-editorial-h1': '26px',
  '--e-fs-editorial-title': '34px',
  '--e-lh-editorial-h3': '1.35',
  '--e-lh-editorial-h2': '1.28',
  '--e-lh-editorial-h1': '1.2',
  '--e-lh-editorial-title': '1.1',
  '--e-fs-editorial-lede': '18px',
  '--e-sp-1': '4px',
  '--e-sp-2': '8px',
  '--e-sp-3': '12px',
  '--e-sp-4': '16px',
  '--e-sp-5': '24px',
  '--e-sp-6': '32px',
  '--e-sp-7': '48px',
  '--e-r-inner': '4px',
  '--e-r-chip': '6px',
  '--e-r-card': `${CARD_SHELL_METRICS.radius}px`,
  '--e-r-well': '10px',
  '--e-r-modal': '12px',
  '--e-card-border-width': '1px',
  '--e-attachment-panel-height-min': '120px',
  '--e-attachment-panel-height-max': '240px',
  '--e-attachment-panel-height-share': '28%',
  '--e-attachment-preview-width': '240px',
  '--e-attachment-image-width-max': '320px',
  '--e-attachment-preview-width-max': '480px',
  '--e-link-preview-split-inline': '360px',
  '--e-link-preview-stack-image-block': '144px',
  '--e-link-preview-description-block': '96px',
  '--e-link-preview-chip-block': '72px',
  '--e-link-preview-stack-image-ratio': '16 / 9',
  '--e-link-preview-stack-image-block-max': '50%',
  '--e-link-preview-row-image-ratio': '4 / 3',
  '--e-link-preview-row-image-inline-max': '40%',
  '--e-attachment-panel-reserved-chrome': '62px',
  '--e-group-surface-opacity': `${Math.round(GROUP_CARD_SURFACE_OPACITY.resting * 100)}%`,
  '--e-group-selected-surface-opacity': `${Math.round(GROUP_CARD_SURFACE_OPACITY.selected * 100)}%`,
  '--e-connector-size': `${CONNECTOR_NODE_METRICS.diameter}px`,
  '--e-connector-hit-size': `${CONNECTOR_NODE_METRICS.hitDiameter}px`,
  '--e-connector-stroke': `${CONNECTOR_NODE_METRICS.stroke}px`,
  '--e-connector-focus-ring': `${CONNECTOR_NODE_METRICS.focusRing}px`,
  '--e-topbar-height': '44px',
  '--e-shadow-lift': '0 2px 4px rgba(35,32,25,.08), 0 12px 30px rgba(35,32,25,.16)',
  '--e-shadow-chosen': '0 1px 2px rgba(0,0,0,.06)',
  '--e-z-canvas-chrome': '6',
  '--e-z-canvas-floating': `${CANVAS_CARD_LAYER_CEILING + 1}`,
  '--e-z-lifted': '30',
  '--e-z-dock': '40',
  '--e-z-panel': '45',
  '--e-z-popover': '60',
  '--e-z-chrome-barrier': '70',
  '--e-z-modal': '80',
  '--e-z-toast': '90',
  '--e-t-fast': '120ms',
  '--e-t-exit': `${DESIGN_TIMING_MS.exit}ms`,
  '--e-t-move': '220ms',
  '--e-t-move-far': '320ms',
  '--e-t-camera': '360ms',
  '--e-t-intent': `${DESIGN_TIMING_MS.intent}ms`,
  '--e-t-stream': '1s',
  '--e-t-fade': '120ms',
  '--e-t-reduced-fade': `${DESIGN_TIMING_MS.reducedFade}ms`,
  '--e-scale-press': '.97',
  '--e-scale-lift': '1.02',
  '--e-scale-grow': '1.35',
  '--e-ease-out': 'cubic-bezier(.25,.6,.25,1)',
  '--e-ease-in': 'cubic-bezier(.5,0,.75,.4)',
  '--e-ease-settle': 'cubic-bezier(.2,.75,.25,1.08)',
} as const)

export type DesignTokenName = keyof typeof LIGHT_TOKENS
export type DesignTokenMap = Readonly<Record<DesignTokenName, string>>

export const NOTE_FONT_STEP_TOKENS = Object.freeze([
  '--e-fs-prose-s',
  '--e-fs-prose-m',
  '--e-fs-prose-l',
  '--e-fs-prose-xl',
  '--e-fs-prose-2xl',
  '--e-fs-prose-3xl',
] as const satisfies readonly DesignTokenName[])

export const NOTE_FONT_STEP_MIN = 1
export const NOTE_FONT_STEP_MAX = NOTE_FONT_STEP_TOKENS.length
export const NOTE_FONT_STEP_DEFAULT = 2

export const LEGACY_NOTE_FONT_STEPS = Object.freeze({
  small: 1,
  medium: 2,
  large: 3,
})

export function normalizeNoteFontStep(value: unknown): number | undefined {
  if (typeof value === 'string') {
    return Object.prototype.hasOwnProperty.call(LEGACY_NOTE_FONT_STEPS, value)
      ? LEGACY_NOTE_FONT_STEPS[value as keyof typeof LEGACY_NOTE_FONT_STEPS]
      : undefined
  }
  if (!Number.isInteger(value)) return undefined
  const step = value as number
  return step >= NOTE_FONT_STEP_MIN && step <= NOTE_FONT_STEP_MAX ? step : undefined
}

const DARK_TOKENS: DesignTokenMap = Object.freeze({
  ...LIGHT_TOKENS,
  '--e-surface-recessed': '#111010',
  '--e-surface-ground': '#161514',
  '--e-surface-panel': '#21201f',
  '--e-surface-card': '#282726',
  '--e-surface-floating': '#333231',
  '--e-surface-field': '#1b1a19',
  '--e-field-bg': '#1b1a19',
  '--e-field-hover': '#232221',
  '--e-active-bg': '#3d3c3b',
  '--e-active-ink': '#f4f3f0',
  '--e-active-border': 'rgba(240,239,236,.26)',
  '--e-veil': 'rgba(12,11,11,.62)',
  '--e-veil-deep': 'rgba(12,11,11,.86)',
  '--e-ink': '#f0efec',
  '--e-ink-soft': '#a8a6a2',
  '--e-ink-faint': '#787672',
  '--e-line': 'rgba(240,239,236,.12)',
  '--e-line-surface': 'rgba(240,239,236,.20)',
  '--e-line-strong': 'rgba(240,239,236,.39)',
  '--e-dot': 'rgba(240,239,236,.24)',
  '--e-wash': 'rgba(240,239,236,.07)',
  '--e-grid-dot': 'rgba(240,239,236,.09)',
  '--e-pad-dot': 'rgba(240,239,236,.12)',
  '--e-go': '#4ea187',
  '--e-go-ink': '#80cab2',
  '--e-avoid': '#dc7759',
  '--e-avoid-ink': '#f0a38b',
  '--e-mod': '#a68ae0',
  '--e-mod-ink': '#c3adef',
  '--e-convo': '#6e99ea',
  '--e-convo-ink': '#97b8f3',
  '--e-attention': '#e9a820',
  '--e-attention-ink': '#e4b65c',
  '--e-agent-unadopted-accent': '#e4b65c',
  '--e-on-solid': '#141312',
  '--e-wash-base': '#282726',
  '--e-brand-green': '#4ea187',
  '--e-brand-blue': '#6e99ea',
  '--e-brand-amber': '#eca23b',
  '--e-hl-yellow': '#584518',
  '--e-hl-yellow-dot': '#e0c34e',
  '--e-hl-green': '#355129',
  '--e-hl-green-dot': '#8bbf68',
  '--e-hl-blue': '#284361',
  '--e-hl-blue-dot': '#74a8e0',
  '--e-hl-pink': '#5b2f48',
  '--e-hl-pink-dot': '#d585b4',
  '--e-hl-orange': '#5e3c1c',
  '--e-hl-orange-dot': '#dd9a50',
  '--e-hl-purple': '#433362',
  '--e-hl-purple-dot': '#a68ae0',
  '--e-hl-teal': '#1e4e46',
  '--e-hl-teal-dot': '#58b5a2',
  '--e-hl-red': '#5c2924',
  '--e-hl-red-dot': '#d97a68',
  '--e-hl-brown': '#49392a',
  '--e-hl-brown-dot': '#b08a62',
  '--e-hl-gray': '#3a3937',
  '--e-hl-gray-dot': '#999792',
  '--e-shadow-lift': '0 2px 6px rgba(8,8,7,.48), 0 14px 32px rgba(8,8,7,.62)',
  '--e-shadow-chosen': '0 1px 3px rgba(0,0,0,.28)',
})

export const DESIGN_TOKEN_NAMES = Object.freeze(
  Object.keys(LIGHT_TOKENS) as DesignTokenName[],
)

export const DESIGN_TOKENS: Readonly<Record<ThemeId, DesignTokenMap>> = Object.freeze({
  light: LIGHT_TOKENS,
  dark: DARK_TOKENS,
})

export const REDUCED_MOTION_TOKEN_OVERRIDES = Object.freeze({
  '--e-t-fast': '1ms',
  '--e-t-exit': '1ms',
  '--e-t-move': '1ms',
  '--e-t-move-far': '1ms',
  '--e-t-camera': '1ms',
  '--e-t-intent': '0ms',
  '--e-t-fade': `${DESIGN_TIMING_MS.reducedFade}ms`,
} satisfies Partial<DesignTokenMap>)

export function designTokensForTheme(theme: ThemeId): DesignTokenMap {
  return DESIGN_TOKENS[theme]
}

function renderTokenBlock(selector: string, theme: ThemeId): string {
  const declarations = DESIGN_TOKEN_NAMES.map(
    name => `  ${name}: ${DESIGN_TOKENS[theme][name]};`,
  )
  return `${selector} {\n  color-scheme: ${theme};\n${declarations.join('\n')}\n}`
}

function renderTokenOverrides(
  selector: string,
  overrides: Readonly<Partial<DesignTokenMap>>,
): string {
  const declarations = Object.entries(overrides).map(
    ([name, value]) => `  ${name}: ${value};`,
  )
  return `${selector} {\n${declarations.join('\n')}\n}`
}

export function renderDesignTokenCss(): string {
  return [
    renderTokenBlock(':root', 'light'),
    renderTokenBlock(':root[data-theme="dark"]', 'dark'),
    renderTokenOverrides(':root[data-reduced-motion="true"]', REDUCED_MOTION_TOKEN_OVERRIDES),
  ].join('\n\n') + '\n'
}

type PainterCardPalette = Readonly<{ fill: string; stroke: string }>

export type PainterPalette = Readonly<{
  cacheKey: `eido-design-tokens:v1:${ThemeId}:${string}`
  theme: ThemeId
  board: Readonly<{ fill: string; gridDot: string }>
  cards: Readonly<{
    note: PainterCardPalette
    ask: PainterCardPalette
    result: PainterCardPalette
    title: PainterCardPalette
    group: PainterCardPalette
    mod: PainterCardPalette
    conversation: PainterCardPalette
  }>
  connections: Readonly<{ helps: string; avoid: string; modifies: string }>
  selection: string
  hover: string
  agentUnadoptedAccent: string
  port: PainterCardPalette
  badge: PainterCardPalette
  label: Readonly<{ ink: string; softInk: string; halo: string }>
}>

export function painterPaletteIdentity(palette: PainterPalette): string {
  return JSON.stringify(palette)
}

const PAINTER_IDENTITY_TOKEN_NAMES = [
  '--e-surface-ground',
  '--e-grid-dot',
  '--e-surface-card',
  '--e-line-surface',
  '--e-mod',
  '--e-convo',
  '--e-go',
  '--e-avoid',
  '--e-ink',
  '--e-ink-soft',
  '--e-agent-unadopted-accent',
] as const satisfies readonly DesignTokenName[]

function mixHex(foreground: string, background: string, foregroundWeight: number): string {
  const channel = (value: string, offset: number) => Number.parseInt(value.slice(offset, offset + 2), 16)
  const mixed = [1, 3, 5].map(offset =>
    Math.round(
      channel(foreground, offset) * foregroundWeight +
        channel(background, offset) * (1 - foregroundWeight),
    ),
  )
  return `#${mixed.map(value => value.toString(16).padStart(2, '0')).join('')}`
}

export function painterPaletteForTheme(theme: ThemeId): PainterPalette {
  const tokens = designTokensForTheme(theme)
  const painterIdentity = PAINTER_IDENTITY_TOKEN_NAMES.map(name => tokens[name]).join('|')
  const neutral = {
    fill: tokens['--e-surface-card'],
    stroke: tokens['--e-line-surface'],
  }

  return {
    cacheKey: `eido-design-tokens:v1:${theme}:${painterIdentity}`,
    theme,
    board: {
      fill: tokens['--e-surface-ground'],
      gridDot: tokens['--e-grid-dot'],
    },
    cards: {
      note: neutral,
      ask: neutral,
      result: neutral,
      title: neutral,
      group: neutral,
      mod: {
        fill: mixHex(tokens['--e-mod'], tokens['--e-surface-card'], 0.12),
        stroke: tokens['--e-mod'],
      },
      conversation: {
        fill: mixHex(tokens['--e-convo'], tokens['--e-surface-card'], 0.12),
        stroke: tokens['--e-convo'],
      },
    },
    connections: {
      helps: tokens['--e-go'],
      avoid: tokens['--e-avoid'],
      modifies: tokens['--e-mod'],
    },
    selection: tokens['--e-go'],
    hover: tokens['--e-go'],
    agentUnadoptedAccent: tokens['--e-agent-unadopted-accent'],
    port: {
      fill: tokens['--e-surface-ground'],
      stroke: tokens['--e-ink'],
    },
    badge: neutral,
    label: {
      ink: tokens['--e-ink'],
      softInk: tokens['--e-ink-soft'],
      halo: tokens['--e-surface-ground'],
    },
  }
}
