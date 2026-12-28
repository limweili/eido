import { expect, test, type Page } from '@playwright/test'
import type { useGraph } from '../graph/store'

type TestWindow = Window & {
  __eido: typeof useGraph
  __EIDO_SET_VIEWPORT__: (view: { x: number; y: number; zoom: number }) => void
  checks: string[]
  prompts: { harness: string; prompt: string }[]
  tools: Record<string, string>
  failNext?: boolean
}

async function openDesktop(page: Page) {
  await page.route('**/api/eido/**', route => route.abort())
  await page.route('https://**', route => route.abort())
  await page.addInitScript(() => {
    const tools: Record<string, string> = { 'claude-code': 'missing', codex: 'ready', antigravity: 'signed-out' }
    const checks: string[] = []
    const prompts: unknown[] = []
    const emptyFolders = async () => ({ folders: [] })
    Object.assign(window, { checks, prompts, tools, eidoWorkspaces: {
      boardFolders: emptyFolders, addBoardFolder: emptyFolders, addReadOnlyBoardFolder: emptyFolders, removeBoardFolder: emptyFolders,
      describe: async () => null,
      skills: async () => [{ name: 'brief', description: 'Write a brief' }],
    }, eidoCliSetup: {
      request: async (provider: string, operation: string) => {
        checks.push(provider + '/' + operation)
        if (operation === 'install') tools[provider] = 'signed-out'
        if (operation === 'login') tools[provider] = 'ready'
        return tools[provider]
      },
    }, eidoAiHarness: {
      run: async (request: unknown, chunk: (text: string) => void) => {
        prompts.push(request)
        const host = window as unknown as TestWindow
        if (host.failNext) {
          host.failNext = false
          return { ok: false, error: 'unavailable' }
        }
        const answer = 'Try a neighbourhood workshop with a small exhibition.'
        chunk(answer)
        return { ok: true, text: answer }
      },
      cancel: async () => {},
    } })
  })
  await page.goto('/')
  await page.waitForFunction(() => {
    const host = window as unknown as TestWindow
    return host.__eido?.getState().hydrated && !!host.__EIDO_SET_VIEWPORT__
  })
}

async function start(page: Page) {
  await openDesktop(page)
  await page.evaluate(() => {
    const host = window as unknown as TestWindow
    const store = host.__eido
    const ask = (id: string, x: number) => ({
      id, kind: 'askAi' as const, position: { x, y: 100 }, size: { width: 460, height: 460 },
      blocks: [{ id: id + '-body', text: '' }],
    })
    store.setState({
      settings: { ...store.getState().settings, provider: 'openrouter', apiKey: '', harnesses: undefined },
      cards: [ask('workshop', 90), ask('other', 1500)],
      connections: [], outputs: [], runs: [], intentLog: [],
      selection: null, selectedCardIds: [], undoStack: [], redoStack: [], activeTool: 'select',
    })
    host.__EIDO_SET_VIEWPORT__({ x: 20, y: 10, zoom: 1 })
  })
  const ask = page.locator('.react-flow__node[data-id="workshop"]')
  await expect(ask.getByRole('button', { name: 'Choose AI' })).toBeVisible()
  const dialog = page.getByRole('dialog', { name: 'Choose an AI' })
  const input = ask.getByRole('textbox', { name: 'Ask AI' })
  await input.fill('How could we bring local artists together?')
  const send = ask.getByRole('button', { name: 'Send', exact: true })
  const calls = () => page.evaluate(() => {
    const host = window as unknown as TestWindow
    return { checks: host.checks, prompts: host.prompts.map(p => p.harness) }
  })
  return { ask, dialog, send, calls, input }
}

test('a first question needs no key and only the explicit Send shares it', async ({ page }) => {
  const { send, calls, dialog, ask, input } = await start(page)
  expect(await calls()).toEqual({ checks: [], prompts: [] })
  await expect(page.getByRole('button', { name: 'Board folders', exact: true })).toBeVisible()
  await send.click()
  await expect(dialog.getByText('Work in your folders', { exact: true })).toBeVisible()
  await expect(dialog.getByText('Can’t open your folders', { exact: true })).toBeVisible()
  const claude = dialog.getByRole('group', { name: 'Claude Code' })
  await expect(claude.getByRole('button', { name: 'Install' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Send with Codex' })).toBeVisible()
  await claude.getByRole('button', { name: 'Install' }).click()
  await claude.getByRole('button', { name: 'Sign in' }).click()
  await expect(claude.getByRole('button', { name: 'Send with Claude Code' })).toBeVisible()
  await expect(claude.getByRole('button')).toHaveCount(1)
  expect((await calls()).prompts).toEqual([])
  await claude.getByRole('button', { name: 'Send with Claude Code' }).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => (await calls()).prompts).toEqual(['claude-code'])
  await expect(page.getByText('Try a neighbourhood workshop', { exact: false }).first()).toBeVisible()
  await expect(ask.locator('.ask-msg--assistant')).toContainText('Try a neighbourhood workshop')
  await expect(page.locator('.card.result')).toHaveCount(0)
  await expect(ask.getByRole('combobox', { name: 'Model', exact: true })).toBeVisible()
  await expect(input).toHaveValue('')
  const choices = await page.evaluate(() => {
    const s = (window as unknown as TestWindow).__eido.getState()
    return [s.settings.provider, s.cards.find(c => c.id === 'other')?.meta?.aiProvider]
  })
  expect(choices).toEqual(['claude-code', 'openrouter'])
  const checks = (await calls()).checks
  await input.fill('Could we use a library?')
  await send.click()
  await expect.poll(async () => (await calls()).prompts).toEqual(['claude-code', 'claude-code'])
  await expect(ask.locator('.ask-msg--assistant')).toHaveCount(2)
  expect((await calls()).checks).toEqual(checks)
})

test('closing setup, choosing just this Card and fixing an unavailable tool never resubmit', async ({ page }) => {
  const { send, calls, dialog, ask, input } = await start(page)
  await send.click()
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(input).toHaveValue('How could we bring local artists together?')
  await ask.getByRole('button', { name: 'Choose AI' }).click()
  await expect(dialog.getByRole('switch')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Use Codex' }).click()
  expect(await page.evaluate(() => {
    const s = (window as unknown as TestWindow).__eido.getState()
    return [s.settings.provider, s.cards.find(c => c.id === 'other')?.meta?.aiProvider]
  })).toEqual(['codex', 'openrouter'])
  expect((await calls()).prompts).toEqual([])
  await page.evaluate(() => {
    const host = window as unknown as TestWindow
    host.tools.codex = 'signed-out'
    host.failNext = true
  })
  await send.click()
  await dialog.getByRole('group', { name: 'Codex' }).getByRole('button', { name: 'Sign in' }).click()
  await dialog.getByRole('button', { name: 'Use Codex' }).click()
  expect((await calls()).prompts).toEqual(['codex'])
  await expect(input).toHaveValue('How could we bring local artists together?')
})

test('connecting another AI opens AI settings without changing the Ask or sending', async ({ page }) => {
  const { ask, dialog, calls, input } = await start(page)
  await ask.getByRole('button', { name: 'Choose AI' }).click()
  await dialog.getByRole('button', { name: 'Use Codex' }).click()
  await ask.getByRole('button', { name: 'Add files or AI', exact: true }).click()
  await page.getByText('Browse all models', { exact: true }).click()
  await page.getByRole('radio', { name: 'Claude Code' }).click()
  await page.getByRole('button', { name: 'Connect Claude Code' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings.getByRole('button', { name: 'Ask AI', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(settings.getByRole('button', { name: 'Install' })).toBeVisible()
  await settings.getByRole('button', { name: 'Add key' }).click()
  await expect(settings.locator('#settings-api-key')).toBeFocused()
  await settings.getByRole('button', { name: 'Close editor' }).click()
  await settings.getByText('Startup commands', { exact: true }).click()
  await expect(settings.locator('#settings-api-key')).toBeHidden()
  await expect(settings.getByLabel('Command to start Codex')).toBeVisible()
  await settings.getByRole('button', { name: 'Done' }).click()
  await expect(settings).toHaveCount(0)
  await expect(ask.getByRole('combobox', { name: 'Model', exact: true })).toHaveText('Codex')
  await expect(input).toHaveValue('How could we bring local artists together?')
  expect((await calls()).prompts).toEqual([])
})

test('Settings separates connecting, default selection, disconnect and advanced controls', async ({ page }) => {
  const { calls } = await start(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings.getByRole('button', { name: 'General' })).toHaveAttribute('aria-pressed', 'true')
  expect((await calls()).checks).toEqual([])
  await settings.getByRole('button', { name: 'Other apps', exact: true }).click()
  await expect(settings.getByRole('region', { name: 'Other apps' })).toBeVisible()
  expect((await calls()).checks).toEqual([])
  await settings.getByRole('button', { name: 'Ask AI', exact: true }).click()
  const codex = settings.getByRole('group', { name: 'Codex' })
  const makeDefault = codex.getByRole('button', { name: 'Set default' })
  const connection = codex.getByRole('button', { name: 'Disconnect Codex' })
  await expect(connection).toHaveText(/Connected/)
  await expect(makeDefault).toHaveCSS('opacity', '0')
  await codex.hover()
  await expect(makeDefault).toHaveCSS('opacity', '1')
  const before = await connection.boundingBox()
  await makeDefault.click()
  await expect(codex.getByText('Default', { exact: true })).toBeVisible()
  await expect(settings.locator('input[type=password]').first()).toBeHidden()
  await expect(makeDefault).toHaveCount(0)
  await expect(connection).toHaveText(/Connected/)
  await connection.hover()
  await expect(connection.getByText('Disconnect', { exact: true })).toBeVisible()
  await expect(connection.getByText('Connected', { exact: true })).toBeHidden()
  expect(await connection.boundingBox()).toEqual(before)
  await connection.click()
  await codex.getByRole('button', { name: 'Reconnect' }).click()
  await expect(connection.getByText('Connected', { exact: true })).toBeVisible()
  await settings.getByText('Startup commands', { exact: true }).click()
  const command = settings.getByLabel('Command to start Codex')
  await command.fill('custom-command')
  await expect(codex).toContainText('Custom setup')
  await settings.getByRole('button', { name: 'Restore automatic setup' }).click()
  await expect(command).toHaveValue('codex')
  await settings.getByRole('button', { name: 'Done' }).click()
  await expect(settings).toHaveCount(0)
  expect((await calls()).prompts).toEqual([])
  expect(await page.evaluate(() => (window as unknown as TestWindow).__eido.getState().settings.provider)).toBe('codex')
})

test('choosing an AI for one Card keeps a default that works', async ({ page }) => {
  const { ask, dialog, calls } = await start(page)
  await page.evaluate(() => (window as unknown as TestWindow).__eido.getState().setProvider('claude-code'))
  await ask.getByRole('button', { name: 'Choose AI' }).click()
  await page.evaluate(() => { (window as unknown as TestWindow).tools['claude-code'] = 'ready' })
  await dialog.getByRole('button', { name: 'Check again' }).click()
  await expect(dialog.getByRole('button', { name: 'Use Claude Code' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Use Codex' }).click()
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as TestWindow).__eido.getState().settings.provider)).toBe('claude-code')
  expect((await calls()).prompts).toEqual([])
})

test('keyboard users can set a default and disconnect in Settings', async ({ page }) => {
  const { ask, calls, input } = await start(page)
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings.getByRole('button', { name: 'Ask AI', exact: true }).click()
  const codex = settings.getByRole('group', { name: 'Codex' })
  await expect(codex.getByText('Connected', { exact: true })).toBeVisible()
  await codex.getByRole('button', { name: 'Set default' }).focus()
  const setDefault = codex.getByRole('button', { name: 'Set default' })
  await expect(setDefault).toBeFocused()
  await expect(setDefault).toHaveCSS('opacity', '1')
  await page.keyboard.press('Enter')
  await expect(codex.getByText('Default', { exact: true })).toBeVisible()
  await page.keyboard.press('Tab')
  const disconnect = codex.getByRole('button', { name: 'Disconnect Codex' })
  await expect(disconnect).toBeFocused()
  await expect(disconnect.getByText('Disconnect', { exact: true })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(codex.getByRole('button', { name: 'Reconnect' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(codex.getByRole('button', { name: 'Disconnect Codex' })).toBeFocused()
  await settings.getByRole('button', { name: 'Done' }).click()
  await expect(ask.getByRole('button', { name: 'Choose AI' })).toBeVisible()
  await expect(input).toHaveValue('How could we bring local artists together?')
  expect((await calls()).prompts).toEqual([])
  expect(await page.evaluate(() => (window as unknown as TestWindow).__eido.getState().settings.provider)).toBe('codex')
})

test.describe('touch account controls', () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 720 } })

  test('the first tap reveals Disconnect and a second tap confirms it', async ({ page }) => {
    const { calls } = await start(page)
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('button', { name: 'Ask AI', exact: true }).click()
    const codex = settings.getByRole('group', { name: 'Codex' })
    const setDefault = codex.getByRole('button', { name: 'Set default' })
    await expect(setDefault).toHaveCSS('opacity', '1')
    await setDefault.tap()
    await expect(codex.getByText('Default', { exact: true })).toBeVisible()
    const disconnect = codex.getByRole('button', { name: 'Disconnect Codex' })
    await disconnect.tap()
    await expect(disconnect.getByText('Disconnect', { exact: true })).toBeVisible()
    await disconnect.tap()
    await expect(codex.getByRole('button', { name: 'Reconnect' })).toBeVisible()
    expect((await calls()).prompts).toEqual([])
  })
})

test('ambiguous sign-in has retry and help while a custom command is never probed', async ({ page }) => {
  const { dialog, send, calls } = await start(page)
  await page.evaluate(() => {
    const host = window as unknown as TestWindow
    host.tools.codex = 'unknown'
    host.__eido.getState().setHarnessCommand('antigravity', 'my-tool')
  })
  await send.click()
  const codex = dialog.getByRole('group', { name: 'Codex' })
  await expect(codex.getByRole('link', { name: 'Setup help' })).toBeVisible()
  await expect(codex.getByRole('button', { name: 'Install' })).toHaveCount(0)
  await page.evaluate(() => { (window as unknown as TestWindow).tools.codex = 'ready' })
  await codex.getByRole('button', { name: 'Retry' }).click()
  await expect(codex.getByRole('button', { name: 'Send with Codex' })).toBeVisible()
  expect((await calls()).checks).not.toContain('antigravity/status')
  expect((await calls()).prompts).toEqual([])
})

test('a stalled sign-in offers help and cancellation without losing the question', async ({ page }) => {
  const { input, dialog, send, calls } = await start(page)
  await page.evaluate(() => {
    const setup = window.eidoCliSetup!
    const request = setup.request
    let stop = () => {}
    Object.assign(setup, {
      request: (id: 'antigravity', action: 'status' | 'cancel' | 'login') => {
        if (action === 'login') return new Promise(resolve => { stop = () => resolve('cancelled') })
        if (action === 'cancel') { stop(); return Promise.resolve('cancelled') }
        return request(id, action)
      },
    })
  })
  await send.click()
  const google = dialog.getByRole('group', { name: 'Antigravity' })
  await google.getByRole('button', { name: 'Sign in' }).click()
  await expect(google.getByRole('link', { name: 'Setup help' })).toBeVisible()
  await google.getByRole('button', { name: 'Cancel' }).click()
  await expect(google.getByRole('button', { name: 'Sign in' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(input).toHaveValue('How could we bring local artists together?')
  expect((await calls()).prompts).toHaveLength(0)
})

test('paused replies preserve a draft and require another Send after reconnecting', async ({ page }) => {
  const { calls, dialog, send, input } = await start(page)
  await send.click()
  await dialog.getByRole('button', { name: 'Send with Codex' }).click()
  await expect(page.locator('.ask-msg--assistant')).toContainText('Try a neighbourhood workshop')
  await input.fill('What would be a good venue?')
  await page.evaluate(() => (window as unknown as TestWindow).__eido.getState().setHarnessPaused('codex', true))
  await input.press('Enter')
  await expect(dialog.getByRole('button', { name: 'Reconnect' })).toBeVisible()
  const codex = dialog.getByRole('group', { name: 'Codex' })
  await codex.getByRole('button', { name: 'Reconnect' }).click()
  await codex.getByRole('button', { name: 'Use Codex' }).click()
  await expect(input).toHaveValue('What would be a good venue?')
  expect((await calls()).prompts).toEqual(['codex'])
  await input.press('Enter')
  await expect.poll(async () => (await calls()).prompts).toEqual(['codex', 'codex'])
})

test('opening the optional OpenRouter route reveals the key without making a request', async ({ page }) => {
  const { calls, dialog, send } = await start(page)
  await send.click()
  await dialog.getByRole('button', { name: 'Add key' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings.locator('#settings-api-key')).toBeFocused()
  await expect(settings.locator('#settings-linkup-key')).toBeHidden()
  expect((await calls()).prompts).toHaveLength(0)
})

for (const action of ['dismiss', 'retry'] as const) {
  test(`a refused key write preserves the working default until saved (${action})`, async ({ page }) => {
    await page.route('https://openrouter.ai/**', route => route.abort())
    const { calls } = await start(page)
    await page.evaluate(() => {
      const store = (window as unknown as TestWindow).__eido
      store.getState().setProvider('codex')
      const save = store.getState().setApiKey
      store.setState({ setApiKey: async () => {
        store.setState({ setApiKey: save })
        throw new Error('Storage refused the first write')
      } })
    })
    const defaultAI = () => page.evaluate(() => {
      const { settings } = (window as unknown as TestWindow).__eido.getState()
      return [settings.provider, Boolean(settings.apiKey)]
    })
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('button', { name: 'Ask AI', exact: true }).click()
    const chat = settings.getByRole('group', { name: 'OpenRouter' })
    await chat.getByRole('button', { name: 'Add key' }).click()
    await chat.locator('#settings-api-key').fill('synthetic-key')
    await chat.hover()
    await chat.getByRole('button', { name: 'Set default' }).click()
    const done = settings.getByRole('button', { name: 'Done' })
    await done.click()
    await expect(settings.getByRole('alert')).toContainText('could not save')
    expect(await defaultAI()).toEqual(['codex', false])
    if (action === 'retry') await done.click()
    else await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
    expect(await defaultAI()).toEqual(action === 'retry' ? ['openrouter', true] : ['codex', false])
    expect((await calls()).prompts).toEqual([])
  })
}

test('an unavailable key is distinct from a missing key in setup and Settings', async ({ page }) => {
  const { ask, dialog, calls } = await start(page)
  await page.evaluate(() => (window as unknown as TestWindow).__eido.setState({ apiKeyLocked: true }))
  await ask.getByRole('button', { name: 'Choose AI' }).click()
  await expect(dialog.getByRole('button', { name: 'Add key' })).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Check key' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  const row = settings.getByRole('group', { name: 'OpenRouter' })
  await expect(row.getByText('Default', { exact: true })).toBeVisible()
  await expect(row.getByText('Key unavailable')).toBeVisible()
  await expect(row.getByRole('status')).toContainText('would not unlock')
  await expect(row.getByRole('button', { name: 'Add key' })).toHaveCount(0)
  await settings.getByRole('button', { name: 'Done' }).click()
  await expect(settings).toHaveCount(0)
  expect((await calls()).prompts).toEqual([])
  expect(await page.evaluate(() => (window as unknown as TestWindow).__eido.getState().apiKeyLocked)).toBe(true)
})

test('the first Ask on an empty desktop Board can run directly from the editor above the dock', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 768 })
  await openDesktop(page)
  await page.evaluate(() => {
    const store = (window as unknown as TestWindow).__eido
    store.setState({
      cards: [], connections: [], outputs: [], runs: [], intentLog: [],
      selection: null, selectedCardIds: [], undoStack: [], redoStack: [], activeTool: 'select',
    })
    store.getState().setProvider('codex')
  })
  await page.getByRole('toolbar', { name: 'Canvas tools' }).getByRole('button', { name: 'Ask AI' }).click()
  const card = page.locator('.card.askAi')
  const editor = card.getByRole('textbox', { name: 'Ask AI' })
  await editor.fill('/')
  await expect(page.getByRole('option', { name: /brief/ })).toBeVisible()
  await editor.fill('Suggest a title for our creative workshop. It should welcome families and make it clear that there is no experience needed.')
  await expect(card.locator('.cli-skill-toolbar')).toHaveCount(0)
  const send = card.getByRole('button', { name: 'Send', exact: true })
  await expect(send).toBeInViewport({ ratio: 1 })
  await send.click()
  await expect(page.getByText('Try a neighbourhood workshop', { exact: false }).first()).toBeVisible()
  expect(await page.evaluate(() => (window as unknown as TestWindow).checks)).toEqual([])
})
