const SVG_NS = 'http://www.w3.org/2000/svg'

const MOD_GLYPH_PATHS = {
  x: 'M3 3L9 9M9 3L3 9',
  plus: 'M6 2.5V9.5M2.5 6H9.5',
  minus: 'M2.5 6H9.5',
  chevron: 'M3 4.5L6 7.5L9 4.5',
  gripVertical: 'M4 2.5h.01 M8 2.5h.01 M4 6h.01 M8 6h.01 M4 9.5h.01 M8 9.5h.01',
  rotateCcw: 'M1.5 1.5V5H5 M1.7 5A4.3 4.3 0 1 1 2.5 9',
} as const

export type ModGlyphKind = keyof typeof MOD_GLYPH_PATHS

export function createModGlyphSvg(kind: ModGlyphKind): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('xmlns', SVG_NS)
  svg.setAttribute('viewBox', '0 0 12 12')
  svg.setAttribute('width', '10')
  svg.setAttribute('height', '10')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.6')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  svg.dataset.modGlyph = kind
  const path = document.createElementNS(SVG_NS, 'path')
  path.setAttribute('d', MOD_GLYPH_PATHS[kind])
  svg.append(path)
  return svg
}
