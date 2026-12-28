import { expect, test, type Page } from '@playwright/test'

type FrameCountingWindow = Window & {
  __frameRequests: number
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => unknown
}

async function countFrameRequests(page: Page) {
  await page.addInitScript(() => {
    const counting = window as unknown as FrameCountingWindow
    counting.__frameRequests = 0
    const request = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (callback) => {
      counting.__frameRequests += 1
      return request(callback)
    }
  })
}

async function frameRequestsDuring(page: Page, durationMs: number) {
  const read = () => page.evaluate(() => (window as unknown as FrameCountingWindow).__frameRequests)
  const before = await read()
  await page.waitForTimeout(durationMs)
  return (await read()) - before
}

async function drawCount(page: Page) {
  return page
    .locator('[data-board-overview-layer]')
    .evaluate((layer) => Number((layer as HTMLElement).dataset.overviewDrawCount ?? 0))
}

test('idle board does no overview redraws or layout reads; pan still redraws', async ({ page }) => {
  await page.goto('/')
  const layer = page.locator('[data-board-overview-layer]')
  await layer.waitFor({ state: 'attached' })

  await page.waitForTimeout(1200)

  const before = await layer.evaluate((el) => ({
    draws: Number((el as HTMLElement).dataset.overviewDrawCount ?? 0),
    reads: Number((el as HTMLElement).dataset.overviewLayoutReadCount ?? 0),
  }))
  await page.waitForTimeout(1000)
  const afterIdle = await layer.evaluate((el) => ({
    draws: Number((el as HTMLElement).dataset.overviewDrawCount ?? 0),
    reads: Number((el as HTMLElement).dataset.overviewLayoutReadCount ?? 0),
  }))

  expect(afterIdle.draws - before.draws).toBe(0)
  expect(afterIdle.reads - before.reads).toBe(0)

  await page.mouse.move(640, 400)
  await page.mouse.wheel(0, 300)
  await page.waitForTimeout(300)
  const afterPan = await layer.evaluate((el) => ({
    draws: Number((el as HTMLElement).dataset.overviewDrawCount ?? 0),
  }))
  expect(afterPan.draws).toBeGreaterThan(afterIdle.draws)
})

test('an idle Board requests no animation frames at Reading, Overview or Map', async ({ page }) => {
  await countFrameRequests(page)
  await page.goto('/')
  await page.locator('[data-board-overview-layer]').waitFor({ state: 'attached' })

  for (const zoom of [1, 0.25, 0.1]) {
    const before = await drawCount(page)
    await page.evaluate(
      (nextZoom) =>
        (window as unknown as FrameCountingWindow).__EIDO_SET_VIEWPORT__?.({ x: 40, y: 40, zoom: nextZoom }),
      zoom,
    )
    await expect.poll(() => drawCount(page)).toBeGreaterThan(before)
    await page.waitForTimeout(1500)
    expect(await frameRequestsDuring(page, 1000)).toBe(0)
  }
})

test('a sleeping overview redraws once after a direct viewport transform write', async ({ page }) => {
  await countFrameRequests(page)
  await page.goto('/')
  const layer = page.locator('[data-board-overview-layer]')
  await layer.waitFor({ state: 'attached' })
  await page.waitForTimeout(1500)
  expect(await frameRequestsDuring(page, 500)).toBe(0)

  const beforeWrite = await drawCount(page)
  await page.locator('.react-flow__viewport').evaluate((element) => {
    ;(element as HTMLElement).style.transform = 'translate(77px, 33px) scale(0.4)'
  })
  await expect.poll(() => drawCount(page)).toBe(beforeWrite + 1)
})
