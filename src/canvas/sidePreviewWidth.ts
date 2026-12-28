import { SIDE_PREVIEW_METRICS } from '../ui/tokens'

const STORAGE_KEY = 'eido-side-preview-width'
const { minWidth, maxDefaultWidth, defaultShare, defaultBoardWidth, minBoardWidth } = SIDE_PREVIEW_METRICS

export function maximumSidePreviewWidth(viewport: number): number {
  return Math.max(minWidth, viewport - minBoardWidth)
}

export function sidePreviewWidth(chosen: number | null, viewport: number): number {
  const width = chosen ?? Math.min(viewport - defaultBoardWidth, viewport * defaultShare, maxDefaultWidth)
  return Math.min(Math.max(width, minWidth), maximumSidePreviewWidth(viewport))
}

export function loadSidePreviewWidth(): number | null {
  try {
    const saved = Number(window.localStorage.getItem(STORAGE_KEY))
    return Number.isFinite(saved) && saved >= minWidth ? saved : null
  } catch {
    return null
  }
}

export function saveSidePreviewWidth(width: number | null): void {
  try {
    if (width === null) window.localStorage.removeItem(STORAGE_KEY)
    else window.localStorage.setItem(STORAGE_KEY, String(Math.round(width)))
  } catch {
  }
}
