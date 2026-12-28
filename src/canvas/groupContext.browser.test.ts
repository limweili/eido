import { expect, test, type Locator, type Page } from '@playwright/test'

type EidoDevStore = {
  getState: () => {
    hydrated: boolean
    settings: Record<string, unknown>
    cards: Array<{ id: string; groupId?: string }>
    activeTool: string
    cardFocusRequest: { cardId: string } | null
  }
  setState: (state: unknown) => void
}

type DevWindow = {
  __eido?: EidoDevStore
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
}

const GROUP_PROMPT_DEFAULT =
  "Shorten these Cards so another AI can use them in place of the originals. Keep each Card's name and every fact, "
  + 'number, requirement, decision and ruled-out direction. Cut repetition. Add nothing.'

async function seedGroupBoard(page: Page) {
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as DevWindow
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })

  await page.evaluate((defaultPrompt) => {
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
    const version = (id: string, number: number, text: string) => ({
      id,
      number,
      text,
      createdAt: `2026-12-0${number}T00:00:00.000Z`,
      fromRunId: `run-${id}`,
    })
    const run = (id: string, versionId: string) => ({
      id,
      askAiCardId: 'launch-group',
      producedVersionId: versionId,
      kind: 'groupDigest',
      startedAt: '2026-12-01T00:00:00.000Z',
      finishedAt: '2026-12-01T00:00:01.000Z',
      model: 'openai/gpt-5',
      usedCardIds: ['interview-notes', 'pricing-notes'],
      usedConnectionIds: [],
      modIds: [],
      appliedMods: [],
      compiledInstruction: 'Frozen instruction',
      status: 'done',
    })

    const current = devWindow.__eido.getState()
    devWindow.__eido.setState({
      settings: { ...current.settings, compactionMode: 'when-needed' },
      cards: [
        card('launch-group', 'group', -40, -60, '', {
          title: 'Launch research',
          compressionPrompt: defaultPrompt,
          size: { width: 760, height: 420 },
        }),
        card('interview-notes', 'note', 0, 0, 'Customers mention **setup cost**.', {
          title: 'Interview notes',
          groupId: 'launch-group',
        }),
        card('pricing-notes', 'note', 340, 0, 'Keep the entry tier under $20.', {
          title: 'Pricing constraints',
          groupId: 'launch-group',
        }),
        card('ask-align', 'askAi', 900, 0, 'Find the angle.'),
      ],
      connections: [
        {
          id: 'align-one',
          from: { cardId: 'interview-notes' },
          to: { cardId: 'ask-align' },
          strength: 'strong',
          polarity: 'helps',
          role: 'feeds',
        },
      ],
      outputs: [{
        id: 'group-output',
        resultCardId: 'launch-group',
        chosenVersionId: 'group-v2',
        versions: [
          version('group-v1', 1, 'First **compacted** version.'),
          version('group-v2', 2, 'Second **compacted** version.'),
        ],
      }],
      runs: [run('run-group-v1', 'group-v1'), run('run-group-v2', 'group-v2')],
      intentLog: [],
      visualDecayEnabled: false,
      selection: null,
      selectedCardIds: [],
      undoStack: [],
      redoStack: [],
      activeTool: 'select',
    })
  }, GROUP_PROMPT_DEFAULT)

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 160, y: 160, zoom: 0.7 })
  })
  await page.locator('.react-flow__node[data-id="launch-group"]').waitFor()
}

async function openDetails(page: Page): Promise<Locator> {
  await page
    .locator('.react-flow__node[data-id="launch-group"]')
    .getByRole('button', { name: 'Details' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Group details' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function titleOffset(list: Locator, row: Locator): Promise<number> {
  const listBox = await list.boundingBox()
  const titleBox = await row.locator('.context-item__title').first().boundingBox()
  if (!listBox || !titleBox) throw new Error('Missing Context list geometry')
  return Math.round(titleBox.x - listBox.x)
}

test('Group details composes one compaction well with exact control sizes', async ({ page }) => {
  await seedGroupBoard(page)
  const dialog = await openDetails(page)

  await expect(dialog.locator('.e-modal-shell__subtitle')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Close' })).toHaveCount(1)
  const footer = dialog.locator('footer')
  await expect(footer.getByRole('button')).toHaveCount(1)
  await expect(footer.getByRole('button', { name: 'Delete group' })).toBeVisible()

  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveCSS('height', '36px')
  await expect(dialog.getByText('Compacts automatically when used. Run now to preview.')).toBeVisible()

  const cardShell = dialog.locator('.group-compaction-card')
  const composer = cardShell.locator('.group-compaction-composer')
  await expect(composer.locator('.group-compaction-model')).toHaveCSS('height', '26px')
  await expect(composer.getByRole('button', { name: 'View compaction prompt' })).toHaveCSS('height', '26px')
  const compactBtn = composer.getByRole('button', { name: 'Compact', exact: true })
  await expect(compactBtn).toHaveCSS('height', '28px')
  await expect(compactBtn).toHaveCSS('width', '28px')

  const versionText = cardShell.locator('.group-version-text')
  await expect(versionText.locator('strong')).toHaveText('compacted')
  await expect(versionText).toContainText('Second compacted version.')
  await cardShell.getByRole('button', { name: 'Version 1' }).click()
  await expect(versionText).toContainText('First compacted version.')

  const prompt = composer.getByRole('textbox', { name: 'Compaction prompt' })
  await expect(prompt).toHaveValue(GROUP_PROMPT_DEFAULT)
  await expect(composer.getByRole('button', { name: 'Reset' })).toHaveCount(0)
  await prompt.fill('Keep only decisions.\n'.repeat(20))
  await expect(composer.getByRole('button', { name: 'Reset' })).toBeVisible()
  const grownHeight = await prompt.evaluate((element) => element.getBoundingClientRect().height)
  expect(grownHeight).toBeLessThanOrEqual(180)
  expect(grownHeight).toBeGreaterThan(58)
  await composer.getByRole('button', { name: 'Reset' }).click()
  await expect(prompt).toHaveValue(GROUP_PROMPT_DEFAULT)
  await expect(composer.getByRole('button', { name: 'Reset' })).toHaveCount(0)

  await composer.getByRole('button', { name: 'View compaction prompt' }).click()
  const raw = cardShell.locator('.context-surface__raw-text')
  await expect(raw).toContainText(GROUP_PROMPT_DEFAULT)
  await expect(raw).toContainText('Return only the compacted version.')
  await expect(raw).toContainText('Type: Note')
})

test('Group Context rows share the Ask row geometry, reorder, and navigate', async ({ page }) => {
  await seedGroupBoard(page)

  await page
    .locator('.react-flow__node[data-id="ask-align"]')
    .getByRole('button', { name: 'Context' })
    .click()
  const context = page.getByRole('dialog', { name: 'Context' })
  await expect(context).toBeVisible()
  const askList = context.getByRole('region', { name: 'Strong' }).locator('.context-list')
  const askRow = askList.locator(':scope > .context-surface__row-slot > .context-item').first()
  await expect(askRow.getByRole('button', { name: 'Drag to rearrange' })).toHaveCount(0)
  const askOffset = await titleOffset(askList, askRow)
  await page.keyboard.press('Escape')
  await expect(context).toHaveCount(0)

  const dialog = await openDetails(page)
  const groupList = dialog.locator('.group-context .context-list')
  const groupRows = groupList.locator(':scope > .context-surface__row-slot > .context-item')
  await expect(groupRows).toHaveCount(2)
  await expect(groupRows.locator('.context-item__title')).toHaveText(['Interview notes', 'Pricing constraints'])
  await expect(groupRows.first().locator('.context-item__head')).toHaveCSS('min-height', '40px')
  await expect(dialog.locator('.group-member-remove')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Remove from group' })).toHaveCount(0)
  expect(await titleOffset(groupList, groupRows.first())).toBe(askOffset)

  await groupRows.first().getByRole('button', { name: 'Drag to rearrange' }).focus()
  await page.keyboard.press('ArrowDown')
  await expect(groupRows.locator('.context-item__title')).toHaveText(['Pricing constraints', 'Interview notes'])
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(
    page.locator('.react-flow__node[data-id="launch-group"]').getByRole('button', { name: 'Details' }),
  ).toBeFocused()
  const reopened = await openDetails(page)
  await expect(
    reopened.locator('.group-context .context-list > .context-surface__row-slot > .context-item .context-item__title'),
  ).toHaveText(['Pricing constraints', 'Interview notes'])

  await reopened
    .getByRole('button', { name: 'Go to card: Interview notes' })
    .click()
  await expect(page.getByRole('dialog', { name: 'Group details' })).toHaveCount(0)
  const focus = await page.evaluate(() => {
    const state = (window as unknown as DevWindow).__eido!.getState()
    return { tool: state.activeTool, cardId: state.cardFocusRequest?.cardId }
  })
  expect(focus).toEqual({ tool: 'select', cardId: 'interview-notes' })
})

test('nested Version Context Escape keeps Group details open', async ({ page }) => {
  await seedGroupBoard(page)
  const dialog = await openDetails(page)
  await dialog.locator('.group-version-actions').getByRole('button', { name: 'Context' }).click()
  const version = page.getByRole('dialog', { name: 'What AI used · v2' })
  await expect(version).toBeVisible()
  await expect(version.getByRole('button', { name: 'Close' })).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(version).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Group details' })).toBeVisible()
})
