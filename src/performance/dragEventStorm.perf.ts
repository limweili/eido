import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, test, type Page } from '@playwright/test'

const STORM_MS = 2_000
const STORM_HZ = 500
const LONG_FRAME_MS = 25
const BOARD_CARDS = 60
const VIEWPORT_ZOOM = 0.8
const TEST_ENV = globalThis as typeof globalThis & { process?: { env?: Record<string, string | undefined> } }
const CAPTURE_BASELINE = Boolean(TEST_ENV.process?.env?.EIDO_DRAG_PERF_CAPTURE)
const BASELINE_FILE = join('src', 'performance', 'baselines', 'dragEventStorm.baseline.json')

type StormMetrics = {
  eventsDispatched: number
  durationMs: number
  commits: number
  commitsPerSec: number
  frames: number
  framesPerSec: number
  longFrames: number
  maxFrameGapMs: number
  p95FrameGapMs: number
}

type EidoDevStore = {
  getState: () => {
    hydrated: boolean
    boardChangeSeq: number
    cards: Array<{ id: string; position: { x: number; y: number } }>
  }
  setState: (state: unknown) => void
}

async function seedStormBoard(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as {
      __eido?: EidoDevStore
      __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
    }
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })

  await page.evaluate(
    ({ cardCount, zoom }) => {
      const devWindow = window as unknown as {
        __eido: EidoDevStore
        __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
      }
      const cards = Array.from({ length: cardCount }, (_, index) => ({
        id: `storm-note-${index}`,
        kind: 'note',
        blocks: [{ id: `storm-note-${index}-block`, text: `storm note ${index}` }],
        position: { x: 80 + (index % 6) * 300, y: 80 + Math.floor(index / 6) * 240 },
        zIndex: index === 0 ? 200 : 1 + index,
      }))

      devWindow.__eido.setState({
        cards,
        connections: [],
        outputs: [],
        runs: [],
        intentLog: [],
        selection: null,
        selectedCardIds: [],
        undoStack: [],
        redoStack: [],
        activeTool: 'select',
      })
      devWindow.__EIDO_SET_VIEWPORT__?.({ x: 0, y: 0, zoom })
    },
    { cardCount: BOARD_CARDS, zoom: VIEWPORT_ZOOM },
  )

  await page.waitForTimeout(300)
  await page.evaluate((zoom) => {
    const devWindow = window as unknown as {
      __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
    }
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 0, y: 0, zoom })
  }, VIEWPORT_ZOOM)

  const node = page.locator('.react-flow__node[data-id="storm-note-0"]')
  await node.waitFor({ state: 'visible' })
  await page.waitForTimeout(500)
}

async function headDragPoint(page: Page, id: string) {
  const head = page.locator(`.react-flow__node[data-id="${id}"] .card-head`)
  const box = await head.boundingBox()
  if (!box) throw new Error('Missing card head')
  return { x: box.x + box.width / 2, y: box.y + 3 }
}

async function measureIdleRefreshHz(page: Page) {
  return page.evaluate(async () => {
    const gaps: number[] = []
    let last = await new Promise<number>((resolve) => requestAnimationFrame(resolve))
    while (gaps.length < 60) {
      const t = await new Promise<number>((resolve) => requestAnimationFrame(resolve))
      gaps.push(t - last)
      last = t
    }
    const sorted = [...gaps].sort((a, b) => a - b)
    const median = sorted[Math.floor(sorted.length / 2)]
    return 1000 / median
  })
}

async function nodeTranslateX(page: Page, id: string) {
  return page.evaluate((nodeId) => {
    const element = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${nodeId}"]`)
    if (!element) throw new Error(`Missing node ${nodeId}`)
    const transform = getComputedStyle(element).transform
    if (!transform || transform === 'none') return 0
    return new DOMMatrixReadOnly(transform).e
  }, id)
}

test('card drag under a 500 Hz pointer-event storm', async ({ page }) => {
  await seedStormBoard(page)
  const refreshHz = await measureIdleRefreshHz(page)

  const startX = await nodeTranslateX(page, 'storm-note-0')
  const from = await headDragPoint(page, 'storm-note-0')

  await page.mouse.move(from.x, from.y)
  await page.mouse.down()

  const metrics = await page.evaluate(
    async ({ stormMs, stormHz, longFrameMs, from }) => {
      const devWindow = window as unknown as { __eido: EidoDevStore }
      const seqStart = devWindow.__eido.getState().boardChangeSeq

      const frameTimes: number[] = []
      let rafId = 0
      const pump = (t: number) => {
        frameTimes.push(t)
        rafId = requestAnimationFrame(pump)
      }
      rafId = requestAnimationFrame(pump)

      const start = performance.now()
      let dispatched = 0
      await new Promise<void>((resolve) => {
        const tick = () => {
          const elapsed = performance.now() - start
          const target = Math.floor((Math.min(elapsed, stormMs) * stormHz) / 1000)
          while (dispatched < target) {
            dispatched += 1
            window.dispatchEvent(
              new MouseEvent('mousemove', {
                bubbles: true,
                cancelable: true,
                view: window,
                buttons: 1,
                clientX: from.x + dispatched * 0.3,
                clientY: from.y + dispatched * 0.1,
              }),
            )
          }
          if (elapsed >= stormMs) {
            resolve()
            return
          }
          setTimeout(tick, 1)
        }
        tick()
      })
      const durationMs = performance.now() - start
      cancelAnimationFrame(rafId)

      const commits = devWindow.__eido.getState().boardChangeSeq - seqStart
      const gaps = frameTimes.slice(1).map((t, i) => t - frameTimes[i])
      const sortedGaps = [...gaps].sort((a, b) => a - b)
      return {
        eventsDispatched: dispatched,
        durationMs,
        commits,
        commitsPerSec: (commits / durationMs) * 1000,
        frames: frameTimes.length,
        framesPerSec: (frameTimes.length / durationMs) * 1000,
        longFrames: gaps.filter((gap) => gap > longFrameMs).length,
        maxFrameGapMs: Math.max(0, ...gaps),
        p95FrameGapMs: sortedGaps[Math.floor(sortedGaps.length * 0.95)] ?? 0,
      } satisfies StormMetrics
    },
    { stormMs: STORM_MS, stormHz: STORM_HZ, longFrameMs: LONG_FRAME_MS, from },
  )

  await page.mouse.up()

  const travelled = (await nodeTranslateX(page, 'storm-note-0')) - startX
  expect(travelled).toBeGreaterThan(150)
  expect(metrics.eventsDispatched).toBeGreaterThan(STORM_MS * STORM_HZ * 0.9 / 1000)
  expect(metrics.commits).toBeGreaterThan(10)

  console.log('\nDrag event-storm report')
  console.table([
    {
      events: metrics.eventsDispatched,
      commits: metrics.commits,
      commitsPerSec: metrics.commitsPerSec.toFixed(1),
      frames: metrics.frames,
      framesPerSec: metrics.framesPerSec.toFixed(1),
      longFrames: metrics.longFrames,
      maxFrameGapMs: metrics.maxFrameGapMs.toFixed(1),
      p95FrameGapMs: metrics.p95FrameGapMs.toFixed(1),
      refreshHz: refreshHz.toFixed(1),
      nodeTravelPx: travelled.toFixed(0),
    },
  ])

  if (CAPTURE_BASELINE) {
    const capturedFromCommit = execSync('git rev-parse --short HEAD').toString().trim()
    mkdirSync(dirname(BASELINE_FILE), { recursive: true })
    writeFileSync(
      BASELINE_FILE,
      `${JSON.stringify(
        {
          name: 'drag-event-storm',
          capturedFromCommit,
          capturedAt: new Date().toISOString(),
          config: {
            stormMs: STORM_MS,
            stormHz: STORM_HZ,
            longFrameMs: LONG_FRAME_MS,
            boardCards: BOARD_CARDS,
            viewportZoom: VIEWPORT_ZOOM,
          },
          refreshHz,
          metrics,
        },
        null,
        2,
      )}\n`,
    )
    console.log(`Baseline written to ${BASELINE_FILE} (captured from ${capturedFromCommit})`)
    return
  }

  if (!existsSync(BASELINE_FILE)) {
    throw new Error(`Missing committed baseline ${BASELINE_FILE} \u2014 run with EIDO_DRAG_PERF_CAPTURE=1 first`)
  }
  const baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) as { metrics: StormMetrics }

  expect(metrics.commitsPerSec).toBeLessThanOrEqual(refreshHz * 1.1)
  expect(metrics.longFrames).toBeLessThan(baseline.metrics.longFrames)
})
