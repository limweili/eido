import { expect, test, type Page } from '@playwright/test'

type DevWindow = {
  __eido?: {
    getState: () => { hydrated: boolean }
    setState: (state: unknown) => void
  }
  __EIDO_SET_VIEWPORT__?: (viewport: { x: number; y: number; zoom: number }) => void
}

async function seedResultWithFollowUp(page: Page) {
  await page.route('**/api/eido/**', route => route.abort())
  await page.goto('/')
  await page.waitForFunction(() => {
    const devWindow = window as unknown as DevWindow
    return Boolean(devWindow.__eido?.getState().hydrated && devWindow.__EIDO_SET_VIEWPORT__)
  })

  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow & { __eido: NonNullable<DevWindow['__eido']> }
    const now = '2026-07-13T00:00:00.000Z'
    const longAnswer = Array.from(
      { length: 18 },
      (_, index) => `Paragraph ${index + 1}. The result and its follow-up should read as one continuous conversation.`,
    ).join('\n\n')

    devWindow.__eido.setState({
      cards: [
        {
          id: 'ask-card',
          kind: 'askAi',
          blocks: [{ id: 'ask-block', text: 'Explore the thought.' }],
          position: { x: 80, y: 120 },
        },
        {
          id: 'result-card',
          kind: 'result',
          blocks: [{ id: 'result-block', text: '' }],
          position: { x: 420, y: 80 },
          size: { width: 520, height: 620 },
        },
      ],
      connections: [
        {
          id: 'ask-result',
          from: { cardId: 'ask-card' },
          to: { cardId: 'result-card' },
          strength: 'strong',
          polarity: 'helps',
          role: 'feeds',
        },
      ],
      outputs: [
        {
          id: 'output',
          resultCardId: 'result-card',
          chosenVersionId: 'version',
          versions: [
            {
              id: 'version',
              number: 1,
              text: longAnswer,
              createdAt: now,
              fromRunId: 'run',
              followUpThread: {
                collapsed: true,
                messages: [
                  { id: 'question', role: 'user', text: 'What changes if we invert it?', createdAt: now, status: 'complete' },
                  { id: 'reply', role: 'assistant', text: 'The inversion becomes part of the same output context.', createdAt: now, status: 'complete' },
                ],
              },
            },
          ],
        },
      ],
      runs: [
        {
          id: 'run',
          startedAt: now,
          finishedAt: now,
          askAiCardId: 'ask-card',
          model: 'openai/gpt-4o-mini',
          usedCardIds: [],
          usedConnectionIds: [],
          modIds: [],
          appliedMods: [],
          compiledInstruction: 'Explore the thought.',
          producedVersionId: 'version',
          status: 'done',
        },
      ],
      intentLog: [],
      visualDecayEnabled: false,
      selection: null,
      selectedCardIds: [],
      undoStack: [],
      redoStack: [],
      activeTool: 'select',
    })
  })

  await page.waitForFunction(() => document.querySelector('[data-id="result-card"]'))
  await page.evaluate(() => {
    const devWindow = window as unknown as DevWindow
    devWindow.__EIDO_SET_VIEWPORT__?.({ x: 80, y: 20, zoom: 1 })
  })
  await page.evaluate(async () => {
    for (let index = 0; index < 2; index += 1) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }
  })

  const resultNode = page.locator('.react-flow__node[data-id="result-card"]')
  await resultNode.locator('.card').click()
  await expect(resultNode.locator('.followup-ask')).toBeVisible()
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())))
  return resultNode
}

test('follow-up is one continuous transcript with its composer pinned to the card bottom', async ({ page }) => {
  const resultNode = await seedResultWithFollowUp(page)
  const card = resultNode.locator('.card')
  const body = card.locator('.card-body')
  const thread = card.locator('.followup-thread')
  const composer = card.locator('.followup-ask')

  await expect(thread).toContainText('What changes if we invert it?')
  await expect(thread).toContainText('The inversion becomes part of the same output context.')
  await expect(card.getByRole('button', { name: 'Collapse', exact: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Expand', exact: true })).toHaveCount(0)
  await expect(card.getByRole('button', { name: 'Clear', exact: true })).toHaveCount(0)

  const layout = await card.evaluate((cardElement) => {
    const bodyElement = cardElement.querySelector<HTMLElement>('.card-body')
    const threadElement = cardElement.querySelector<HTMLElement>('.followup-thread')
    const composerElement = cardElement.querySelector<HTMLElement>('.followup-ask')
    if (!bodyElement || !threadElement || !composerElement) throw new Error('Missing follow-up layout')

    const cardRect = cardElement.getBoundingClientRect()
    const composerRect = composerElement.getBoundingClientRect()
    return {
      bodyScrollable: bodyElement.scrollHeight > bodyElement.clientHeight,
      bodyOverflowY: getComputedStyle(bodyElement).overflowY,
      composerInsideBody: bodyElement.contains(composerElement),
      composerBottomGap: Math.abs(cardRect.bottom - composerRect.bottom),
      threadOverflowY: getComputedStyle(threadElement).overflowY,
      threadHasOwnScroll: threadElement.scrollHeight > threadElement.clientHeight,
    }
  })

  expect(layout.bodyScrollable).toBe(true)
  expect(layout.bodyOverflowY).toBe('auto')
  expect(layout.composerInsideBody).toBe(false)
  expect(layout.composerBottomGap).toBeLessThanOrEqual(2)
  expect(layout.threadOverflowY).toBe('visible')
  expect(layout.threadHasOwnScroll).toBe(false)

  const before = await composer.boundingBox()
  await body.evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
  const after = await composer.boundingBox()
  expect(after?.y).toBeCloseTo(before?.y ?? 0, 0)
})

test('follow-up composer starts as one line and grows with multiline input and card reflow', async ({ page }) => {
  const resultNode = await seedResultWithFollowUp(page)
  const composer = resultNode.locator('.followup-ask')
  const input = composer.getByRole('textbox')

  const initial = await input.evaluate((element) => {
    const style = getComputedStyle(element)
    return {
      borderRadius: style.borderRadius,
      height: element.getBoundingClientRect().height,
      paddingInline: style.paddingInline,
      resize: style.resize,
      lineHeight: Number.parseFloat(style.lineHeight),
      paddingBlock: Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom),
      systemRadius: getComputedStyle(document.documentElement)
        .getPropertyValue('--e-r-card')
        .trim(),
    }
  })

  expect(initial.height).toBe(Math.round(initial.paddingBlock + initial.lineHeight))
  expect(initial.borderRadius).toBe(initial.systemRadius)
  expect(initial.paddingInline).toBe('10px')
  expect(initial.resize).toBe('none')

  await input.fill('First line\nSecond line\nThird line')

  await expect.poll(() => input.evaluate((element) => element.getBoundingClientRect().height))
    .toBeGreaterThan(initial.height + initial.lineHeight)

  await input.fill(
    'A follow-up question should keep every wrapped line visible when the Result card becomes narrower.',
  )
  const wide = await input.evaluate((element) => ({
    height: element.getBoundingClientRect().height,
    width: element.getBoundingClientRect().width,
  }))
  await resultNode.evaluate((element) => {
    element.style.width = '300px'
  })
  await expect.poll(() => input.evaluate((element) => element.getBoundingClientRect().width))
    .toBeLessThan(wide.width)
  await expect.poll(() => input.evaluate((element) => element.getBoundingClientRect().height))
    .toBeGreaterThan(wide.height)
})

test('Shift+click extends follow-up input selection without deselecting the Result', async ({ page }) => {
  const resultNode = await seedResultWithFollowUp(page)
  const input = resultNode.locator('.followup-ask').getByRole('textbox')
  await expect(resultNode).toHaveClass(/selected/)
  await input.fill('build out a component')
  await input.evaluate((element) => {
    const textarea = element as HTMLTextAreaElement
    textarea.focus()
    textarea.setSelectionRange(6, 6)
  })

  const box = await input.boundingBox()
  if (!box) throw new Error('Follow-up input is not visible')
  await input.click({
    modifiers: ['Shift'],
    position: { x: box.width - 40, y: box.height / 2 },
  })

  await expect.poll(() => input.evaluate((element) => {
    const textarea = element as HTMLTextAreaElement
    return { start: textarea.selectionStart, end: textarea.selectionEnd }
  })).toMatchObject({ start: 6 })
  expect(await input.evaluate((element) => (element as HTMLTextAreaElement).selectionEnd))
    .toBeGreaterThan(6)
  await expect(resultNode).toHaveClass(/selected/)
})

test('Result and follow-up copy actions write their exact content', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const resultNode = await seedResultWithFollowUp(page)
  const expectedResult = Array.from(
    { length: 18 },
    (_, index) => `Paragraph ${index + 1}. The result and its follow-up should read as one continuous conversation.`,
  ).join('\n\n')

  await page.evaluate(() => navigator.clipboard.writeText('clipboard sentinel'))
  const resultCopy = resultNode.locator('.card-foot').getByRole('button', { name: 'Copy' })
  await resultCopy.click()
  await expect(
    page.locator('.e-tooltip').filter({ hasText: 'Copied' }),
  ).toBeVisible({ timeout: 100 })
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(expectedResult)
  await expect(
    resultNode.locator('.card-foot').getByRole('button', { name: 'Copy' }),
  ).toBeVisible({ timeout: 2_000 })

  const followUpCopy = resultNode
    .locator('.followup-bubble.assistant')
    .getByRole('button', { name: 'Copy' })
  await followUpCopy.click()
  await expect(
    page.locator('.e-tooltip').filter({ hasText: 'Copied' }),
  ).toBeVisible({ timeout: 100 })
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(
    'The inversion becomes part of the same output context.',
  )
  await expect(
    resultNode.locator('.followup-bubble.assistant').getByRole('button', { name: 'Copied' }),
  ).toBeVisible()
  await expect(followUpCopy).toBeVisible({ timeout: 2_000 })
})

test('streaming a follow-up does not pull a reader who has scrolled away from the bottom', async ({ page }) => {
  const resultNode = await seedResultWithFollowUp(page)
  const body = resultNode.locator('.card-body')

  await body.evaluate((element) => {
    element.scrollTop = 0
    element.dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBe(0)

  await page.evaluate(() => {
    const devWindow = window as unknown as {
      __eido: {
        getState: () => { outputs: Array<{ versions: Array<{ id: string; followUpThread?: { messages: unknown[] } }> }> }
        setState: (state: unknown) => void
      }
    }
    const state = devWindow.__eido.getState()
    devWindow.__eido.setState({
      outputs: state.outputs.map((output) => ({
        ...output,
        versions: output.versions.map((version) =>
          version.id !== 'version' || !version.followUpThread
            ? version
            : {
                ...version,
                followUpThread: {
                  ...version.followUpThread,
                  messages: version.followUpThread.messages.map((message) =>
                    typeof message === 'object' && message !== null && 'id' in message && message.id === 'reply'
                      ? {
                          ...message,
                          status: 'streaming',
                          text: `${'The inversion becomes part of the same output context. '.repeat(24)}new streamed chunk`,
                        }
                      : message,
                  ),
                },
              },
        ),
      })),
    })
  })

  await expect(resultNode.locator('.followup-bubble.assistant')).toContainText('new streamed chunk')
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBe(0)

  const input = resultNode.locator('.followup-ask').getByRole('textbox')
  const send = resultNode.locator('.followup-ask').getByRole('button', { name: 'Send' })
  await expect(input).toBeEnabled()
  await input.fill('Queue this while the answer streams')
  await input.press('Enter')
  await expect(input).toHaveValue('Queue this while the answer streams\n')
  await expect(send).toBeDisabled()
})

test('selected result text is selectable without dragging the card', async ({ page }) => {
  const resultNode = await seedResultWithFollowUp(page)
  const resultText = resultNode.locator('.result-text.markdown')
  const readingRoot = resultNode.locator('.result-highlight-root')
  const body = resultNode.locator('.card-body')
  await body.evaluate((element) => { element.scrollTop = 0 })
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBe(0)
  const initialTransform = await resultNode.evaluate((element) => element.style.transform)
  const box = await resultText.boundingBox()
  if (!box) throw new Error('Result text is not visible')

  await expect(readingRoot).toHaveClass(/nodrag/)

  await page.mouse.move(box.x + 8, box.y + 12)
  await page.mouse.down()
  await page.mouse.move(box.x + 250, box.y + 12, { steps: 8 })
  await page.mouse.up()

  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).not.toBe('')
  await expect.poll(() => resultNode.evaluate((element) => element.style.transform)).toBe(initialTransform)
})

test('selected follow-up reply text is selectable without dragging the card', async ({ page }) => {
  const resultNode = await seedResultWithFollowUp(page)
  const followUpAnswer = resultNode.locator('.followup-bubble.assistant .bubble-text')
  const readingRoot = resultNode.locator('.result-highlight-root')
  const body = resultNode.locator('.card-body')
  await body.evaluate((element) => element.scrollTo({ top: element.scrollHeight }))
  const initialTransform = await resultNode.evaluate((element) => element.style.transform)
  const box = await followUpAnswer.boundingBox()
  if (!box) throw new Error('Follow-up answer is not visible')

  await expect(readingRoot).toHaveClass(/nodrag/)
  expect(await followUpAnswer.evaluate((element) => getComputedStyle(element).userSelect)).toBe('text')

  await page.mouse.move(box.x + 8, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 8, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()

  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).toContain('inversion')
  await expect.poll(() => resultNode.evaluate((element) => element.style.transform)).toBe(initialTransform)
})

test('the highlighter can mark text in an unselected result card', async ({ page }) => {
  const resultNode = await seedResultWithFollowUp(page)
  const resultText = resultNode.locator('.result-text.markdown')
  const readingRoot = resultNode.locator('.result-highlight-root')
  const body = resultNode.locator('.card-body')

  await page.getByRole('button', { name: 'Highlighter', exact: true }).click()
  await expect(resultNode).not.toHaveClass(/selected/)
  await expect(readingRoot).toHaveClass(/nodrag/)
  await expect(readingRoot).toHaveClass(/nopan/)
  await body.evaluate((element) => { element.scrollTop = 0 })
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBe(0)
  const box = await resultText.boundingBox()
  if (!box) throw new Error('Result text is not visible')

  await page.mouse.move(box.x + 8, box.y + 12)
  await page.mouse.down()
  await expect.poll(() => page.evaluate(() => document.body.classList.contains('highlight-drag'))).toBe(true)
  await page.mouse.move(box.x + 250, box.y + 12, { steps: 8 })
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).not.toBe('')
  await page.mouse.up()

  await expect.poll(() => page.evaluate(() => {
    const devWindow = window as unknown as { __eido: { getState: () => { highlights: unknown[] } } }
    return devWindow.__eido.getState().highlights.length
  })).toBe(1)
})

test('the highlighter can mark follow-up text in a result card', async ({ page }) => {
  const resultNode = await seedResultWithFollowUp(page)
  const followUpAnswer = resultNode.locator('.followup-bubble.assistant .bubble-text')
  const readingRoot = resultNode.locator('.result-highlight-root')

  await page.getByRole('button', { name: 'Highlighter', exact: true }).click()
  await expect(resultNode).not.toHaveClass(/selected/)
  await expect(readingRoot).toHaveClass(/nodrag/)
  await expect(readingRoot).toHaveClass(/nopan/)
  const box = await followUpAnswer.boundingBox()
  if (!box) throw new Error('Follow-up answer is not visible')

  await page.mouse.move(box.x + 8, box.y + box.height / 2)
  await page.mouse.down()
  await expect.poll(() => page.evaluate(() => document.body.classList.contains('highlight-drag'))).toBe(true)
  await page.mouse.move(box.x + box.width - 8, box.y + box.height / 2, { steps: 8 })
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).not.toBe('')
  await page.mouse.up()

  await expect.poll(() => page.evaluate(() => {
    const devWindow = window as unknown as {
      __eido: { getState: () => { highlights: Array<{ text: string }> } }
    }
    return devWindow.__eido.getState().highlights[0]?.text ?? ''
  })).toContain('inversion')
  await expect(followUpAnswer.locator('mark.painted-highlight')).toContainText('inversion')
})

test('dropping a Card on a reply stages it without creating a Connection or a message', async ({ page }) => {
  const result = await seedResultWithFollowUp(page)
  await page.evaluate(() => {
    const dev = (window as unknown as { __eido: typeof import('../graph/store').useGraph }).__eido
    dev.setState({ cards: [...dev.getState().cards,
      { id: 'drop-note', kind: 'note', title: 'Outline', position: { x: 60, y: 420 }, blocks: [{ id: 'outline', text: 'Product outline' }] }] })
  })
  const note = page.locator('.react-flow__node[data-id="drop-note"]')
  await note.hover()
  const source = await note.locator('.react-flow__handle.source').boundingBox()
  const target = await result.locator('.followup-ask textarea').boundingBox()
  if (!source || !target) throw new Error('Missing connector or composer')
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 15 })
  await page.mouse.up()
  await expect(result.getByRole('button', { name: 'Remove Outline' })).toBeVisible()
  await expect(result.locator('.followup-bubble')).toHaveCount(2)
  expect(await page.evaluate(() =>
    (window as unknown as { __eido: typeof import('../graph/store').useGraph }).__eido.getState().connections.length,
  )).toBe(1)
})

test('the Result stages a Card once, previews work, then explicitly replays its frozen copy', async ({ page }) => {
  const result = await seedResultWithFollowUp(page)
  await page.evaluate(() => {
    const dev = (window as unknown as { __eido: typeof import('../graph/store').useGraph }).__eido
    const state = dev.getState()
    const calls: unknown[] = []
    Object.assign(window, { requestsForTest: calls })
    Object.defineProperty(window, 'eidoAiHarness', { configurable: true, value: {
      run: async (request: { conversation: { checkpoint?: string } }, onChunk: (text: string) => void,
        _reset: unknown, onActivity: (event: unknown) => void) => {
        calls.push(request)
        if (calls.length === 3 && request.conversation.checkpoint) return { ok: false, error: 'needs-history' }
        onActivity({ kind: 'tool', label: 'Checked the launch plan' })
        const text = '## Launch plan\n\nReady for review.'
        onChunk(text)
        return { ok: true, text }
      },
      cancel: async () => {},
    } })
    dev.setState({
      cards: [...state.cards.map(card => card.id === 'ask-card'
        ? { ...card, model: 'default', meta: { aiProvider: 'codex' } } : card),
      { id: 'budget', kind: 'note', title: 'Budget', position: { x: 60, y: 420 }, blocks: [{ id: 'b', text: 'Spend up to $800' }] }],
      runs: state.runs.map(run => ({ ...run, provider: 'codex', model: 'default' })),
    })
    dev.getState().addConnection('budget', 'ask-card')
  })
  const composer = result.locator('.followup-ask')
  const input = composer.locator('textarea')
  const calls = () => page.evaluate(() =>
    (window as unknown as { requestsForTest: { prompt: string; conversation: { message: string } }[] }).requestsForTest)
  await expect(composer.getByRole('button', { name: /Add · Budget/ })).toBeVisible()
  await composer.getByRole('button', { name: /Add · Budget/ }).click()
  await expect(page.getByRole('dialog')).toContainText('$800')
  await page.getByRole('button', { name: 'Add to next message' }).click()
  await expect(composer.getByRole('button', { name: 'Remove Budget' })).toBeVisible()
  expect(await calls()).toHaveLength(0)
  const send = async (question: string) => {
    await input.fill(question)
    await input.press('Enter')
  }
  await send('How much?')
  await expect(result.locator('.cli-work__summary')).toContainText('Worked for')
  expect((await calls())[0].conversation.message).toContain('$800')
  await result.locator('.cli-work__summary').click()
  const history = result.getByRole('region', { name: 'Work details' })
  await expect(history).toContainText('Used a tool')
  await expect(history).not.toContainText('Checked the launch plan')
  await expect(result.getByRole('button', { name: /Read reply/ })).toHaveCount(0)
  await page.evaluate(() => {
    const dev = (window as unknown as { __eido: typeof import('../graph/store').useGraph }).__eido
    dev.getState().setCardText('budget', 'Spend up to $300')
  })
  await expect(composer.getByRole('button', { name: /Use latest/ })).toBeVisible()
  await send('Why?')
  await expect(result.locator('.cli-work__summary')).toHaveCount(2)
  expect((await calls())[1].conversation.message).toBe('Why?')
  expect(JSON.stringify((await calls())[1])).not.toContain('Spend up to')
  await send('Repeat it.')
  const dialog = page.getByRole('dialog', { name: 'Continue with OpenAI Codex?' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('$800')
  await expect(dialog).not.toContainText('$300')
  await dialog.getByRole('button', { name: 'Continue with OpenAI Codex' }).click()
  await expect(result.locator('.cli-work__summary')).toHaveCount(3)
  await expect.poll(async () => (await calls()).length).toBe(4)
  expect((await calls())[3].prompt).toContain('$800')
  expect((await calls())[3].prompt).not.toContain('$300')
})

test('keyboard skills and cancelled replay keep the draft without reviving an old Ask folder', async ({ page }) => {
  const result = await seedResultWithFollowUp(page)
  await page.evaluate(() => {
    const dev = (window as unknown as { __eido: typeof import('../graph/store').useGraph }).__eido
    const state = dev.getState()
    const folder = { id: '040152b1-c226-4ce9-8b0e-413dc7348cd3', name: 'Synthetic project' }
    Object.assign(window, {
      eidoWorkspaces: {
        boardFolders: async () => ({ folders: [] }),
        describe: async () => folder,
        skills: async () => [{ name: 'review', description: 'Review the draft' }],
      },
      eidoAiHarness: {
        run: async () => ({ ok: false, error: 'needs-history' }), cancel: async () => {},
      },
    })
    dev.setState({
      cards: [...state.cards.map(card => card.id === 'ask-card'
        ? { ...card, model: 'default', meta: { aiProvider: 'codex', cliWorkspaceId: folder.id } } : card),
      { id: 'loose', kind: 'note', title: 'Reference', position: { x: 60, y: 420 }, blocks: [{ id: 'b', text: 'For the launch' }] }],
    })
  })
  const composer = result.locator('.followup-ask')
  const input = composer.locator('textarea')
  await composer.getByRole('button', { name: 'Add Card' }).click()
  await page.getByRole('searchbox', { name: 'Search Cards' }).fill('Reference')
  await page.locator('.reply-source').filter({ hasText: 'Reference' }).click()
  await page.getByRole('button', { name: 'Add to next message' }).click()
  await input.fill('/rev')
  await expect(page.getByRole('option', { name: /review/i })).toBeVisible()
  await input.press('Enter')
  await expect(input).toHaveValue('/review ')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await input.fill('/review report')
  await input.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Continue with OpenAI Codex?' })
  await expect(dialog).toBeVisible()
  await expect(dialog).not.toContainText('Synthetic project')
  await expect(dialog).toContainText('For the launch')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(input).toHaveValue('/review report')
  await expect(result.locator('.followup-bubble')).toHaveCount(2)
  const remove = composer.getByRole('button', { name: 'Remove Reference' })
  await expect(remove).toBeVisible()
  await remove.click()
  await expect(remove).toHaveCount(0)
})
