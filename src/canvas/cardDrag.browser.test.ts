import { expect, test, type Page } from '@playwright/test'

type EidoDevStore = {
  getState: () => {
    hydrated: boolean
    cards: Array<{ id: string; position: { x: number; y: number } }>
  }
  setState: (state: unknown) => void
}

async function seedCardDenseBoard(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as {
      __eido?: EidoDevStore
      __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
    }
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })

  await page.evaluate(() => {
    const devWindow = window as unknown as {
      __eido: EidoDevStore
      __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
    }
    const cards = [
      {
        id: 'drag-note',
        kind: 'note',
        blocks: [{ id: 'drag-note-block', text: 'drag me' }],
        position: { x: 80, y: 80 },
        size: { width: 260, height: 160 },
        zIndex: 200,
      },
      ...Array.from({ length: 541 }, (_, index) => ({
        id: `dense-note-${index}`,
        kind: 'note',
        blocks: [{ id: `dense-note-${index}-block`, text: `dense ${index}` }],
        position: { x: 80 + ((index + 1) % 24) * 50, y: 80 + Math.floor((index + 1) / 24) * 40 },
        zIndex: 1 + index,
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
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 40, y: 40, zoom: 1 })
  })

  const node = page.locator('.react-flow__node[data-id="drag-note"]')
  await node.waitFor({ state: 'visible' })
  await page.waitForTimeout(500)
  return node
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

async function headDragPoint(page: Page, id: string) {
  const head = page.locator(`.react-flow__node[data-id="${id}"] .card-head`)
  const box = await head.boundingBox()
  if (!box) throw new Error('Missing card head')
  return { x: box.x + box.width / 2, y: box.y + 3 }
}

test.fixme('a dragged card follows the cursor before the mouse is released', async ({ page }) => {
  await seedCardDenseBoard(page)

  const startX = await nodeTranslateX(page, 'drag-note')
  const from = await headDragPoint(page, 'drag-note')

  const midDragSamples: number[] = []
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(from.x + step * 20, from.y + step * 8)
    await page.waitForTimeout(50)
    midDragSamples.push(await nodeTranslateX(page, 'drag-note'))
  }

  expect(Math.max(...midDragSamples)).toBeGreaterThan(startX + 100)

  await page.mouse.up()
  await expect.poll(() => nodeTranslateX(page, 'drag-note')).toBeGreaterThan(startX + 150)
})

test.fixme('a resized card grows live before the mouse is released', async ({ page }) => {
  const node = await seedCardDenseBoard(page)

  const point = await headDragPoint(page, 'drag-note')
  await page.mouse.click(point.x, point.y)
  const handle = node.locator('.react-flow__resize-control.bottom.right')
  await handle.waitFor({ state: 'visible' })

  const startBox = await node.boundingBox()
  const handleBox = await handle.boundingBox()
  if (!startBox || !handleBox) throw new Error('Missing node or resize handle box')

  const midResizeSamples: number[] = []
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2)
  await page.mouse.down()
  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(handleBox.x + handleBox.width / 2 + step * 15, handleBox.y + handleBox.height / 2)
    await page.waitForTimeout(50)
    midResizeSamples.push((await node.boundingBox())?.width ?? 0)
  }

  expect(Math.max(...midResizeSamples)).toBeGreaterThan(startBox.width + 100)

  await page.mouse.up()
})
