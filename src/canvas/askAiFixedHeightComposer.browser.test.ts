import { expect, test, type Locator, type Page } from '@playwright/test'
import type { useGraph } from '../graph/store'

type DevWindow = Window & {
  __eido: typeof useGraph
  __EIDO_SET_VIEWPORT__: (viewport: { x: number; y: number; zoom: number }) => void
}

const prompt = Array.from(
  { length: 36 },
  (_, index) => `Prompt line ${index + 1}: preserve this deliberately long instruction while it scrolls.`,
).join('\n')

async function seedLongAsk(page: Page, size = { width: 380, height: 280 }, research = false) {
  await page.route('**/api/eido/**', route => route.abort())
  await page.route('https://openrouter.ai/api/v1/chat/completions', route => route.abort())
  await page.route('https://openrouter.ai/api/v1/models**', route => route.fulfill({ json: { data: [] } }))
  await page.goto('/')
  await page.waitForFunction(() => {
    const host = window as unknown as DevWindow
    return host.__eido?.getState().hydrated && !!host.__EIDO_SET_VIEWPORT__
  })
  await page.evaluate(({ size, research }) => {
    const host = window as unknown as DevWindow
    const store = host.__eido
    store.setState({
      settings: {
        ...store.getState().settings,
        provider: 'openrouter', apiKey: 'test-key', model: 'openai/gpt-4o-mini',
        models: ['openai/gpt-4o-mini'], recommendedModelCatalog: ['openai/gpt-4o-mini'],
      },
      cards: [{
        id: 'fixed-ask', kind: 'askAi', blocks: [{ id: 'task', text: '' }],
        position: { x: 180, y: 90 }, size, agentic: research,
        ...(research ? { meta: { reachMode: 'research' as const } } : {}),
      }],
      connections: [], outputs: [], runs: [], intentLog: [],
      selection: null, selectedCardIds: [], undoStack: [], redoStack: [], activeTool: 'select',
      linkupKeyPresent: research,
    })
    host.__EIDO_SET_VIEWPORT__({ x: 80, y: 20, zoom: 1 })
  }, { size, research })
  const node = page.locator('.react-flow__node[data-id="fixed-ask"]')
  const input = node.getByRole('textbox', { name: 'Ask AI' })
  await expect(input).toBeVisible()
  await input.fill(prompt)
  await expect(input).toHaveValue(prompt)
  return node
}

async function inspectLayout(node: Locator) {
  return node.locator('.card').evaluate(card => {
    const input = card.querySelector<HTMLTextAreaElement>('.ask-composer-input')!
    const bar = card.querySelector<HTMLElement>('.ask-composer-bar')!
    const picker = card.querySelector<HTMLElement>('.ask-composer-model')!
    const send = card.querySelector<HTMLElement>('.ask-primary-btn')!
    const bounds = card.getBoundingClientRect()
    const inputBounds = input.getBoundingClientRect()
    const before = [picker.getBoundingClientRect().top, send.getBoundingClientRect().top]
    input.scrollTop = input.scrollHeight
    const after = [picker.getBoundingClientRect().top, send.getBoundingClientRect().top]
    const barBounds = bar.getBoundingClientRect()
    const pickerBounds = picker.getBoundingClientRect()
    const sendBounds = send.getBoundingClientRect()
    return {
      draftCanScroll: input.scrollTop > 0,
      draftHasVisibleSpace: inputBounds.height >= Number.parseFloat(getComputedStyle(input).lineHeight),
      draftAboveControls: inputBounds.bottom <= barBounds.top + 1,
      controlsStayPinned: before.every((top, i) => Math.abs(top - after[i]) <= 1),
      controlsInsideCard: barBounds.bottom <= bounds.bottom + 1
        && pickerBounds.left >= bounds.left && sendBounds.right <= bounds.right + 1,
      finalDraftLineReachable: Math.abs(input.scrollHeight - input.clientHeight - input.scrollTop) <= 1,
    }
  })
}

const expectedLayout = {
  draftCanScroll: true,
  draftHasVisibleSpace: true,
  draftAboveControls: true,
  controlsStayPinned: true,
  controlsInsideCard: true,
  finalDraftLineReachable: true,
}

test('minimum-size Ask keeps its draft and Send controls inside the Card with a research notice', async ({ page }) => {
  let providerRequests = 0
  page.on('request', request => {
    if (request.url().startsWith('https://openrouter.ai/api/v1/chat/completions')) providerRequests += 1
  })
  const node = await seedLongAsk(page, { width: 200, height: 120 }, true)
  await expect.poll(() => inspectLayout(node)).toEqual(expectedLayout)
  await node.getByRole('button', { name: 'Send', exact: true }).click()
  const notice = node.locator('.web-reach-note')
  await expect(notice).toBeVisible()
  await notice.focus()
  await expect(notice).toBeFocused()
  expect(await notice.evaluate(element => ({
    hasReadableLine: element.clientHeight >= Number.parseFloat(getComputedStyle(element).lineHeight),
    scrolls: element.scrollHeight > element.clientHeight && getComputedStyle(element).overflowY === 'auto',
  }))).toEqual({ hasReadableLine: true, scrolls: true })
  await expect(node.getByRole('textbox', { name: 'Ask AI' })).toHaveValue(prompt)
  expect(providerRequests).toBe(0)
  await expect.poll(() => inspectLayout(node)).toEqual(expectedLayout)
})

for (const selected of [false, true]) {
  test(`${selected ? 'selected' : 'unselected'} fixed-height Ask scrolls its draft above the pinned composer controls`, async ({ page }) => {
    const node = await seedLongAsk(page)
    if (selected) {
      await node.locator('.card-head').click()
      await expect(node.locator('.card')).toHaveClass(/selected/)
    } else {
      await page.locator('.react-flow__pane').click({ position: { x: 20, y: 20 } })
      await expect(node.locator('.card')).not.toHaveClass(/selected/)
    }
    await expect.poll(() => inspectLayout(node)).toEqual(expectedLayout)
    await expect(node.getByRole('textbox', { name: 'Ask AI' })).toHaveValue(prompt)
  })
}

test('editing the last draft line keeps it reachable above the fixed-height Ask controls', async ({ page }) => {
  const node = await seedLongAsk(page)
  const input = node.getByRole('textbox', { name: 'Ask AI' })
  await input.focus()
  await input.press('ControlOrMeta+End')
  await input.press('End')
  await input.press('Shift+Enter')
  await input.pressSequentially('The final edited line stays reachable.')
  await expect(input).toHaveValue(`${prompt}\nThe final edited line stays reachable.`)
  await expect.poll(() => inspectLayout(node)).toEqual(expectedLayout)
})
