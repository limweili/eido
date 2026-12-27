import { expect, test, type Page } from '@playwright/test'

type EidoDevStore = {
  getState: () => {
    hydrated: boolean
    cards: { id: string; groupId?: string }[]
    connections: { id: string }[]
    undoStack: unknown[]
    addCard: (kind: string, position: { x: number; y: number }) => string
  }
  setState: (state: unknown) => void
}

type DevWindow = {
  __eido: EidoDevStore
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
}

const CARD_COUNT = 120

async function openEido(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as Partial<DevWindow>
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })
}

async function openBoard(page: Page) {
  await openEido(page)
  await page.evaluate((count) => {
    const devWindow = window as unknown as DevWindow
    const cards = Array.from({ length: count }, (_, index) => ({
      id: `note-${index}`,
      kind: 'note',
      blocks: [{ id: `block-${index}`, text: `Note ${index}` }],
      position: { x: (index % 15) * 340, y: Math.floor(index / 15) * 260 },
      ...(index < 2 ? { groupId: 'group' } : {}),
    }))
    devWindow.__eido.setState({
      cards: [
        ...cards,
        {
          id: 'group', kind: 'group', title: 'Group', blocks: [],
          position: { x: 0, y: 2_300 }, size: { width: 420, height: 320 },
        },
      ],
      connections: cards.slice(1).map((card, index) => ({
        id: `connection-${index}`,
        from: { cardId: cards[index]!.id },
        to: { cardId: card.id },
        strength: 'strong',
        polarity: 'helps',
        role: 'feeds',
      })),
      outputs: [], runs: [], intentLog: [], selection: null, selectedCardIds: [],
      undoStack: [], redoStack: [], activeTool: 'select',
    })
  }, CARD_COUNT)
}

async function dragBox(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await page.mouse.up()
}

async function selectWithBox(page: Page) {
  await expect.poll(async () => {
    await page.evaluate(() => {
      (window as unknown as DevWindow).__EIDO_SET_VIEWPORT__?.({ x: 100, y: 100, zoom: 0.2 })
    })
    await page.waitForTimeout(150)
    return page.evaluate(() => getComputedStyle(document.querySelector('.react-flow__viewport')!).transform)
  }, { timeout: 15_000 }).toBe('matrix(0.2, 0, 0, 0.2, 100, 100)')
  await dragBox(page, { x: 60, y: 80 }, { x: 1_220, y: 660 })
}

const counts = (page: Page) => page.evaluate(() => {
  const state = (window as unknown as DevWindow).__eido.getState()
  return {
    cards: state.cards.length,
    connections: state.connections.length,
    members: state.cards.filter((card) => card.groupId === 'group').length,
    undoSteps: state.undoStack.length,
  }
})

test('one Delete of a large selection comes back with one Undo', async ({ page }) => {
  await openBoard(page)
  await selectWithBox(page)
  const whole = { cards: CARD_COUNT + 1, connections: CARD_COUNT - 1, members: 2 }

  await page.keyboard.press('Delete')
  const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'))
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  expect(await counts(page)).toEqual({ ...whole, undoSteps: 0 })

  await expect(async () => {
    await page.keyboard.press('Delete')
    await dialog.getByRole('button', { name: 'Delete group' }).click({ timeout: 500 })
  }).toPass()
  await expect.poll(() => counts(page)).toEqual({ cards: 0, connections: 0, members: 0, undoSteps: 1 })

  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(() => counts(page)).toEqual({ ...whole, undoSteps: 0 })
  await page.getByRole('button', { name: 'Redo', exact: true }).click()
  await expect.poll(() => counts(page)).toEqual({ cards: 0, connections: 0, members: 0, undoSteps: 1 })
})

const savedContent = (page: Page) => page.evaluate(() => {
  const { cards, connections } = (window as unknown as DevWindow).__eido.getState()
  return JSON.stringify({ cards, connections })
})

async function openMixedBoard(page: Page) {
  await openEido(page)
  await page.evaluate(() => {
    const { __eido: eido, __EIDO_SET_VIEWPORT__: setViewport } = window as unknown as DevWindow
    eido.setState({
      cards: [], connections: [], outputs: [], runs: [], intentLog: [], selection: null, selectedCardIds: [],
      activeTool: 'select',
    })
    const ids = ['note', 'mod', 'askAi', 'title', 'conversation', 'group'].map((kind, index) => (
      eido.getState().addCard(kind, { x: (index % 3) * 800, y: Math.floor(index / 3) * 800 })
    ))
    eido.setState({
      connections: [{
        id: 'connection', from: { cardId: ids[0] }, to: { cardId: ids[2] },
        strength: 'strong', polarity: 'helps', role: 'feeds',
      }],
      undoStack: [], redoStack: [],
    })
    setViewport?.({ x: 100, y: 100, zoom: 0.4 })
  })
  await expect(page.locator('.react-flow__node')).toHaveCount(6)
  await page.waitForTimeout(500)
}

test('every kind of Card, a Mod included, comes back as it was after Delete and Undo', async ({ page }) => {
  await openMixedBoard(page)
  const before = await savedContent(page)

  await dragBox(page, { x: 60, y: 80 }, { x: 1_220, y: 660 })
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(6)
  await page.keyboard.press('Delete')
  await page.getByRole('dialog', { name: 'Delete group' }).getByRole('button', { name: 'Delete group' }).click()
  await expect(page.locator('.react-flow__node')).toHaveCount(0)
  await expect.poll(() => counts(page)).toMatchObject({ cards: 0, connections: 0, undoSteps: 1 })

  await page.keyboard.press('ControlOrMeta+z')
  await expect(page.locator('.react-flow__node')).toHaveCount(6)
  expect(await savedContent(page)).toBe(before)

  await page.keyboard.press('ControlOrMeta+Shift+z')
  await expect(page.locator('.react-flow__node')).toHaveCount(0)
})

test('the Delete key asks nothing for one Mod, and Undo brings it back', async ({ page }) => {
  await openMixedBoard(page)
  const before = await savedContent(page)
  const mod = page.locator('.react-flow__node-mod')
  await dragBox(page, { x: 380, y: 120 }, { x: 560, y: 160 })
  await expect(page.locator('.react-flow__node.selected')).toHaveCount(1)
  await expect(mod).toHaveClass(/selected/)

  await page.keyboard.press('Delete')
  await expect(mod).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Delete group' })).toHaveCount(0)
  await expect.poll(() => counts(page)).toMatchObject({ cards: 5, connections: 1, undoSteps: 1 })

  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(mod).toHaveCount(1)
  expect(await savedContent(page)).toBe(before)
})
