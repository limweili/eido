import { expect, test, type Page } from '@playwright/test'

type EidoDevStore = {
  getState: () => {
    hydrated: boolean
    deleteCard: (cardId: string) => void
  }
  setState: (state: unknown) => void
}

type DevWindow = {
  __eido?: EidoDevStore
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
  __EIDO_SET_GESTURE_PARTICIPANTS__?: (cardIds: readonly string[]) => void
}

async function seedBelowReadingBoard(page: Page) {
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
    const devWindow = window as unknown as DevWindow & { __eido: EidoDevStore }
    const note = (id: string, x: number, y: number) => ({
      id,
      kind: 'note',
      blocks: [{ id: `${id}-block`, text: id }],
      position: { x, y },
    })
    devWindow.__eido.setState({
      cards: [note('note-a', 0, 0), note('note-b', 400, 0), note('note-c', 0, 300), note('note-d', 400, 300)],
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
  })
  await page.waitForTimeout(300)
  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 200, y: 200, zoom: 0.25 })
  })
  await page.waitForTimeout(300)
  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 200, y: 200, zoom: 0.25 })
  })
  await page.waitForTimeout(300)
}

function excludedDataset(page: Page) {
  return page.evaluate(() => {
    const wrap = document.querySelector<HTMLElement>('.board-flow')
    return {
      count: wrap?.dataset.excludedParticipantCount ?? null,
      ids: wrap?.dataset.excludedParticipantIds ?? null,
    }
  })
}

test('excluded gesture participants are runtime-observable on the board dataset', async ({ page }) => {
  await seedBelowReadingBoard(page)

  expect(await excludedDataset(page)).toEqual({ count: '0', ids: null })
  expect(await page.locator('.react-flow__node').count()).toBe(0)

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_GESTURE_PARTICIPANTS__?.(['note-b', 'ghost'])
  })
  await page.locator('.react-flow__node[data-id="note-b"]').waitFor({ state: 'attached', timeout: 10_000 })
  await expect.poll(() => excludedDataset(page)).toEqual({ count: '1', ids: 'ghost' })

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow & { __eido: EidoDevStore }
    devWindow.__eido.getState().deleteCard('note-b')
  })
  await expect.poll(() => excludedDataset(page)).toEqual({ count: '2', ids: 'ghost note-b' })
  expect(await page.locator('.react-flow__node[data-id="note-b"]').count()).toBe(0)

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_GESTURE_PARTICIPANTS__?.([])
  })
  await expect.poll(() => excludedDataset(page)).toEqual({ count: '0', ids: null })
  expect(await page.locator('.react-flow__node').count()).toBe(0)
})
