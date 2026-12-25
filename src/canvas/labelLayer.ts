import type { CanvasDisplayPriority, DetailBand } from './boardScene'
import type { BoardViewportSize } from './renderPlanning'
import {
  DEFAULT_THEME,
  designTokensForTheme,
  painterPaletteForTheme,
  painterPaletteIdentity,
  type PainterPalette,
} from '../ui/tokens'

const DEFAULT_PAINTER_PALETTE = painterPaletteForTheme(DEFAULT_THEME)
const DEFAULT_DESIGN_TOKENS = designTokensForTheme(DEFAULT_THEME)

export const LABEL_FONT_PX = Number.parseFloat(DEFAULT_DESIGN_TOKENS['--e-fs-label'])
export const LABEL_FONT_WEIGHT = 500
export const LABEL_FONT_FAMILY = DEFAULT_DESIGN_TOKENS['--e-mono']
export const LABEL_FONT = `${LABEL_FONT_WEIGHT} ${LABEL_FONT_PX}px ${LABEL_FONT_FAMILY}`
export const LABEL_FONT_LOAD = `${LABEL_FONT_WEIGHT} ${LABEL_FONT_PX}px "JetBrains Mono"`
export const LABEL_FONT_SAMPLE = 'Eido ASK RESULT MOD GROUP CONVERSATION 0123456789 → \u2014 …'
export const LABEL_HALO_PX = 3
export const LABEL_MIN_CONTRAST = 4.5
export const LABEL_MIN_MAX_WIDTH_PX = 220
export const LABEL_MAX_RENDER_WIDTH_PX = 512
export const LABEL_ANCHOR_OFFSET_X_PX = 6
export const LABEL_ANCHOR_OFFSET_Y_PX = 11

export const LABEL_AREA_PER_LABEL_PX2 = 6000
export const LABEL_CACHE_MAX_BYTES = 64 * 1024 * 1024

export const LABEL_BITMAP_PAD_PX = 3
export const LABEL_BITMAP_BASELINE_PX = LABEL_BITMAP_PAD_PX + LABEL_FONT_PX
export const LABEL_BITMAP_CSS_HEIGHT_PX = Math.ceil(LABEL_FONT_PX * 1.4) + LABEL_BITMAP_PAD_PX * 2

export const LABEL_MAX_ENTRY_BYTES =
  (LABEL_MAX_RENDER_WIDTH_PX + LABEL_BITMAP_PAD_PX * 2) * 2 * (LABEL_BITMAP_CSS_HEIGHT_PX * 2) * 4
export const LABEL_FRAME_LABEL_CAP = Math.floor(LABEL_CACHE_MAX_BYTES / LABEL_MAX_ENTRY_BYTES)

export function labelMaxWidthPx(cardWidthPx: number): number {
  return Math.max(LABEL_MIN_MAX_WIDTH_PX, cardWidthPx)
}

export function labelRenderMaxWidthPx(cardWidthPx: number): number {
  return Math.min(labelMaxWidthPx(cardWidthPx), LABEL_MAX_RENDER_WIDTH_PX)
}

export function labelBandEligible(
  band: DetailBand,
  displayPriority: CanvasDisplayPriority,
  hovered = false,
  selected = false,
): boolean {
  if (band === 'reading') return false
  if (band === 'map') return displayPriority === 'landmark' || labelPriorityTier(displayPriority, hovered, selected) === 0
  return true
}

export function paintedLabelFrameCap(viewportSize: BoardViewportSize): number {
  const area = Math.max(0, viewportSize.width) * Math.max(0, viewportSize.height)
  return Math.min(Math.ceil(area / LABEL_AREA_PER_LABEL_PX2), LABEL_FRAME_LABEL_CAP)
}

export function relativeLuminance(color: string): number | null {
  const rgb = parseHexColor(color)
  return rgb ? luminanceOfRgb(rgb) : null
}

export function labelHaloForPalette(palette: PainterPalette): string {
  return withHexAlpha(palette.board.fill, 0.92)
}

export const LABEL_HALO_COLOR = labelHaloForPalette(DEFAULT_PAINTER_PALETTE)
export const LABEL_FALLBACK_INK = DEFAULT_PAINTER_PALETTE.label.ink
const defaultGroundLuminance = relativeLuminance(DEFAULT_PAINTER_PALETTE.board.fill) ?? 0
export const LABEL_INK_MAX_LUMINANCE =
  (defaultGroundLuminance + 0.05) / LABEL_MIN_CONTRAST - 0.05

export function darkenToLabelInk(color: string): string {
  return resolveLabelInk(DEFAULT_PAINTER_PALETTE, color)
}

export type LabelInkResolver = {
  resolve(palette: PainterPalette, color: string): string
  memoSize(): number
}

export const LABEL_INK_MEMO_MAX_ENTRIES = 512

export function createLabelInkResolver(
  resolveInk: (palette: PainterPalette, color: string) => string = resolveLabelInk,
  maxEntries: number = LABEL_INK_MEMO_MAX_ENTRIES,
): LabelInkResolver {
  const memo = new Map<string, string>()
  return {
    resolve(palette, color) {
      const key = JSON.stringify([painterPaletteIdentity(palette), color])
      const hit = memo.get(key)
      if (hit !== undefined) {
        memo.delete(key)
        memo.set(key, hit)
        return hit
      }
      const ink = resolveInk(palette, color)
      if (memo.size >= maxEntries) {
        const oldest = memo.keys().next().value
        if (oldest !== undefined) memo.delete(oldest)
      }
      memo.set(key, ink)
      return ink
    },
    memoSize: () => memo.size,
  }
}

export function resolveLabelInk(palette: PainterPalette, color: string): string {
  const source = parseHexColor(color)
  const ground = parseHexColor(palette.board.fill)
  const fallback = parseHexColor(palette.label.ink)
  if (!source || !ground || !fallback) return palette.label.ink
  if (contrastRatio(source, ground) >= LABEL_MIN_CONTRAST) return color

  for (let step = 1; step <= 1024; step += 1) {
    const amount = step / 1024
    const mixed: Rgb = [
      Math.round(source[0] + (fallback[0] - source[0]) * amount),
      Math.round(source[1] + (fallback[1] - source[1]) * amount),
      Math.round(source[2] + (fallback[2] - source[2]) * amount),
    ]
    if (contrastRatio(mixed, ground) >= LABEL_MIN_CONTRAST) return rgbToHex(mixed)
  }
  return palette.label.ink
}

type Rgb = [number, number, number]

function parseHexColor(color: string): Rgb | null {
  const normalized = color.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(normalized)) {
    const value = Number.parseInt(normalized.slice(1), 16)
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255]
  }
  if (/^#[0-9a-fA-F]{3}$/.test(normalized)) {
    return [
      Number.parseInt(normalized[1] + normalized[1], 16),
      Number.parseInt(normalized[2] + normalized[2], 16),
      Number.parseInt(normalized[3] + normalized[3], 16),
    ]
  }
  return null
}

function luminanceOfRgb(rgb: Rgb): number {
  const [r, g, b] = rgb.map((channel) => {
    const scaled = channel / 255
    return scaled <= 0.04045 ? scaled / 12.92 : Math.pow((scaled + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const lighter = Math.max(luminanceOfRgb(a), luminanceOfRgb(b))
  const darker = Math.min(luminanceOfRgb(a), luminanceOfRgb(b))
  return (lighter + 0.05) / (darker + 0.05)
}

function rgbToHex(rgb: Rgb): string {
  return `#${rgb.map((channel) => Math.max(0, Math.min(255, channel)).toString(16).padStart(2, '0')).join('')}`
}

function withHexAlpha(color: string, alpha: number): string {
  const rgb = parseHexColor(color)
  return rgb ? `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})` : color
}

export async function loadLabelFont(fonts: Pick<FontFaceSet, 'load'>): Promise<void> {
  await fonts.load(LABEL_FONT_LOAD, LABEL_FONT_SAMPLE)
}

export type LabelBitmap = {
  source: CanvasImageSource
  cssWidth: number
  cssHeight: number
  bytes: number
}

export type LabelBitmapContextFactory = (
  deviceWidth: number,
  deviceHeight: number,
) => { source: CanvasImageSource; context: CanvasRenderingContext2D } | null

export type LabelBitmapRequest = {
  text: string
  ink: string
  paletteKey: string
  halo: string
  font: string
  fontRevision: number
  dpr: number
  textWidthPx: number
}

export type LabelBitmapCache = {
  beginFrame(): void
  bitmapFor(request: LabelBitmapRequest): LabelBitmap | null
  missesThisFrame(): number
  entryCount(): number
  byteSize(): number
}

export function createLabelBitmapCache(
  options: { maxBytes?: number; createBitmapContext?: LabelBitmapContextFactory } = {},
): LabelBitmapCache {
  const maxBytes = options.maxBytes ?? LABEL_CACHE_MAX_BYTES
  const createBitmapContext = options.createBitmapContext ?? defaultBitmapContextFactory
  const entries = new Map<string, LabelBitmap>()
  let bytes = 0
  let misses = 0

  return {
    beginFrame() {
      misses = 0
    },
    bitmapFor(request) {
      const key = JSON.stringify([
        request.paletteKey,
        request.halo,
        request.font,
        request.fontRevision,
        request.text,
        request.ink,
        request.textWidthPx,
        request.dpr,
      ])
      const hit = entries.get(key)
      if (hit) {
        entries.delete(key)
        entries.set(key, hit)
        return hit
      }
      misses += 1
      const cssWidth = Math.ceil(request.textWidthPx) + LABEL_BITMAP_PAD_PX * 2
      const cssHeight = LABEL_BITMAP_CSS_HEIGHT_PX
      const deviceWidth = Math.max(1, Math.ceil(cssWidth * request.dpr))
      const deviceHeight = Math.max(1, Math.ceil(cssHeight * request.dpr))
      const entryBytes = deviceWidth * deviceHeight * 4
      if (
        request.textWidthPx > LABEL_MAX_RENDER_WIDTH_PX ||
        entryBytes > LABEL_MAX_ENTRY_BYTES ||
        entryBytes > maxBytes
      ) {
        return null
      }
      const rendered = renderLabelBitmap(
        request,
        { cssWidth, cssHeight, deviceWidth, deviceHeight, bytes: entryBytes },
        createBitmapContext,
      )
      if (!rendered) return null
      entries.set(key, rendered)
      bytes += rendered.bytes
      for (const [staleKey, stale] of entries) {
        if (bytes <= maxBytes) break
        entries.delete(staleKey)
        bytes -= stale.bytes
      }
      return rendered
    },
    missesThisFrame: () => misses,
    entryCount: () => entries.size,
    byteSize: () => bytes,
  }
}

function defaultBitmapContextFactory(deviceWidth: number, deviceHeight: number) {
  if (typeof document === 'undefined') return null
  const canvas = document.createElement('canvas')
  canvas.width = deviceWidth
  canvas.height = deviceHeight
  try {
    const context = canvas.getContext('2d')
    return context ? { source: canvas, context } : null
  } catch {
    return null
  }
}

function renderLabelBitmap(
  request: LabelBitmapRequest,
  footprint: { cssWidth: number; cssHeight: number; deviceWidth: number; deviceHeight: number; bytes: number },
  createBitmapContext: LabelBitmapContextFactory,
): LabelBitmap | null {
  const { cssWidth, cssHeight, deviceWidth, deviceHeight, bytes } = footprint
  const target = createBitmapContext(deviceWidth, deviceHeight)
  if (!target) return null

  const { source, context } = target
  context.setTransform(request.dpr, 0, 0, request.dpr, 0, 0)
  context.font = request.font
  context.textBaseline = 'alphabetic'
  applyHaloStroke(context, request.halo)
  context.strokeText(request.text, LABEL_BITMAP_PAD_PX, LABEL_BITMAP_BASELINE_PX)
  context.fillStyle = request.ink
  context.fillText(request.text, LABEL_BITMAP_PAD_PX, LABEL_BITMAP_BASELINE_PX)
  return { source, cssWidth, cssHeight, bytes }
}

function applyHaloStroke(context: CanvasRenderingContext2D, halo: string) {
  context.lineJoin = 'round'
  context.miterLimit = 2
  context.lineWidth = LABEL_HALO_PX
  context.strokeStyle = halo
}

const ELLIPSIS = '…'
const ELLIPSIS_MEMO_MAX_ENTRIES = 4096
const ellipsisMemoByContext = new WeakMap<CanvasRenderingContext2D, Map<string, ResolvedLabelText>>()
let ellipsisMemoMisses = 0

export function labelEllipsisMissesForTests(): number {
  return ellipsisMemoMisses
}

export type ResolvedLabelText = { text: string; widthPx: number }

export function ellipsizeToWidth(
  text: string,
  maxWidthPx: number,
  measure: (candidate: string) => number,
): ResolvedLabelText {
  const fullWidth = measure(text)
  if (fullWidth <= maxWidthPx) return { text, widthPx: fullWidth }

  let low = 0
  let high = text.length - 1
  let best: ResolvedLabelText = { text: ELLIPSIS, widthPx: measure(ELLIPSIS) }
  while (low <= high) {
    const mid = (low + high) >> 1
    const candidate = text.slice(0, mid) + ELLIPSIS
    const width = measure(candidate)
    if (width <= maxWidthPx) {
      best = { text: candidate, widthPx: width }
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return best
}

function memoisedEllipsize(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidthPx: number,
  font: string,
  fontRevision: number,
): ResolvedLabelText {
  let memo = ellipsisMemoByContext.get(context)
  if (!memo) {
    memo = new Map()
    ellipsisMemoByContext.set(context, memo)
  }
  const key = JSON.stringify([font, fontRevision, maxWidthPx, text])
  const hit = memo.get(key)
  if (hit) return hit
  ellipsisMemoMisses += 1
  if (memo.size >= ELLIPSIS_MEMO_MAX_ENTRIES) memo.clear()
  const resolved = ellipsizeToWidth(text, maxWidthPx, (candidate) => context.measureText(candidate).width)
  memo.set(key, resolved)
  return resolved
}

export type LabelCandidate = {
  id: string
  text: string
  displayPriority: CanvasDisplayPriority
  pinToRegion: boolean
  color: string
  hovered: boolean
  selected: boolean
  mountedInReading: boolean
  ordinaryAlpha?: number
  x: number
  y: number
  width: number
  height: number
}

export function labelAnchor(
  candidate: Pick<LabelCandidate, 'x' | 'y' | 'width' | 'height' | 'pinToRegion'>,
  viewportSize: BoardViewportSize,
  labelWidthPx = 0,
): {
  x: number
  y: number
} {
  return {
    x: anchorXFor(candidate, viewportSize, labelWidthPx),
    y: anchorYFor(candidate, viewportSize),
  }
}

function anchorXFor(
  candidate: Pick<LabelCandidate, 'x' | 'pinToRegion'>,
  viewportSize: BoardViewportSize,
  labelWidthPx: number,
): number {
  const x = candidate.x + LABEL_ANCHOR_OFFSET_X_PX
  if (!candidate.pinToRegion) return x
  const maxX = viewportSize.width - labelWidthPx - LABEL_BITMAP_PAD_PX
  return Math.max(LABEL_BITMAP_PAD_PX, Math.min(x, maxX))
}

function anchorYFor(
  candidate: Pick<LabelCandidate, 'y' | 'pinToRegion'>,
  viewportSize: BoardViewportSize,
): number {
  const y = candidate.y + LABEL_ANCHOR_OFFSET_Y_PX
  if (!candidate.pinToRegion) return y
  const maxY = viewportSize.height - (LABEL_BITMAP_CSS_HEIGHT_PX - LABEL_BITMAP_BASELINE_PX)
  return Math.max(LABEL_BITMAP_BASELINE_PX, Math.min(y, maxY))
}

export const LABEL_CONTEST_FADE_PX = 6

const isLandmarkPriority = (displayPriority: CanvasDisplayPriority) => displayPriority === 'landmark'

export function labelPriorityTier(
  displayPriority: CanvasDisplayPriority,
  hovered: boolean,
  selected: boolean,
): 0 | 1 | 2 | 3 {
  if (hovered || selected) return 0
  if (isLandmarkPriority(displayPriority)) return 1
  if (displayPriority === 'user-authored') return 2
  return 3
}

function compareLabelRank(
  aTier: number,
  aHovered: boolean,
  aArea: number,
  aId: string,
  bTier: number,
  bHovered: boolean,
  bArea: number,
  bId: string,
): number {
  if (aTier !== bTier) return aTier - bTier
  if (aHovered !== bHovered) return aHovered ? -1 : 1
  if (aArea !== bArea) return bArea - aArea
  return aId < bId ? -1 : aId > bId ? 1 : 0
}

export function sortLabelCandidateIndices(candidates: readonly LabelCandidate[]): number[] {
  const tiers = candidates.map((c) => labelPriorityTier(c.displayPriority, c.hovered, c.selected))
  const areas = candidates.map((c) => c.width * c.height)
  return candidates
    .map((_, index) => index)
    .sort((a, b) =>
      compareLabelRank(
        tiers[a],
        candidates[a].hovered,
        areas[a],
        candidates[a].id,
        tiers[b],
        candidates[b].hovered,
        areas[b],
        candidates[b].id,
      ),
    )
}

export type LabelSortKey = {
  rankInputsEpoch: number
  summariesIdentity: unknown
  hoveredCardId: string | null
  selectedCardIds: ReadonlySet<string>
}

export type LabelSortEntryVisitor = (id: string, displayPriority: CanvasDisplayPriority, area: number) => void

export type LabelSortInputs = (visit: LabelSortEntryVisitor) => void

export type LabelSortCache = {
  ranks(key: LabelSortKey, forEachEntry: LabelSortInputs): ReadonlyMap<string, number>
  sortCountForTests(): number
}

export function createLabelSortCache(): LabelSortCache {
  let initialized = false
  let lastEpoch = 0
  let lastSummaries: unknown = null
  let lastHovered: string | null = null
  let lastSelected: ReadonlySet<string> | null = null
  const ids: string[] = []
  const priorities: CanvasDisplayPriority[] = []
  const areas: number[] = []
  let ranks = new Map<string, number>()
  let sortCount = 0

  return {
    ranks(key, forEachEntry) {
      if (
        initialized &&
        key.rankInputsEpoch === lastEpoch &&
        key.summariesIdentity === lastSummaries &&
        key.hoveredCardId === lastHovered &&
        key.selectedCardIds === lastSelected
      ) {
        return ranks
      }
      initialized = true
      lastEpoch = key.rankInputsEpoch
      lastSummaries = key.summariesIdentity
      lastHovered = key.hoveredCardId
      lastSelected = key.selectedCardIds
      sortCount += 1
      let entryCount = 0
      forEachEntry((id, displayPriority, area) => {
        ids[entryCount] = id
        priorities[entryCount] = displayPriority
        areas[entryCount] = area
        entryCount += 1
      })
      ids.length = entryCount
      priorities.length = entryCount
      areas.length = entryCount
      const tiers = new Array<number>(entryCount)
      for (let index = 0; index < entryCount; index += 1) {
        tiers[index] = labelPriorityTier(
          priorities[index],
          ids[index] === key.hoveredCardId,
          key.selectedCardIds.has(ids[index]),
        )
      }
      const order = Array.from({ length: entryCount }, (_, index) => index).sort((a, b) => {
        const aHovered = ids[a] === key.hoveredCardId
        const bHovered = ids[b] === key.hoveredCardId
        return compareLabelRank(tiers[a], aHovered, areas[a], ids[a], tiers[b], bHovered, areas[b], ids[b])
      })
      ranks = new Map()
      for (let rank = 0; rank < order.length; rank += 1) ranks.set(ids[order[rank]], rank)
      return ranks
    },
    sortCountForTests: () => sortCount,
  }
}

const orderScratch: number[] = []
const rankScratch: number[] = []

function orderCandidatesByRank(
  candidates: readonly LabelCandidate[],
  ranks: ReadonlyMap<string, number>,
): number {
  for (let index = 0; index < candidates.length; index += 1) {
    const rank = ranks.get(candidates[index].id)
    if (rank === undefined) return -1
    rankScratch[index] = rank
    orderScratch[index] = index
  }
  orderScratch.length = candidates.length
  orderScratch.sort((a, b) => rankScratch[a] - rankScratch[b])
  return candidates.length
}

export type LabelRect = { left: number; top: number; right: number; bottom: number }

function penetrationOf(
  aLeft: number,
  aTop: number,
  aRight: number,
  aBottom: number,
  bLeft: number,
  bTop: number,
  bRight: number,
  bBottom: number,
): number {
  const overlapX = Math.min(aRight, bRight) - Math.max(aLeft, bLeft)
  if (overlapX <= 0) return 0
  const overlapY = Math.min(aBottom, bBottom) - Math.max(aTop, bTop)
  if (overlapY <= 0) return 0
  return Math.min(overlapX, overlapY)
}

export function labelOverlapPenetrationPx(a: LabelRect, b: LabelRect): number {
  return penetrationOf(a.left, a.top, a.right, a.bottom, b.left, b.top, b.right, b.bottom)
}

export function labelContestOpacity(penetrationPx: number, fadePx: number = LABEL_CONTEST_FADE_PX): number {
  if (penetrationPx <= 0) return 1
  if (fadePx <= 0 || penetrationPx >= fadePx) return 0
  const t = 1 - penetrationPx / fadePx
  return t * t * (3 - 2 * t)
}

export type LabelPlacementOutcome = 'drawn' | 'ramped' | 'dropped'

export type LabelPlacement = {
  index: number
  id: string
  text: string
  widthPx: number
  anchorX: number
  anchorY: number
  opacity: number
  outcome: LabelPlacementOutcome
}

export type LabelDeclutterResult = {
  placements: LabelPlacement[]
  droppedIds: string[]
  drawn: number
  ramped: number
  dropped: number
  eligibleLabelCandidateCount: number
}

const LABEL_GRID_CELL_PX = 128
const LABEL_GRID_CLAMP = 4096

type PlacedLabelGrid = ReturnType<typeof createPlacedLabelGrid>

function createPlacedLabelGrid() {
  const cells = new Map<number, number[]>()
  const bucketPool: number[][] = []
  const activeBuckets: number[][] = []
  const lefts: number[] = []
  const tops: number[] = []
  const rights: number[] = []
  const bottoms: number[] = []
  const visibilities: number[] = []
  const lastVisit: number[] = []
  let placedCount = 0
  let stamp = 0

  const cellCoord = (px: number) =>
    Math.max(-LABEL_GRID_CLAMP, Math.min(LABEL_GRID_CLAMP - 1, Math.floor(px / LABEL_GRID_CELL_PX)))

  return {
    reset() {
      for (const bucket of activeBuckets) {
        bucket.length = 0
        bucketPool.push(bucket)
      }
      activeBuckets.length = 0
      cells.clear()
      placedCount = 0
    },
    visibilityAgainst(left: number, top: number, right: number, bottom: number, fadePx: number): number {
      stamp += 1
      let visibility = 1
      const x0 = cellCoord(left)
      const x1 = cellCoord(right)
      const y0 = cellCoord(top)
      const y1 = cellCoord(bottom)
      for (let cy = y0; cy <= y1; cy += 1) {
        for (let cx = x0; cx <= x1; cx += 1) {
          const bucket = cells.get((cy + LABEL_GRID_CLAMP) * LABEL_GRID_CLAMP * 2 + (cx + LABEL_GRID_CLAMP))
          if (!bucket) continue
          for (const placed of bucket) {
            if (lastVisit[placed] === stamp) continue
            lastVisit[placed] = stamp
            const penetration = penetrationOf(
              left,
              top,
              right,
              bottom,
              lefts[placed],
              tops[placed],
              rights[placed],
              bottoms[placed],
            )
            if (penetration <= 0) continue
            visibility *= 1 - visibilities[placed] * (1 - labelContestOpacity(penetration, fadePx))
            if (visibility === 0) return 0
          }
        }
      }
      return visibility
    },
    place(left: number, top: number, right: number, bottom: number, visibility: number) {
      const index = placedCount
      placedCount += 1
      lefts[index] = left
      tops[index] = top
      rights[index] = right
      bottoms[index] = bottom
      visibilities[index] = visibility
      lastVisit[index] = 0
      const x0 = cellCoord(left)
      const x1 = cellCoord(right)
      const y0 = cellCoord(top)
      const y1 = cellCoord(bottom)
      for (let cy = y0; cy <= y1; cy += 1) {
        for (let cx = x0; cx <= x1; cx += 1) {
          const key = (cy + LABEL_GRID_CLAMP) * LABEL_GRID_CLAMP * 2 + (cx + LABEL_GRID_CLAMP)
          let bucket = cells.get(key)
          if (!bucket) {
            bucket = bucketPool.pop() ?? []
            cells.set(key, bucket)
            activeBuckets.push(bucket)
          }
          bucket.push(index)
        }
      }
    },
  }
}

const sharedPlacedLabelGrid: PlacedLabelGrid = createPlacedLabelGrid()

type LabelWalkCounters = {
  drawn: number
  ramped: number
  dropped: number
  eligibleLabelCandidateCount: number
}

function walkLabelDeclutter(
  {
    band,
    candidates,
    viewportSize,
    resolveText,
    order,
    orderCount,
    fadePx,
    cap,
  }: {
    band: DetailBand
    candidates: readonly LabelCandidate[]
    viewportSize: BoardViewportSize
    resolveText: (text: string, maxWidthPx: number) => ResolvedLabelText
    order: ArrayLike<number>
    orderCount: number
    fadePx: number
    cap: number
  },
  onPlaced: (
    index: number,
    text: string,
    widthPx: number,
    anchorX: number,
    anchorY: number,
    opacity: number,
  ) => void,
  onDropped?: (index: number) => void,
): LabelWalkCounters {
  const grid = sharedPlacedLabelGrid
  grid.reset()
  let drawn = 0
  let ramped = 0
  let dropped = 0
  let eligibleLabelCandidateCount = 0

  for (let at = 0; at < orderCount; at += 1) {
    const index = order[at]
    const candidate = candidates[index]
    if (candidate.text.length === 0) continue
    if (band === 'reading') {
      if (candidate.mountedInReading) continue
    } else if (!labelBandEligible(band, candidate.displayPriority, candidate.hovered, candidate.selected)) {
      continue
    }
    eligibleLabelCandidateCount += 1

    if (drawn + ramped >= cap) {
      dropped += 1
      onDropped?.(index)
      continue
    }

    const full = resolveText(candidate.text, labelRenderMaxWidthPx(candidate.width))
    const anchorY = anchorYFor(candidate, viewportSize)
    const top = anchorY - LABEL_BITMAP_BASELINE_PX
    const bottom = top + LABEL_BITMAP_CSS_HEIGHT_PX
    let resolved = full
    let anchorX = anchorXFor(candidate, viewportSize, full.widthPx)
    let left = anchorX - LABEL_BITMAP_PAD_PX
    let right = left + Math.ceil(full.widthPx) + LABEL_BITMAP_PAD_PX * 2
    const collisionImmune = candidate.hovered || isLandmarkPriority(candidate.displayPriority)
    let visibility = collisionImmune ? 1 : grid.visibilityAgainst(left, top, right, bottom, fadePx)

    if (!collisionImmune && visibility < 1) {
      const cardFitWidthPx = Math.max(0, candidate.width - LABEL_ANCHOR_OFFSET_X_PX)
      if (cardFitWidthPx < full.widthPx) {
        const fit = resolveText(candidate.text, cardFitWidthPx)
        if (fit.widthPx < full.widthPx) {
          const fitAnchorX = anchorXFor(candidate, viewportSize, fit.widthPx)
          const fitLeft = fitAnchorX - LABEL_BITMAP_PAD_PX
          const fitRight = fitLeft + Math.ceil(fit.widthPx) + LABEL_BITMAP_PAD_PX * 2
          const fitVisibility = grid.visibilityAgainst(fitLeft, top, fitRight, bottom, fadePx)
          if (fitVisibility > visibility) {
            resolved = fit
            anchorX = fitAnchorX
            left = fitLeft
            right = fitRight
            visibility = fitVisibility
          }
        }
      }
    }

    if (visibility === 0) {
      dropped += 1
      onDropped?.(index)
      continue
    }
    grid.place(left, top, right, bottom, visibility)
    if (visibility === 1) drawn += 1
    else ramped += 1
    onPlaced(index, resolved.text, resolved.widthPx, anchorX, anchorY, visibility)
  }

  return { drawn, ramped, dropped, eligibleLabelCandidateCount }
}

let labelPlacementObjectAllocations = 0

export function labelPlacementObjectsForTests(): number {
  return labelPlacementObjectAllocations
}

export function declutterLabels({
  band,
  candidates,
  viewportSize,
  resolveText,
  order,
  fadePx = LABEL_CONTEST_FADE_PX,
  paintCap,
}: {
  band: DetailBand
  candidates: readonly LabelCandidate[]
  viewportSize: BoardViewportSize
  resolveText: (text: string, maxWidthPx: number) => ResolvedLabelText
  order?: readonly number[]
  fadePx?: number
  paintCap?: number
}): LabelDeclutterResult {
  const walkOrder = order ?? sortLabelCandidateIndices(candidates)
  const placements: LabelPlacement[] = []
  const droppedIds: string[] = []
  const counters = walkLabelDeclutter(
    {
      band,
      candidates,
      viewportSize,
      resolveText,
      order: walkOrder,
      orderCount: walkOrder.length,
      fadePx,
      cap: paintCap ?? paintedLabelFrameCap(viewportSize),
    },
    (index, text, widthPx, anchorX, anchorY, opacity) => {
      labelPlacementObjectAllocations += 1
      placements.push({
        index,
        id: candidates[index].id,
        text,
        widthPx,
        anchorX,
        anchorY,
        opacity,
        outcome: opacity === 1 ? 'drawn' : 'ramped',
      })
    },
    (index) => {
      labelPlacementObjectAllocations += 1
      const candidate = candidates[index]
      droppedIds.push(candidate.id)
      placements.push({
        index,
        id: candidate.id,
        text: candidate.text,
        widthPx: 0,
        anchorX: candidate.x + LABEL_ANCHOR_OFFSET_X_PX,
        anchorY: candidate.y + LABEL_ANCHOR_OFFSET_Y_PX,
        opacity: 0,
        outcome: 'dropped',
      })
    },
  )
  return { placements, droppedIds, ...counters }
}

export type LabelPaintCounters = {
  paintedLabelCount: number
  labelCacheMissesPerFrame: number
  cacheEntries: number
  cacheBytes: number
  drawn: number
  ramped: number
  dropped: number
  eligibleLabelCandidateCount: number
  trackedCandidateOutcome?: 'ineligible' | 'drawn' | 'ramped' | 'dropped'
}

const sharedLabelBitmapCache = createLabelBitmapCache()
let sharedInkResolveInvocations = 0
const sharedLabelInk = createLabelInkResolver((palette, color) => {
  sharedInkResolveInvocations += 1
  return resolveLabelInk(palette, color)
})
const sharedLabelSortCache = createLabelSortCache()

export function labelInkDarkenInvocationsForTests(): number {
  return sharedInkResolveInvocations
}

export function labelDeclutterSortsForTests(): number {
  return sharedLabelSortCache.sortCountForTests()
}

const paintIndices: number[] = []
const paintTexts: string[] = []
const paintWidths: number[] = []
const paintAnchorXs: number[] = []
const paintAnchorYs: number[] = []
const paintOpacities: number[] = []
let paintCount = 0

export function labelPaintScratchCountForTests(): number {
  return paintCount
}

export function drawLabels({
  context,
  band,
  candidates,
  ordinaryLabelAlpha = 1,
  viewportSize,
  devicePixelRatio,
  palette,
  paintIdentity = painterPaletteIdentity(palette),
  fontRevision = 0,
  cache = sharedLabelBitmapCache,
  ink = sharedLabelInk,
  sortCache = sharedLabelSortCache,
  sortKey,
  sortEntries,
  paintCandidate,
  trackedCandidateId,
}: {
  context: CanvasRenderingContext2D
  band: DetailBand
  candidates: readonly LabelCandidate[]
  ordinaryLabelAlpha?: number
  viewportSize: BoardViewportSize
  devicePixelRatio: number
  palette: PainterPalette
  paintIdentity?: string
  fontRevision?: number
  cache?: LabelBitmapCache
  ink?: LabelInkResolver
  sortCache?: LabelSortCache
  sortKey?: LabelSortKey
  sortEntries?: LabelSortInputs
  paintCandidate?: (candidate: LabelCandidate) => boolean
  trackedCandidateId?: string
}): LabelPaintCounters {
  cache.beginFrame()

  let order: ArrayLike<number>
  let orderCount: number
  const ranked =
    sortKey && sortEntries ? orderCandidatesByRank(candidates, sortCache.ranks(sortKey, sortEntries)) : -1
  if (ranked >= 0) {
    order = orderScratch
    orderCount = ranked
  } else {
    const sorted = sortLabelCandidateIndices(candidates)
    order = sorted
    orderCount = sorted.length
  }

  let contextPrepared = false
  const prepareContext = () => {
    if (contextPrepared) return
    context.save()
    context.font = LABEL_FONT
    context.textBaseline = 'alphabetic'
    contextPrepared = true
  }

  paintCount = 0
  let trackedCandidateOutcome: LabelPaintCounters['trackedCandidateOutcome'] =
    trackedCandidateId === undefined ? undefined : 'ineligible'
  const counters = walkLabelDeclutter(
    {
      band,
      candidates,
      viewportSize,
      resolveText: (text, maxWidthPx) => {
        prepareContext()
        return memoisedEllipsize(context, text, maxWidthPx, LABEL_FONT, fontRevision)
      },
      order,
      orderCount,
      fadePx: LABEL_CONTEST_FADE_PX,
      cap: paintedLabelFrameCap(viewportSize),
    },
    (index, text, widthPx, anchorX, anchorY, opacity) => {
      if (candidates[index].id === trackedCandidateId) {
        trackedCandidateOutcome = opacity === 1 ? 'drawn' : 'ramped'
      }
      paintIndices[paintCount] = index
      paintTexts[paintCount] = text
      paintWidths[paintCount] = widthPx
      paintAnchorXs[paintCount] = anchorX
      paintAnchorYs[paintCount] = anchorY
      paintOpacities[paintCount] = opacity
      paintCount += 1
    },
    (index) => {
      if (candidates[index].id === trackedCandidateId) trackedCandidateOutcome = 'dropped'
    },
  )

  const halo = labelHaloForPalette(palette)
  for (let at = paintCount - 1; at >= 0; at -= 1) {
    prepareContext()
    const candidate = candidates[paintIndices[at]]
    if (paintCandidate && !paintCandidate(candidate)) continue
    const inkColor = ink.resolve(palette, candidate.color)
    const priorityTier = labelPriorityTier(candidate.displayPriority, candidate.hovered, candidate.selected)
    context.globalAlpha =
      paintOpacities[at] * (priorityTier >= 2 ? (candidate.ordinaryAlpha ?? ordinaryLabelAlpha) : 1)
    const bitmap = cache.bitmapFor({
      text: paintTexts[at],
      ink: inkColor,
      paletteKey: paintIdentity,
      halo,
      font: LABEL_FONT,
      fontRevision,
      dpr: devicePixelRatio,
      textWidthPx: paintWidths[at],
    })
    if (bitmap) {
      context.drawImage(
        bitmap.source,
        paintAnchorXs[at] - LABEL_BITMAP_PAD_PX,
        paintAnchorYs[at] - LABEL_BITMAP_BASELINE_PX,
        bitmap.cssWidth,
        bitmap.cssHeight,
      )
    } else {
      applyHaloStroke(context, halo)
      context.strokeText(paintTexts[at], paintAnchorXs[at], paintAnchorYs[at])
      context.fillStyle = inkColor
      context.fillText(paintTexts[at], paintAnchorXs[at], paintAnchorYs[at])
    }
    context.globalAlpha = 1
  }
  if (contextPrepared) context.restore()

  return {
    paintedLabelCount: counters.drawn + counters.ramped,
    labelCacheMissesPerFrame: cache.missesThisFrame(),
    cacheEntries: cache.entryCount(),
    cacheBytes: cache.byteSize(),
    drawn: counters.drawn,
    ramped: counters.ramped,
    dropped: counters.dropped,
    eligibleLabelCandidateCount: counters.eligibleLabelCandidateCount,
    ...(trackedCandidateOutcome === undefined ? {} : { trackedCandidateOutcome }),
  }
}
