import { expect, test, type Page } from '@playwright/test'

const PANEL_FLOOR = 120
const PANEL_CEILING = 240
const PANEL_SHARE = 0.28
const PANEL_RESERVED_CHROME = 62

const IMAGE_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

type TestCard = {
  id: string
  kind: 'note'
  blocks: Array<{ id: string; text: string }>
  position: { x: number; y: number }
  size?: { width: number; height: number }
  assets?: unknown[]
  linkPreview?: unknown
  meta?: Record<string, unknown>
}

type EidoDevStore = {
  getState: () => { hydrated: boolean; cards: TestCard[] }
  setState: (state: unknown) => void
}

type DevWindow = {
  __eido?: EidoDevStore
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
  __EIDO_SET_GESTURE_PARTICIPANTS__?: (cardIds: readonly string[]) => void
}

function imageAsset(index: number) {
  return {
    id: `image-${index}`,
    kind: 'image',
    name: `image-${index}.png`,
    mimeType: 'image/png',
    dataUrl: IMAGE_DATA_URL,
    size: 68,
    createdAt: '2026-08-26T00:00:00.000Z',
    width: 1280,
    height: 960,
  }
}

const READY_PREVIEW = {
  url: 'https://www.example.studio/studio',
  status: 'ready',
  title: 'Example Studio',
  description:
    'A small design practice working on tools for thinking, drawing, and keeping track of what a project actually decided.',
  siteName: 'Example Studio',
  imageDataUrl: IMAGE_DATA_URL,
}

async function seedCards(page: Page, cards: TestCard[]) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as DevWindow
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })
  await page.evaluate((nextCards) => {
    const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
    store.setState({
      cards: nextCards,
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
  }, cards)
  for (let pin = 0; pin < 2; pin += 1) {
    await page.evaluate(() => {
      ;(window as unknown as DevWindow).__EIDO_SET_VIEWPORT__?.({ x: 80, y: 60, zoom: 1 })
    })
    await page.waitForTimeout(250)
  }
}

async function resizeCard(page: Page, id: string, size: { width: number; height: number }) {
  await page.evaluate(({ cardId, nextSize }) => {
    const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
    const state = store.getState() as unknown as { cards: TestCard[] }
    store.setState({
      cards: state.cards.map((card) =>
        card.id === cardId ? { ...card, size: nextSize } : card,
      ),
    })
  }, { cardId: id, nextSize: size })
  await page.waitForTimeout(250)
}

function measurePanels(page: Page, id: string) {
  return page.evaluate((cardId) => {
    const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${cardId}"]`)
    const card = node?.querySelector<HTMLElement>('.card')
    if (!card) throw new Error('Missing Card')
    const style = getComputedStyle(card)
    const cardContentHeight =
      card.clientHeight
      - Number.parseFloat(style.paddingTop)
      - Number.parseFloat(style.paddingBottom)
    const cardBottom = card.getBoundingClientRect().bottom
    return {
      cardWidth: card.getBoundingClientRect().width,
      cardContentHeight,
      cardBottom,
      panels: [...card.querySelectorAll<HTMLElement>('.card-attachment-panel')].map((panel) => {
        const box = panel.getBoundingClientRect()
        return {
          kind: panel.className.includes('--images') ? 'images' : 'previews',
          height: box.height,
          overflowPastCardBottom: box.bottom - cardBottom,
        }
      }),
    }
  }, id)
}

function expectedPanelHeight(cardContentHeight: number, panelCount: number) {
  const clamped = Math.min(PANEL_CEILING, Math.max(PANEL_FLOOR, PANEL_SHARE * cardContentHeight))
  const safeCap = (cardContentHeight - PANEL_RESERVED_CHROME) / panelCount
  return Math.min(clamped, safeCap)
}

test.describe('Note attachment panels', () => {
  test('height is a clamp of a share of the Card height, and its width never enters the rule', async ({ page }) => {
    await seedCards(page, [{
      id: 'panels-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'Attachments live below this prose.' }],
      position: { x: 0, y: 0 },
      size: { width: 320, height: 300 },
      assets: [imageAsset(0), imageAsset(1), imageAsset(2)],
      linkPreview: READY_PREVIEW,
    }])

    const byHeight = new Map<number, number>()
    for (const height of [120, 130, 160, 200, 240, 300, 460, 600, 760, 900, 1200]) {
      await resizeCard(page, 'panels-note', { width: 320, height })
      const measured = await measurePanels(page, 'panels-note')
      expect(measured.panels.map((panel) => panel.kind)).toEqual(['images', 'previews'])
      const expected = expectedPanelHeight(measured.cardContentHeight, measured.panels.length)
      for (const panel of measured.panels) {
        expect(panel.height).toBeCloseTo(expected, 0)
        expect(panel.overflowPastCardBottom).toBeLessThanOrEqual(1)
      }
      byHeight.set(height, measured.panels[0].height)
    }

    expect(byHeight.get(120)).toBeLessThan(PANEL_FLOOR)
    expect(byHeight.get(300)).toBeLessThanOrEqual(PANEL_FLOOR)
    expect(byHeight.get(600)!).toBeGreaterThan(PANEL_FLOOR)
    expect(byHeight.get(600)!).toBeLessThan(PANEL_CEILING)
    expect(byHeight.get(760)!).toBeGreaterThan(byHeight.get(600)!)
    expect(byHeight.get(900)).toBe(PANEL_CEILING)
    expect(byHeight.get(1200)).toBe(PANEL_CEILING)

    const heightsByWidth: number[] = []
    for (const width of [220, 280, 360, 560, 900]) {
      await resizeCard(page, 'panels-note', { width, height: 600 })
      const measured = await measurePanels(page, 'panels-note')
      expect(measured.cardWidth).toBeCloseTo(width, 0)
      heightsByWidth.push(...measured.panels.map((panel) => panel.height))
    }
    expect(new Set(heightsByWidth).size).toBe(1)
  })

  test('no panel paints past the Card, at any height down to the resize minimum, with any panel count', async ({ page }) => {
    const cards: TestCard[] = [
      {
        id: 'zero-panels',
        kind: 'note',
        blocks: [{ id: 'body', text: 'Plain prose, no attachments.' }],
        position: { x: 0, y: 0 },
        size: { width: 320, height: 300 },
      },
      {
        id: 'one-panel',
        kind: 'note',
        blocks: [{ id: 'body', text: 'One panel of images.' }],
        position: { x: 500, y: 0 },
        size: { width: 320, height: 300 },
        assets: [imageAsset(0), imageAsset(1)],
      },
      {
        id: 'two-panels',
        kind: 'note',
        blocks: [{ id: 'body', text: 'An image panel and a preview panel.' }],
        position: { x: 1000, y: 0 },
        size: { width: 320, height: 300 },
        assets: [imageAsset(0), imageAsset(1)],
        linkPreview: READY_PREVIEW,
      },
    ]
    await seedCards(page, cards)

    for (const height of [120, 130, 160, 200, 240, 300, 460, 600, 900]) {
      for (const card of cards) {
        await resizeCard(page, card.id, { width: 320, height })
        const measured = await measurePanels(page, card.id)
        for (const panel of measured.panels) {
          expect(panel.overflowPastCardBottom).toBeLessThanOrEqual(1)
        }
        if (measured.panels.length > 0) {
          const expected = expectedPanelHeight(measured.cardContentHeight, measured.panels.length)
          for (const panel of measured.panels) {
            expect(panel.height).toBeCloseTo(expected, 0)
          }
        }
      }
    }

    for (const id of ['one-panel', 'two-panels']) {
      for (const width of [220, 560]) {
        await resizeCard(page, id, { width, height: 600 })
        const measured = await measurePanels(page, id)
        const expected = expectedPanelHeight(measured.cardContentHeight, measured.panels.length)
        for (const panel of measured.panels) {
          expect(panel.height).toBeCloseTo(expected, 0)
        }
      }
    }
  })

  test('a narrow Card scrolls every image into reach instead of cropping or dropping one', async ({ page }) => {
    await seedCards(page, [{
      id: 'narrow-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'Three images.' }],
      position: { x: 0, y: 0 },
      size: { width: 240, height: 320 },
      assets: [imageAsset(0), imageAsset(1), imageAsset(2)],
    }])

    const track = page.locator('.card-attachment-panel--images .card-attachment-track')
    await expect(page.locator('.card-attachment-item--image')).toHaveCount(3)

    const reach = await track.evaluate((element) => {
      const tiles = [...element.querySelectorAll<HTMLElement>('.card-attachment-item')]
      const scrollable = element.scrollWidth - element.clientWidth
      element.scrollLeft = element.scrollWidth
      const lastTile = tiles[tiles.length - 1]
      return {
        tiles: tiles.length,
        scrollable,
        widths: tiles.map((tile) => Math.round(tile.getBoundingClientRect().width)),
        lastTileFullyVisible:
          lastTile.getBoundingClientRect().right
            <= element.getBoundingClientRect().right + 1,
        verticallyClipped: element.scrollHeight > element.clientHeight + 1,
      }
    })

    expect(reach.tiles).toBe(3)
    expect(reach.scrollable).toBeGreaterThan(0)
    expect(new Set(reach.widths).size).toBe(1)
    expect(reach.lastTileFullyVisible).toBe(true)
    expect(reach.verticallyClipped).toBe(false)
  })

  test('the preview keeps its text at the floor and gains its image toward the ceiling', async ({ page }) => {
    await seedCards(page, [{
      id: 'preview-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'https://www.example.studio/studio' }],
      position: { x: 0, y: 0 },
      size: { width: 320, height: 300 },
      linkPreview: READY_PREVIEW,
    }])

    const title = page.locator('.card-attachment-item--preview .link-preview-title')
    const site = page.locator('.card-attachment-item--preview .link-preview-site-name')
    const image = page.locator('.card-attachment-item--preview .link-preview-image')
    const link = page.locator('.card-attachment-item--preview a.link-preview-card')

    await expect(title).toBeVisible()
    await expect(site).toBeVisible()
    const atFloor = await image.evaluate((element) => element.getBoundingClientRect().height)
    expect(atFloor).toBeLessThanOrEqual(1)

    await resizeCard(page, 'preview-note', { width: 320, height: 1200 })
    await expect(title).toBeVisible()
    const atCeiling = await image.evaluate((element) => element.getBoundingClientRect().height)
    expect(atCeiling).toBeGreaterThan(80)

    await resizeCard(page, 'preview-note', { width: 320, height: 700 })
    const midway = await image.evaluate((element) => element.getBoundingClientRect().height)
    expect(midway).toBeGreaterThan(atFloor)
    expect(midway).toBeLessThan(atCeiling)

    await expect(link).toHaveAttribute('href', READY_PREVIEW.url)
    await expect(page.locator('.link-preview-retry')).toHaveCount(1)
    await expect(page.locator('.link-preview-remove')).toHaveCount(1)
  })

  test('a press on a panel drags the Card and never starts a native drag', async ({ page }) => {
    await seedCards(page, [{
      id: 'drag-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'Drag me by my attachments.' }],
      position: { x: 0, y: 0 },
      size: { width: 320, height: 420 },
      assets: [imageAsset(0), imageAsset(1)],
      linkPreview: READY_PREVIEW,
    }])

    const refused = await page.evaluate(() => {
      const image = document.querySelector<HTMLElement>('.card-attachment-open img')
      if (!image) throw new Error('Missing carousel image')
      const dragStart = new Event('dragstart', { bubbles: true, cancelable: true })
      image.dispatchEvent(dragStart)
      return {
        prevented: dragStart.defaultPrevented,
        draggable: image.getAttribute('draggable'),
      }
    })
    expect(refused.prevented).toBe(true)
    expect(refused.draggable).toBe('false')

    const before = await page.evaluate(() => {
      const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
      return (store.getState() as unknown as { cards: Array<{ id: string; position: { x: number; y: number } }> })
        .cards.find((card) => card.id === 'drag-note')!.position
    })

    const tile = page.locator('.card-attachment-item--image').first()
    const box = (await tile.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    for (const step of [1, 2, 3, 4]) {
      await page.mouse.move(box.x + box.width / 2 + step * 20, box.y + box.height / 2 + step * 10)
      await page.waitForTimeout(30)
    }
    await page.mouse.up()
    await page.waitForTimeout(200)

    const after = await page.evaluate(() => {
      const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
      return (store.getState() as unknown as { cards: Array<{ id: string; position: { x: number; y: number } }> })
        .cards.find((card) => card.id === 'drag-note')!.position
    })
    expect(after.x).toBeGreaterThan(before.x)
    expect(after.y).toBeGreaterThan(before.y)
  })

  test('a press on a link preview tile drags the Card, and a plain click still opens the link', async ({ page }) => {
    const linkPreview = { ...READY_PREVIEW, url: 'https://example.com/link-preview-target' }
    await seedCards(page, [{
      id: 'link-drag-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'Drag me by my link preview.' }],
      position: { x: 0, y: 0 },
      size: { width: 320, height: 420 },
      linkPreview,
    }])

    const before = await page.evaluate(() => {
      const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
      return (store.getState() as unknown as { cards: Array<{ id: string; position: { x: number; y: number } }> })
        .cards.find((card) => card.id === 'link-drag-note')!.position
    })

    const tile = page.locator('.card-attachment-item--preview a.link-preview-card')
    const box = (await tile.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    for (const step of [1, 2, 3, 4]) {
      await page.mouse.move(box.x + box.width / 2 + step * 20, box.y + box.height / 2 + step * 10)
      await page.waitForTimeout(30)
    }
    await page.mouse.up()
    await page.waitForTimeout(200)

    const after = await page.evaluate(() => {
      const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
      return (store.getState() as unknown as { cards: Array<{ id: string; position: { x: number; y: number } }> })
        .cards.find((card) => card.id === 'link-drag-note')!.position
    })
    expect(after.x).toBeGreaterThan(before.x)
    expect(after.y).toBeGreaterThan(before.y)

    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      tile.click(),
    ])
    expect(popup.url()).toBe(linkPreview.url)
    await popup.close()

    const positionAfterClick = await page.evaluate(() => {
      const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
      return (store.getState() as unknown as { cards: Array<{ id: string; position: { x: number; y: number } }> })
        .cards.find((card) => card.id === 'link-drag-note')!.position
    })
    expect(positionAfterClick).toEqual(after)

    await tile.hover()
    await page.locator('.link-preview-retry').click()
    await tile.hover()
    await page.locator('.link-preview-remove').click()
    await expect(page.locator('.card-attachment-panel--previews')).toHaveCount(0)

    const positionAfterControls = await page.evaluate(() => {
      const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
      return (store.getState() as unknown as { cards: Array<{ id: string; position: { x: number; y: number } }> })
        .cards.find((card) => card.id === 'link-drag-note')!.position
    })
    expect(positionAfterControls).toEqual(after)
  })

  test('carousel tiles are capped at a maximum width regardless of source content', async ({ page }) => {
    await seedCards(page, [{
      id: 'wide-tile-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'A very wide image, a very tall image, and a preview.' }],
      position: { x: 0, y: 0 },
      size: { width: 900, height: 900 },
      assets: [
        { ...imageAsset(0), width: 4000, height: 200 },
        { ...imageAsset(1), width: 200, height: 4000 },
      ],
      linkPreview: READY_PREVIEW,
    }])

    const widths = await page.evaluate(() => {
      const imageTiles = [...document.querySelectorAll<HTMLElement>('.card-attachment-item--image')]
      const previewTile = document.querySelector<HTMLElement>('.card-attachment-item--preview')
      return {
        image: imageTiles.map((tile) => tile.getBoundingClientRect().width),
        preview: previewTile?.getBoundingClientRect().width,
        imageMaxWidthToken: getComputedStyle(document.documentElement)
          .getPropertyValue('--e-attachment-image-width-max')
          .trim(),
        previewMaxWidthToken: getComputedStyle(document.documentElement)
          .getPropertyValue('--e-attachment-preview-width-max')
          .trim(),
      }
    })

    expect(widths.imageMaxWidthToken).toBe('320px')
    expect(widths.previewMaxWidthToken).toBe('480px')
    for (const width of widths.image) {
      expect(width).toBeLessThanOrEqual(321)
      expect(width).toBeGreaterThan(80)
    }
    expect(widths.preview!).toBeLessThanOrEqual(481)
  })

  test('a tile still deletes its attachment, through the key hover reveals', async ({ page }) => {
    await seedCards(page, [{
      id: 'delete-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'Three images, one about to go.' }],
      position: { x: 0, y: 0 },
      size: { width: 420, height: 420 },
      assets: [imageAsset(0), imageAsset(1), imageAsset(2)],
    }])

    const tile = page.locator('.card-attachment-item--image').nth(1)
    const remove = tile.getByRole('button', { name: 'Remove asset' })
    expect(await remove.evaluate((element) => getComputedStyle(element).opacity)).toBe('0')
    await tile.hover()
    await expect(remove).toHaveCSS('opacity', '1')
    await remove.click()

    await expect(page.locator('.card-attachment-item--image')).toHaveCount(2)
    const names = await page.evaluate(() => {
      const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
      const cards = (store.getState() as unknown as {
        cards: Array<{ id: string; assets?: Array<{ name: string }> }>
      }).cards
      return cards.find((card) => card.id === 'delete-note')!.assets!.map((asset) => asset.name)
    })
    expect(names).toEqual(['image-0.png', 'image-2.png'])
  })

  test('a long carousel mounts only what the panel can reach, and keeps the whole track\'s scroll geometry', async ({ page }) => {
    await seedCards(page, [{
      id: 'long-carousel-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'A hundred images.' }],
      position: { x: 0, y: 0 },
      size: { width: 640, height: 520 },
      assets: Array.from({ length: 100 }, (_, index) => imageAsset(index)),
    }])

    await expect(page.locator('.card-attachment-item--image')).toHaveCount(100)
    const mounted = page.locator('.card-attachment-open')
    const restingMounted = await mounted.count()
    expect(restingMounted).toBeGreaterThan(0)
    expect(restingMounted).toBeLessThan(30)

    const track = page.locator('.card-attachment-panel--images .card-attachment-track')
    const read = () => track.evaluate((element) => {
      const view = element.getBoundingClientRect()
      const tiles = [...element.querySelectorAll<HTMLElement>('.card-attachment-item')]
      let visible = 0
      let emptyVisible = 0
      for (const tile of tiles) {
        const box = tile.getBoundingClientRect()
        if (box.right < view.left || box.left > view.right) continue
        visible += 1
        if (!tile.firstElementChild) emptyVisible += 1
      }
      return {
        tiles: tiles.length,
        mounted: element.querySelectorAll('.card-attachment-open').length,
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
        scrollLeft: element.scrollLeft,
        tileWidths: [...new Set(tiles.map((tile) => Math.round(tile.getBoundingClientRect().width)))],
        panelTop: Math.round(element.getBoundingClientRect().top),
        verticallyClipped: element.scrollHeight > element.clientHeight + 1,
        visible,
        emptyVisible,
      }
    })

    const readings = [await read()]
    for (let step = 0; step < 70; step += 1) {
      const last = readings[readings.length - 1]
      if (last.scrollLeft >= last.scrollWidth - last.clientWidth - 1) break
      await track.evaluate((element) => {
        element.scrollLeft += Math.round(element.clientWidth * 0.6)
      })
      await page.waitForTimeout(120)
      readings.push(await read())
    }

    expect(readings.length).toBeGreaterThan(5)
    for (const [index, reading] of readings.entries()) {
      if (index > 0) expect(reading.scrollLeft).toBeGreaterThan(readings[index - 1].scrollLeft)
      expect(reading.tiles).toBe(100)
      expect(reading.scrollWidth).toBe(readings[0].scrollWidth)
      expect(reading.tileWidths).toEqual(readings[0].tileWidths)
      expect(reading.panelTop).toBe(readings[0].panelTop)
      expect(reading.verticallyClipped).toBe(false)
      expect(reading.visible).toBeGreaterThan(0)
      expect(reading.emptyVisible).toBe(0)
      expect(reading.mounted).toBeLessThan(30)
    }
    const last = readings[readings.length - 1]
    expect(last.scrollLeft).toBeGreaterThanOrEqual(last.scrollWidth - last.clientWidth - 1)
  })

  test('the Card grows one panel floor when a panel arrives, once, and never on reopening', async ({ page }) => {
    await seedCards(page, [{
      id: 'growth-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'https://www.example.studio/studio' }],
      position: { x: 0, y: 0 },
      size: { width: 420, height: 400 },
    }])

    const heightOf = (id: string) => page.evaluate((cardId) => {
      const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
      return store.getState().cards.find((card) => card.id === cardId)?.size?.height ?? null
    }, id)
    const attach = (id: string, patch: Partial<TestCard>) => page.evaluate(({ cardId, next }) => {
      const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
      const state = store.getState()
      store.setState({
        cards: state.cards.map((card) => (card.id === cardId ? { ...card, ...next } : card)),
      })
    }, { cardId: id, next: patch })

    expect(await heightOf('growth-note')).toBe(400)

    await attach('growth-note', { linkPreview: READY_PREVIEW })
    await expect(page.locator('.card-attachment-panel--previews')).toBeVisible()
    await expect.poll(() => heightOf('growth-note')).toBe(400 + PANEL_FLOOR)

    await attach('growth-note', { assets: [imageAsset(0)] })
    await expect(page.locator('.card-attachment-panel--images')).toBeVisible()
    await expect.poll(() => heightOf('growth-note')).toBe(400 + 2 * PANEL_FLOOR)

    await attach('growth-note', { assets: [imageAsset(0), imageAsset(1), imageAsset(2)] })
    await page.waitForTimeout(400)
    expect(await heightOf('growth-note')).toBe(400 + 2 * PANEL_FLOOR)

    const settled = await page.evaluate(() => {
      const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
      return store.getState().cards.find((card) => card.id === 'growth-note')!
    })
    await seedCards(page, [settled])
    await expect(page.locator('.card-attachment-panel--previews')).toBeVisible()
    await page.waitForTimeout(400)
    expect(await heightOf('growth-note')).toBe(400 + 2 * PANEL_FLOOR)
  })

  test('a scrollable carousel rests at its true ends, with the leading and trailing gutters intact', async ({ page }) => {
    await seedCards(page, [{
      id: 'resting-carousel-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'Enough tiles to scroll.' }],
      position: { x: 0, y: 0 },
      size: { width: 420, height: 420 },
      assets: Array.from({ length: 8 }, (_, index) => imageAsset(index)),
    }])

    const track = page.locator('.card-attachment-panel--images .card-attachment-track')
    const settle = (to: number) => track.evaluate((element, target) => new Promise<void>((done) => {
      element.scrollTo({ left: target, behavior: 'smooth' })
      setTimeout(done, 700)
    }), to)
    const read = () => track.evaluate((element) => {
      const view = element.getBoundingClientRect()
      const tiles = [...element.querySelectorAll<HTMLElement>('.card-attachment-item')]
      const first = tiles[0].getBoundingClientRect()
      const last = tiles[tiles.length - 1].getBoundingClientRect()
      const style = getComputedStyle(element)
      return {
        scrollLeft: Math.round(element.scrollLeft),
        maxScrollLeft: Math.round(element.scrollWidth - element.clientWidth),
        leadingGutter: Math.round(first.left - view.left),
        trailingGutter: Math.round(view.right - last.right),
        paddingInlineStart: Math.round(Number.parseFloat(style.paddingInlineStart)),
        paddingInlineEnd: Math.round(Number.parseFloat(style.paddingInlineEnd)),
      }
    })

    const before = await read()
    expect(before.maxScrollLeft).toBeGreaterThan(0)

    await settle(6)
    const atStart = await read()
    expect(atStart.scrollLeft).toBe(0)
    expect(atStart.leadingGutter).toBe(atStart.paddingInlineStart)

    await settle(before.maxScrollLeft)
    const atEnd = await read()
    expect(atEnd.scrollLeft).toBe(atEnd.maxScrollLeft)
    expect(atEnd.trailingGutter).toBe(atEnd.paddingInlineEnd)
  })

  test('an image the Card never showed still deletes once it is scrolled into reach', async ({ page }) => {
    await seedCards(page, [{
      id: 'far-delete-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'The last of forty.' }],
      position: { x: 0, y: 0 },
      size: { width: 420, height: 420 },
      assets: Array.from({ length: 40 }, (_, index) => imageAsset(index)),
    }])

    const track = page.locator('.card-attachment-panel--images .card-attachment-track')
    const lastTile = page.locator('.card-attachment-item--image').nth(39)
    expect(await lastTile.evaluate((element) => element.childElementCount)).toBe(0)

    await track.evaluate((element) => { element.scrollLeft = element.scrollWidth })
    const remove = lastTile.getByRole('button', { name: 'Remove asset' })
    await expect(remove).toHaveCount(1)
    await lastTile.hover()
    await expect(remove).toHaveCSS('opacity', '1')
    await remove.click()

    await expect(page.locator('.card-attachment-item--image')).toHaveCount(39)
    const names = await page.evaluate(() => {
      const store = (window as unknown as DevWindow & { __eido: EidoDevStore }).__eido
      const cards = (store.getState() as unknown as {
        cards: Array<{ id: string; assets?: Array<{ name: string }> }>
      }).cards
      return cards.find((card) => card.id === 'far-delete-note')!.assets!.map((asset) => asset.name)
    })
    expect(names).toHaveLength(39)
    expect(names).not.toContain('image-39.png')
  })
})

const TILE_SPLIT_INLINE = 360
const TILE_STACK_IMAGE_BLOCK = 144
const TILE_DESCRIPTION_BLOCK = 96
const TILE_CHIP_BLOCK = 72
const COPY_INLINE_PADDING = 16
const ACTION_RAIL_GUTTER = 56

function readPreviewShape(page: Page) {
  return page.evaluate(() => {
    const frame = document.querySelector<HTMLElement>(
      '.card-attachment-item--preview .link-preview-frame',
    )
    if (!frame) throw new Error('Missing preview tile')
    const box = (selector: string) => {
      const element = frame.querySelector<HTMLElement>(selector)
      if (!element) return { shown: false, width: 0, height: 0 }
      const rect = element.getBoundingClientRect()
      return {
        shown: getComputedStyle(element).display !== 'none' && rect.height > 0,
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }
    }
    const frameBox = frame.getBoundingClientRect()
    const copy = frame.querySelector<HTMLElement>('.link-preview-copy')!
    return {
      inline: Math.round(frameBox.width),
      block: Math.round(frameBox.height),
      direction: getComputedStyle(frame.querySelector<HTMLElement>('.link-preview-card')!)
        .flexDirection,
      image: box('.link-preview-image'),
      title: box('.link-preview-title'),
      description: box('.link-preview-description'),
      site: box('.link-preview-site'),
      compactMark: box('.link-preview-compact-mark'),
      openIcon: box('.link-preview-open-icon'),
      clipped: [...copy.children]
        .filter((child) => child.getBoundingClientRect().height > 0)
        .filter((child) => child.getBoundingClientRect().bottom > frameBox.bottom + 1)
        .map((child) => child.className.split(' ')[0]),
    }
  })
}

test.describe('Note link preview tile layout', () => {
  test('takes one shape per box, and gives the text every pixel the shape leaves', async ({ page }) => {
    await seedCards(page, [{
      id: 'shape-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'https://www.example.studio/studio' }],
      position: { x: 0, y: 0 },
      size: { width: 320, height: 1000 },
      assets: [imageAsset(0)],
      linkPreview: READY_PREVIEW,
    }])

    const rungs = [
      { name: 'wide', size: { width: 760, height: 900 } },
      { name: 'wide at the panel floor', size: { width: 760, height: 460 } },
      { name: 'narrow and tall', size: { width: 320, height: 1000 } },
      { name: 'narrow, mid', size: { width: 320, height: 700 } },
      { name: 'narrow at the panel floor', size: { width: 320, height: 460 } },
      { name: 'no room for the description', size: { width: 320, height: 250 } },
      { name: 'no room for anything but the title', size: { width: 320, height: 222 } },
    ]

    const seen = new Set<string>()
    for (const rung of rungs) {
      await resizeCard(page, 'shape-note', rung.size)
      const shape = await readPreviewShape(page)
      const wide = shape.inline >= TILE_SPLIT_INLINE
      const chip = shape.block <= TILE_CHIP_BLOCK

      if (wide && !chip) {
        expect(shape.direction, rung.name).toBe('row')
        expect(shape.image.shown, rung.name).toBe(true)
        expect(shape.image.height, rung.name).toBeCloseTo(shape.block, 0)
      } else {
        expect(shape.direction, rung.name).toBe('column')
        expect(shape.image.shown, rung.name).toBe(
          !chip && shape.block > TILE_STACK_IMAGE_BLOCK,
        )
        if (shape.image.shown) {
          expect(shape.image.width, rung.name).toBeCloseTo(shape.inline, 0)
          expect(shape.image.height, rung.name).toBeLessThanOrEqual(shape.block / 2 + 1)
        }
      }

      expect(shape.title.shown, rung.name).toBe(true)
      expect(shape.description.shown, rung.name).toBe(shape.block > TILE_DESCRIPTION_BLOCK)
      expect(shape.site.shown, rung.name).toBe(!chip)
      expect(shape.compactMark.shown, rung.name).toBe(chip)
      expect(shape.clipped, rung.name).toEqual([])

      const besideTheText = shape.direction === 'row' ? shape.image.width : 0
      const gutter = shape.direction === 'row' || shape.block <= TILE_STACK_IMAGE_BLOCK
        ? ACTION_RAIL_GUTTER
        : 0
      const mark = chip ? shape.compactMark.width + 8 : 0
      expect(shape.title.width, rung.name).toBeCloseTo(
        shape.inline - besideTheText - COPY_INLINE_PADDING - gutter - mark,
        0,
      )
      if (shape.description.shown) {
        expect(shape.description.width, rung.name).toBeCloseTo(
          shape.inline - besideTheText - COPY_INLINE_PADDING,
          0,
        )
      }
      if (shape.site.shown) {
        expect(shape.openIcon.shown, rung.name).toBe(true)
        expect(shape.site.width, rung.name).toBeCloseTo(
          shape.inline - besideTheText - COPY_INLINE_PADDING,
          0,
        )
      }
      seen.add(`${shape.direction}:${shape.image.shown}:${shape.description.shown}:${shape.site.shown}`)
    }

    expect(seen.size).toBeGreaterThanOrEqual(4)
  })

  test('each tile in a shared carousel answers for its own box, not the panel\'s', async ({ page }) => {
    const { imageDataUrl: _loadedOnly, ...durablePreview } = READY_PREVIEW
    const extras = [
      'https://one.example/a',
      'https://two.example/b',
      'https://three.example/c',
    ].map((url) => ({ ...durablePreview, url, title: `Preview for ${url}` }))
    await seedCards(page, [{
      id: 'carousel-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'Four links, one carousel.' }],
      position: { x: 0, y: 0 },
      size: { width: 1200, height: 900 },
      linkPreview: READY_PREVIEW,
      meta: { linkPreviewExtras: extras },
    }])

    const shapes = await page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>('.card-attachment-panel--previews')!
      return {
        panelWidth: Math.round(panel.getBoundingClientRect().width),
        tiles: [...document.querySelectorAll<HTMLElement>('.card-attachment-item--preview')]
          .map((tile) => {
            const frame = tile.querySelector<HTMLElement>('.link-preview-frame')!
            const card = frame.querySelector<HTMLElement>('.link-preview-card')!
            return {
              width: Math.round(frame.getBoundingClientRect().width),
              direction: getComputedStyle(card).flexDirection,
            }
          }),
      }
    })

    expect(shapes.tiles).toHaveLength(4)
    expect(shapes.panelWidth).toBeGreaterThan(1000)
    for (const tile of shapes.tiles) {
      expect(tile.width).toBeLessThan(360)
      expect(tile.direction).toBe('column')
    }

    await resizeCard(page, 'carousel-note', { width: 420, height: 900 })
    const narrow = await page.evaluate(() => {
      const track = document.querySelector<HTMLElement>(
        '.card-attachment-panel--previews .card-attachment-track',
      )!
      return {
        scrollable: track.scrollWidth - track.clientWidth,
        widths: [...new Set([...track.querySelectorAll<HTMLElement>('.card-attachment-item--preview')]
          .map((tile) => Math.round(tile.getBoundingClientRect().width)))],
      }
    })
    expect(narrow.scrollable).toBeGreaterThan(0)
    expect(narrow.widths).toHaveLength(1)
  })

  test('the controls appear on hover and on keyboard focus, and never move the text', async ({ page }) => {
    await seedCards(page, [{
      id: 'controls-note',
      kind: 'note',
      blocks: [{ id: 'body', text: 'https://www.example.studio/studio' }],
      position: { x: 0, y: 0 },
      size: { width: 760, height: 900 },
      linkPreview: READY_PREVIEW,
    }])

    const rail = page.locator('.card-attachment-item--preview .link-preview-actions')
    const tile = page.locator('.card-attachment-item--preview .link-preview-card')
    const title = page.locator('.card-attachment-item--preview .link-preview-title')
    const titleWidth = () => title.evaluate((element) =>
      Math.round(element.getBoundingClientRect().width))

    expect(await rail.evaluate((element) =>
      [...element.querySelectorAll('button')].map((button) => button.getAttribute('aria-label')),
    )).toEqual(['Refresh preview', 'Remove preview'])

    await expect(rail).toHaveCSS('opacity', '0')
    const atRest = await titleWidth()

    await tile.hover()
    await expect(rail).toHaveCSS('opacity', '1')
    expect(await titleWidth()).toBe(atRest)

    await page.mouse.move(4, 4)
    await expect(rail).toHaveCSS('opacity', '0')

    await tile.focus()
    await page.keyboard.press('Tab')
    await expect(rail).toHaveCSS('opacity', '1')
    await expect(page.locator('.link-preview-retry')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.locator('.link-preview-remove')).toBeFocused()
    await expect(rail).toHaveCSS('opacity', '1')
    expect(await titleWidth()).toBe(atRest)

    await page.locator('.link-preview-remove').evaluate((element: HTMLElement) => element.blur())
    await expect(rail).toHaveCSS('opacity', '0')
  })
})
