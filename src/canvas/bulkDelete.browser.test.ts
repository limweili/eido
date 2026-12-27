import { expect, test, type Page } from '@playwright/test'

type EidoDevStore = {
  getState: () => {
    hydrated: boolean
    cards: { id: string; groupId?: string }[]
    connections: { id: string }[]
    undoStack: unknown[]
  }
  setState: (state: unknown) => void
}

type DevWindow = {
  __eido: EidoDevStore
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
}

const CARD_COUNT = 120

async function openBoard(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as Partial<DevWindow>
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })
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

async function selectWithBox(page: Page) {
  await expect.poll(async () => {
    await page.evaluate(() => {
      (window as unknown as DevWindow).__EIDO_SET_VIEWPORT__?.({ x: 100, y: 100, zoom: 0.2 })
    })
    await page.waitForTimeout(150)
    return page.evaluate(() => getComputedStyle(document.querySelector('.react-flow__viewport')!).transform)
  }, { timeout: 15_000 }).toBe('matrix(0.2, 0, 0, 0.2, 100, 100)')
  await page.mouse.move(60, 80)
  await page.mouse.down()
  await page.mouse.move(1_220, 660, { steps: 8 })
  await page.mouse.up()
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
