import { expect, test, type Locator, type Page } from '@playwright/test'
import type { AskRoom } from '../brain/askMode'
import type { useGraph } from '../graph/store'

type DevWindow = Window & {
  __eido: typeof useGraph
  __EIDO_SET_VIEWPORT__: (viewport: { x: number; y: number; zoom: number }) => void
}

const prompt = 'Write a short synthesis of this deliberately compact instruction.'

async function seedAskCard(page: Page, answered = false) {
  await page.route('**/api/eido/**', route => route.abort())
  await page.route('https://openrouter.ai/api/v1/models', route => route.fulfill({ json: { data: [] } }))
  await page.goto('/')
  await page.waitForFunction(() => {
    const host = window as unknown as DevWindow
    return host.__eido?.getState().hydrated && !!host.__EIDO_SET_VIEWPORT__
  })
  await page.evaluate(({ answered, prompt }) => {
    const host = window as unknown as DevWindow
    const store = host.__eido
    const model = 'openai/gpt-4o-mini'
    const createdAt = '2026-07-13T00:00:00.000Z'
    const room: AskRoom = {
      standaloneParticipants: [],
      activeVersionId: 'version-1',
      versions: [{
        id: 'version-1', number: 1, model, createdAt,
        messages: [
          { id: 'q1', role: 'user', text: prompt, createdAt },
          { id: 'a1', role: 'assistant', text: 'Existing answer from the original model.', model, createdAt },
        ],
      }],
    }
    store.setState({
      settings: {
        ...store.getState().settings, provider: 'openrouter', apiKey: 'test-key', model,
        models: [model, 'x-ai/grok-4.5'], recommendedModelCatalog: [model, 'x-ai/grok-4.5'],
      },
      cards: [{
        id: 'ask-model', kind: 'askAi', position: { x: 270, y: 60 }, size: { width: 460, height: 570 },
        blocks: [{ id: 'task', text: answered ? prompt : '' }],
        ...(answered ? { meta: { askV3: room } } : {}),
      }],
      connections: [], outputs: [], runs: [], intentLog: [],
      selection: null, selectedCardIds: [], undoStack: [], redoStack: [], activeTool: 'select',
    })
    host.__EIDO_SET_VIEWPORT__({ x: 120, y: 40, zoom: 1 })
  }, { answered, prompt })
  const node = page.locator('.react-flow__node[data-id="ask-model"]')
  await expect(node.getByRole('textbox', { name: 'Ask AI' })).toBeVisible()
  return node
}

async function expectPinnedPicker(node: Locator) {
  const picker = node.getByRole('combobox', { name: 'Model', exact: true })
  await expect(picker).toBeVisible()
  const position = await picker.evaluate((element) => {
    const card = element.closest('.card')!
    const button = card.querySelector('.ask-primary-btn')!.getBoundingClientRect()
    const model = element.getBoundingClientRect()
    const bounds = card.getBoundingClientRect()
    const scale = bounds.width / (card as HTMLElement).offsetWidth
    return {
      sameRow: Math.abs(button.top + button.height / 2 - model.top - model.height / 2) <= scale,
      inside: model.left >= bounds.left && model.right <= button.left && button.right <= bounds.right,
      bottomGap: (bounds.bottom - button.bottom) / scale,
    }
  })
  expect(position.sameRow).toBe(true)
  expect(position.inside).toBe(true)
  expect(position.bottomGap).toBeGreaterThanOrEqual(0)
  expect(position.bottomGap).toBeLessThanOrEqual(25)
}

function mockOpenRouter(page: Page, requestedModels: string[]) {
  return page.route('https://openrouter.ai/api/v1/chat/completions', async route => {
    requestedModels.push(route.request().postDataJSON().model)
    await route.fulfill({
      contentType: 'text/event-stream',
      body: 'data: {"choices":[{"delta":{"content":"Test response ' + requestedModels.length + '"}}]}\n\ndata: [DONE]\n\n',
    })
  })
}

test('an Ask can select a CLI and return to OpenRouter without changing its Idea default', async ({ page }) => {
  const node = await seedAskCard(page)
  const picker = node.getByRole('combobox', { name: 'Model', exact: true })
  await picker.click()
  await page.getByRole('radio', { name: 'Claude Code' }).click()
  await page.getByRole('option', { name: 'Opus', exact: true }).click()
  await expect(picker).toContainText(/Opus/)
  const provider = () => page.evaluate(() => {
    const state = (window as unknown as DevWindow).__eido.getState()
    return [state.cards[0].meta?.aiProvider ?? state.settings.provider, state.settings.provider]
  })
  await expect.poll(provider).toEqual(['claude-code', 'openrouter'])
  await expect(page.getByRole('radiogroup', { name: 'Provider' })).toBeHidden()
  await expect(node.getByRole('button', { name: 'Project folder' })).toHaveCount(0)
  await expect(picker).toHaveAccessibleDescription(/Opus · Agent$/)
  await picker.click()
  await page.getByRole('radio', { name: 'OpenRouter' }).click()
  await page.getByRole('option', { name: 'Grok 4.5', exact: true }).click()
  await expect.poll(provider).toEqual(['openrouter', 'openrouter'])
  await expect(picker).toHaveAccessibleDescription(/Grok 4.5 · Chat$/)
  await expect(node.getByRole('button', { name: 'Project folder' })).toHaveCount(0)
})

test('Antigravity sends the exact native model variant selected with the reasoning picker', async ({ page }) => {
  const node = await seedAskCard(page)
  await page.evaluate(() => {
    const models: string[] = []
    Object.assign(window, { nativeModels: models, eidoCliSetup: {
      request: async () => 'ready',
      models: async () => ['Low', 'Medium'].map(level => ({ id: 'gemini-4-carbon-' + level.toLowerCase(), name: `Gemini Carbon (${level})` })),
    }, eidoAiHarness: {
      run: async (request: { model: string }, onChunk: (text: string) => void) => {
        models.push(request.model)
        onChunk('Done')
        return { ok: true, text: 'Done' }
      },
      cancel: async () => {},
    } })
  })
  const picker = node.getByRole('combobox', { name: 'Model', exact: true })
  await picker.click()
  await page.getByRole('radio', { name: /Antigravity/ }).click()
  await page.getByRole('option', { name: 'Gemini Carbon', exact: true }).click()
  await picker.click()
  await page.getByRole('radiogroup', { name: /Reasoning/i }).getByRole('radio', { name: 'Low', exact: true }).click()
  await page.keyboard.press('Escape')
  await node.getByRole('textbox', { name: 'Ask AI' }).fill(prompt)
  await node.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(node.locator('.ask-answer-prose')).toHaveText('Done')
  expect(await page.evaluate(() => (window as unknown as { nativeModels: string[] }).nativeModels))
    .toEqual(['gemini-4-carbon-low'])
})

test('the model and Send controls share the bottom bar before and after selecting the Ask', async ({ page }) => {
  const node = await seedAskCard(page)
  await expect(node.locator('.card')).not.toHaveClass(/selected/)
  await expectPinnedPicker(node)
  await node.locator('.card-head').click()
  await expect(node.locator('.card')).toHaveClass(/selected/)
  await expectPinnedPicker(node)
})

test('long Ask drafts scroll without covering the model picker or Send', async ({ page }) => {
  const node = await seedAskCard(page)
  const input = node.getByRole('textbox', { name: 'Ask AI' })
  const text = Array.from({ length: 24 }, (_, i) => 'Paragraph ' + i + ' keeps the editor tall enough to scroll.').join('\n\n')
  await input.fill(text)
  await expect(input).toHaveValue(text)
  const layout = await input.evaluate((element) => {
    const bar = element.closest('.ask-composer')!.querySelector('.ask-composer-bar')!
    element.scrollTop = 0
    const overflows = element.scrollHeight > element.clientHeight
    element.scrollTop = 40
    return {
      overflows,
      canScroll: element.scrollTop > 0,
      endsAboveBar: element.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + 1,
      clipsProse: getComputedStyle(element).overflowY !== 'visible',
    }
  })
  expect(layout).toEqual({ overflows: true, canScroll: true, endsAboveBar: true, clipsProse: true })
  await expectPinnedPicker(node)
})

test('a long model label truncates without pushing Send off the narrow Card', async ({ page }) => {
  const node = await seedAskCard(page)
  await page.evaluate(longModel => {
    const store = (window as unknown as DevWindow).__eido
    store.setState({
      cards: store.getState().cards.map(card => ({ ...card, model: longModel, size: { width: 280, height: 600 } })),
    })
  }, 'provider/deliberately-long-model-identifier-for-card-layout')
  const value = node.locator('.ask-composer-model .e-picker__value')
  await expect(value).toContainText('Deliberately')
  expect(await value.evaluate(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth
    && getComputedStyle(el).textOverflow === 'ellipsis')).toBe(true)
  await expectPinnedPicker(node)
})

test('a newly created Ask has a pinned model control before any resize', async ({ page }) => {
  await seedAskCard(page)
  const cardId = await page.evaluate(() => {
    const host = window as unknown as DevWindow
    const id = host.__eido.getState().addCard('askAi', { x: 785, y: 80 })
    host.__EIDO_SET_VIEWPORT__({ x: 0, y: 0, zoom: 1 })
    return id
  })
  const node = page.locator(`.react-flow__node[data-id="${cardId}"]`)
  await expect(node).toBeVisible()
  await expect(node.locator('.card')).toHaveClass(/fixed-h/)
  await expectPinnedPicker(node)
})

test('changing model and rerunning uses the chosen AI and leaves the old answer intact', async ({ page }) => {
  const requested: string[] = []
  await mockOpenRouter(page, requested)
  const node = await seedAskCard(page, true)
  await expect(node.locator('.ask-answer-prose')).toContainText('Existing answer')
  await node.getByRole('combobox', { name: 'Model', exact: true }).click()
  await page.getByRole('option', { name: 'Grok 4.5', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as DevWindow).__eido.getState().cards[0].model)).toBe('x-ai/grok-4.5')
  await node.getByRole('button', { name: 'Rerun' }).click()
  await expect(node.locator('.ask-answer-prose')).toContainText('Test response 1')
  expect(requested).toEqual(['x-ai/grok-4.5'])
  const versions = node.getByRole('group', { name: 'Versions' })
  await expect(versions.getByRole('button', { name: 'v2' })).toHaveAttribute('aria-current', 'true')
  await versions.getByRole('button', { name: 'v1' }).click()
  await expect(node.locator('.ask-answer-prose')).toContainText('Existing answer')
})

test('repeated Rerun makes new inline versions without replacing the kept answer', async ({ page }) => {
  const requested: string[] = []
  await mockOpenRouter(page, requested)
  const node = await seedAskCard(page, true)
  const rerun = node.getByRole('button', { name: 'Rerun' })
  await rerun.click()
  await expect(node.locator('.ask-answer-prose')).toContainText('Test response 1')
  const versions = node.getByRole('group', { name: 'Versions' })
  await versions.getByRole('button', { name: 'Keep', exact: true }).click()
  await rerun.click()
  await expect(node.locator('.ask-answer-prose')).toContainText('Test response 2')
  expect(requested).toEqual(['openai/gpt-4o-mini', 'openai/gpt-4o-mini'])
  await expect(versions.getByRole('button', { name: 'v3' })).toHaveAttribute('aria-current', 'true')
  await expect(versions.getByRole('button', { name: 'v2' })).toHaveClass(/kept/)
  await versions.getByRole('button', { name: 'v2' }).click()
  await expect(versions.getByRole('button', { name: 'Kept' })).toHaveAttribute('aria-pressed', 'true')
  await expect(node.locator('.ask-answer-prose')).toContainText('Test response 1')
  await expect(page.locator('.card.result')).toHaveCount(0)
})
