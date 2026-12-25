import { expect, test, type Page } from '@playwright/test'

type EidoDevStore = {
  getState: () => {
    cards: { id: string }[]
    hydrated: boolean
    settings: Record<string, unknown>
  }
  setState: (state: unknown) => void
}

type DevWindow = {
  __eido?: EidoDevStore
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
}

async function seedPreviewBoard(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as DevWindow
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow & { __eido: EidoDevStore }
    const card = (
      id: string,
      kind: string,
      x: number,
      y: number,
      text: string,
      extra: Record<string, unknown> = {},
    ) => ({
      id,
      kind,
      blocks: [{ id: `${id}-block`, text }],
      position: { x, y },
      ...extra,
    })
    const connection = (id: string, from: string, to: string, extra: Record<string, unknown> = {}) => ({
      id,
      from: { cardId: from },
      to: { cardId: to },
      strength: 'strong',
      polarity: 'helps',
      role: 'feeds',
      ...extra,
    })

    const current = devWindow.__eido.getState()
    devWindow.__eido.setState({
      settings: { ...current.settings, compactionMode: 'eager' },
      cards: [
        card(
          'direct-note',
          'note',
          0,
          0,
          'Lead with the **workflow pain**.\n\n- Parent point\n  - Nested point',
          { title: 'Primary note' },
        ),
        card('light-note', 'note', 0, 240, 'Keep the tone exploratory.', { title: 'Ambient note' }),
        card('upstream-note', 'note', -340, 240, 'Earlier interviews mentioned setup cost.', {
          title: 'Interview thread',
        }),
        card('avoid-note', 'note', 0, 480, 'Do not pitch it as generic productivity.', {
          title: 'Rejected path',
        }),
        card('taste-mod', 'mod', 360, 500, '', {
          title: 'Taste dials',
          modV2: {
            kind: 'switch',
            title: 'Taste dials',
            accent: '#777777',
            state: {
              items: [
                { id: 'sources', label: 'Cite sources', on: true, frame: 'Cite sources for every claim.' },
                { id: 'jargon', label: 'Jargon', on: false, frame: 'Use expert jargon.' },
              ],
            },
            treatOverride: null,
          },
        }),
        card('ask-preview', 'askAi', 620, 220, 'Find a **better** launch angle.'),
      ],
      connections: [
        connection('conn-direct', 'direct-note', 'ask-preview', { meta: { contextOrder: 0 } }),
        connection('conn-light', 'light-note', 'ask-preview', {
          strength: 'weak',
          meta: { contextOrder: 1 },
        }),
        connection('conn-upstream', 'upstream-note', 'light-note'),
        connection('conn-avoid', 'avoid-note', 'ask-preview', {
          polarity: 'pushesAgainst',
          reason: 'tried already',
          meta: { contextOrder: 2 },
        }),
        connection('conn-mod', 'taste-mod', 'ask-preview', {
          role: 'modifies',
          meta: { contextOrder: 3 },
        }),
      ],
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
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 160, y: 120, zoom: 0.85 })
  })
  await page.locator('.react-flow__node[data-id="ask-preview"]').waitFor()
}

test('opening Context shows the canvas-native stack with nested indirect rows, budget status, and Mods', async ({
  page,
}) => {
  await seedPreviewBoard(page)

  await page
    .locator('.react-flow__node[data-id="ask-preview"]')
    .getByRole('button', { name: 'Context' })
    .click()

  const modal = page.getByRole('dialog', { name: 'Context' })
  await expect(modal).toBeVisible()
  await expect(modal.locator('.context-peek__count')).toHaveText('5')
  await expect(modal.getByRole('button', { name: 'Close' })).toHaveCount(1)
  await expect(modal.locator('.context-surface__task strong')).toHaveText('better')

  const strong = modal.getByRole('region', { name: 'Strong' })
  const lightSection = modal.getByRole('region', { name: 'Light' })
  const direct = strong.locator('.context-item[data-card-id="direct-note"]')
  await expect(direct).not.toContainText('Full')
  await expect(direct.getByRole('button', { name: 'Strong connection for Primary note' }))
    .toHaveAttribute('aria-pressed', 'true')
  await direct.locator('.context-item__disclosure').click()
  await expect(direct.locator('.context-item__body')).toHaveCSS('border-top-width', '0px')
  const [titleBox, bodyBox] = await Promise.all([
    direct.locator('.context-item__title').boundingBox(),
    direct.locator('.context-surface__card-markdown').boundingBox(),
  ])
  expect(titleBox && bodyBox ? Math.abs(bodyBox.x - titleBox.x) : 99).toBeLessThanOrEqual(2)
  await expect(direct.getByText(/HOP \d/i)).toHaveCount(0)
  await expect(direct.getByText(/^Connection /)).toHaveCount(0)
  await expect(direct.locator('.context-surface__card-markdown strong').filter({ hasText: 'workflow pain' })).toHaveText(
    'workflow pain',
  )
  await expect(direct.locator('.context-surface__card-markdown ul ul li')).toHaveText('Nested point')

  const light = lightSection.locator('.context-item[data-card-id="light-note"]')
  await expect(light).toContainText('Pending')
  await expect(modal.locator('.context-peek__budget')).toHaveText('2 to compact to fit')
  await expect(direct).not.toContainText('Pending')
  await light.locator('.context-item__disclosure').click()
  await expect(light.getByText(/HOP \d/i)).toHaveCount(0)
  await expect(light.getByText(/^Connection /)).toHaveCount(0)

  await expect(modal.locator('.e-context-row__rank')).toHaveCount(0)
  const upstream = modal.locator(
    '[data-connection-id="conn-light"] .context-list__children [data-card-id="upstream-note"]',
  )
  await expect(upstream).toBeVisible()
  await expect(upstream.locator('.context-item__branch')).toBeVisible()
  await expect(upstream).toContainText('Pending')
  await expect(upstream.locator('.context-item__grip, .context-item__strength')).toHaveCount(0)
  await expect(upstream.getByRole('button', { name: 'Go to card: Interview thread' })).toBeVisible()
  await expect(modal.getByText(/^Via /)).toHaveCount(0)
  await expect(modal.getByText('Follows connected card')).toHaveCount(0)
  await upstream.locator('.context-item__disclosure').click()
  await expect(upstream.getByText(/HOP \d/i)).toHaveCount(0)

  const avoid = modal.getByRole('region', { name: 'Avoid' })
  await expect(avoid.getByText('Steer away from these')).toHaveCount(0)
  await avoid.locator('.context-item__disclosure').click()
  await expect(avoid.getByText(/HOP \d/i)).toHaveCount(0)
  await expect(avoid.getByText(/Reason this path died:/)).toHaveCount(0)
  await expect(avoid.locator('.context-surface__reason')).toHaveText('tried already')

  const mods = modal.getByRole('region', { name: 'Mods' })
  const modTrigger = mods.locator('.context-item__disclosure')
  await expect(modTrigger.getByText('Cite sources for every claim', { exact: true })).toBeVisible()
  await expect(mods.locator('.context-surface__mod-projection')).toHaveCount(0)
  await expect(modTrigger).toHaveAttribute('aria-expanded', 'false')
  const modBodyId = await modTrigger.getAttribute('aria-controls')
  expect(modBodyId).not.toBeNull()
  await modTrigger.click()
  await expect(modTrigger).toHaveAttribute('aria-expanded', 'true')
  const modBody = modal.locator(`[id="${modBodyId}"]`)
  const modProjection = modBody.locator('.context-surface__mod-projection')
  await expect(modProjection.getByRole('heading', { level: 3 })).toHaveText('Taste dials')
  await expect(modProjection.locator('li')).toHaveText([
    'Cite sources for every claim.',
    'jargon is off, says nothing.',
  ])
  await expect(modBody.locator('pre')).toHaveCount(0)
  await expect(modal.getByText(/conn-/)).toHaveCount(0)

  await modal.getByRole('radio', { name: 'Prompt' }).click()
  const rawText = modal.locator('.context-surface__raw-text')
  await expect(rawText).toContainText('Find a **better** launch angle.')
  await expect(rawText.locator('strong')).toHaveCount(0)
  await expect(modal.locator('pre')).toHaveCount(1)
  await expect(modal.locator('.context-peek__count')).toHaveText('5')
})

async function seedReorderBoard(page: Page) {
  await seedPreviewBoard(page)
  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow & { __eido: EidoDevStore }
    const current = devWindow.__eido.getState() as unknown as {
      cards: Array<Record<string, unknown>>
      connections: Array<Record<string, unknown> & {
        meta?: { contextOrder?: number }
      }>
    }
    devWindow.__eido.setState({
      cards: [
        ...current.cards,
        {
          id: 'secondary-note',
          kind: 'note',
          blocks: [{ id: 'secondary-note-block', text: 'Support it with a concrete example.' }],
          position: { x: 300, y: 0 },
          title: 'Secondary note',
        },
      ],
      connections: [
        ...current.connections.map((connection) => {
          const contextOrder = connection.meta?.contextOrder
          return typeof contextOrder === 'number' && contextOrder >= 1
            ? { ...connection, meta: { ...connection.meta, contextOrder: contextOrder + 1 } }
            : connection
        }),
        {
          id: 'conn-secondary',
          from: { cardId: 'secondary-note' },
          to: { cardId: 'ask-preview' },
          strength: 'strong',
          polarity: 'helps',
          role: 'feeds',
          meta: { contextOrder: 1 },
        },
      ],
    })
  })
}

test('reordering context shows the held row moving with the drag', async ({ page }) => {
  await seedReorderBoard(page)
  await page
    .locator('.react-flow__node[data-id="ask-preview"]')
    .getByRole('button', { name: 'Context' })
    .click()

  const modal = page.getByRole('dialog', { name: 'Context' })
  await expect(modal).toBeVisible()
  await expect.poll(() => modal.evaluate((element) =>
    element.getAnimations({ subtree: true }).filter((animation) => animation.playState === 'running').length,
  )).toBe(0)
  const rows = modal
    .getByRole('region', { name: 'Strong' })
    .locator('.context-list > .context-surface__row-slot[data-band="strong"] > .context-item')
  const box = await rows.first().getByRole('button', { name: 'Drag to rearrange' }).boundingBox()
  const origin = await rows.first().boundingBox()
  const target = await rows.nth(1).boundingBox()
  if (!box || !origin || !target) throw new Error('Missing context drag rows')

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height * 0.8, { steps: 8 })

  const overlay = page.locator('.context-drag-overlay')
  await expect(overlay).toBeVisible()
  const overlayBox = await overlay.boundingBox()
  expect(overlayBox?.x).toBeGreaterThan(origin.x + 30)
  expect(overlayBox?.y).toBeGreaterThan(origin.y + 30)

  await page.mouse.up()
  await expect(overlay).toHaveCount(0)
})

test('reordering context previews the surrounding row reflow before drop', async ({ page }) => {
  await seedReorderBoard(page)
  await page
    .locator('.react-flow__node[data-id="ask-preview"]')
    .getByRole('button', { name: 'Context' })
    .click()

  const modal = page.getByRole('dialog', { name: 'Context' })
  await expect(modal).toBeVisible()
  await expect.poll(() => modal.evaluate((element) =>
    element.getAnimations({ subtree: true }).filter((animation) => animation.playState === 'running').length,
  )).toBe(0)

  const strong = modal.getByRole('region', { name: 'Strong' })
  const rows = strong.locator('.context-list > .context-surface__row-slot[data-band="strong"]')
  await expect(rows.locator(':scope > .context-item .context-item__title')).toHaveText([
    'Primary note',
    'Secondary note',
  ])

  const targetRow = rows.nth(0)
  const heldRow = rows.nth(1)
  const grip = heldRow.getByRole('button', { name: 'Drag to rearrange' })
  const gripBox = await grip.boundingBox()
  if (!gripBox) throw new Error('Missing context reorder rows')

  await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(gripBox.x + gripBox.width / 2 + 32, gripBox.y + gripBox.height / 2, {
    steps: 4,
  })
  await expect(page.locator('.context-drag-overlay')).toBeVisible()
  const targetBox = await targetRow.locator(':scope > .context-item').boundingBox()
  if (!targetBox) throw new Error('Missing context reorder target')
  await page.mouse.move(
    targetBox.x + targetBox.width / 2,
    targetBox.y + targetBox.height / 4,
    { steps: 8 },
  )

  await expect(rows.locator(':scope > .context-item .context-item__title')).toHaveText([
    'Secondary note',
    'Primary note',
  ])
  expect(await rows.evaluateAll((slots) => {
    const animation = slots
      .flatMap((slot) => slot.getAnimations())
      .find((candidate) => candidate.playState === 'running')
    return {
      running: Boolean(animation),
      easing: animation?.effect?.getTiming().easing,
      settleEasing: getComputedStyle(document.documentElement)
        .getPropertyValue('--e-ease-settle')
        .trim(),
    }
  })).toMatchObject({
    running: true,
    easing: 'cubic-bezier(0.2, 0.75, 0.25, 1.08)',
    settleEasing: 'cubic-bezier(.2,.75,.25,1.08)',
  })

  const modalBox = await modal.boundingBox()
  if (!modalBox) throw new Error('Missing Context dialog bounds')
  await page.mouse.move(modalBox.x - 40, modalBox.y - 40, { steps: 4 })
  await page.mouse.up()
  await expect(page.locator('.context-drag-overlay')).toHaveCount(0)
  await expect(rows.locator(':scope > .context-item .context-item__title')).toHaveText([
    'Primary note',
    'Secondary note',
  ])
})

async function serveAnswers(page: Page, afterFirst?: Promise<void>) {
  let count = 0
  await page.route('https://openrouter.ai/api/v1/chat/completions', async route => {
    const reply = ++count
    if (reply > 1) await afterFirst
    await route.fulfill({
      contentType: 'text/event-stream',
      body: `data: {"choices":[{"delta":{"content":"Fixture answer ${reply}"}}]}\n\ndata: [DONE]\n\n`,
    })
  })
}

test('AI faces insert mentions, keep private prompts separate and let @all address everyone', async ({ page }) => {
  await seedPreviewBoard(page)
  let release!: () => void
  const waitForStop = new Promise<void>(resolve => { release = resolve })
  await serveAnswers(page, waitForStop)
  const ask = page.locator('.react-flow__node[data-id="ask-preview"]')
  await page.evaluate(() => {
    const dev = (window as unknown as DevWindow).__eido!
    dev.setState({ settings: { ...dev.getState().settings, apiKey: 'synthetic-only', provider: 'openrouter', compactionMode: 'never' } })
  })
  await ask.getByRole('button', { name: 'Add files or AI' }).click()
  await page.getByRole('menuitem', { name: 'Ambient note' }).click()
  const face = ask.getByRole('button', { name: 'Ambient note', exact: true })
  await face.hover()
  await expect(page.locator('[data-id="light-note"] .card')).toHaveClass(/debate-paired/)
  await ask.getByRole('button', { name: 'Context' }).click()
  const modal = page.getByRole('dialog', { name: 'Context' })
  await expect(modal.getByRole('region', { name: 'AI' })).toContainText('Ambient note')
  await expect(modal.getByRole('region', { name: 'Shared context' })).not.toContainText('Ambient note')
  await modal.getByRole('radio', { name: 'Prompt' }).click()
  const speakers = modal.getByRole('radiogroup', { name: 'Speaker prompt' })
  await expect(speakers.getByRole('radio')).toHaveCount(2)
  const prompt = modal.locator('pre')
  await expect(prompt).toContainText('Earlier interviews')
  await speakers.getByRole('radio').last().click()
  await expect(prompt).not.toContainText('Earlier interviews')
  await expect(prompt).not.toContainText('Keep the tone')
  await modal.getByRole('button', { name: 'Close' }).click()
  await face.click()
  const input = ask.getByRole('textbox', { name: 'Ask AI' })
  await expect(input).toHaveValue(/@Ambient-note /i)
  await expect(ask.locator('.ask-speaker-name')).toHaveCount(0)
  await input.press('Enter')
  await expect(ask.locator('.ask-speaker-name')).toHaveText(['Ambient note'])
  await expect(ask).toContainText('Fixture answer 1')
  await input.fill('@all Review this')
  await input.press('Enter')
  await expect(ask.getByRole('status', { name: 'Running' })).toHaveCount(2)
  await ask.getByRole('button', { name: 'Stop', exact: true }).click()
  release()
  await expect(ask.getByRole('button', { name: 'Mention' })).toBeEnabled()
})

test('Rerun retains the first thread and starts v2 from its question', async ({ page }) => {
  await seedPreviewBoard(page)
  await serveAnswers(page)
  const ask = page.locator('.react-flow__node[data-id="ask-preview"]')
  await page.evaluate(() => {
    const dev = (window as unknown as DevWindow).__eido!
    dev.setState({ settings: { ...dev.getState().settings, apiKey: 'synthetic-only', provider: 'openrouter', compactionMode: 'never' } })
  })
  const composer = ask.getByPlaceholder('Ask anything...')
  await composer.fill('Which day?')
  await composer.press('Enter')
  const rerun = ask.getByRole('button', { name: 'Rerun' })
  await expect(rerun).toBeEnabled({ timeout: 10000 })
  await ask.getByPlaceholder('Follow up...').fill('Why Friday?')
  await ask.getByRole('button', { name: 'Send' }).click()
  await expect(rerun).toBeEnabled({ timeout: 10000 })
  await expect(ask.locator('.ver-chip')).toHaveCount(0)
  await rerun.click()
  await expect(ask.locator('.ver-chip')).toHaveText(['v1', 'v2'])
  await expect(ask.locator('.ask-answer-prompt')).toHaveText('Which day?')
  await expect(ask.locator('.ask-user-bubble')).toHaveCount(0)
  await expect(rerun).toBeEnabled({ timeout: 10000 })
  await ask.getByRole('button', { name: 'v1' }).click()
  await expect(ask.locator('.ask-user-bubble')).toHaveText('Why Friday?')
  await expect(ask.locator('.ask-msg--assistant')).toHaveCount(2)
  await expect(ask).toContainText('Fixture answer 2')
  await ask.getByRole('button', { name: 'New version' }).click()
  await expect(ask.locator('.ver-chip')).toHaveText(['v1', 'v2', 'v3'])
  await expect(composer).toBeFocused()
  await expect(ask.getByRole('button', { name: 'Send' })).toBeDisabled()
})

test('overflow stays in one row and lets a hidden AI speak or leave', async ({ page }) => {
  await seedPreviewBoard(page)
  await serveAnswers(page)
  await page.evaluate(() => {
    const dev = (window as unknown as DevWindow).__eido!
    const state = dev.getState()
    const standaloneParticipants = Array.from({ length: 6 }, (_, i) => ({ id: 'seat' + i, model: 'local/model-' + i }))
    dev.setState({
      settings: { ...state.settings, apiKey: 'synthetic-only', provider: 'openrouter', compactionMode: 'never' },
      cards: state.cards.map((c) => c.id !== 'ask-preview' ? c : {
        ...c, width: 380, meta: { askV3: { versions: [], standaloneParticipants } },
      }),
    })
  })
  const ask = page.locator('.react-flow__node[data-id="ask-preview"]')
  const strip = ask.locator('.ask-participants-row')
  const overflow = strip.getByRole('button', { name: 'More AIs' })
  await expect(overflow).toHaveText(/^\d+$/)
  const count = Number(await overflow.innerText())
  expect(await strip.evaluate((el) => el.scrollWidth <= el.clientWidth && getComputedStyle(el).flexWrap === 'nowrap')).toBe(true)
  await overflow.click()
  const menu = page.getByRole('dialog', { name: 'AIs', exact: true })
  await expect(menu.locator('.ask-face')).toHaveCount(count)
  await menu.getByRole('button', { name: /^Remove / }).first().click()
  await expect(overflow).toHaveText(String(count - 1))
  const face = menu.locator('.ask-face-trigger').last()
  const name = await face.getAttribute('aria-label')
  await face.click()
  const input = ask.getByRole('textbox', { name: 'Ask AI' })
  await expect(input).toHaveValue(/@model-5 /i)
  await input.press('Enter')
  await expect(ask.locator('.ask-speaker-name')).toHaveText([name!])
  await expect(ask).toContainText('Fixture answer 1')
  await expect(menu).toBeHidden()
})
