import { expect, test, type Page } from '@playwright/test'

type EidoConnection = {
  id: string
  polarity: string
  strength: string
  reason?: string
  meta?: { groupMode?: string; aiParticipant?: { model: string } }
}

type EidoDevStore = {
  getState: () => {
    hydrated: boolean
    cards: unknown[]
    connections: EidoConnection[]
    selection: { kind: string; id: string } | null
  }
  setState: (state: unknown) => void
}

type DevWindow = {
  __eido?: EidoDevStore
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
}

async function seedBoard(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as DevWindow
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow & { __eido: EidoDevStore }
    const card = (id: string, kind: string, x: number, y: number, text: string) => ({
      id,
      kind,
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
        card('note-a', 'note', 0, 0, 'from here'),
        card('note-b', 'note', 600, 0, 'to here'),
        card('group-a', 'group', 0, 400, 'a group'),
        card('note-c', 'note', 600, 400, 'group feeds me'),
      ],
      connections: [link('note-connection', 'note-a', 'note-b'), link('group-connection', 'group-a', 'note-c')],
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
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 160, y: 0, zoom: 1 })
  })
  await page.waitForFunction(() => document.querySelectorAll('.react-flow__node').length > 0)
  await page.waitForTimeout(500)
}

async function midpointBetween(page: Page, fromCardId: string, toCardId: string) {
  const boxFrom = await page.locator(`.react-flow__node[data-id="${fromCardId}"]`).boundingBox()
  const boxTo = await page.locator(`.react-flow__node[data-id="${toCardId}"]`).boundingBox()
  if (!boxFrom || !boxTo) throw new Error(`Missing bounding boxes for ${fromCardId} -> ${toCardId}`)
  return {
    x: (boxFrom.x + boxFrom.width + boxTo.x) / 2,
    y: boxFrom.y + boxFrom.height / 2,
  }
}

function storeConnection(page: Page, id: string) {
  return page.evaluate((connectionId) => {
    const devWindow = window as unknown as { __eido: EidoDevStore }
    return devWindow.__eido.getState().connections.find((c) => c.id === connectionId) ?? null
  }, id)
}

function storeSelection(page: Page) {
  return page.evaluate(() => {
    const devWindow = window as unknown as { __eido: EidoDevStore }
    return devWindow.__eido.getState().selection
  })
}

const pill = (page: Page, id: string) => page.locator(`.connection-pill[data-connection-id="${id}"]`)
const popover = (page: Page, id: string) => page.locator(`.connection-popover[data-connection-id="${id}"]`)

type RenderedBox = { x: number; y: number; width: number; height: number }

function boxesOverlap(a: RenderedBox, b: RenderedBox) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}

async function expectPillClearOfBoardChrome(page: Page, connectionId: string) {
  const [pillBox, dockBox, toolboxBox] = await Promise.all([
    pill(page, connectionId).boundingBox(),
    page.locator('.bottom-dock').boundingBox(),
    page.locator('.canvas-toolbox').boundingBox(),
  ])
  expect(pillBox).not.toBeNull()
  expect(dockBox).not.toBeNull()
  expect(toolboxBox).not.toBeNull()
  expect(
    boxesOverlap(pillBox!, dockBox!),
    `${connectionId} pill ${JSON.stringify(pillBox)} must not overlap BottomDock ${JSON.stringify(dockBox)}`,
  ).toBe(false)
  expect(
    boxesOverlap(pillBox!, toolboxBox!),
    `${connectionId} pill ${JSON.stringify(pillBox)} must not overlap canvas toolbox ${JSON.stringify(toolboxBox)}`,
  ).toBe(false)
}

test('hovering the line highlights it and grows the pill', async ({ page }) => {
  await seedBoard(page)

  const midpoint = await midpointBetween(page, 'note-a', 'note-b')
  await page.mouse.move(midpoint.x - 80, midpoint.y)

  await expect(
    page.locator('.react-flow__edge[data-id="note-connection"] path.connection-line'),
  ).toHaveClass(/hovered/)
  await expect(pill(page, 'note-connection')).toHaveClass(/hovered/)

  await page.mouse.move(midpoint.x, midpoint.y - 120)
  await expect(pill(page, 'note-connection')).not.toHaveClass(/hovered/)
})

test('the interaction stroke is generous: a click 10px off the line still selects it', async ({ page }) => {
  await seedBoard(page)

  const midpoint = await midpointBetween(page, 'note-a', 'note-b')
  await page.mouse.click(midpoint.x - 80, midpoint.y - 10)

  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'connection', id: 'note-connection' })
})

test('the whole wire opens its overlay, focuses it, and Escape returns focus to the midpoint owner', async ({ page }) => {
  await seedBoard(page)

  const midpoint = await midpointBetween(page, 'note-a', 'note-b')
  await page.mouse.move(midpoint.x - 80, midpoint.y)
  await expect(
    page.locator('.react-flow__edge[data-id="note-connection"] path.connection-line'),
  ).toHaveClass(/hovered/)
  await page.mouse.click(midpoint.x - 80, midpoint.y)

  const editor = popover(page, 'note-connection')
  await expect(editor).toBeVisible()
  await expect(editor.getByRole('radio', { name: '+ Helps' })).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(editor).toHaveCount(0)
  await expect(pill(page, 'note-connection')).toBeFocused()
})

test('clicking the pill selects the connection and opens the editor popover', async ({ page }) => {
  await seedBoard(page)

  await pill(page, 'note-connection').click()

  await expect(popover(page, 'note-connection')).toBeVisible()
  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'connection', id: 'note-connection' })

  await pill(page, 'note-connection').click()
  await expect(popover(page, 'note-connection')).toHaveCount(0)
})

test('connection editor follows the compact prototype anatomy at canvas zoom', async ({ page }) => {
  await seedBoard(page)
  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 0, y: 120, zoom: 2 })
  })

  await pill(page, 'note-connection').click()
  const editor = popover(page, 'note-connection')
  await expect(editor).toBeVisible()
  await expect(editor).toHaveAttribute('role', 'dialog')
  await expect(editor).toHaveAttribute('aria-label', 'Connection')
  await expect(editor.getByRole('menuitem', { name: 'Remove connection' })).toHaveClass(/e-menu__item/)
  const bounds = await editor.boundingBox()
  expect(bounds?.width).toBeLessThanOrEqual(260)
})

test('polarity toggle and reason write through to the store', async ({ page }) => {
  await seedBoard(page)

  await expect(page.getByRole('button', { name: 'Mark as explored' })).toHaveCount(0)

  await pill(page, 'note-connection').click()
  const editor = popover(page, 'note-connection')
  await editor.getByRole('radio', { name: '− Avoid' }).click()

  await expect.poll(async () => (await storeConnection(page, 'note-connection'))?.polarity).toBe('pushesAgainst')

  const reason = editor.getByRole('textbox', { name: 'Reason' })
  await reason.fill('tried this shape already')
  await reason.press('Enter')
  await expect.poll(async () => (await storeConnection(page, 'note-connection'))?.reason).toBe(
    'tried this shape already',
  )

  await editor.getByRole('radio', { name: '+ Helps' }).click()
  await expect(reason).toHaveCount(0)
})

test('Reason grows and saves multiple lines on Enter and Escape', async ({ page }) => {
  await seedBoard(page)
  const id = 'note-connection'
  const trigger = pill(page, id)
  const editor = popover(page, id)
  await trigger.click()
  await editor.getByRole('radio', { name: '− Avoid' }).click()
  const reason = editor.locator('textarea.connection-reason')
  await expect(reason).toHaveAttribute('rows', '2')
  const initialHeight = await reason.evaluate((field) => field.clientHeight)
  await reason.fill('First line')
  await reason.press('Shift+Enter')
  await expect(reason).toHaveValue('First line\n')
  const detail = 'A long explanation that wraps across several lines. '.repeat(5).trim()
  await page.keyboard.insertText(detail)
  const draft = `First line\n${detail}`
  await expect(reason).toHaveValue(draft)
  expect(await reason.evaluate((field) => field.clientHeight)).toBeGreaterThan(initialHeight)
  expect(await reason.evaluate((field) => field.getBoundingClientRect().height)).toBeLessThanOrEqual(108)
  expect(await editor.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(260)

  const savedReason = async () => (await storeConnection(page, id))?.reason
  await reason.press('Enter')
  await expect.poll(savedReason).toBe(draft)
  const revised = 'First line\nRevised explanation'
  await reason.fill(revised)
  await reason.press('Escape')
  await expect(editor).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await expect.poll(savedReason).toBe(revised)
})

test('the Light swatch keeps the connection solid and changes only its weight', async ({ page }) => {
  await seedBoard(page)

  await pill(page, 'note-connection').click()
  await popover(page, 'note-connection').getByRole('radio', { name: 'Light' }).click()

  await expect.poll(async () => (await storeConnection(page, 'note-connection'))?.strength).toBe('weak')
  await expect(
    page.locator('.react-flow__edge[data-id="note-connection"] path.connection-line'),
  ).toHaveCSS('stroke-dasharray', 'none')
  await expect(
    page.locator('.react-flow__edge[data-id="note-connection"] path.connection-line'),
  ).toHaveCSS('stroke-width', '1.5px')

  await popover(page, 'note-connection').getByRole('radio', { name: 'Strong' }).click()
  await expect.poll(async () => (await storeConnection(page, 'note-connection'))?.strength).toBe('strong')
})

test('delete in the popover removes the connection', async ({ page }) => {
  await seedBoard(page)

  await pill(page, 'note-connection').click()
  await popover(page, 'note-connection').getByRole('menuitem', { name: 'Remove connection' }).click()

  await expect.poll(async () => storeConnection(page, 'note-connection')).toBeNull()
  await expect(popover(page, 'note-connection')).toHaveCount(0)
})

test('keyboard delete still removes the connection selected through the pill', async ({ page }) => {
  await seedBoard(page)

  await pill(page, 'note-connection').click()
  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'connection', id: 'note-connection' })

  await page.keyboard.press('Delete')

  await expect.poll(async () => storeConnection(page, 'note-connection')).toBeNull()
})

test('the group choice appears only for group-source connections and writes through', async ({ page }) => {
  await seedBoard(page)

  await pill(page, 'note-connection').click()
  await expect(popover(page, 'note-connection')).toBeVisible()
  await expect(popover(page, 'note-connection').getByText('Compaction')).toHaveCount(0)
  await page.keyboard.press('Escape')

  await expectPillClearOfBoardChrome(page, 'group-connection')
  await pill(page, 'group-connection').click()
  const editor = popover(page, 'group-connection')
  await expect(editor.getByText('Compaction')).toBeVisible()
  await editor.getByRole('radio', { name: 'Always' }).click()
  await expect.poll(async () => (await storeConnection(page, 'group-connection'))?.meta?.groupMode).toBe('compress')

  await editor.getByRole('radio', { name: 'Auto' }).click()
  await expect.poll(async () => (await storeConnection(page, 'group-connection'))?.meta?.groupMode).toBe('full')
})

test('keyboard deletion of a group uses the shared confirmation dialog', async ({ page }) => {
  await seedBoard(page)

  const group = page.locator('.react-flow__node[data-id="group-a"]')
  await group.getByRole('button', { name: 'Group title' }).click()
  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'card', id: 'group-a' })
  await page.locator('.board-flow').focus()
  await page.keyboard.press('Delete')

  const dialog = page.getByRole('dialog', { name: 'Delete group' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Cards inside will remain on the canvas but lose their grouping.')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Delete group' }).click()
  await expect(group).toHaveCount(0)
})

test('connection selection leaves the card-action tray retired and opens the whole-wire editor', async ({ page }) => {
  await seedBoard(page)

  const midpoint = await midpointBetween(page, 'note-a', 'note-b')
  await page.mouse.click(midpoint.x - 80, midpoint.y)
  await expect.poll(() => storeSelection(page)).toEqual({ kind: 'connection', id: 'note-connection' })

  const cardTray = page.locator('[role="toolbar"][aria-label="Selected card actions"]')
  await expect(cardTray).toHaveAttribute('aria-hidden', 'true')
  await expect(cardTray.getByRole('button', { name: 'Remove connection' })).toHaveCount(0)
  await expect(popover(page, 'note-connection')).toBeVisible()
})

test('the editor stays in front of a Card raised over it', async ({ page }) => {
  await seedBoard(page)

  await pill(page, 'note-connection').click()
  const editor = popover(page, 'note-connection')
  await expect(editor).toBeVisible()
  const editorBox = await editor.boundingBox()
  expect(editorBox).not.toBeNull()

  await page.evaluate((rect) => {
    const devWindow = window as unknown as { __eido: EidoDevStore }
    const viewportOrigin = document
      .querySelector('.react-flow__viewport')!
      .getBoundingClientRect()
    devWindow.__eido.setState({
      cards: [
        ...devWindow.__eido.getState().cards,
        {
          id: 'cover-note',
          kind: 'note',
          blocks: [{ id: 'cover-note-block', text: 'raised over the editor' }],
          position: {
            x: rect.x - viewportOrigin.left - 40,
            y: rect.y - viewportOrigin.top - 40,
          },
          size: { width: rect.width + 160, height: rect.height + 160 },
          zIndex: 100_000,
          selected: true,
        },
      ],
    })
  }, editorBox!)

  await expect(page.locator('.react-flow__node[data-id="cover-note"]')).toBeVisible()
  await expect(editor).toBeVisible()

  const hitTopmost = await page.evaluate((rect) => {
    const target = document.elementFromPoint(
      rect.x + rect.width / 2,
      rect.y + rect.height / 2,
    )
    return {
      insideEditor: Boolean(target?.closest('.connection-popover')),
      actual: target?.className ?? null,
    }
  }, editorBox!)
  expect(
    hitTopmost.insideEditor,
    `the editor centre resolved to ${hitTopmost.actual} instead of the editor`,
  ).toBe(true)
})

test('AI changes an Ask wire, its pill and the live room together', async ({ page }) => {
  await seedBoard(page)
  await page.evaluate(() => {
    const dev = (window as unknown as DevWindow).__eido!
    dev.setState({
      cards: [
        { id: 'note-a', kind: 'note', title: 'Planner', headerColor: '#48a2ef', blocks: [], position: { x: 0, y: 60 } },
        { id: 'note-b', kind: 'askAi', model: 'openai/gpt-5', blocks: [], position: { x: 560, y: 50 }, size: { width: 480, height: 440 } },
      ],
      connections: dev.getState().connections.slice(0, 1),
    })
  })
  const wire = pill(page, 'note-connection')
  await wire.click()
  const editor = popover(page, 'note-connection')
  await editor.getByRole('radio', { name: 'AI' }).click()
  await expect(editor.getByRole('combobox', { name: 'Model' })).toBeVisible()
  await expect(editor.getByRole('radio', { name: 'Strong' })).toHaveCount(0)
  await expect(wire.locator('.connection-pill__model')).not.toBeEmpty()
  await expect(wire).not.toContainText('·')
  await expect(wire).not.toContainText('AI')
  const initialModel = await page.evaluate(() =>
    (window as unknown as DevWindow).__eido!.getState().connections[0]?.meta?.aiParticipant?.model,
  )
  expect(initialModel).toBeTruthy()
  expect(initialModel).not.toBe('openai/gpt-5')
  await expect(page.locator('path#note-connection')).toHaveCSS('stroke', 'rgb(72, 162, 239)')
  await expect(page.locator('.ask-face')).toHaveCount(2)
  await editor.getByRole('combobox', { name: 'Model' }).click()
  const other = page.locator(`[role="option"][title]:not([title^="${initialModel}"])`).first()
  const model = (await other.getAttribute('title'))?.split(' · ')[0]
  await other.click()
  await expect.poll(() => page.evaluate(() =>
    (window as unknown as DevWindow).__eido!.getState().connections[0]?.meta?.aiParticipant?.model,
  )).toBe(model)
  await expect(editor).toBeVisible()
  await editor.getByRole('radio', { name: '− Avoid' }).click()
  await expect(page.locator('.ask-face')).toHaveCount(0)
  await expect(wire).toHaveText('−')
  await editor.getByRole('radio', { name: '+ Helps' }).click()
  await expect(wire).toHaveText('+')
})
