import { expect, test } from '@playwright/test'
import type { GraphState } from '../graph/store'

type CardState = {
  id: string
  kind: string
  position: { x: number; y: number }
}

type EidoDevStore = {
  getState: () => {
    hydrated: boolean
    beginRun: GraphState['beginRun']
    cards: CardState[]
  }
  setState: (state: unknown) => void
}

type DevWindow = Window & {
  __eido?: EidoDevStore
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
}

test('a separate Result appears 90 Board units to the right of its source', async ({ page }) => {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as DevWindow
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow & { __eido: EidoDevStore }
    devWindow.__eido.setState({
      cards: [
        {
          id: 'ask-placement',
          kind: 'askAi',
          blocks: [{ id: 'ask-placement-block', text: 'Place this result safely.' }],
          position: { x: 900, y: 300 },
          size: { width: 260, height: 180 },
        },
        {
          id: 'occupied-below',
          kind: 'note',
          blocks: [{ id: 'occupied-below-block', text: 'This space is occupied.' }],
          position: { x: 900, y: 510 },
          size: { width: 260, height: 180 },
        },
      ],
      connections: [],
      outputs: [],
      runs: [],
      intentLog: [],
      selection: null,
      selectedCardIds: [],
      undoStack: [],
      redoStack: [],
      activeTool: 'select',
      visualDecayEnabled: false,
    })
  })

  const ask = page.locator('.react-flow__node[data-id="ask-placement"]')
  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 0, y: 0, zoom: 1 })
  })
  await expect
    .poll(() => ask.evaluate((node) => Math.round(node.getBoundingClientRect().left)))
    .toBe(900)
  const resultId = await page.evaluate(() => {
    const store = (window as DevWindow).__eido!
    return store.getState().beginRun('ask-placement', {
      text: 'Place this result safely.',
      model: 'openai/gpt-4o-mini',
      usedCardIds: ['ask-placement'],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
      resultPlacementContext: {
        viewport: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
      },
    }).resultCardId
  })

  await expect
    .poll(() =>
      page.evaluate(() => {
        const devWindow = window as unknown as DevWindow & { __eido: EidoDevStore }
        return devWindow.__eido.getState().cards.find((card) => card.kind === 'result')?.position
      }),
    )
    .toEqual({ x: 1250, y: 300 })
  const result = page.locator(`.react-flow__node[data-id="${resultId}"]`)
  await expect.poll(async () => {
    const source = await ask.boundingBox()
    const placed = await result.boundingBox()
    if (!source || !placed) return null
    return [placed.x - source.x - source.width, placed.y - source.y]
  }).toEqual([90, 0])
})
