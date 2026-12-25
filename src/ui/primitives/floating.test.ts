import { describe, expect, it } from 'vitest'
import {
  computeFloatingPosition,
  computeSideSheetReframe,
  type FloatingPosition,
  type FloatingSide,
} from './floating'

type Rect = Readonly<{ left: number; top: number; right: number; bottom: number; width: number }>

function rect(left: number, top: number, right: number, bottom: number): Rect {
  return { left, top, right, bottom, width: right - left }
}

type Overrides = Partial<Parameters<typeof computeFloatingPosition>[0]>

function settings(card: Rect, overrides: Overrides = {}) {
  return computeFloatingPosition({
    anchor: card,
    width: 344,
    height: 320,
    viewportWidth: 1200,
    viewportHeight: 900,
    topbarHeight: 44,
    gap: 8,
    padding: 12,
    preferredSide: 'right',
    preferredWidth: 344,
    minPreferredWidth: 256,
    bottomClearance: 100,
    ...overrides,
  })
}

function laptop(card: Rect, overrides: Overrides = {}) {
  return settings(card, { viewportWidth: 960, viewportHeight: 600, ...overrides })
}

function coveredPixels(card: Rect, at: FloatingPosition, height = 320) {
  const width = at.width ?? 344
  const tall = Math.min(height, at.maxHeight)
  const x = Math.min(card.right, at.left + width) - Math.max(card.left, at.left)
  const y = Math.min(card.bottom, at.top + tall) - Math.max(card.top, at.top)
  return Math.max(0, x) * Math.max(0, y)
}

function insideWindow(at: FloatingPosition, viewportWidth: number) {
  return at.left >= 12 && at.left + (at.width ?? 344) <= viewportWidth - 12
}

function reframe(card: Rect, viewportWidth: number, viewportHeight: number) {
  return computeSideSheetReframe({
    anchor: card,
    viewportWidth,
    viewportHeight,
    topbarHeight: 44,
    gap: 8,
    padding: 12,
    bottomClearance: 100,
    preferredWidth: 344,
    minPreferredWidth: 256,
    preferredSide: 'right',
  })
}

function moved(card: Rect, at: { left: number; top: number; scale: number }): Rect {
  const width = card.width * at.scale
  const height = (card.bottom - card.top) * at.scale
  return rect(at.left, at.top, at.left + width, at.top + height)
}

function menu(trigger: Rect, preferredSide: FloatingSide, overrides: Overrides = {}) {
  return computeFloatingPosition({
    anchor: trigger,
    width: 200,
    height: 300,
    viewportWidth: 1200,
    viewportHeight: 900,
    topbarHeight: 44,
    gap: 8,
    padding: 12,
    preferredSide,
    ...overrides,
  })
}

describe('computeFloatingPosition: side-docked Settings', () => {
  it('docks right of the Card at its top edge', () => {
    expect(settings(rect(200, 120, 500, 450))).toEqual({
      side: 'right',
      left: 508,
      top: 120,
      maxHeight: 744,
      minWidth: 0,
      maxWidth: 1176,
      width: 344,
    })
  })

  it('keeps the right side on exact equality and flips left one pixel later', () => {
    expect(settings(rect(536, 120, 836, 450))).toMatchObject({ side: 'right', left: 844, top: 120, width: 344 })
    expect(settings(rect(537, 120, 837, 450))).toMatchObject({ side: 'left', left: 185, top: 120, width: 344 })
  })

  it('docks left and lifts the sheet above the dock', () => {
    expect(settings(rect(550, 620, 850, 770))).toEqual({
      side: 'left',
      left: 198,
      top: 480,
      maxHeight: 744,
      minWidth: 0,
      maxWidth: 1176,
      width: 344,
    })
  })

  it('falls back below the Card when neither side fits even at the narrowest width', () => {
    expect(settings(rect(200, 150, 1000, 350))).toEqual({
      side: 'bottom',
      left: 200,
      top: 358,
      maxHeight: 442,
      minWidth: 0,
      maxWidth: 1176,
      width: 344,
    })
  })

  it('falls back above the Card when below has less room', () => {
    expect(settings(rect(200, 550, 1000, 780))).toEqual({
      side: 'top',
      left: 200,
      top: 222,
      maxHeight: 486,
      minWidth: 0,
      maxWidth: 1176,
      width: 344,
    })
  })

  it('clamps the top edge below the top bar', () => {
    expect(settings(rect(200, 10, 500, 280))).toMatchObject({ side: 'right', left: 508, top: 56 })
  })

  it('honors an explicit left preference when both sides fit', () => {
    const card = rect(500, 120, 700, 450)
    expect(settings(card)).toMatchObject({ side: 'right', left: 708 })
    expect(settings(card, { preferredSide: 'left' })).toMatchObject({ side: 'left', left: 148, top: 120 })
  })

  it('uses the right side for a left preference only when the left fails', () => {
    expect(settings(rect(200, 120, 500, 450), { preferredSide: 'left' }))
      .toMatchObject({ side: 'right', left: 508 })
  })

  it('never widens the sheet to match a wide Card', () => {
    const position = settings(rect(100, 120, 1100, 450))
    expect(position.minWidth).toBe(0)
    expect(position.width).toBe(344)
    expect(position.side).toBe('bottom')
    expect(position.left).toBe(100)
  })

  it('tests the requested width, not a zero or constrained measured width', () => {
    const card = rect(537, 120, 837, 450)
    expect(settings(card, { width: 0, height: 0 })).toMatchObject({ side: 'left', left: 185, top: 120 })
    expect(settings(card, { width: 120 })).toMatchObject({ side: 'left', left: 185 })
    const measured = settings(card, { width: 0, preferredWidth: undefined })
    expect(measured).toMatchObject({ side: 'right' })
    expect(measured).not.toHaveProperty('width')
  })

  it('caps the width at a 320px phone viewport', () => {
    expect(settings(rect(10, 120, 310, 450), { viewportWidth: 320 })).toEqual({
      side: 'bottom',
      left: 12,
      top: 458,
      maxHeight: 342,
      minWidth: 0,
      maxWidth: 296,
      width: 296,
    })
  })

  it('shrinks beside a full-height Card instead of covering it from the header', () => {
    const card = rect(300, 60, 900, 790)
    const position = settings(card)
    expect(position).toEqual({
      side: 'right',
      left: 908,
      top: 60,
      maxHeight: 744,
      minWidth: 0,
      maxWidth: 1176,
      width: 280,
    })
    expect(coveredPixels(card, position)).toBe(0)
  })

  it('keeps a short window sheet beside the Card with a scrollable height', () => {
    const card = rect(300, 50, 900, 260)
    expect(settings(card, { viewportHeight: 300 })).toEqual({
      side: 'right',
      left: 908,
      top: 56,
      maxHeight: 144,
      minWidth: 0,
      maxWidth: 1176,
      width: 280,
    })
  })

  it('stays reachable when the layer has no height and when it outgrows the room', () => {
    const card = rect(200, 120, 500, 450)
    expect(settings(card, { height: 0 })).toMatchObject({ side: 'right', top: 120, maxHeight: 744 })
    expect(settings(card, { height: 700 })).toMatchObject({ side: 'right', top: 100, maxHeight: 744 })
    expect(settings(card, { height: 2000 })).toMatchObject({ side: 'right', top: 56, maxHeight: 744 })
  })

  it('returns to the full side after the viewport shrinks and grows again', () => {
    const card = rect(200, 120, 500, 450)
    expect(settings(card)).toMatchObject({ side: 'right', left: 508, width: 344 })
    expect(settings(card, { viewportWidth: 800 })).toMatchObject({ side: 'right', left: 508, width: 280 })
    expect(settings(card, { viewportWidth: 700 })).toMatchObject({ side: 'bottom', left: 200, top: 458, width: 344 })
    expect(settings(card)).toMatchObject({ side: 'right', left: 508, width: 344 })
  })

  it('follows a panned and zoomed Card using its transformed bounds', () => {
    const zoomedOut = rect(100, 100, 250, 265)
    expect(settings(zoomedOut)).toMatchObject({ side: 'right', left: 258, top: 100 })
    const panned = rect(-150, 300, 150, 630)
    expect(settings(panned)).toMatchObject({ side: 'right', left: 158, top: 300 })
  })

  it('never shrinks a sheet that has no narrowest width', () => {
    const card = rect(300, 150, 900, 350)
    expect(settings(card, { minPreferredWidth: undefined })).toMatchObject({ side: 'bottom', width: 344 })
  })
})

describe('computeFloatingPosition: constrained windows keep the Mod face clear', () => {
  const pad = rect(280, 144, 680, 456)

  it('960x600: shrinks the sheet beside a centred Pad and covers none of it', () => {
    const position = laptop(pad)
    expect(position).toEqual({
      side: 'right',
      left: 688,
      top: 144,
      maxHeight: 444,
      minWidth: 0,
      maxWidth: 936,
      width: 260,
    })
    expect(coveredPixels(pad, position)).toBe(0)
    expect(coveredPixels(pad, position, 900)).toBe(0)
    expect(insideWindow(position, 960)).toBe(true)
  })

  it('960x600: takes the opposite side at full width before shrinking', () => {
    const card = rect(400, 144, 760, 456)
    const position = laptop(card)
    expect(position).toMatchObject({ side: 'left', left: 48, width: 344 })
    expect(coveredPixels(card, position)).toBe(0)
  })

  it('960x600: shrinks on the side with more room, not the preferred side', () => {
    const card = rect(330, 144, 650, 456)
    const position = laptop(card)
    expect(position).toMatchObject({ side: 'left', left: 12, width: 310 })
    expect(coveredPixels(card, position)).toBe(0)
  })

  it('left window edge: a flush or half-hidden Pad gets a narrower sheet on its right', () => {
    const flush = rect(0, 144, 620, 456)
    expect(laptop(flush)).toMatchObject({ side: 'right', left: 628, width: 320 })
    expect(coveredPixels(flush, laptop(flush))).toBe(0)
    const hidden = rect(-200, 144, 640, 456)
    expect(laptop(hidden)).toMatchObject({ side: 'right', left: 648, width: 300 })
    expect(coveredPixels(hidden, laptop(hidden))).toBe(0)
  })

  it('right window edge: a flush or half-hidden Pad gets a narrower sheet on its left', () => {
    const flush = rect(340, 144, 960, 456)
    expect(laptop(flush)).toMatchObject({ side: 'left', left: 12, width: 320 })
    expect(coveredPixels(flush, laptop(flush))).toBe(0)
    const hidden = rect(330, 144, 1100, 456)
    expect(laptop(hidden)).toMatchObject({ side: 'left', left: 12, width: 310 })
    expect(coveredPixels(hidden, laptop(hidden))).toBe(0)
  })

  it('zoomed in: a Pad wider than both sides moves the sheet below it', () => {
    const zoomed = rect(120, 100, 840, 300)
    const position = laptop(zoomed)
    expect(position).toMatchObject({ side: 'bottom', left: 120, top: 308, maxHeight: 192, width: 344 })
    expect(coveredPixels(zoomed, position)).toBe(0)
  })

  it('zoomed out: a small Pad keeps the full sheet beside it', () => {
    const small = rect(380, 250, 530, 350)
    const position = laptop(small)
    expect(position).toMatchObject({ side: 'right', left: 538, width: 344 })
    expect(coveredPixels(small, position)).toBe(0)
  })

  it('short window: the sheet stays beside the Pad and scrolls inside the free height', () => {
    const card = rect(280, 90, 680, 300)
    const position = laptop(card, { viewportHeight: 420 })
    expect(position).toMatchObject({ side: 'right', left: 688, top: 56, maxHeight: 264, width: 260 })
    expect(coveredPixels(card, position)).toBe(0)
  })

  it('1200x400: holds the narrowest sheet inside the window beside a wide Card until the reframe clears it', () => {
    const card = rect(200, 60, 1000, 290)
    const position = settings(card, { viewportHeight: 400 })
    expect(position).toMatchObject({ side: 'right', left: 932, width: 256 })
    expect(insideWindow(position, 1200)).toBe(true)
    expect(coveredPixels(card, position)).toBeGreaterThan(0)

    const target = reframe(card, 1200, 400)
    expect(target).toEqual({ left: 36, top: 60, scale: 1 })
    const after = moved(card, target!)
    const reframed = settings(after, { viewportHeight: 400 })
    expect(reframed).toMatchObject({ side: 'right', left: 844, width: 344 })
    expect(coveredPixels(after, reframed, 900)).toBe(0)
  })

  it('zoomed in: the reviewed zooms keep a usable sheet in the window and the reframe clears the face', () => {
    const reviewed = [[960, 600, 1.25], [960, 600, 1.5], [960, 420, 1.5], [1200, 400, 2]] as const
    for (const [viewportWidth, viewportHeight, zoom] of reviewed) {
      const width = 400 * zoom
      const height = 312 * zoom
      const left = (viewportWidth - width) / 2
      const top = (viewportHeight - height) / 2
      const card = rect(left, top, left + width, top + height)
      const position = laptop(card, { viewportWidth, viewportHeight })
      const label = JSON.stringify({ viewportWidth, viewportHeight, zoom, position })
      expect(position.width, label).toBe(256)
      expect(insideWindow(position, viewportWidth), label).toBe(true)

      const target = reframe(card, viewportWidth, viewportHeight)
      expect(target, label).not.toBeNull()
      const after = moved(card, target!)
      const reframed = laptop(after, { viewportWidth, viewportHeight })
      expect(reframed.width, label).toBeGreaterThanOrEqual(256)
      expect(coveredPixels(after, reframed, 2000), label).toBe(0)
      expect(insideWindow(reframed, viewportWidth), label).toBe(true)
    }
  })

  it('stacks in a short height the sheet can scroll inside rather than cover the Card', () => {
    const card = rect(120, 204, 880, 480)
    const position = laptop(card, { viewportWidth: 1000 })
    expect(position).toMatchObject({ side: 'top', top: 56, maxHeight: 140, width: 344 })
    expect(coveredPixels(card, position)).toBe(0)
  })

  it('docks at the narrowest width rather than stack in a sliver under 120px', () => {
    const card = rect(120, 164, 880, 480)
    const position = laptop(card, { viewportWidth: 1000 })
    expect(position).toMatchObject({ side: 'right', left: 732, top: 164, width: 256 })
    expect(insideWindow(position, 1000)).toBe(true)
  })

  it('holds the narrowest sheet inside the window when the Card fills it on every side', () => {
    const card = rect(-20, 0, 1220, 900)
    const position = settings(card)
    expect(position).toMatchObject({ side: 'right', left: 932, width: 256 })
    expect(insideWindow(position, 1200)).toBe(true)
    expect(coveredPixels(card, position)).toBeGreaterThan(0)
  })

  it('never collapses beside a 919x444 Pad when the window narrows from 1280 to 960', () => {
    const pad = rect(20, 56, 939, 500)
    const wide = laptop(pad, { viewportWidth: 1280 })
    expect(wide).toMatchObject({ side: 'right', left: 947, top: 56, width: 321 })
    expect(coveredPixels(pad, wide)).toBe(0)

    const narrow = laptop(pad)
    expect(narrow).toEqual({
      side: 'right',
      left: 692,
      top: 56,
      maxHeight: 444,
      minWidth: 0,
      maxWidth: 936,
      width: 256,
    })
    expect(insideWindow(narrow, 960)).toBe(true)

    const target = reframe(pad, 960, 600)!
    expect(target).not.toBeNull()
    expect(target.left).toBe(12)
    expect(target.top).toBe(56)
    expect(target.scale).toBeCloseTo(672 / 919)
    const after = moved(pad, target)
    const reframed = laptop(after)
    expect(reframed).toMatchObject({ side: 'right', left: 692, width: 256 })
    expect(reframed.width).toBeGreaterThanOrEqual(256)
    expect(insideWindow(reframed, 960)).toBe(true)
    expect(coveredPixels(after, reframed, 2000)).toBe(0)
    expect(reframe(after, 960, 600)).toBeNull()
  })

  it('keeps the narrowest sheet clear of a Card that lands a subpixel past its reframed edge', () => {
    for (const right of [684 + 1e-13, 684.0000000000001, 684.01, 684 + 1 / 64]) {
      const card = rect(12, 56, right, 380)
      const label = JSON.stringify({ right })
      const position = laptop(card)
      expect(position, label).toMatchObject({ side: 'right', left: 692, width: 256 })
      expect(coveredPixels(card, position, 2000), label).toBe(0)
      expect(reframe(card, 960, 600), label).toBeNull()
    }
    expect(reframe(rect(12, 56, 685, 380), 960, 600)).not.toBeNull()
  })

  it('sweeps every pan, zoom and short window: never under 256px, and clear of the face wherever a clean place exists or the reframe makes one', () => {
    const viewports = [[960, 600], [960, 420], [1280, 720], [800, 600], [1200, 400]] as const
    let clean = 0
    let reframed = 0
    for (const [viewportWidth, viewportHeight] of viewports) {
      const narrowest = Math.min(256, viewportWidth - 24)
      const bottomLimit = viewportHeight - 100
      const room = bottomLimit - 56
      for (const zoom of [0.5, 0.75, 1, 1.25, 1.5, 2]) {
        const width = 400 * zoom
        const height = 312 * zoom
        for (let left = -width + 40; left < viewportWidth - 40; left += 20) {
          for (let top = -height + 40; top < viewportHeight; top += 40) {
            const card = rect(left, top, left + width, top + height)
            const sideRoom = Math.max(viewportWidth - card.right - 20, card.left - 20)
            const stackRoom = Math.max(bottomLimit - card.bottom - 8, card.top - 8 - 56)
            const target = reframe(card, viewportWidth, viewportHeight)
            for (const sheetHeight of [320, 2000]) {
              const position = laptop(card, { viewportWidth, viewportHeight, height: sheetHeight })
              const label = JSON.stringify({ viewportWidth, viewportHeight, sheetHeight, card, position })
              expect(insideWindow(position, viewportWidth), label).toBe(true)
              expect(position.width, label).toBeGreaterThanOrEqual(narrowest)
              if (sideRoom >= 256 || stackRoom >= Math.min(160, sheetHeight, room)) {
                expect(coveredPixels(card, position, sheetHeight), label).toBe(0)
                clean++
              }
              if (target === null) {
                expect(coveredPixels(card, position, sheetHeight), label).toBe(0)
                continue
              }
              const after = moved(card, target)
              const placed = laptop(after, { viewportWidth, viewportHeight, height: sheetHeight })
              const afterLabel = JSON.stringify({ viewportWidth, viewportHeight, sheetHeight, after, placed })
              expect(insideWindow(placed, viewportWidth), afterLabel).toBe(true)
              expect(placed.width, afterLabel).toBeGreaterThanOrEqual(256)
              expect(coveredPixels(after, placed, sheetHeight), afterLabel).toBe(0)
              reframed++
            }
          }
        }
      }
    }
    expect(clean).toBeGreaterThan(5000)
    expect(reframed).toBeGreaterThan(500)
  })
})

describe('computeSideSheetReframe: room for Settings beside a zoomed Card', () => {
  function centredPad(viewportWidth: number, viewportHeight: number, zoom: number): Rect {
    const width = 400 * zoom
    const height = 312 * zoom
    const left = (viewportWidth - width) / 2
    const top = (viewportHeight - height) / 2
    return rect(left, top, left + width, top + height)
  }

  it('leaves the Board alone when a side or a stack is already clean', () => {
    expect(reframe(rect(280, 144, 680, 456), 960, 600)).toBeNull()
    expect(reframe(rect(200, 150, 1000, 350), 1200, 900)).toBeNull()
    expect(reframe(centredPad(960, 600, 1), 960, 600)).toBeNull()
    expect(reframe(centredPad(960, 600, 0.75), 960, 600)).toBeNull()
  })

  it('ignores an unmeasured Card or window', () => {
    expect(reframe(rect(0, 0, 0, 0), 960, 600)).toBeNull()
    expect(reframe(rect(100, 100, 500, 400), 0, 0)).toBeNull()
  })

  it('pans a centred Pad so the full or near-full sheet fits beside it, never zooming', () => {
    const cases = [
      { window: [960, 600, 1.25], left: 96, width: 344 },
      { window: [960, 600, 1.5], left: 12, width: 328 },
      { window: [960, 420, 1.5], left: 12, width: 328 },
      { window: [1200, 400, 2], left: 36, width: 344 },
    ] as const
    for (const { window: [viewportWidth, viewportHeight, zoom], left, width } of cases) {
      const card = centredPad(viewportWidth, viewportHeight, zoom)
      const target = reframe(card, viewportWidth, viewportHeight)
      expect(target).toEqual({ left, top: card.top, scale: 1 })
      const after = moved(card, target!)
      const position = laptop(after, { viewportWidth, viewportHeight })
      const label = JSON.stringify({ viewportWidth, viewportHeight, zoom, position })
      expect(position, label).toMatchObject({ side: 'right', left: after.right + 8, width })
      expect(coveredPixels(after, position, 2000), label).toBe(0)
      expect(insideWindow(position, viewportWidth), label).toBe(true)
      expect(after.left).toBeGreaterThanOrEqual(12)
      expect(after.right).toBeLessThanOrEqual(viewportWidth - 12 - 8 - 256)
    }
  })

  it('zooms out only a Card too wide for the window beside the narrowest sheet', () => {
    const card = centredPad(960, 600, 2)
    const target = reframe(card, 960, 600)!
    expect(target.left).toBe(12)
    expect(target.top).toBe(card.top)
    expect(target.scale).toBeCloseTo(672 / 800)
    const after = moved(card, target)
    const position = laptop(after)
    expect(position).toMatchObject({ side: 'right', width: 256 })
    expect(coveredPixels(after, position, 2000)).toBe(0)
  })

  it('moves toward the nearer side that can hold the sheet', () => {
    const card = rect(220, 66, 820, 534)
    const target = reframe(card, 960, 600)!
    expect(target).toEqual({ left: 348, top: 66, scale: 1 })
    const after = moved(card, target)
    const position = laptop(after)
    expect(position).toMatchObject({ side: 'left', left: 12, width: 328 })
    expect(coveredPixels(after, position, 2000)).toBe(0)
  })
})

describe('computeFloatingPosition: original top and bottom placement', () => {
  it('opens below with the full space under the trigger', () => {
    expect(menu(rect(100, 100, 180, 130), 'bottom')).toEqual({
      side: 'bottom',
      left: 100,
      top: 138,
      maxHeight: 750,
      minWidth: 80,
      maxWidth: 1176,
    })
  })

  it('flips above when below is short and above has more room', () => {
    expect(menu(rect(100, 700, 180, 730), 'bottom')).toEqual({
      side: 'top',
      left: 100,
      top: 392,
      maxHeight: 636,
      minWidth: 80,
      maxWidth: 1176,
    })
  })

  it('stays below and caps height when below is short but still larger', () => {
    expect(menu(rect(100, 300, 180, 330), 'bottom', { height: 700 })).toMatchObject({
      side: 'bottom',
      top: 338,
      maxHeight: 550,
    })
  })

  it('honors a top preference with room above', () => {
    expect(menu(rect(100, 500, 180, 530), 'top')).toMatchObject({
      side: 'top',
      top: 192,
      maxHeight: 436,
    })
  })

  it('leaves a top preference for below when above is short and below is larger', () => {
    expect(menu(rect(100, 150, 180, 180), 'top')).toMatchObject({
      side: 'bottom',
      top: 188,
      maxHeight: 700,
    })
  })

  it('keeps the trigger width as a minimum, capped by the viewport', () => {
    expect(menu(rect(100, 100, 500, 130), 'bottom')).toMatchObject({ minWidth: 400, left: 100 })
    expect(menu(rect(10, 100, 410, 130), 'bottom', { viewportWidth: 300 })).toMatchObject({
      minWidth: 276,
      maxWidth: 276,
      left: 12,
    })
  })

  it('clamps a layer near the right edge back inside the viewport', () => {
    expect(menu(rect(1100, 100, 1180, 130), 'bottom')).toMatchObject({ left: 988 })
  })

  it('never uses the horizontal fallbacks for an unrequested side', () => {
    expect(menu(rect(100, 60, 180, 880), 'bottom')).toMatchObject({
      side: 'bottom',
      top: 888,
      maxHeight: 0,
    })
  })
})
