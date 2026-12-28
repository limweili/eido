import { expect, test, type Page } from '@playwright/test'

type TestStore = {
  hydrated: boolean
  currentIdeaId: string | null
  cards: Array<{ id: string }>
  createIdea(name?: string): Promise<string | null>
  loadIdea(id: string): Promise<void>
  setCardText(id: string, text: string): void
  deleteCard(id: string): void
  undo(): void
}

type TestWindow = Window & {
  __eido: { getState(): TestStore; setState(state: unknown): void }
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
  __EIDO_FORCE_OVERVIEW_DRAW__?: () => void
  __frameRequests: number
  __cameraMoves: number
}

const START = { x: 60, y: 60, zoom: 0.3 }

async function openSleepingBoard(page: Page) {
  await page.emulateMedia({ colorScheme: 'light' })
  await page.addInitScript(() => {
    localStorage.setItem('eido-v3-settings', JSON.stringify({ theme: 'system' }))
    const counting = window as unknown as TestWindow
    counting.__frameRequests = 0
    const request = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (callback) => {
      counting.__frameRequests += 1
      return request(callback)
    }
  })
  await page.goto('/')
  await page.waitForFunction(() => {
    const app = window as unknown as TestWindow
    return Boolean(app.__eido?.getState().hydrated && app.__EIDO_SET_VIEWPORT__)
  })
  await waitUntilAsleep(page)
  await page.evaluate(() => {
    const note = (id: string, x: number, y: number) => ({
      id,
      kind: 'note',
      blocks: [{ id: `${id}-block`, text: `Note ${id}` }],
      position: { x, y },
      size: { width: 320, height: 220 },
      zIndex: 1,
    })
    ;(window as unknown as TestWindow).__eido.setState({
      cards: Array.from({ length: 24 }, (_, index) =>
        note(`card-${index}`, (index % 6) * 520, Math.floor(index / 6) * 460),
      ),
      connections: [{ id: 'link', from: { cardId: 'card-0' }, to: { cardId: 'card-7' }, role: 'feeds' }],
      outputs: [],
      runs: [],
      selection: null,
      selectedCardIds: [],
      undoStack: [],
      redoStack: [],
      activeTool: 'select',
    })
  })
  await showViewport(page, START)
  await waitUntilAsleep(page)
}

function showViewport(page: Page, viewport: { x: number; y: number; zoom: number }) {
  return page.evaluate(
    (next) => (window as unknown as TestWindow).__EIDO_SET_VIEWPORT__?.(next),
    viewport,
  )
}

async function waitUntilAsleep(page: Page) {
  await page.waitForTimeout(400)
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const counting = window as unknown as TestWindow
          const before = counting.__frameRequests
          await new Promise((resolve) => setTimeout(resolve, 400))
          return counting.__frameRequests - before
        }),
      { timeout: 15_000 },
    )
    .toBe(0)
}

function picture(page: Page) {
  return page.evaluate(() =>
    document.querySelector<HTMLCanvasElement>('[data-board-overview-layer]')!.toDataURL(),
  )
}

async function expectChangedAndCurrent(page: Page, change: () => Promise<unknown>) {
  await waitUntilAsleep(page)
  const before = await picture(page)
  await change()
  await waitUntilAsleep(page)
  const asleep = await picture(page)
  expect(asleep).not.toBe(before)
  await page.evaluate(() => (window as unknown as TestWindow).__EIDO_FORCE_OVERVIEW_DRAW__!())
  expect(await picture(page)).toBe(asleep)
}

const withStore = <T,>(page: Page, use: (store: TestStore) => T) =>
  page.evaluate(`(${use.toString()})(window.__eido.getState())`) as Promise<Awaited<T>>

const cardCentre = (index: number, view = START) => ({
  x: view.x + ((index % 6) * 520 + 160) * view.zoom,
  y: view.y + (Math.floor(index / 6) * 460 + 110) * view.zoom,
})

async function boardPoint(page: Page, point: { x: number; y: number }) {
  const box = (await page.locator('.react-flow').boundingBox())!
  return { x: box.x + point.x, y: box.y + point.y }
}

async function dragWith(page: Page, button: 'left' | 'middle', from: { x: number; y: number }, by: number) {
  const start = await boardPoint(page, from)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down({ button })
  await page.mouse.move(start.x + by, start.y + by / 2, { steps: 6 })
  await page.mouse.up({ button })
}

const changes: Array<[string, (page: Page) => Promise<unknown>]> = [
  ['a wheel pan', async (page) => {
    const point = await boardPoint(page, { x: 1080, y: 300 })
    await page.mouse.move(point.x, point.y)
    await page.mouse.wheel(40, 60)
  }],
  ['a wheel zoom', async (page) => {
    const point = await boardPoint(page, { x: 1080, y: 300 })
    await page.mouse.move(point.x, point.y)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, 60)
    await page.keyboard.up('Control')
  }],
  ['a pointer pan', (page) => dragWith(page, 'middle', { x: 700, y: 640 }, 90)],
  ['Fit View', (page) => page.getByRole('button', { name: 'Fit View' }).click()],
  ['a zoom button', (page) => page.getByRole('button', { name: 'Zoom In' }).click()],
  ['a direct viewport write', (page) => showViewport(page, { ...START, x: 140 })],
  ['a Detail Band change', (page) => showViewport(page, { ...START, zoom: 0.1 })],
  ['a window resize', (page) => page.setViewportSize({ width: 1000, height: 700 })],
  ['a theme change', (page) => page.emulateMedia({ colorScheme: 'dark' })],
  ['a click selection', async (page) => {
    const point = await boardPoint(page, cardCentre(8))
    await page.mouse.click(point.x, point.y)
    await page.mouse.move(point.x, point.y + 400)
  }],
  ['a marquee selection', (page) => dragWith(page, 'left', { x: 600, y: 660 }, -300)],
  ['a Card drag', (page) => dragWith(page, 'left', cardCentre(8), 70)],
  ['a keyboard move', async (page) => {
    const point = await boardPoint(page, cardCentre(8))
    await page.mouse.click(point.x, point.y)
    await page.keyboard.press('ArrowRight')
  }],
  ['a text change', (page) => withStore(page, (store) => store.setCardText('card-8', 'A much longer name for this Card'))],
  ['a deleted Card', (page) => withStore(page, (store) => store.deleteCard('card-8'))],
  ['a Board switch', (page) => withStore(page, (store) => store.createIdea('Second Board'))],
]

for (const [name, change] of changes) {
  test(`the sleeping overview shows ${name} exactly as a forced draw does`, async ({ page }) => {
    await openSleepingBoard(page)
    await expectChangedAndCurrent(page, () => change(page))
  })
}

test.describe('with a touch screen', () => {
  test.use({ hasTouch: true })

  test('the sleeping overview shows a touch pan exactly as a forced draw does', async ({ page }) => {
    await openSleepingBoard(page)
    await page.evaluate(() => (window as unknown as TestWindow).__eido.setState({ activeTool: 'pan' }))
    const session = await page.context().newCDPSession(page)
    const from = await boardPoint(page, { x: 1080, y: 300 })
    await expectChangedAndCurrent(page, async () => {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...from, id: 1 }] })
      for (let step = 1; step <= 5; step += 1) {
        await session.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: from.x - step * 20, y: from.y - step * 10, id: 1 }],
        })
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    })
  })
})

test('the sleeping overview shows a double-click flight exactly as a forced draw does', async ({ page }) => {
  const mapView = { x: 200, y: 200, zoom: 0.08 }
  await openSleepingBoard(page)
  await showViewport(page, mapView)
  const point = await boardPoint(page, cardCentre(8, mapView))
  await page.evaluate(() => {
    const counting = window as unknown as TestWindow
    counting.__cameraMoves = 0
    new MutationObserver(() => {
      counting.__cameraMoves += 1
    }).observe(document.querySelector('.react-flow__viewport')!, { attributeFilter: ['style'] })
  })
  await expectChangedAndCurrent(page, () => page.mouse.dblclick(point.x, point.y))
  expect(await page.evaluate(() => (window as unknown as TestWindow).__cameraMoves)).toBeGreaterThan(5)
})

test('the sleeping overview shows undo exactly as a forced draw does', async ({ page }) => {
  await openSleepingBoard(page)
  await withStore(page, (store) => store.deleteCard('card-8'))
  await expectChangedAndCurrent(page, () => withStore(page, (store) => store.undo()))
})
