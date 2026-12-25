import { expect, test, type Page } from '@playwright/test'

type EidoDevStore = {
  getState: () => {
    hydrated: boolean
    connections: Array<{ id: string }>
    selection: { kind: string; id: string } | null
    undoStack: unknown[]
    undo: () => void
  }
  setState: (state: unknown) => void
}

type DevWindow = {
  __eido?: EidoDevStore
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
}

const ANCHOR_A = { x: 0, y: 0 }
const ANCHOR_B = { x: 600, y: 0 }

async function seedBoard(
  page: Page,
  { fillerConnections, fillerTextLength = 0 }: { fillerConnections: number; fillerTextLength?: number },
) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as DevWindow
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })

  await page.evaluate(
    ({ fillerConnections, fillerTextLength, anchorA, anchorB }) => {
      const devWindow = window as unknown as DevWindow & { __eido: EidoDevStore }
      const note = (id: string, x: number, y: number, text: string) => ({
        id,
        kind: 'note',
        blocks: [{ id: `${id}-block`, text }],
        position: { x, y },
      })
      const link = (id: string, fromCardId: string, toCardId: string) => ({
        id,
        from: { cardId: fromCardId },
        to: { cardId: toCardId },
        strength: 'strong',
        polarity: 'helps',
        role: 'feeds',
      })

      const fillerCards = Array.from({ length: 24 }, (_, index) =>
        note(
          `filler-${index}`,
          (index % 8) * 400,
          4000 + Math.floor(index / 8) * 400,
          `filler ${index}${fillerTextLength ? ' ' + 'x'.repeat(fillerTextLength) : ''}`,
        ),
      )
      const cards = [
        note('anchor-a', anchorA.x, anchorA.y, 'from here'),
        note('anchor-b', anchorB.x, anchorB.y, 'to here'),
        ...fillerCards,
      ]
      const connections = [
        link('anchor-connection', 'anchor-a', 'anchor-b'),
        ...Array.from({ length: fillerConnections }, (_, index) =>
          link(`filler-connection-${index}`, `filler-${index % 24}`, `filler-${(index + 1) % 24}`),
        ),
      ]

      devWindow.__eido.setState({
        cards,
        connections,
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
    },
    { fillerConnections, fillerTextLength, anchorA: ANCHOR_A, anchorB: ANCHOR_B },
  )

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 160, y: 300, zoom: 1 })
  })
  await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length > 0)
  await page.waitForTimeout(500)
}

async function anchorConnectionMidpoint(page: Page) {
  const boxA = await page.locator('.react-flow__node[data-id="anchor-a"]').boundingBox()
  const boxB = await page.locator('.react-flow__node[data-id="anchor-b"]').boundingBox()
  if (!boxA || !boxB) throw new Error('Missing anchor card bounding boxes')
  return {
    x: (boxA.x + boxA.width + boxB.x) / 2,
    y: boxA.y + boxA.height / 2,
  }
}

async function storeSelection(page: Page) {
  return page.evaluate(() => {
    const devWindow = window as unknown as { __eido: EidoDevStore }
    return devWindow.__eido.getState().selection
  })
}

async function connectionIds(page: Page) {
  return page.evaluate(() => {
    const devWindow = window as unknown as { __eido: EidoDevStore }
    return devWindow.__eido.getState().connections.map((connection) => connection.id)
  })
}

test('clicking a connector line on a small board selects the connection', async ({ page }) => {
  await seedBoard(page, { fillerConnections: 0 })

  await page.locator('.react-flow__edge[data-id="anchor-connection"]').waitFor({ state: 'attached' })
  const midpoint = await anchorConnectionMidpoint(page)
  await page.mouse.click(midpoint.x, midpoint.y)

  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'connection', id: 'anchor-connection' })
})

test('Delete removes the selected connection on a small board', async ({ page }) => {
  await seedBoard(page, { fillerConnections: 0 })

  await page.locator('.react-flow__edge[data-id="anchor-connection"]').waitFor({ state: 'attached' })
  const midpoint = await anchorConnectionMidpoint(page)
  await page.mouse.click(midpoint.x, midpoint.y)
  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'connection', id: 'anchor-connection' })

  await page.keyboard.press('Delete')

  await expect.poll(() => connectionIds(page)).not.toContain('anchor-connection')
})

test('clicking a connector line still selects it on a connection-dense board', async ({ page }) => {
  await seedBoard(page, { fillerConnections: 340 })

  const midpoint = await anchorConnectionMidpoint(page)
  await page.mouse.click(midpoint.x, midpoint.y)

  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'connection', id: 'anchor-connection' })
})

test('Delete removes the clicked connection on a connection-dense board', async ({ page }) => {
  await seedBoard(page, { fillerConnections: 340 })

  const midpoint = await anchorConnectionMidpoint(page)
  await page.mouse.click(midpoint.x, midpoint.y)
  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'connection', id: 'anchor-connection' })

  await page.keyboard.press('Delete')

  await expect.poll(() => connectionIds(page)).not.toContain('anchor-connection')
})

async function midpointBetween(page: Page, fromCardId: string, toCardId: string) {
  const boxFrom = await page.locator(`.react-flow__node[data-id="${fromCardId}"]`).boundingBox()
  const boxTo = await page.locator(`.react-flow__node[data-id="${toCardId}"]`).boundingBox()
  if (!boxFrom || !boxTo) throw new Error(`Missing bounding boxes for ${fromCardId} -> ${toCardId}`)
  return {
    x: (boxFrom.x + boxFrom.width + boxTo.x) / 2,
    y: boxFrom.y + boxFrom.height / 2,
  }
}

test.fixme('clicking near an unpainted connection past the paint cap deselects instead of phantom-selecting it', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as DevWindow
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow & { __eido: EidoDevStore }
    const note = (id: string, x: number, y: number, text: string) => ({
      id,
      kind: 'note',
      blocks: [{ id: `${id}-block`, text }],
      position: { x, y },
    })
    const link = (id: string, fromCardId: string, toCardId: string) => ({
      id,
      from: { cardId: fromCardId },
      to: { cardId: toCardId },
      strength: 'strong',
      polarity: 'helps',
      role: 'feeds',
    })

    const fillerCards = Array.from({ length: 541 }, (_, index) =>
      note(`filler-${index}`, (index % 24) * 50, 460 + Math.floor(index / 24) * 12, `filler ${index}`),
    )
    const cards = [
      note('pair-a', 0, 100, 'painted from'),
      note('pair-b', 600, 100, 'painted to'),
      ...fillerCards,
      note('phantom-a', 0, -250, 'unpainted from'),
      note('phantom-b', 600, -250, 'unpainted to'),
    ]
    const connections = [
      link('pair-connection', 'pair-a', 'pair-b'),
      ...Array.from({ length: 70 }, (_, index) =>
        link(`filler-connection-${index}`, `filler-${index % 541}`, `filler-${(index + 1) % 541}`),
      ),
      link('phantom-connection', 'phantom-a', 'phantom-b'),
    ]

    devWindow.__eido.setState({
      cards,
      connections,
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
  })

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 160, y: 300, zoom: 1 })
  })
  await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length > 0)
  await page.waitForTimeout(500)

  expect(await page.locator('.react-flow__edge').count()).toBe(0)
  await expect
    .poll(() =>
      page.evaluate(
        () => document.querySelector<HTMLCanvasElement>('[data-board-overview-layer]')?.dataset.renderedConnectionCount,
      ),
    )
    .toBe('1')

  const paintedMidpoint = await midpointBetween(page, 'pair-a', 'pair-b')
  await page.mouse.click(paintedMidpoint.x, paintedMidpoint.y)
  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'connection', id: 'pair-connection' })

  const phantomMidpoint = await midpointBetween(page, 'phantom-a', 'phantom-b')
  await page.mouse.click(phantomMidpoint.x, phantomMidpoint.y)
  await expect.poll(() => storeSelection(page)).toBeNull()

  await page.keyboard.press('Delete')
  await page.waitForTimeout(200)
  expect(await connectionIds(page)).toContain('phantom-connection')
})

const dragBox = async (page: Page, from: { x: number; y: number }, to: { x: number; y: number }) => {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.waitForTimeout(50)
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.waitForTimeout(150)
  await page.mouse.move(to.x + 2, to.y + 2)
  await page.waitForTimeout(100)
  await page.mouse.up()
}

async function undoStackSize(page: Page) {
  return page.evaluate(() => {
    const devWindow = window as unknown as { __eido: EidoDevStore }
    return devWindow.__eido.getState().undoStack.length
  })
}

async function seedTwoRowBoard(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as DevWindow
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow & { __eido: EidoDevStore }
    const note = (id: string, x: number, y: number, text: string) => ({
      id,
      kind: 'note',
      blocks: [{ id: `${id}-block`, text }],
      position: { x, y },
    })
    const link = (id: string, fromCardId: string, toCardId: string) => ({
      id,
      from: { cardId: fromCardId },
      to: { cardId: toCardId },
      strength: 'strong',
      polarity: 'helps',
      role: 'feeds',
    })
    devWindow.__eido.setState({
      cards: [
        note('row1-a', 0, 0, 'row one from'),
        note('row1-b', 600, 0, 'row one to'),
        note('row2-a', 0, 300, 'row two from'),
        note('row2-b', 600, 300, 'row two to'),
      ],
      connections: [link('row1-connection', 'row1-a', 'row1-b'), link('row2-connection', 'row2-a', 'row2-b')],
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
  })

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 160, y: 300, zoom: 1 })
  })
  await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length > 0)
  await page.waitForTimeout(500)
}

test('marquee crossing the middle of a connection selects it with both endpoint cards outside the box', async ({ page }) => {
  await seedBoard(page, { fillerConnections: 0 })

  const edge = page.locator('.react-flow__edge[data-id="anchor-connection"]')
  await edge.waitFor({ state: 'attached' })
  const midpoint = await anchorConnectionMidpoint(page)

  await dragBox(page, { x: midpoint.x - 30, y: midpoint.y - 50 }, { x: midpoint.x + 30, y: midpoint.y + 50 })

  await expect(edge).toHaveClass(/selected/)
  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'connection', id: 'anchor-connection' })
  await expect(page.locator('.react-flow__node[data-id="anchor-a"]')).not.toHaveClass(/selected/)
  await expect(page.locator('.react-flow__node[data-id="anchor-b"]')).not.toHaveClass(/selected/)
})

test('marquee selects the cards and connections it touches together', async ({ page }) => {
  await seedBoard(page, { fillerConnections: 0 })

  const edge = page.locator('.react-flow__edge[data-id="anchor-connection"]')
  await edge.waitFor({ state: 'attached' })
  const nodeA = page.locator('.react-flow__node[data-id="anchor-a"]')
  const boxA = await nodeA.boundingBox()
  if (!boxA) throw new Error('Missing anchor-a bounding box')
  const midpoint = await anchorConnectionMidpoint(page)

  await dragBox(page, { x: boxA.x - 40, y: boxA.y - 40 }, { x: midpoint.x + 20, y: midpoint.y + 40 })

  await expect(nodeA).toHaveClass(/selected/)
  await expect(edge).toHaveClass(/selected/)
  await expect(page.locator('.react-flow__node[data-id="anchor-b"]')).not.toHaveClass(/selected/)
})

test('marquee touching a card but not its connector leaves the connector unselected and keeps the single-card dock', async ({ page }) => {
  await seedBoard(page, { fillerConnections: 0 })

  const edge = page.locator('.react-flow__edge[data-id="anchor-connection"]')
  await edge.waitFor({ state: 'attached' })
  const nodeA = page.locator('.react-flow__node[data-id="anchor-a"]')
  const boxA = await nodeA.boundingBox()
  if (!boxA) throw new Error('Missing anchor-a bounding box')

  await dragBox(page, { x: boxA.x - 40, y: boxA.y - 40 }, { x: boxA.x + 30, y: boxA.y + 30 })

  await expect(nodeA).toHaveClass(/selected/)
  await expect(edge).not.toHaveClass(/selected/)

  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'card', id: 'anchor-a' })
  const cardTray = page.getByRole('toolbar', { name: 'Selected card actions' })
  await expect(cardTray.getByRole('button', { name: 'Duplicate', exact: true })).toBeVisible()
  await expect(cardTray.getByRole('button', { name: 'Remove connection' })).toHaveCount(0)
})

test('Delete removes every marquee-selected connection and one undo restores them all', async ({ page }) => {
  await seedTwoRowBoard(page)

  const edge1 = page.locator('.react-flow__edge[data-id="row1-connection"]')
  const edge2 = page.locator('.react-flow__edge[data-id="row2-connection"]')
  await edge1.waitFor({ state: 'attached' })
  await edge2.waitFor({ state: 'attached' })

  const row1Midpoint = await midpointBetween(page, 'row1-a', 'row1-b')
  const row2Midpoint = await midpointBetween(page, 'row2-a', 'row2-b')

  await dragBox(
    page,
    { x: row1Midpoint.x - 30, y: row1Midpoint.y - 50 },
    { x: row2Midpoint.x + 30, y: row2Midpoint.y + 50 },
  )

  await expect(edge1).toHaveClass(/selected/)
  await expect(edge2).toHaveClass(/selected/)
  expect(await page.locator('.react-flow__node.selected').count()).toBe(0)

  const undoEntriesBefore = await undoStackSize(page)
  await page.keyboard.press('Delete')

  await expect.poll(() => connectionIds(page)).not.toContain('row1-connection')
  await expect.poll(() => connectionIds(page)).not.toContain('row2-connection')
  expect(await undoStackSize(page)).toBe(undoEntriesBefore + 1)

  await page.evaluate(() => {
    const devWindow = window as unknown as { __eido: EidoDevStore }
    devWindow.__eido.getState().undo()
  })
  await expect.poll(() => connectionIds(page)).toContain('row1-connection')
  await expect.poll(() => connectionIds(page)).toContain('row2-connection')
})
