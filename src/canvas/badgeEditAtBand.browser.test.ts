import { expect, test, type Page } from '@playwright/test'
import { paintedBadgeRadius, paintedConnectionBadgeGeometry } from './zoomChrome'

type EidoConnection = { id: string; polarity: string; strength: string }

type EidoDevStore = {
  getState: () => {
    hydrated: boolean
    connections: EidoConnection[]
    connectionEditorId: string | null
    selection: { kind: string; id: string } | null
  }
  setState: (state: unknown) => void
}

type DevWindow = {
  __eido?: EidoDevStore
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
}

const CARD_WIDTH = 260
const CARD_HEIGHT = 180
const SOURCE_X = 0
const TARGET_X = 3000
const ROW_Y = 0
const BADGE_FLOW = paintedConnectionBadgeGeometry(
  {
    sourceX: SOURCE_X + CARD_WIDTH,
    sourceY: ROW_Y + CARD_HEIGHT / 2,
    targetX: TARGET_X,
    targetY: ROW_Y + CARD_HEIGHT / 2,
  },
  1,
).center
const BADGE_FLOW_X = BADGE_FLOW.x
const BADGE_FLOW_Y = BADGE_FLOW.y

const COVER_X = BADGE_FLOW_X - CARD_WIDTH
const COVER_Y = BADGE_FLOW_Y - CARD_HEIGHT / 2 - 60

async function seedBoard(page: Page, { withCoverCard = false }: { withCoverCard?: boolean } = {}) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as DevWindow
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })

  await page.evaluate(
    ({ width, height, sourceX, targetX, rowY, cover }) => {
      const devWindow = window as unknown as DevWindow & { __eido: EidoDevStore }
      const note = (id: string, x: number, y: number = rowY) => ({
        id,
        kind: 'note',
        blocks: [{ id: `${id}-block`, text: id }],
        position: { x, y },
        size: { width, height },
        zIndex: 1,
      })
      devWindow.__eido.setState({
        cards: [
          note('badge-source', sourceX),
          note('badge-target', targetX),
          ...(cover ? [note('badge-cover', cover.x, cover.y)] : []),
        ],
        connections: [
          {
            id: 'badge-conn',
            from: { cardId: 'badge-source' },
            to: { cardId: 'badge-target' },
            strength: 'strong',
            polarity: 'helps',
            role: 'feeds',
          },
        ],
        outputs: [],
        runs: [],
        intentLog: [],
        visualDecayEnabled: false,
        selection: null,
        selectedCardIds: [],
        connectionEditorId: null,
        undoStack: [],
        redoStack: [],
        activeTool: 'select',
      })
    },
    {
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      sourceX: SOURCE_X,
      targetX: TARGET_X,
      rowY: ROW_Y,
      cover: withCoverCard ? { x: COVER_X, y: COVER_Y } : null,
    },
  )

  await page.locator('.react-flow').waitFor({ state: 'attached' })
}

async function pinBandWithBadgeAt(
  page: Page,
  zoom: number,
  paneTarget: { x: number; y: number },
) {
  await page.evaluate(
    ({ zoom: z, paneTarget: target, badgeFlowX, badgeFlowY }) => {
      const devWindow = window as unknown as DevWindow
      devWindow.__EIDO_SET_VIEWPORT__?.({
        x: target.x - badgeFlowX * z,
        y: target.y - badgeFlowY * z,
        zoom: z,
      })
    },
    { zoom, paneTarget, badgeFlowX: BADGE_FLOW_X, badgeFlowY: BADGE_FLOW_Y },
  )
  await page.waitForTimeout(600)
}

function paneBadgePoint(page: Page, paneTarget: { x: number; y: number }) {
  return page.evaluate((target) => {
    const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
    if (!pane) throw new Error('Missing board pane')
    return { x: pane.left + target.x, y: pane.top + target.y }
  }, paneTarget)
}

function paneWirePoint(page: Page, paneTarget: { x: number; y: number }, zoom: number) {
  return paneBadgePoint(page, { x: paneTarget.x - 1000 * zoom, y: paneTarget.y })
}

function storeConnection(page: Page, id: string) {
  return page.evaluate((connectionId) => {
    const devWindow = window as unknown as { __eido: EidoDevStore }
    return devWindow.__eido.getState().connections.find((c) => c.id === connectionId) ?? null
  }, id)
}

const popover = (page: Page, id: string) => page.locator(`.connection-popover[data-connection-id="${id}"]`)

const PANE_TARGET = { x: 640, y: 400 }

for (const [band, zoom] of [['Overview', 0.25], ['Map', 0.08]] as const) {
  test(`hovering and clicking the off-midpoint whole wire works at ${band}`, async ({ page }) => {
    await seedBoard(page)
    await pinBandWithBadgeAt(page, zoom, PANE_TARGET)
    const wire = await paneWirePoint(page, PANE_TARGET, zoom)

    await page.mouse.move(wire.x, wire.y)
    await expect(page.locator('.board-flow')).toHaveAttribute('data-hovered-connection-id', 'badge-conn')
    await expect(page.locator('[data-board-overview-layer]')).toHaveAttribute(
      'data-hovered-connection-id',
      'badge-conn',
    )

    await page.mouse.click(wire.x, wire.y)
    await expect(popover(page, 'badge-conn')).toBeVisible()
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as { __eido: EidoDevStore }).__eido.getState().selection),
      )
      .toEqual({ kind: 'connection', id: 'badge-conn' })

    await page.keyboard.press('Escape')
    await expect(popover(page, 'badge-conn')).toHaveCount(0)
    await expect(page.locator('.board-flow')).toBeFocused()
  })
}

test('clicking a painted badge at Overview opens the editor and a polarity edit writes through', async ({
  page,
}) => {
  await seedBoard(page)
  await pinBandWithBadgeAt(page, 0.25, PANE_TARGET)
  await expect(page.locator('.connection-pill[data-connection-id="badge-conn"]')).toHaveCount(0)

  const badge = await paneBadgePoint(page, PANE_TARGET)
  await page.mouse.click(badge.x, badge.y)

  await expect(popover(page, 'badge-conn')).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __eido: EidoDevStore }).__eido.getState().connectionEditorId),
    )
    .toBe('badge-conn')

  await popover(page, 'badge-conn').getByRole('radio', { name: '− Avoid' }).click()
  await expect.poll(async () => (await storeConnection(page, 'badge-conn'))?.polarity).toBe('pushesAgainst')
})

test('clicking a painted badge at Map opens the editor and a strength edit writes through', async ({
  page,
}) => {
  await seedBoard(page)
  await pinBandWithBadgeAt(page, 0.08, PANE_TARGET)
  await expect(page.locator('.connection-pill[data-connection-id="badge-conn"]')).toHaveCount(0)

  const badge = await paneBadgePoint(page, PANE_TARGET)
  await page.mouse.click(badge.x, badge.y)

  await expect(popover(page, 'badge-conn')).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __eido: EidoDevStore }).__eido.getState().connectionEditorId),
    )
    .toBe('badge-conn')

  await popover(page, 'badge-conn').getByRole('radio', { name: 'Light' }).click()
  await expect.poll(async () => (await storeConnection(page, 'badge-conn'))?.strength).toBe('weak')
})

async function clickPaneAt(page: Page, clientX: number, clientY: number) {
  await page.evaluate(
    ({ x, y }) => {
      const pane = document.querySelector('.react-flow__pane')
      if (!pane) throw new Error('react-flow pane not found')
      for (const type of ['pointerdown', 'pointerup']) {
        pane.dispatchEvent(new PointerEvent(type, {
          bubbles: true,
          clientX: x,
          clientY: y,
          button: 0,
          buttons: type === 'pointerdown' ? 1 : 0,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
        }))
      }
    },
    { x: clientX, y: clientY },
  )
}

test('a painted card over a badge wins the press; the exposed half still opens the editor', async ({
  page,
}) => {
  await seedBoard(page, { withCoverCard: true })
  const zoom = 0.25
  await pinBandWithBadgeAt(page, zoom, PANE_TARGET)
  await expect(page.locator('.connection-pill[data-connection-id="badge-conn"]')).toHaveCount(0)

  const inDiscOffset = Math.max(1, paintedBadgeRadius(zoom) - 1.5)
  const badge = await paneBadgePoint(page, PANE_TARGET)

  const readSelection = () =>
    page.evaluate(() => {
      const devWindow = window as unknown as { __eido: EidoDevStore }
      const state = devWindow.__eido.getState()
      return { selection: state.selection, connectionEditorId: state.connectionEditorId }
    })
  const clearSelection = () =>
    page.evaluate(() => {
      const devWindow = window as unknown as { __eido: EidoDevStore }
      devWindow.__eido.setState({ selection: null, selectedCardIds: [], connectionEditorId: null })
    })

  await clickPaneAt(page, badge.x - inDiscOffset, badge.y)
  await expect
    .poll(readSelection, { timeout: 3_000 })
    .toEqual({ selection: { kind: 'card', id: 'badge-cover' }, connectionEditorId: null })
  await expect(popover(page, 'badge-conn')).toHaveCount(0)
  await clearSelection()

  await page.mouse.click(badge.x - inDiscOffset, badge.y)
  await expect
    .poll(() =>
      page.evaluate(() => {
        const devWindow = window as unknown as { __eido: EidoDevStore }
        return devWindow.__eido.getState().selection
      }),
    )
    .toEqual({ kind: 'card', id: 'badge-cover' })
  expect(
    await page.evaluate(
      () => (window as unknown as { __eido: EidoDevStore }).__eido.getState().connectionEditorId,
    ),
    'a badge under a painted card must not steal the card press',
  ).toBeNull()
  await expect(popover(page, 'badge-conn')).toHaveCount(0)

  await page.mouse.click(badge.x + inDiscOffset, badge.y)
  await expect(popover(page, 'badge-conn')).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __eido: EidoDevStore }).__eido.getState().connectionEditorId),
    )
    .toBe('badge-conn')
})
