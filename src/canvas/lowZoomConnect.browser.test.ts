import { expect, test, type Page } from '@playwright/test'

const LOW_ZOOM = 0.06

type EidoDevStore = {
  getState: () => {
    hydrated: boolean
    connections: Array<{ id: string; from: { cardId: string }; to: { cardId: string } }>
  }
  setState: (state: unknown) => void
}

type DevWindow = {
  __eido?: EidoDevStore
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
  __EIDO_SET_GESTURE_PARTICIPANTS__?: (cardIds: readonly string[]) => void
}

async function seedLowZoomBoard(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as DevWindow
    return Boolean(
      devWindow.__eido?.getState().hydrated &&
        devWindow.__EIDO_SET_VIEWPORT__ &&
        devWindow.__EIDO_SET_GESTURE_PARTICIPANTS__,
    )
  })

  await page.evaluate(() => {
    const devWindow = window as unknown as {
      __eido: EidoDevStore
      __EIDO_SET_VIEWPORT__: NonNullable<DevWindow['__EIDO_SET_VIEWPORT__']>
    }
    const cards = [
      {
        id: 'connect-a',
        kind: 'note',
        blocks: [{ id: 'connect-a-block', text: 'from here' }],
        position: { x: 0, y: 0 },
      },
      {
        id: 'connect-b',
        kind: 'note',
        blocks: [{ id: 'connect-b-block', text: 'to here' }],
        position: { x: 6000, y: 0 },
      },
      ...Array.from({ length: 10 }, (_, index) => ({
        id: `filler-${index}`,
        kind: 'note',
        blocks: [{ id: `filler-${index}-block`, text: `filler ${index}` }],
        position: { x: (index % 5) * 1200, y: 2400 + Math.floor(index / 5) * 1600 },
      })),
    ]

    devWindow.__eido.setState({
      cards,
      connections: [],
      outputs: [],
      runs: [],
      intentLog: [],
      visualDecayEnabled: false,
      selection: null,
      selectedCardIds: [],
      undoStack: [],
      redoStack: [],
      activeTool: 'select',
    })
    devWindow.__EIDO_SET_VIEWPORT__({ x: 300, y: 400, zoom: 1 })
  })

  await page.waitForFunction(() => {
    const nodeCount = document.querySelectorAll('.react-flow__node').length
    const overviewCount = Number(
      document.querySelector<HTMLElement>('[data-board-overview-layer]')?.dataset.renderedCardCount ?? 0,
    )
    return nodeCount + overviewCount > 0
  })
  await page.evaluate((zoom) => {
    const devWindow = window as unknown as {
      __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
    }
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 300, y: 400, zoom })
  }, LOW_ZOOM)

  await page.waitForTimeout(500)
}

async function setGestureParticipants(page: Page, cardIds: readonly string[]) {
  await page.evaluate((ids) => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_GESTURE_PARTICIPANTS__?.(ids)
  }, cardIds)
}

async function representationCounts(page: Page) {
  return page.evaluate(() => ({
    mounted: document.querySelectorAll('.react-flow__node').length,
    overviewRendered: Number(
      document.querySelector<HTMLElement>('[data-board-overview-layer]')?.dataset.renderedCardCount ?? 0,
    ),
    cards: (window as unknown as { __eido: { getState: () => { cards: unknown[] } } }).__eido.getState()
      .cards.length,
  }))
}

async function paintedPortCentre(page: Page, cardX: number, side: 'left' | 'right') {
  return page.evaluate(
    ({ x, portSide }) => {
      const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
      if (!pane) throw new Error('Missing board pane')
      const zoom = 0.06
      return {
        x: pane.left + 300 + (x + (portSide === 'right' ? 260 : 0)) * zoom,
        y: pane.top + 400 + 90 * zoom,
      }
    },
    { x: cardX, portSide: side },
  )
}

test('dragging handle to handle at low zoom creates a connection through hit-proxies', async ({ page }) => {
  await seedLowZoomBoard(page)

  expect(await representationCounts(page)).toEqual({ mounted: 0, overviewRendered: 12, cards: 12 })

  const from = await paintedPortCentre(page, 0, 'right')
  const to = await paintedPortCentre(page, 6000, 'left')

  await page.mouse.move(from.x - 60, from.y - 20)
  await page.mouse.move(from.x, from.y)
  await page.locator('.react-flow__node-gestureProxy[data-id="connect-a"]').waitFor({ state: 'attached' })
  await expect
    .poll(() =>
      page.evaluate(() => document.querySelector<HTMLElement>('.board-flow')?.dataset.canvasPortTarget ?? null),
    )
    .toBe('source')
  await page.mouse.down()
  await page.mouse.move(to.x - 36, to.y, { steps: 12 })
  await page.locator('.react-flow__node-gestureProxy[data-id="connect-b"]').waitFor({ state: 'attached' })
  await page.mouse.move(to.x, to.y, { steps: 4 })
  await page.mouse.up()

  await expect
    .poll(() =>
      page.evaluate(() => {
        const devWindow = window as unknown as { __eido: EidoDevStore }
        return devWindow.__eido
          .getState()
          .connections.map((connection) => `${connection.from.cardId}->${connection.to.cardId}`)
      }),
    )
    .toContain('connect-a->connect-b')
})

test('low-zoom hit-proxies stay invisible while the canvas remains the sole visual', async ({ page }) => {
  await seedLowZoomBoard(page)

  const idle = await representationCounts(page)
  expect(idle.mounted).toBe(0)
  expect(idle.mounted + idle.overviewRendered).toBe(idle.cards)

  await setGestureParticipants(page, ['connect-a'])
  const proxy = page.locator('.react-flow__node-gestureProxy[data-id="connect-a"]')
  await proxy.waitFor({ state: 'attached' })

  expect(await representationCounts(page)).toEqual({ mounted: 1, overviewRendered: 12, cards: 12 })
  await expect(page.locator('.card-placeholder')).toHaveCount(0)
  await expect(proxy.locator('.card, .title-card, .card-placeholder')).toHaveCount(0)
  await expect(proxy.locator('.react-flow__handle-left')).toHaveCSS('opacity', '0')
  await expect(proxy.locator('.react-flow__handle-right')).toHaveCSS('opacity', '0')
  await expect(proxy).toHaveText('')
})
