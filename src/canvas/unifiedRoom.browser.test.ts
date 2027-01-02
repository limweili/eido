import { expect, test, type Locator, type Page } from '@playwright/test'
import type {
  AiHarnessConversation, AiHarnessRunRequest, InstalledAiHarnessBridge,
} from '../../electron/aiHarnessBridgeContract'
import type { InstalledWorkspacesBridge } from '../../electron/workspaceBridgeContract'
import type { useGraph } from '../graph/store'

type RoomWindow = Window & {
  __eido: typeof useGraph
  __EIDO_SET_VIEWPORT__: (view: { x: number; y: number; zoom: number }) => void
  requests: (AiHarnessRunRequest & { conversation: AiHarnessConversation })[]
  cancelled: string[]
  complete: () => void
  loseSession?: boolean
  answer?: string
  cancelChooser?: boolean
}

const folderId = '9006439a-3dbf-4b3d-9a4e-adffab9dbd80'
const otherId = '9006439a-3dbf-4b3d-9a4e-adffab9dbd81'

async function createBoard(page: Page, count = 1) {
  await page.route('**/api/eido/**', route => route.abort())
  await page.route('https://**', route => route.abort())
  await page.addInitScript(({ count, folderId, otherId }) => {
    const host = window as unknown as RoomWindow
    host.requests = []
    host.cancelled = []
    const pending = new Map<string, () => void>()
    host.complete = () => pending.forEach(finish => finish())
    const folder: { id: string; name: string; readOnly?: true } = { id: folderId, name: 'Studio' }
    const other = { id: otherId, name: 'Art collection' }
    const folders = (ideaId: string): (typeof folder)[] => JSON.parse(sessionStorage.getItem('roots-' + ideaId) ?? '[]')
    const grant = (roots: (typeof folder)[]) => ({
      folders: roots,
      workspaceId: roots.length > 1 ? '9006439a-3dbf-4b3d-9a4e-adffab9dbd82' : roots[0]?.id,
    })
    const save = (id: string, roots: (typeof folder)[]) => {
      sessionStorage.setItem('roots-' + id, JSON.stringify(roots))
      return grant(roots)
    }
    const workspace: InstalledWorkspacesBridge = {
      boardFolders: async id => grant(folders(id)),
      forgetBoardFolders: async id => save(id, []),
      addBoardFolder: async id => {
        const roots = folders(id)
        const next = [folder, other].find(candidate => !roots.some(root => root.id === candidate.id))
        return !next || host.cancelChooser ? grant(roots) : save(id, [...roots, next])
      },
      addReadOnlyBoardFolder: async id => grant(folders(id)),
      removeBoardFolder: async (id, removed) => save(id, folders(id).filter(root => root.id !== removed)),
      setBoardFolderAccess: async (id, changed, readOnly) => {
        const roots = folders(id).map(({ readOnly: before, ...root }) => (root.id === changed ? readOnly : before)
          ? { ...root, readOnly: true as const } : root)
        return save(id, [...roots.filter(root => !('readOnly' in root)), ...roots.filter(root => 'readOnly' in root)])
      },
      describe: async id => id === grant([folder, other]).workspaceId
        ? { ...folder, id } : [folder, other].find(root => root.id === id) ?? null,
      skills: async () => [{ name: 'review', description: 'Review an outline' }],
      locate: async () => null,
      previewBoardFile: async () => null,
      showPage: async () => null,
      openFile: async () => true,
      preview: async (id, path, root) => {
        if (root === other.id && path === 'poster.md' && [grant([folder, other]).workspaceId, other.id].includes(id)) {
          return { name: path, kind: 'markdown', content: '# Exhibition poster' }
        }
        return root === folder.id && path === 'plan.md'
          ? { name: path, kind: 'markdown', content: '# Studio plan\n\nInvite two artists.' } : null
      },
    }
    const destinations = new Map<string, string | undefined>()
    const harness: InstalledAiHarnessBridge = {
      async run(request, chunk, _reset, activity) {
        if (!request.conversation) throw Error('Expected a session for this Ask')
        const number = host.requests.push({ ...request, conversation: request.conversation })
        const { key, checkpoint } = request.conversation
        if (checkpoint && (host.loseSession || destinations.get(key) !== request.workspaceId)) {
          return { ok: false, error: 'needs-history' }
        }
        destinations.set(key, request.workspaceId)
        activity?.({ kind: 'command', label: 'Checked the outline' })
        activity?.({ kind: 'command', label: 'Read the brief' })
        if (request.workspaceId) activity?.({ kind: 'edit', label: 'Updated the outline', path: 'plan.md' })
        if (request.workspaceId === grant([folder, other]).workspaceId) {
          activity?.({ kind: 'edit', label: 'Wrote the poster', path: 'poster.md', rootIndex: 1 })
        }
        if (count > 1) {
          await new Promise<void>(resolve => pending.set(request.requestId, resolve))
          pending.delete(request.requestId)
          if (host.cancelled.includes(request.requestId)) return { ok: false, error: 'canceled' }
        }
        const text = host.answer ?? '## Proposal ' + number + '\n\nArrange a workshop.'
        chunk(text)
        return { ok: true, text }
      },
      async cancel(id) {
        host.cancelled.push(id)
        pending.get(id)?.()
      },
    }
    Object.assign(window, { eidoWorkspaces: workspace, eidoAiHarness: harness })
  }, { count, folderId, otherId })
  await page.goto('/')
  await page.waitForFunction(() => {
    const host = window as unknown as RoomWindow
    return host.__eido?.getState().hydrated && !!host.__EIDO_SET_VIEWPORT__
  })
  await page.evaluate(count => {
    const host = window as unknown as RoomWindow
    const store = host.__eido
    store.setState({
      settings: {
        ...store.getState().settings, provider: 'codex', model: 'default', models: ['default'], apiKey: '',
      },
      cards: Array.from({ length: count }, (_, i) => ({
        id: 'ask-' + i, kind: 'askAi' as const, meta: { aiProvider: 'codex' as const }, model: 'default',
        blocks: [{ id: 'draft-' + i, text: '' }],
        position: count === 1 ? { x: 345, y: 60 } : { x: 60 + 395 * (i % 3), y: 56 + 345 * Math.floor(i / 3) },
        size: count === 1 ? { width: 530, height: 640 } : { width: 350, height: 315 },
      })),
      connections: [], outputs: [], runs: [], intentLog: [],
      selection: null, selectedCardIds: [], undoStack: [], redoStack: [], activeTool: 'select',
    })
    host.__EIDO_SET_VIEWPORT__({ x: 0, y: 0, zoom: 1 })
  }, count)
  const first = ask(page, 0)
  await expect(first.getByRole('textbox', { name: 'Ask AI' })).toBeVisible()
  return first
}

function ask(page: Page, index: number) {
  return page.locator('.react-flow__node[data-id="ask-' + index + '"]')
}

function requests(page: Page) {
  return page.evaluate(() => (window as unknown as RoomWindow).requests)
}

async function send(card: Locator, text: string) {
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await input.fill(text)
  await input.press('Enter')
}

function folderButton(page: Page) {
  return page.getByRole('button', { name: 'Board folders', exact: true })
}

async function bindStudio(page: Page) {
  await folderButton(page).click()
  await page.getByRole('button', { name: 'Add folder', exact: true }).click()
  await expect(folderButton(page)).toContainText('Studio')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: 'Project folder' })).toHaveCount(0)
}

async function addClaude(card: Locator, page: Page) {
  await card.getByRole('button', { name: 'Add files or AI', exact: true }).click()
  await page.getByText('Browse all models', { exact: true }).click()
  await page.getByRole('radio', { name: 'Claude Code' }).click()
  await page.getByRole('option', { name: 'Opus', exact: true }).click()
  await expect(card.getByRole('button', { name: 'Mention' })).toBeVisible()
}

async function connect(page: Page, title: string, text: string, privateToSpeaker = false) {
  return page.evaluate(({ title, text, privateToSpeaker }) => {
    const store = (window as unknown as RoomWindow).__eido
    const state = store.getState()
    const id = 'note-' + title
    store.setState({ cards: [...state.cards, {
      id, title, kind: 'note', position: { x: 35, y: 60 + 280 * state.connections.length },
      blocks: [{ id: 'body-' + title, text }],
    }] })
    store.getState().addConnection(id, 'ask-0')
    const wire = store.getState().connections.find(c => c.from.cardId === id)!
    if (privateToSpeaker) store.getState().setConnectionAsAi(wire.id, 'default', 'codex')
    return id
  }, { title, text, privateToSpeaker })
}

test('the Board owns folders and leaves the model unchanged at compact widths', async ({ page }) => {
  const card = await createBoard(page)
  const picker = card.getByRole('combobox', { name: 'Model', exact: true })
  await expect(picker).toHaveText('Codex')
  await bindStudio(page)
  await expect(picker).toHaveText('Codex')
  await picker.click()
  await expect(page.getByRole('option', { name: 'Default', exact: true })).toBeVisible()
  await expect(page.locator('.e-model-picker__popover')).not.toContainText(/Studio|folder|connection/i)
  await expect(page.locator('.dock-context-tray.open')).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(picker).toBeFocused()

  await page.evaluate(() => {
    const store = (window as unknown as RoomWindow).__eido
    store.setState({ ideas: store.getState().ideas.map(idea => ({ ...idea, name: 'A long name '.repeat(25) })) })
  })
  await expect(page.locator('.topbar .brand')).toHaveText('Eido.')
  for (const width of [1280, 801, 721, 720, 601, 560, 390, 320]) {
    await page.setViewportSize({ width, height: 740 })
    for (const state of ['saved', 'failed'] as const) {
      await page.evaluate(status => {
        (window as unknown as RoomWindow).__eido.setState({ saveState: status })
      }, state)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      const fits = await page.locator('.topbar').evaluate(header => {
        const controls = header.querySelectorAll('.brand, .idea-pill, .save-state, .topbar-retry, .board-folders-trigger, .topbar-actions')
        const boxes = Array.from(controls)
          .filter(control => !control.matches('.topbar-retry') || control.getClientRects().length)
          .map(control => control.getBoundingClientRect())
        return header.scrollWidth <= header.clientWidth && boxes.every((box, index) =>
          box.width >= 24 && (index === 0 || box.left >= boxes[index - 1].right - 0.5))
      })
      expect(fits, `top bar at ${width}px while ${state}`).toBe(true)
    }
  }
  await folderButton(page).click()
  await expect(page.getByRole('dialog', { name: 'Board folders' })).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(folderButton(page)).toBeFocused()
  expect(await requests(page)).toEqual([])
})

test('keyboard focus follows adding and removing Board folders', async ({ page }) => {
  await createBoard(page)
  const add = page.getByRole('button', { name: 'Add folder', exact: true })
  const folders = folderButton(page)
  await folders.press('Enter')
  await add.press('Enter')
  await expect(folders).toContainText('Studio')
  await expect(add).toBeFocused()
  await add.press('Enter')
  await expect(folders).toContainText('+1')
  await expect(add).toBeFocused()
  await page.getByRole('button', { name: 'Remove Studio' }).press('Enter')
  await expect(add).toBeFocused()
  await page.getByRole('button', { name: 'Remove Art collection' }).press('Enter')
  await expect(folders).toContainText('Folders')
  await expect(add).toBeFocused()
})

test('a folder switches between edit and read-only access and keeps keyboard focus when it moves', async ({ page }) => {
  await createBoard(page)
  const add = page.getByRole('button', { name: 'Add folder', exact: true })
  const folders = folderButton(page)
  await folders.press('Enter')
  await add.press('Enter')
  await expect(folders).toContainText('Studio')
  await add.press('Enter')
  await expect(folders).toContainText('+1')
  const access = page.getByRole('switch', { name: 'Let agents edit Studio' })
  await expect(access).toBeChecked()
  await access.press('Space')
  await expect(access).not.toBeChecked()
  await expect(access).toBeFocused()
  await expect(folders).toContainText('Art collection')
  await access.press('Space')
  await expect(access).toBeChecked()
  await expect(access).toBeFocused()
  await page.setViewportSize({ width: 320, height: 740 })
  const row = page.locator('.board-folders-row').first()
  await expect(row).toBeInViewport({ ratio: 1 })
  expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
})

test('the Board remembers its folders, promotes the next one on removal and gives copies no grants', async ({ page }) => {
  await createBoard(page)
  const add = page.getByRole('button', { name: 'Add folder', exact: true })
  const folders = folderButton(page)
  await page.evaluate(() => { (window as unknown as RoomWindow).cancelChooser = true })
  await folders.click()
  await add.click()
  await expect(add).toBeEnabled()
  await expect(folders).toContainText('Folders')
  await page.keyboard.press('Escape')
  await page.evaluate(() => { (window as unknown as RoomWindow).cancelChooser = false })
  await bindStudio(page)
  const id = await page.evaluate(() => (window as unknown as RoomWindow).__eido.getState().currentIdeaId!)
  await page.evaluate(() => (window as unknown as RoomWindow).__eido.getState().duplicateCurrentIdea('Copy'))
  await expect.poll(() => page.evaluate(() => (window as unknown as RoomWindow).__eido.getState().currentIdeaId)).not.toBe(id)
  await expect(folders).toContainText('Folders')
  await page.evaluate(id => (window as unknown as RoomWindow).__eido.getState().loadIdea(id), id)
  await expect(folders).toContainText('Studio')
  await folders.click()
  await expect(page.getByRole('button', { name: 'Remove Studio' })).toBeVisible()
  await add.click()
  await page.keyboard.press('Escape')
  await folders.click()
  await expect(page.getByRole('button', { name: 'Remove Art collection' })).toBeVisible()
  await page.getByRole('button', { name: 'Remove Studio' }).click()
  await expect(folders).toContainText('Art collection')
  await page.keyboard.press('Escape')
  await folders.click()
  await page.getByRole('button', { name: 'Remove Art collection' }).click()
  await expect(add).toBeVisible()
  await expect(folders).toContainText('Folders')
  expect(await requests(page)).toHaveLength(0)
})

test('a result keeps its original folder when another folder becomes primary', async ({ page }) => {
  const card = await createBoard(page)
  await bindStudio(page)
  const folders = folderButton(page)
  await folders.click()
  await page.getByRole('button', { name: 'Add folder', exact: true }).click()
  await expect(folders).toContainText('+1')
  await page.keyboard.press('Escape')
  await send(card, 'Prepare the plan and the poster.')
  const file = (name: string) => card.getByRole('button', { name, exact: true })
  await expect(file('poster.md')).toBeVisible()
  await folders.click()
  await page.getByRole('button', { name: 'Remove Studio' }).click()
  await expect(folders).toContainText('Art collection')
  await page.keyboard.press('Escape')
  await file('poster.md').click()
  await expect(page.getByRole('dialog')).toContainText('Exhibition poster')
  await page.keyboard.press('Escape')
  await file('plan.md').click()
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await expect(page.getByRole('dialog')).not.toContainText('Invite two artists')
})

test('an old Ask folder cannot grant access, and the destination follows the Board between sends', async ({ page }) => {
  const card = await createBoard(page)
  await page.evaluate(id => {
    const store = (window as unknown as RoomWindow).__eido
    store.setState({ cards: store.getState().cards.map(c => ({ ...c, meta: { ...c.meta, cliWorkspaceId: id } })) })
  }, otherId)
  const answers = card.locator('.ask-answer-prose')
  await send(card, 'Before adding a folder.')
  await expect(answers).toHaveCount(1)
  expect((await requests(page))[0].workspaceId).toBeUndefined()
  await bindStudio(page)
  await send(card, 'Write the plan here.')
  await expect(answers).toHaveCount(2)
  const after = await requests(page)
  expect(after[after.length - 1]).toMatchObject({ workspaceId: folderId })
  expect(after[after.length - 1].conversation.checkpoint).toBeUndefined()
  await folderButton(page).click()
  await page.getByRole('button', { name: 'Remove Studio' }).click()
  await expect(folderButton(page)).toContainText('Folders')
  await page.keyboard.press('Escape')
  await send(card, 'Just explain the plan.')
  await expect(answers).toHaveCount(3)
  const final = await requests(page)
  expect(final[final.length - 1].workspaceId).toBeUndefined()
  expect(final[final.length - 1].conversation.checkpoint).toBeUndefined()
  expect(final.some(r => r.workspaceId === otherId)).toBe(false)
})

test('a chat model can join an agent without receiving local folder access', async ({ page }) => {
  const card = await createBoard(page)
  await bindStudio(page)
  const bodies: string[] = []
  await page.route('https://openrouter.ai/api/v1/chat/completions', async route => {
    bodies.push(route.request().postData()!)
    await route.fulfill({
      contentType: 'text/event-stream',
      body: 'data: {"choices":[{"delta":{"content":"Try an invitation."}}]}\n\ndata: [DONE]\n\n',
    })
  })
  await page.evaluate(() => {
    const store = (window as unknown as RoomWindow).__eido
    const state = store.getState()
    store.setState({ settings: { ...state.settings, apiKey: 'synthetic-key', recommendedModelCatalog: ['x-ai/grok-4.5'] } })
  })
  await card.getByRole('button', { name: 'Add files or AI', exact: true }).click()
  await page.getByText('Browse all models', { exact: true }).click()
  await page.getByRole('radio', { name: 'OpenRouter' }).click()
  const models = page.locator('.e-model-picker__popover:visible')
  await expect(models).toBeVisible()
  await expect(models).not.toContainText(/Studio|folder access|Board folders/i)
  await page.getByRole('option', { name: 'Grok 4.5', exact: true }).click()
  await send(card, '@all Plan a gallery opening.')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(2)
  await expect(card.locator('.ask-thread')).toContainText('Try an invitation.')
  expect(await requests(page)).toMatchObject([{ harness: 'codex', workspaceId: folderId }])
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).not.toContain('Proposal 1')
  expect(bodies[0]).not.toMatch(/workspaceId|Studio|plan\.md|Checked the outline/)
  expect(bodies[0]).not.toContain(folderId)
})

test('a group skill always goes to one chosen agent and @all sends the next question to everyone', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('eido-v3-settings', JSON.stringify({ theme: 'dark' })))
  const card = await createBoard(page)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await bindStudio(page)
  await addClaude(card, page)
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await input.focus()
  await expect(page.locator('.dock-context-tray.open')).toBeHidden()
  await send(card, '/review outline')
  await expect(card).toContainText('Choose a skill from the / list for one agent.')
  await expect(input).toHaveValue('/review outline')
  expect(await requests(page)).toHaveLength(0)
  await input.fill('/rev')
  const choices = page.getByRole('option', { name: /\/review/i })
  await expect(choices).toHaveCount(2)
  await expect(page.getByRole('option', { name: /\/review.*Codex/i })).toBeVisible()
  await page.getByRole('option', { name: /\/review.*Opus/i }).click()
  await expect(input).toHaveValue('/review ')
  await expect(card.locator('.ask-participants-row [data-skill-target]')).toContainText('Opus')
  await input.fill('/review outline')
  const button = card.getByRole('button', { name: /Send to .*Opus/ })
  await expect(button).toBeVisible()
  expect(await requests(page)).toHaveLength(0)
  await button.click()
  await expect(card.locator('.ask-answer-prose')).toHaveCount(1)
  expect(await requests(page)).toMatchObject([{
    harness: 'claude-code', workspaceId: folderId, skill: { name: 'review', args: 'outline' },
  }])
  await send(card, '@all Share your thoughts.')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(3)
  const ordinary = (await requests(page)).slice(1)
  expect(ordinary.map(r => r.harness).sort()).toEqual(['claude-code', 'codex'])
  expect(ordinary.every(r => r.skill === undefined)).toBe(true)
})

test('the skill picker keeps keyboard choices visible and leaves room to send', async ({ page }) => {
  const card = await createBoard(page)
  await page.evaluate(() => {
    Object.assign(window.eidoWorkspaces!, { skills: async () => Array.from({ length: 32 }, (_, i) => ({
      name: 'outline-' + i, description: 'Prepare an outline for the exhibition',
    })) })
  })
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await input.fill('/')
  const first = page.getByRole('option', { name: /outline-0 / })
  await expect(first).toBeInViewport()
  await input.press('ArrowUp')
  const last = page.getByRole('option', { name: /outline-31 / })
  await expect(last).toHaveAttribute('aria-selected', 'true')
  await expect(last).toBeInViewport({ ratio: 0.95 })
  await input.fill('/outline-31')
  await expect(page.getByRole('option')).toHaveCount(1)
  await expect.poll(async () => {
    const option = await last.boundingBox()
    const box = await input.boundingBox()
    return !!option && !!box && option.y + option.height <= box.y && box.y - option.y - option.height < 25
  }).toBe(true)
  await input.press('Enter')
  await expect(input).toHaveValue('/outline-31 ')
  expect(await requests(page)).toHaveLength(0)
})

test('pasted pictures stay with the current message while Shift Enter continues a list', async ({ page }) => {
  const card = await createBoard(page)
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await input.fill('- Front')
  await input.press('Shift+Enter')
  await expect(input).toHaveValue('- Front\n- ')
  await input.pressSequentially('Back')
  await input.press('Shift+Enter')
  await input.press('Shift+Enter')
  await expect(input).toHaveValue('- Front\n- Back\n')
  const stage = async (kind: 'paste' | 'drop') => {
    await input.evaluate(async (el, kind) => {
      const canvas = document.createElement('canvas')
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(file => resolve(file!)))
      const data = new DataTransfer()
      data.items.add(new File([blob], 'Poster.png', { type: 'image/png' }))
      const options = { bubbles: true, cancelable: true }
      el.dispatchEvent(kind === 'paste'
        ? new ClipboardEvent(kind, { ...options, clipboardData: data })
        : new DragEvent(kind, { ...options, dataTransfer: data }))
    }, kind)
    await expect(card.getByRole('img', { name: 'Poster.png' })).toBeVisible()
  }
  await stage('drop')
  await card.getByRole('button', { name: 'Remove Poster.png' }).click()
  await expect(card.getByRole('group', { name: 'Attachments' })).toHaveCount(0)
  await stage('paste')
  expect(await requests(page)).toHaveLength(0)
  await input.press('Enter')
  await expect(card.locator('.ask-answer-prose')).toContainText('Proposal 1')
  await expect(card.locator('.ask-sent-files')).toHaveText('Poster.png')
  await send(card, 'Now shorten it.')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(2)
  const [first, next] = await requests(page)
  expect(first.assets).toMatchObject([{ name: 'Poster.png', kind: 'image' }])
  expect(next.assets).toEqual([])
  expect(next.conversation.message).toBe('Now shorten it.')
  const saved = await page.evaluate(() => (window as unknown as RoomWindow).__eido.getState().cards)
  expect(saved).toHaveLength(1)
  expect(JSON.stringify(saved)).not.toContain('base64,')
})

test('the Card shows the recorded author after a model change and keeps wide tables inside the reply', async ({ page }) => {
  const card = await createBoard(page)
  await page.evaluate(() => {
    const store = (window as unknown as RoomWindow).__eido
    const original = store.getState().cards[0]
    const messages = [
      { id: 'a', role: 'user', text: 'Suggest a plan.' },
      { id: 'b', role: 'assistant', provider: 'openrouter', model: 'openai/gpt-4o-mini', text: 'Use three tables.' },
      { id: 'c', role: 'user', text: 'Make a schedule.' },
      { id: 'd', role: 'assistant', provider: 'codex', model: 'default', text:
        '| What | When | Who | Where | How |\n| --- | --- | --- | --- | --- |\n| Setup | 10 | Mia | Lobby | Team |' },
    ]
    const askV3 = { activeVersionId: 'v1', versions: [{ id: 'v1', number: 1, messages }], standaloneParticipants: [] }
    store.setState({ cards: [{ ...original, size: { width: 300, height: 520 }, meta: { ...original.meta, askV3 } }] })
  })
  await expect(card.locator('.ask-speaker-name')).toHaveText([/GPT/i, 'Codex'])
  const stage = card.locator('.ask-stage')
  expect(await stage.evaluate(el => el.scrollWidth === el.clientWidth)).toBe(true)
  expect(await stage.locator('table').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
  await expect(card.locator('.ask-msg-actions').first()).toHaveCSS('opacity', '0')
  await card.locator('.ask-msg-actions').first().getByRole('button', { name: 'Copy' }).focus()
  await expect(card.locator('.ask-msg-actions').first()).toHaveCSS('opacity', '1')
})

test('the opening request accepts a correction under the latest message without publishing progress', async ({ page }) => {
  const card = await createBoard(page)
  await page.evaluate(() => {
    const host = window as unknown as RoomWindow
    Object.assign(window.eidoAiHarness!, {
      run: async (request: AiHarnessRunRequest & { conversation: AiHarnessConversation },
        chunk: (s: string) => void, _reset: unknown, progress: (a: object) => void) => {
        host.requests.push(request)
        progress({ kind: 'edit', label: 'Editing', path: 'studio/invite.md' })
        chunk('Temporary progress')
        await new Promise<void>(resolve => { host.complete = resolve })
        return { ok: true, text: 'The doors open at four.' }
      },
      steer: async (requestId: string, _id: string, text: string) => {
        if (requestId !== host.requests[0].requestId || text !== 'Change the time to four.') return 'next-turn'
        return 'accepted'
      },
    })
  })
  await send(card, 'Write the invitation.')
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  const status = card.getByRole('button', { name: 'Codex is working' })
  await expect(status).toBeVisible()
  expect((await requests(page))[0].interactive).toBe(true)
  await expect(card).not.toContainText('Temporary progress')
  await expect(status).toHaveAttribute('aria-expanded', 'false')
  await expect(status).toContainText('Editing invite.md')
  await status.click()
  await expect(card.locator('.ask-thread > :last-child').getByRole('region', { name: 'Work details' })).toContainText('Editing invite.md')
  await status.click()
  await expect(card.getByRole('region', { name: 'Work details' })).toHaveCount(0)
  await input.fill('Change the time to four.')
  await card.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(card.locator('.ask-msg--user')).toHaveCount(2)
  await expect(card.locator('.ask-thread > :last-child').getByRole('button', { name: 'Codex is working' })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Stop', exact: true })).toBeVisible()
  await expect(input).toHaveValue('')
  await input.fill('New draft')
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
  await expect(card.locator('.ask-answer-prose')).toHaveText('The doors open at four.')
  await expect(input).toHaveValue('New draft')
  await expect(status).toHaveCount(0)
  await expect(card.getByRole('region', { name: 'Work details' })).toHaveCount(0)
  expect(await requests(page)).toHaveLength(1)
  const saved = await page.evaluate(() => JSON.stringify((window as unknown as RoomWindow).__eido.getState().cards))
  expect(saved).toContain('Change the time to four.')
  expect(saved).not.toContain('Temporary progress')
  expect(saved).toContain('"path":"studio/invite.md"')
})

test('an unconfirmed live message stays local and never replaces the next draft', async ({ page }) => {
  const card = await createBoard(page)
  await page.evaluate(() => {
    const host = window as unknown as RoomWindow
    Object.assign(window.eidoAiHarness!, {
      run: async () => {
        await new Promise<void>(resolve => { host.complete = resolve })
        return { ok: true, text: 'Ready.' }
      },
      steer: async () => {
        const finish = host.complete
        await new Promise<void>(resolve => { host.complete = () => { host.complete = finish; resolve() } })
        return 'uncertain'
      },
    })
  })
  await send(card, 'Write an invitation.')
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await expect(card.getByRole('button', { name: 'Codex is working' })).toBeVisible()
  await send(card, 'Add a closing time.')
  await expect(card.locator('[aria-label="Sending"]')).toContainText('Add a closing time.')
  await input.fill('Keep this draft')
  await expect(card.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
  await expect(card).toContainText('Couldn’t confirm delivery')
  await expect(card.locator('.card-run-callout')).toContainText('Add a closing time.')
  await expect(input).toHaveValue('Keep this draft')
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
  await expect(card.locator('.ask-answer-prose')).toHaveText('Ready.')
  await expect(card.locator('.ask-msg--user')).toHaveCount(1)
  await expect(input).toHaveValue('Keep this draft')
  const saved = await page.evaluate(() => JSON.stringify((window as unknown as RoomWindow).__eido.getState().cards))
  expect(saved).not.toContain('Add a closing time.')
})

test('a reader can leave a live reply, then jump back without losing the next draft', async ({ page }) => {
  const card = await createBoard(page)
  await page.evaluate(() => {
    const host = window as unknown as RoomWindow
    let first = true
    Object.assign(window.eidoAiHarness!, {
      run: async () => {
        if (first) {
          first = false
          const text = 'The opening line.\n\n' + 'A long paragraph about the exhibition.\n\n'.repeat(48)
          return { ok: true, text }
        }
        await new Promise<void>(resolve => { host.complete = resolve })
        return { ok: true, text: 'The last line.' }
      },
    })
  })
  await send(card, 'Draft the notes.')
  const stage = card.locator('.ask-stage')
  const distance = () => stage.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)
  await expect(stage).toContainText('The opening line.')
  await send(card, 'Write the closing line.')
  await expect(card.getByRole('button', { name: 'Codex is working' })).toBeVisible()
  await expect.poll(distance).toBeLessThan(2)
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  expect(await input.evaluate(input => input.clientHeight)).toBeGreaterThanOrEqual(24)
  await input.fill('Add a map.')
  await stage.evaluate(el => el.scrollTop = 60)
  await expect.poll(distance).toBeGreaterThan(100)
  const jump = card.getByRole('button', { name: 'Jump to latest' })
  await expect(jump).toBeVisible()
  await expect(input).toBeFocused()
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
  await expect(stage).toContainText('The last line.')
  await expect(card.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  await expect.poll(() => stage.evaluate(el => el.scrollTop)).toBe(60)
  await jump.press('Enter')
  await expect.poll(distance).toBeLessThan(2)
  await expect(jump).toHaveCount(0)
  await expect(input).toHaveValue('Add a map.')
  await expect(stage.locator('.ask-msg-actions').last()).toHaveCSS('opacity', '1')
})

test('Add stages a file for this message and reports skipped files', async ({ page }) => {
  const card = await createBoard(page)
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await input.fill('Review the programme.')
  await card.locator('.ask-add-participant-btn').click()
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('menuitem', { name: 'Attach images or PDFs' }).click(),
  ])
  await picker.setFiles([
    { name: 'Programme.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
    { name: 'Skipped.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b') },
  ])
  await expect(card.getByRole('alert')).toContainText('Skipped.csv')
  await expect(input).toBeFocused()
  await card.getByRole('button', { name: 'Remove Programme.pdf' }).click()
  await expect(input).toBeFocused()
  await expect(input).toHaveValue('Review the programme.')
  expect(await requests(page)).toHaveLength(0)
})

test('a skill runs once in the chosen folder and the same chat can preview the edited file', async ({ page }) => {
  const card = await createBoard(page)
  await bindStudio(page)
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await input.fill('/rev')
  await expect(page.getByRole('option', { name: /review/i })).toBeVisible()
  await input.press('Enter')
  await expect(input).toHaveValue('/review ')
  expect(await requests(page)).toHaveLength(0)
  await send(card, '/review outline')
  const work = card.locator('.cli-work__summary')
  await expect(work).toContainText('Worked for')
  await expect(work).toHaveAttribute('aria-expanded', 'false')
  const [first] = await requests(page)
  expect(first).toMatchObject({
    harness: 'codex', workspaceId: folderId, skill: { name: 'review', args: 'outline' },
    conversation: { history: [] },
  })
  expect(first.conversation.checkpoint).toBeUndefined()
  await work.click()
  const details = card.getByRole('region', { name: 'Work details' })
  await expect(details.locator('.cli-work__entry').first()).toBeVisible()
  await expect(details).not.toContainText(/Checked the outline|Read the brief/)
  await work.click()
  const file = card.getByRole('button', { name: 'plan.md', exact: true })
  const initial = await card.boundingBox()
  await file.press('Enter')
  await expect(page.getByRole('dialog')).toContainText('plan.md')
  await expect(page.getByRole('dialog')).toContainText('Invite two artists.')
  const reader = await page.getByRole('dialog').boundingBox()
  await expect.poll(async () => {
    const bounds = await card.boundingBox()
    return bounds!.x + bounds!.width
  }).toBeLessThan(reader!.x)
  await input.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('button', { name: 'Close preview' }).focus()
  await page.keyboard.press('Escape')
  await expect(file).toBeFocused()
  await expect.poll(async () => (await card.boundingBox())?.x).toBe(initial?.x)

  await send(card, 'What comes next?')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(2)
  const [, next] = await requests(page)
  expect(next.conversation).toMatchObject({
    key: first.conversation.key, checkpoint: expect.any(String), history: [], message: 'What comes next?',
  })
  expect(next.workspaceId).toBe(folderId)
  expect(next.skill).toBeUndefined()
  expect(JSON.stringify(next)).not.toMatch(/outline|Proposal 1|Invite two artists/)
  const saved = await page.evaluate(() => (window as unknown as RoomWindow).__eido.getState().cards[0])
  expect(JSON.stringify(saved)).not.toMatch(/Checked the outline|Read the brief|Invite two artists/)
  await expect(page.locator('.card.result')).toHaveCount(0)
})

test('new and edited Cards arrive once on Send, and a restart excludes removed material', async ({ page }) => {
  const card = await createBoard(page)
  const theme = await connect(page, 'Theme', 'Use teal paint.')
  await send(card, 'Plan a studio day.')
  const answers = card.locator('.ask-answer-prose')
  await expect(answers).toContainText('Proposal 1')
  const budget = await connect(page, 'Budget', 'Spend up to $800.')
  expect(await requests(page)).toHaveLength(1)
  await send(card, 'What can we afford?')
  await expect(answers).toHaveCount(2)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const [first, second] = await requests(page)
  expect(first.conversation.message).toContain('teal paint')
  expect(second.conversation.key).toBe(first.conversation.key)
  expect(second.conversation.message).toContain('$800')
  expect(second.conversation.message).toContain('What can we afford?')
  expect(JSON.stringify(second)).not.toMatch(/teal paint|Proposal 1/)

  await page.evaluate(id => (window as unknown as RoomWindow).__eido.getState().setCardText(id, 'Spend up to $300.'), budget)
  expect(await requests(page)).toHaveLength(2)
  await send(card, 'What about materials?')
  await expect(answers).toHaveCount(3)
  const third = (await requests(page))[2]
  expect(third.conversation.message).toContain('What about materials?')
  expect(third.conversation.message).toContain('$300')
  expect(JSON.stringify(third)).not.toMatch(/teal paint|\$800/)
  await send(card, 'Any other ideas?')
  await expect(answers).toHaveCount(4)
  const fourth = (await requests(page))[3]
  expect(fourth.conversation.message).toBe('Any other ideas?')
  expect(JSON.stringify(fourth)).not.toMatch(/teal paint|Spend up to/)

  await page.evaluate(id => {
    const host = window as unknown as RoomWindow
    const store = host.__eido
    store.setState({ connections: store.getState().connections.filter(wire => wire.from.cardId !== id) })
    host.loseSession = true
  }, theme)
  const prompt = 'Remind me of the budget.'
  await send(card, prompt)
  await expect(answers).toHaveCount(5)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const calls = await requests(page)
  const resumed = calls[calls.length - 1]
  expect(resumed.conversation.checkpoint).toBeUndefined()
  expect(resumed.prompt).toContain(prompt)
  expect(resumed.prompt).toContain('Proposal 1')
  expect(resumed.prompt).toContain('$300')
  expect(JSON.stringify(calls.slice(4))).not.toMatch(/teal paint|\$800/)
})

test('switching agents keeps Board access and public chat but leaves disconnected Cards behind', async ({ page }) => {
  const card = await createBoard(page)
  await bindStudio(page)
  await connect(page, 'Theme', 'Use teal paint.')
  await send(card, 'Design a poster.')
  const answers = card.locator('.ask-answer-prose')
  await expect(answers).toContainText('Proposal 1')
  await card.getByRole('combobox', { name: 'Model', exact: true }).click()
  await page.getByRole('radio', { name: 'Claude Code' }).click()
  await page.getByRole('option', { name: 'Opus', exact: true }).click()
  await page.evaluate(() => {
    const store = (window as unknown as RoomWindow).__eido
    store.setState({ connections: [] })
  })
  expect(await requests(page)).toMatchObject([{ harness: 'codex', workspaceId: folderId }])
  await send(card, 'What would you change?')
  await expect(answers.last()).toContainText('Proposal 2')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await send(card, 'Make it shorter.')
  await expect(answers.last()).toContainText('Proposal 3')
  const [, first, next] = await requests(page)
  expect(first).toMatchObject({ harness: 'claude-code', model: 'opus', workspaceId: folderId })
  expect(next.workspaceId).toBe(folderId)
  expect(first.conversation.checkpoint).toBeUndefined()
  expect(JSON.stringify([first, next])).not.toContain('teal paint')
  expect(first.conversation.message).toContain('Proposal 1')
  expect(first.conversation.message).toContain('What would you change?')
  expect(next.harness).toBe('claude-code')
  expect(next.conversation).toMatchObject({
    key: first.conversation.key, checkpoint: expect.any(String), history: [], message: 'Make it shorter.',
  })
})

test('copying an interrupted Ask keeps partial text readable without offering it as a finished answer', async ({ page }) => {
  await createBoard(page)
  const copyId = await page.evaluate(() => {
    const store = (window as unknown as RoomWindow).__eido
    const card = store.getState().cards[0]
    const askV3 = {
      activeVersionId: 'second', standaloneParticipants: [],
      versions: [
        { id: 'first', number: 1, messages: [] },
        { id: 'second', number: 2, messages: [
          { id: 'question', role: 'user', text: 'What shall we make?' },
          { id: 'reply', role: 'assistant', text: 'A tiny book of', streaming: true },
        ] },
      ],
    }
    store.setState({ cards: [{ ...card, meta: { ...card.meta, askV3 } }] })
    return store.getState().duplicateCards([card.id])[0]
  })
  const copy = page.locator('.react-flow__node[data-id="' + copyId + '"]')
  await expect(copy).toContainText('A tiny book of')
  await expect(copy).toContainText('Stopped early.')
  await expect(copy.locator('.streaming-dot, .ask-msg-actions')).toHaveCount(0)
  await expect(copy.getByRole('button', { name: /^(Keep|Stop)$/ })).toHaveCount(0)
  expect(await requests(page)).toHaveLength(0)
})

test('five Asks can work at once and stopping one leaves the others running', async ({ page }) => {
  await createBoard(page, 5)
  await bindStudio(page)
  for (let i = 0; i < 5; i++) {
    const card = ask(page, i)
    await send(card, 'Plan workshop ' + i)
    const progress = card.getByRole('button', { name: 'Codex is working' })
    await expect(progress).toBeVisible()
    await expect(progress).toContainText('Editing plan.md')
  }
  const calls = await requests(page)
  expect(calls).toHaveLength(5)
  expect(calls.every(r => r.workspaceId === folderId)).toBe(true)
  expect(new Set(calls.map(r => r.conversation.key)).size).toBe(5)
  await folderButton(page).click()
  await expect(page.getByRole('button', { name: 'Remove Studio' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Add folder', exact: true })).toBeDisabled()
  await page.keyboard.press('Escape')
  await ask(page, 2).getByRole('button', { name: 'Stop', exact: true }).click()
  await expect.poll(() => page.evaluate(() => (window as unknown as RoomWindow).cancelled))
    .toEqual([calls[2].requestId])
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(4)
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
  for (const i of [0, 1, 3, 4]) {
    await expect(ask(page, i).locator('.ask-answer-prose')).toContainText('Proposal ' + (i + 1))
  }
  await expect(ask(page, 2)).not.toContainText('Proposal 3')
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
})

test('a new version gets its own session, returning resumes it and downstream Asks receive the kept answer', async ({ page }) => {
  await page.setViewportSize({ width: 1660, height: 850 })
  const card = await createBoard(page)
  const answers = card.locator('.ask-answer-prose')
  await send(card, 'Plan an open studio.')
  await expect(answers).toContainText('Proposal 1')
  await expect(answers).toContainText('Arrange a workshop.')
  await expect(card.getByRole('button', { name: 'Open preview' })).toHaveCount(0)
  await card.getByRole('button', { name: 'Rerun' }).click()
  await expect(answers).toContainText('Proposal 2')
  const versions = card.getByRole('group', { name: 'Versions' })
  const draft = card.getByRole('textbox', { name: 'Ask AI' })
  await draft.fill('Still editing')
  await versions.getByRole('button', { name: 'v2' }).click()
  await expect(draft).toHaveValue('Still editing')
  await versions.getByRole('button', { name: 'Keep', exact: true }).click()
  await versions.getByRole('button', { name: 'New version' }).click()
  await expect(answers).toHaveCount(0)
  await send(card, 'How about a painting class?')
  await expect(answers).toContainText('Proposal 3')
  const initial = await requests(page)
  expect(new Set(initial.map(r => r.conversation.key)).size).toBe(3)
  expect(initial.every(r => r.conversation.checkpoint === undefined)).toBe(true)
  await versions.getByRole('button', { name: 'v1' }).click()
  await expect(answers).toContainText('Proposal 1')
  await send(card, 'Return to this idea.')
  await expect(answers.last()).toContainText('Proposal 4')
  expect((await requests(page))[3].conversation).toMatchObject({
    key: initial[0].conversation.key, checkpoint: expect.any(String), message: 'Return to this idea.',
  })

  const id = await page.evaluate(() => {
    const store = (window as unknown as RoomWindow).__eido
    const id = store.getState().addCard('askAi', { x: 940, y: 90 })
    store.getState().addConnection('ask-0', id)
    return id
  })
  const downstream = page.locator('.react-flow__node[data-id="' + id + '"]')
  await send(downstream, 'Write invitations.')
  await expect(downstream.locator('.ask-answer-prose')).toContainText('Proposal 5')
  const fifth = (await requests(page))[4]
  expect(fifth.conversation.message).toContain('Proposal 2')
  expect(JSON.stringify(fifth)).not.toMatch(/Proposal [134]|Checked the outline|Read the brief/)
})

test('a stopped question can go back to the message box without sending', async ({ page }) => {
  const card = await createBoard(page, 2)
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await send(card, 'Plan the evening')
  await expect.poll(async () => (await requests(page)).length).toBe(1)
  await expect(card.getByRole('button', { name: 'Rerun' })).toHaveCount(0)
  await card.getByRole('button', { name: 'Stop', exact: true }).click()
  await card.getByRole('button', { name: 'Edit and resend' }).click()
  await expect(input).toHaveValue('Plan the evening')
  await expect(input).toBeFocused()
  await expect(card.getByRole('button', { name: 'Edit and resend' })).toHaveCount(0)
  expect(await requests(page)).toHaveLength(1)
})

test('mentions choose who works now and completed answers reach others only on their next mention', async ({ page }) => {
  const card = await createBoard(page)
  await addClaude(card, page)
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await send(card, 'Share a title')
  await expect(input).toHaveValue('Share a title @')
  await expect(page.getByRole('listbox', { name: 'Mention' })).toBeVisible()
  await expect(page.getByRole('option', { name: /@all/ })).toHaveAttribute('aria-selected', 'true')
  await expect(card.locator('.card-run-callout')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await input.press('Enter')
  await expect(card.locator('.card-run-callout')).toContainText('Mention someone')
  expect(await requests(page)).toHaveLength(0)
  await input.fill('Share a title')
  await card.getByRole('button', { name: 'Mention', exact: true }).click()
  await expect(page.getByRole('listbox', { name: 'Mention' })).toBeVisible()
  await expect(page.getByRole('option', { name: /@all/ })).toBeVisible()
  await page.getByRole('option', { name: /@Claude/ }).click()
  await expect(input).toHaveValue('Share a title @Claude ')
  await input.press('Enter')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(1)
  expect((await requests(page)).map(r => r.harness)).toEqual(['claude-code'])
  await input.fill('@co')
  await input.press('Tab')
  await expect(input).toHaveValue('@Codex ')
  await input.pressSequentially('what do you think?')
  await input.press('Enter')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(2)
  const calls = await requests(page)
  expect(calls[1].conversation.message).toContain('@Claude: ## Proposal 1')
  expect(calls[1].conversation.message).toContain('Addressed to you now')
  await send(card, 'One idea each @ALL')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(4)
  expect(await requests(page)).toHaveLength(4)
})

test('a new mention reaches an idle participant while another is working', async ({ page }) => {
  const card = await createBoard(page)
  await addClaude(card, page)
  await page.evaluate(() => {
    const host = window as unknown as RoomWindow
    const waiting = new Map<string, () => void>()
    host.complete = () => waiting.forEach(resolve => resolve())
    Object.assign(window.eidoAiHarness!, {
      run: async (request: AiHarnessRunRequest & { conversation: AiHarnessConversation }) => {
        host.requests.push(request)
        await new Promise<void>(resolve => waiting.set(request.harness, resolve))
        return { ok: true, text: 'Finished.' }
      },
    })
  })
  await send(card, '@Codex draft an invitation')
  await expect.poll(async () => (await requests(page)).length).toBe(1)
  await send(card, '@Claude suggest a headline')
  await expect.poll(async () => (await requests(page)).length).toBe(2)
  await expect(card.getByRole('button', { name: /is working/ })).toHaveCount(2)
  await expect(card.locator('.ask-msg--user')).toHaveCount(2)
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
  await expect(card.locator('.ask-answer-prose')).toHaveCount(2)
  expect((await requests(page)).map(req => req.harness)).toEqual(['codex', 'claude-code'])
})

test('a file link opens beside the Board, and another AI can join while one works', async ({ page }) => {
  const card = await createBoard(page)
  await addClaude(card, page)
  await page.evaluate(() => {
    const host = window as unknown as RoomWindow
    Object.assign(window.eidoWorkspaces!, {
      locate: async (_id: string, target: string) => target === 'launch.md'
        ? { folderId: '00000000-0000-4000-8000-000000000000', path: target } : null,
      previewBoardFile: async () => ({ name: 'launch.md', kind: 'markdown', content: '# Launch report' }),
    })
    Object.assign(window, { eidoCliSetup: {
      request: async () => 'ready',
      models: async () => [{ id: 'gemini-4-neon-medium', name: 'Gemini Neon (Medium)' }],
    } })
    Object.assign(window.eidoAiHarness!, { run: async (request: RoomWindow['requests'][number]) => {
      if (host.requests.push(request) > 1) await new Promise<void>(resolve => { host.complete = resolve })
      return { ok: true, text: 'Saved as [launch.md](launch.md).' }
    } })
  })
  await send(card, '@Codex write a report')
  const link = card.getByRole('link', { name: 'launch.md' })
  await link.click()
  const preview = page.getByRole('dialog', { name: 'launch.md' })
  await expect(preview.getByRole('heading', { name: 'Launch report' })).toBeVisible()
  expect(await page.evaluate(() => document.activeElement?.matches(':focus-visible'))).toBe(false)
  await page.keyboard.press('Escape')
  await expect(preview).toHaveCount(0)
  await card.locator('.ask-answer-prose p').click({ clickCount: 3, position: { x: 10, y: 8 } })
  const quote = card.getByRole('button', { name: 'Quote' })
  await quote.hover()
  await expect(quote).not.toHaveCSS('background-color', /rgba\(.*, 0?\.?\d*\)|transparent/)
  await page.mouse.click(5, 300)

  await send(card, '@Claude check it')
  await expect(card.getByRole('button', { name: 'Claude is working' })).toBeVisible()
  await card.getByRole('button', { name: 'Add files or AI', exact: true }).click()
  await page.getByText('Browse all models', { exact: true }).click()
  await page.getByRole('radio', { name: 'Antigravity' }).click()
  await page.getByRole('option', { name: 'Gemini Neon', exact: true }).click()
  await expect(card.locator('.ask-face')).toHaveCount(3)
  await expect(card.getByRole('button', { name: 'Claude is working' })).toBeVisible()
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
  await expect(card.locator('.ask-answer-prose')).toHaveCount(2)
  await expect(card.locator('.card-run-callout')).toHaveCount(0)

  await page.evaluate(() => {
    const store = (window as unknown as RoomWindow).__eido
    const state = store.getState()
    store.setState({ cards: state.cards.map(item => {
      const copy = structuredClone(item) as { meta?: { askV3?: { versions: { messages: { id: string; role: string; text: string; replyTo?: unknown }[] }[] } } }
      const messages = copy.meta?.askV3?.versions[0].messages
      if (messages) messages[2].replyTo = { id: messages[1].id }; if (messages) messages[3].replyTo = { id: messages[1].id }
      return copy as typeof item
    }) })
  })
  await expect(card.getByRole('button', { name: 'View thread · 3 replies' })).toHaveCount(4)
  await card.getByRole('button', { name: /^View thread/ }).last().click()
  await page.getByRole('dialog', { name: 'Thread' }).getByRole('link', { name: 'launch.md' }).first().click()
  await expect(preview.getByRole('heading', { name: 'Launch report' })).toBeVisible()
})

async function answerWithPage(page: Page) {
  const card = await createBoard(page)
  await page.evaluate(() => {
    Object.assign(window.eidoWorkspaces!, {
      locate: async (_id: string, target: string) => ({ folderId: '00000000-0000-4000-8000-000000000000', path: target }),
      previewBoardFile: async () => {
        Reflect.deleteProperty(window, 'eidoWorkspaces')
        return { name: 'page.html', kind: 'html', content: '<!doctype html><h1>Storyboard</h1>' }
      },
    })
    Object.assign(window.eidoAiHarness!, { run: async () => ({ ok: true, text: 'Saved as [page.html](page.html).' }) })
  })
  await send(card, 'Draw the storyboard')
  const link = card.getByRole('link', { name: 'page.html' })
  const folders = await page.evaluateHandle(() => window.eidoWorkspaces)
  await link.click()
  const preview = page.getByRole('dialog', { name: 'page.html' })
  await expect(preview.locator('iframe').contentFrame().getByRole('heading', { name: 'Storyboard' })).toBeVisible()
  return { card, link, preview, folders }
}

test('a Card dropped over a running page is let go', async ({ page }) => {
  const { card, preview } = await answerWithPage(page)
  await preview.getByRole('button', { name: 'Keep open' }).click()
  const start = (await card.boundingBox())!
  const frame = (await preview.locator('iframe').boundingBox())!
  await page.mouse.move(start.x + start.width / 2, start.y + 8)
  await page.mouse.down()
  await page.mouse.move(frame.x + 120, frame.y + 120, { steps: 12 })
  await expect(card).toHaveClass(/dragging/)
  await page.mouse.up()
  await expect(card).not.toHaveClass(/dragging/)
  await expect.poll(async () => (await card.boundingBox())!.x).toBeGreaterThan(start.x + 40)
  await preview.locator('iframe').contentFrame().getByRole('heading', { name: 'Storyboard' }).click()
})

test('Board folders open in front of a side preview that is kept open', async ({ page }) => {
  const card = await createBoard(page)
  await page.evaluate(() => {
    Object.assign(window.eidoWorkspaces!, {
      locate: async (_id: string, target: string) => ({ folderId: '00000000-0000-4000-8000-000000000000', path: target }),
      previewBoardFile: async () => ({ name: 'plan.md', kind: 'markdown', content: '# Plan' }),
    })
    Object.assign(window.eidoAiHarness!, { run: async () => ({ ok: true, text: 'Saved as [plan.md](plan.md).' }) })
  })
  await send(card, 'Write the plan')
  await card.getByRole('link', { name: 'plan.md' }).click()
  const preview = page.getByRole('dialog', { name: 'plan.md' })
  await preview.getByRole('button', { name: 'Keep open' }).click()
  await page.getByRole('button', { name: 'Board folders' }).click()
  const folders = page.getByRole('dialog', { name: 'Board folders' }).last()
  const [front, behind] = [(await folders.boundingBox())!, (await preview.boundingBox())!]
  expect(front.x + front.width).toBeGreaterThan(behind.x)
  await folders.getByRole('button', { name: 'Add folder', exact: true }).click()
  await expect(folders.getByText('Studio')).toBeVisible()
  await expect(preview).toBeVisible()
})

test('the side preview resizes across a running page and the Board without closing', async ({ page }) => {
  const { card, link, preview, folders } = await answerWithPage(page)
  const edge = preview.getByRole('separator', { name: 'Resize side panel' })
  const width = async () => (await preview.boundingBox())!.width
  const boardWidth = async () => (await page.locator('.board-wrap').boundingBox())!.width
  const drag = async (by: number) => {
    const box = (await edge.boundingBox())!
    await page.mouse.move(box.x + 2, 400)
    await page.mouse.down()
    await page.mouse.move(box.x + 2 + by, 400, { steps: 8 })
    await page.mouse.up()
  }
  const initial = await width()

  await drag(-100)
  await expect.poll(width).toBeCloseTo(initial + 100, 0)
  await expect.poll(boardWidth).toBeCloseTo(1280 - initial - 100, 0)
  await drag(500)
  await expect.poll(width).toBe(330)
  await drag(-920)
  await expect.poll(width).toBe(1280 - 384)
  await expect(preview.locator('iframe')).toBeVisible()
  await expect.poll(async () => {
    const box = (await card.boundingBox())!
    return box.x >= 0 && box.x + box.width <= 384
  }).toBe(true)

  await page.keyboard.press('Escape')
  await expect(preview).toHaveCount(0)
  await page.evaluate(workspaces => { Object.assign(window, { eidoWorkspaces: workspaces }) }, folders)
  await link.click()
  await expect.poll(width).toBe(1280 - 384)
  await edge.dblclick({ position: { x: 2, y: 200 } })
  await expect.poll(width).toBeCloseTo(initial, 0)
})

test('a side preview that is kept open stays while the Board is used, until it is closed', async ({ page }) => {
  const card = await createBoard(page)
  await page.evaluate(() => {
    Object.assign(window.eidoWorkspaces!, {
      locate: async (_id: string, target: string) => ({ folderId: '00000000-0000-4000-8000-000000000000', path: target }),
      previewBoardFile: async () => ({ name: 'plan.md', kind: 'markdown', content: '# Plan' }),
    })
    Object.assign(window.eidoAiHarness!, { run: async () => ({ ok: true, text: 'Saved as [plan.md](plan.md).' }) })
  })
  await send(card, 'Write the plan')
  const link = card.getByRole('link', { name: 'plan.md' })
  const preview = page.getByRole('dialog', { name: 'plan.md' })
  const keep = preview.getByRole('button', { name: 'Keep open' })
  await link.click()
  await keep.click()
  await expect(keep).toHaveAttribute('aria-pressed', 'true')
  await page.mouse.click(5, 300)
  await page.keyboard.press('Escape')
  await page.evaluate(() => (window as unknown as RoomWindow).__eido.setState({ cards: [] }))
  await expect(card).toHaveCount(0)
  await expect(preview.getByRole('heading', { name: 'Plan', exact: true })).toBeVisible()
  await keep.press('Escape')
  await expect(preview).toHaveCount(0)
})

test('a quote routes only its new mention and a side thread uses the same flat history with its own draft', async ({ page }) => {
  const card = await createBoard(page)
  await addClaude(card, page)
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await expect(card.locator('.ask-composer .ask-participants-row')).toHaveCount(0)
  await expect(card.locator('.ask-participants-row').getByRole('combobox', { name: 'Model', exact: true })).toBeVisible()
  await send(card, '@all Draft an invitation.')
  const answers = card.locator('.ask-answer-prose')
  await expect(answers).toHaveCount(2)
  const paragraph = answers.first().locator('p').first()
  const bounds = (await paragraph.boundingBox())!
  await page.mouse.move(bounds.x + 1, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + 85, bounds.y + bounds.height / 2, { steps: 12 })
  await page.mouse.up()
  const selected = await page.evaluate(() => window.getSelection()?.toString().trim())
  expect(selected).toMatch(/^Arrange/)
  await card.getByRole('button', { name: 'Quote', exact: true }).click()
  await expect(card.locator('.ask-reply-line.is-draft')).toContainText(selected!)
  await expect(input).toHaveValue(/^@/)
  await input.fill('@Claude use this.')
  await input.press('Enter')
  await expect(answers).toHaveCount(3)
  const calls = await requests(page)
  expect(calls).toHaveLength(3)
  expect(calls[2].harness).toBe('claude-code')
  expect(calls[2].conversation.message).toContain('> ' + selected)
  await expect(card.locator('.ask-user-bubble .ask-reply-line')).toContainText(selected!)
  await input.fill('@Codex unrelated draft')
  const open = card.locator('.ask-thread').getByRole('button', { name: /View thread/ }).first()
  await open.click()
  const pane = page.getByRole('dialog', { name: 'Thread' })
  await expect(pane.locator('.ask-answer-prose')).toHaveCount(3)
  const words = (await pane.locator('.ask-answer-prose p').first().boundingBox())!
  const edge = await pane.boundingBox().then(bounds => bounds!.x + bounds!.width - 3)
  const drag = async (from: number, to: number, y = words.y + 8) => {
    await page.mouse.move(from, words.y + 8)
    await page.mouse.down()
    await page.mouse.move(to, y, { steps: 6 })
    await page.mouse.up()
    return page.evaluate(() => window.getSelection()!.toString().trim())
  }
  const quote = pane.getByRole('button', { name: 'Quote', exact: true })
  const draft = pane.locator('.ask-reply-line.is-draft')
  const last = await drag(words.x + 100, edge)
  expect(last).toMatch(/shop\.$/)
  await quote.click()
  await expect(draft).toHaveText('Codex · ' + last)
  await pane.getByRole('button', { name: 'Cancel reply' }).click()
  await drag(words.x + 60, words.x + 30)
  await expect(quote).toBeVisible()
  expect(await drag(words.x + 100, edge, 60)).toContain('Proposal 1')
  await expect(quote).toHaveCount(0)
  const back = await drag(edge, words.x + 100)
  expect(back).toMatch(/shop\.$/)
  await quote.click()
  await expect(draft).toHaveText('Codex · ' + back)
  await pane.getByRole('button', { name: 'Cancel reply' }).click()
  await drag(words.x + 30, words.x + 60)
  await expect(quote).toBeVisible()
  await page.keyboard.down('Shift')
  await page.mouse.click(edge, words.y + 8)
  await page.keyboard.up('Shift')
  const longer = await page.evaluate(() => window.getSelection()!.toString().trim())
  expect(longer).toMatch(/shop\.$/)
  await quote.click()
  await expect(draft).toHaveText('Codex · ' + longer)
  await pane.getByRole('button', { name: 'Cancel reply' }).click()
  await drag(words.x + 30, words.x + 60)
  await page.keyboard.down('Shift')
  await page.keyboard.down('End')
  await page.keyboard.up('Shift')
  await page.keyboard.up('End')
  await quote.press('Enter')
  await expect(draft).toHaveText('Codex · ' + longer)
  await pane.getByRole('button', { name: 'Cancel reply' }).click()
  const copied = await drag(words.x + 30, words.x + 60)
  await pane.getByRole('button', { name: 'Copy', exact: true }).first().click()
  await quote.click()
  await expect(draft).toHaveText('Codex · ' + copied)
  await pane.getByRole('button', { name: 'Cancel reply' }).click()
  const box = pane.getByRole('textbox', { name: 'Reply in thread' })
  await box.fill('@Claude thread draft')
  await pane.getByRole('button', { name: 'Close thread' }).click()
  await expect(input).toHaveValue('@Codex unrelated draft')
  await open.click()
  await expect(box).toHaveValue('@Claude thread draft')
  await box.press('Enter')
  await expect(answers).toHaveCount(4)
  await expect(pane.locator('.ask-answer-prose')).toHaveCount(4)
  expect(await requests(page)).toHaveLength(4)
  await page.setViewportSize({ width: 680, height: 720 })
  await expect(pane).toHaveAttribute('aria-modal', 'true')
  await box.fill('@')
  await expect(page.getByRole('option', { name: /@all/ })).toBeVisible()
  await box.press('Escape')
  await expect(pane).toBeVisible()
  await box.press('Escape')
  await expect(pane).toHaveCount(0)
  await expect(input).toHaveValue('@Codex unrelated draft')
})

test('a quote can cross a link and start or end inside a formatted word', async ({ page }) => {
  const card = await createBoard(page)
  await page.evaluate(() => {
    (window as unknown as RoomWindow).answer = 'Read [the guide](https://guide.test/start) and `inline code` here.'
  })
  await card.getByRole('textbox', { name: 'Ask AI' }).click()
  await send(card, 'Where do I start?')
  const answer = card.locator('.ask-answer-prose')
  await expect(card.getByRole('button', { name: 'Copy', exact: true })).toBeVisible()
  const inside = async (name: string) => {
    const box = (await answer.locator(name).boundingBox())!
    return [box.x + box.width * 0.3, box.y + box.height / 2] as const
  }
  const line = (await answer.locator('p').boundingBox())!
  const link = await inside('a')
  const code = await inside('code')
  const right = line.x + line.width - 2
  for (const [from, to, shown] of [
    [[right, link[1]], link, /^\S* ?guide and inline code here\.$/],
    [[right, code[1]], code, /^\w+ code here\.$/],
    [[line.x + 1, code[1]], code, /^Read the guide and \w+$/],
  ] as const) {
    await page.evaluate(() => window.getSelection()!.removeAllRanges())
    await page.mouse.move(from[0], from[1])
    await page.mouse.down()
    await page.mouse.move(to[0], to[1], { steps: 8 })
    await page.mouse.up()
    const selected = await page.evaluate(() => window.getSelection()!.toString().trim())
    expect(selected).toMatch(shown)
    await card.getByRole('button', { name: 'Quote', exact: true }).click()
    await expect(card.locator('.ask-reply-line.is-draft')).toHaveText('Codex · ' + selected)
    if (from[0] !== line.x + 1) {
      await card.getByRole('button', { name: 'Cancel reply' }).click()
      continue
    }
    const sent = await card.locator('.ask-reply-line.is-draft > span').getAttribute('title')
    expect(sent).toMatch(/^Read \[the guide\]\(https:\/\/guide\.test\/start\) and `\w+$/)
    await send(card, 'And then?')
    await expect.poll(async () => (await requests(page)).length).toBe(2)
    expect((await requests(page))[1].conversation.message).toContain('> ' + sent)
    await expect(card.locator('.ask-user-bubble .ask-reply-line')).toHaveAttribute('title', sent!)
  }
})

test('removing an AI while it works stops it and leaves the other working', async ({ page }) => {
  const card = await createBoard(page, 2)
  await addClaude(card, page)
  await send(card, '@all draft')
  await expect.poll(async () => (await requests(page)).length).toBe(2)
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await input.fill('@Claude and then this')
  const claude = card.locator('.ask-face').filter({ hasText: 'Claude' })
  await claude.hover()
  await claude.getByRole('button', { name: /^Remove / }).click()
  await expect(card.locator('.ask-face').filter({ hasText: 'Claude' })).toHaveCount(0)
  await expect(input).toHaveValue('and then this')
  await expect(card.getByRole('button', { name: /is working/ })).toHaveCount(1)
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
  await expect(card.locator('.ask-answer-prose')).toHaveCount(1)
  await expect(card.locator('.card-run-callout')).toHaveCount(0)
})

test('untitled Cards with their own AI are mentioned by their own words, which other AIs never see', async ({ page }) => {
  const card = await createBoard(page)
  await page.evaluate(() => {
    const store = (window as unknown as RoomWindow).__eido
    const animals = [['horse', 'claude-code', 'sonnet'], ['cat', 'codex', 'default'], ['duck', 'antigravity', 'gemini-neon']] as const
    const now = '2026-12-22T00:00:00.000Z'
    store.setState(state => ({
      cards: [...state.cards, ...animals.map(([name], i) => ({
        id: name, kind: 'note' as const, blocks: [{ id: name + '-text', text: 'Youre a ' + name }],
        position: { x: 40, y: 60 + i * 150 }, size: { width: 220, height: 110 },
      }))],
      connections: animals.map(([name, provider, model]) => ({
        id: 'w-' + name, from: { cardId: name }, to: { cardId: 'ask-0' }, strength: 'strong' as const, polarity: 'helps' as const,
        role: 'feeds' as const, createdAt: now, meta: { aiParticipant: { provider, model } },
      })),
    }) as never)
  })
  await expect(card.locator('.ask-face')).toHaveCount(3)
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await input.click()
  await page.keyboard.type('@')
  await expect(page.getByRole('option')).toHaveCount(4)
  await expect(page.locator('.cli-skill-name')).toHaveText(['@all', '@Youre-a-horse', '@Youre-a-cat', '@Youre-a-duck'])
  await page.keyboard.type('youre-a-c')
  await expect(page.getByRole('option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(input).toHaveValue('@Youre-a-cat ')
  await page.keyboard.type('what does @Youre-a-duck think?')
  await page.keyboard.press('Enter')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(2)
  await expect(card.locator('.ask-msg--user .ask-mention')).toHaveText(['@Youre-a-cat', '@Youre-a-duck'])
  await expect(card.locator('.ask-speaker-name')).toHaveText(['Youre a cat', 'Youre a duck'])
  const calls = await requests(page)
  const cat = JSON.stringify(calls.find(r => r.harness === 'codex'))
  expect(cat).toContain('@Codex what does @Antigravity think?')
  expect(cat).toContain('Youre a cat')
  expect(cat).not.toMatch(/Youre.a.(duck|horse)/)
})

test('stopping one of two working AIs leaves the other working', async ({ page }) => {
  const card = await createBoard(page, 2)
  await addClaude(card, page)
  await send(card, '@all draft')
  await expect.poll(async () => (await requests(page)).length).toBe(2)
  await expect(card.getByRole('button', { name: /is working/ })).toHaveCount(2)
  await card.getByRole('button', { name: 'Stop Codex', exact: true }).click()
  await expect(card.getByRole('button', { name: 'Claude is working' })).toBeVisible()
  const calls = await requests(page)
  expect(await page.evaluate(() => (window as unknown as RoomWindow).cancelled)).toEqual([
    calls.find(r => r.harness === 'codex')!.requestId,
  ])
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
  await expect(card.locator('.ask-answer-prose')).toHaveCount(1)
  await expect(card.getByRole('button', { name: /is working/ })).toHaveCount(0)
  await expect(card.locator('.ask-answer-prose')).toContainText('Arrange a workshop.')
})

test('each mentioned AI works in its own message, and only a final message can address a peer', async ({ page }) => {
  const card = await createBoard(page)
  await addClaude(card, page)
  await page.evaluate(() => {
    const host = window as unknown as RoomWindow
    const waiting = new Map<string, () => void>()
    host.complete = () => waiting.forEach(resolve => resolve())
    Object.assign(window.eidoAiHarness!, {
      run: async (request: AiHarnessRunRequest & { conversation: AiHarnessConversation },
        chunk: (s: string) => void, _reset: unknown, activity: (a: object) => void) => {
        const number = host.requests.push(request)
        activity({ kind: 'file', path: 'private/outline.md', label: 'Read a file' })
        chunk('@all temporary text')
        if (number < 3) await new Promise<void>(resolve => waiting.set(request.harness, resolve))
        return { ok: true, text: number === 1 ? '@Claude verify the venue.' : 'Done.' }
      },
    })
  })
  await send(card, '@Codex check with @Claude')
  await expect(card.getByRole('button', { name: /is working/ })).toHaveCount(2)
  await expect.poll(async () => (await requests(page)).length).toBe(2)
  await expect(card.getByRole('region', { name: 'Work details' })).toHaveCount(0)
  await expect(card.locator('.ask-thread')).not.toContainText('temporary text')
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
  await expect(card.locator('.ask-answer-prose')).toHaveCount(3)
  const calls = await requests(page)
  expect(calls[2].harness).toBe('claude-code')
  expect(calls[2].conversation.message).toContain('@Codex: @Claude verify the venue.')
  expect(JSON.stringify(calls)).not.toMatch(/outline.md|temporary text/)
  await expect(card.getByRole('button', { name: /is working/ })).toHaveCount(0)
})

test('messages sent to a busy AI stack under it, and a tag shows who it reaches after a rename', async ({ page }) => {
  const card = await createBoard(page)
  await addClaude(card, page)
  await page.evaluate(() => {
    const host = window as unknown as RoomWindow & { finish: Array<(text: string) => void> }
    host.finish = []
    Object.assign(window.eidoAiHarness!, {
      run: async (request: AiHarnessRunRequest & { conversation: AiHarnessConversation }) => {
        host.requests.push(request)
        return { ok: true, text: await new Promise<string>(resolve => host.finish.push(resolve)) }
      },
    })
    const store = host.__eido
    store.setState(state => ({
      cards: [...state.cards.map(c => c.id === 'ask-0' ? { ...c, size: { width: 620, height: 640 } } : c), {
        id: 'news', kind: 'note', title: 'News Reporter', blocks: [{ id: 'news-text', text: 'Report the news.' }],
        position: { x: 40, y: 60 }, size: { width: 220, height: 110 },
      }],
      connections: [{ id: 'w-news', from: { cardId: 'news' }, to: { cardId: 'ask-0' }, strength: 'strong', polarity: 'helps',
        role: 'feeds', createdAt: '2026-12-22T00:00:00.000Z', meta: { aiParticipant: { provider: 'antigravity', model: 'default' } } }],
    }) as never)
  })
  const finish = (index: number, text: string) => page.evaluate(({ index, text }) =>
    (window as unknown as { finish: Array<(text: string) => void> }).finish[index](text), { index, text })
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  await input.click()
  await page.keyboard.type('@')
  const menu = (await page.locator('.cli-skill-menu').boundingBox())!
  expect(menu.width).toBeLessThan((await card.locator('.ask-composer').boundingBox())!.width * 0.7)
  const label = page.locator('.cli-skill-agent', { hasText: 'Claude Code' })
  expect(await label.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
  await input.fill('')
  await send(card, '@News-Reporter what happened today?')
  await expect(card.getByRole('button', { name: 'News Reporter is working' })).toBeVisible()
  const waiting = card.locator('.ask-msg[data-waiting]')
  for (const [i, text] of ['Really?', 'Really really?', 'Anything on Claude?'].entries()) {
    await input.fill('@News-Reporter ' + text)
    await input.press('Enter')
    await expect(waiting).toHaveCount(i + 1)
  }
  await expect(card.getByText('Waiting for News Reporter')).toHaveCount(1)
  const order = () => card.locator('.ask-thread').first().evaluate(el => [...el.querySelectorAll('.ask-msg')].map(m =>
    m.querySelector('.ask-speaker-name')?.textContent ?? m.querySelector('.ask-user-bubble, .ask-answer-prompt__text')!.textContent!.replace(/^@[\w-]+ /, '')))
  expect(await order()).toEqual(['what happened today?', 'News Reporter', 'Really?', 'Really really?', 'Anything on Claude?'])
  const gaps = () => card.locator('.ask-msg--user + .ask-msg--user').evaluateAll(rows => rows.map(row =>
    Math.round(row.getBoundingClientRect().top - row.previousElementSibling!.getBoundingClientRect().bottom)))
  const stacked = await gaps()
  expect(stacked).toHaveLength(2)
  for (const gap of stacked) expect(gap).toBeLessThan(10)
  await page.evaluate(() => (window as unknown as RoomWindow).__eido.setState(state => ({
    cards: state.cards.map(c => c.id === 'news' ? { ...c, title: 'Editor' } : c),
  }) as never))
  await expect(card.getByText('Waiting for Editor')).toHaveCount(1)
  await expect(waiting.first().locator('.ask-mention')).toHaveText('@Editor')
  await finish(0, 'Quiet day. @Claude can you check the tech pages?')
  await expect.poll(async () => (await requests(page)).length).toBe(3)
  expect((await requests(page)).slice(1).map(r => r.harness).sort()).toEqual(['antigravity', 'claude-code'])
  await expect(waiting).toHaveCount(0)
  await expect.poll(order).toEqual(['what happened today?', 'Editor', 'Really?', 'Really really?', 'Anything on Claude?', 'Editor', 'Claude'])
  expect(await gaps()).toEqual(stacked)
  const tag = card.locator('.ask-answer-prose .ask-mention')
  await expect(tag).toHaveText('@Claude')
  const face = card.locator('.ask-participants-row .ask-face').filter({ hasText: 'Claude' }).locator('.ask-avatar')
  const colour = await face.evaluate(el => getComputedStyle(el).backgroundColor)
  expect(await tag.evaluate((el, colour) => {
    const probe = document.createElement('i')
    probe.style.color = 'var(--e-ai)'
    el.append(probe)
    const own = getComputedStyle(probe).color
    probe.remove()
    return own === colour
  }, colour)).toBe(true)
  await finish(1, 'Yes, really.')
  await finish(2, '@Editor two updates, both sourced.')
  await expect.poll(async () => (await requests(page)).length).toBe(4)
  await finish(3, 'Thanks. Published.')
  await expect(card.getByRole('button', { name: /is working/ })).toHaveCount(0)
  await card.getByRole('button', { name: 'Context', exact: true }).click()
  const context = page.getByRole('dialog')
  await expect(context.locator('.context-item')).toContainText([/^Editor/, /^Codex/, /^Claude/, /^2 new messages$/, /^This chat/])
  await expect(context.locator('.context-peek__count')).toHaveText('5')
  await context.getByRole('button', { name: '2 new messages' }).click()
  await expect(context.locator('.context-surface__transcript-turn')).toContainText(['Yes, really.', 'Thanks. Published.'])
  await page.keyboard.press('Escape')
  await send(card, '@Codex one more')
  await expect.poll(async () => (await requests(page)).length).toBe(5)
  await input.fill('@Codex and this')
  await input.press('Enter')
  await expect(waiting).toHaveCount(1)
  await card.getByRole('button', { name: 'Stop', exact: true }).click()
  await finish(4, 'Too late.')
  await expect(card.getByText('Not answered')).toHaveCount(1)
  await send(card, '@Codex something else')
  await expect.poll(async () => (await requests(page)).length).toBe(6)
  await expect(card.getByText('Not answered')).toHaveCount(1)
  expect((await order()).slice(-4)).toEqual(['Codex', 'and this', 'something else', 'Codex'])
  await finish(5, 'Done.')
  await expect(card.getByRole('button', { name: /is working/ })).toHaveCount(0)
  await expect(card.locator('.card-run-callout')).toHaveCount(0)
})

test('an AI on its own answers everything, so a name in the message is plain text', async ({ page }) => {
  const card = await createBoard(page)
  await send(card, 'ask @Codex and @all')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(1)
  await expect(card.locator('.ask-mention')).toHaveCount(0)
})

test('live steps line up, keep clear of the message box, and pills stay evenly spaced', async ({ page }) => {
  const card = await createBoard(page, 2)
  await addClaude(card, page)
  await addClaude(card, page)
  await page.evaluate(() => (window as unknown as RoomWindow).__eido.setState(state => ({
    cards: state.cards.flatMap(c => c.id === 'ask-0' ? [{ ...c, size: { width: 620, height: 560 } }] : []),
  })))
  await expect(card.locator('.ask-participants-row .ask-face')).toHaveCount(3)
  await send(card, '@all draft')
  await expect(card.getByRole('button', { name: /is working/ })).toHaveCount(3)
  await card.getByRole('button', { name: /is working/ }).last().click()
  await page.mouse.move(2, 2)
  const edges = await card.evaluate(el => {
    const scale = el.getBoundingClientRect().width / (el as HTMLElement).offsetWidth
    const box = (node: Element) => node.getBoundingClientRect()
    const last = [...el.querySelectorAll('.ask-msg')].pop()!
    const faces = [...el.querySelectorAll('.ask-participants-row .ask-face')]
    return {
      lefts: ['.ask-speaker-name', '.cli-work__steps', '.cli-work__entry'].map(s => box(last.querySelector(s)!).left / scale),
      room: (box(el.querySelector('.ask-composer-dock')!).top - box(last.querySelector('.cli-work__steps')!).bottom) / scale,
      gaps: faces.slice(1).map((face, i) => (box(face.querySelector('.ask-avatar')!).left
        - box(faces[i].querySelector('.ask-participant-model')!).right) / scale),
    }
  })
  for (const left of edges.lefts) expect(left).toBeCloseTo(edges.lefts[0], 0)
  expect(edges.room).toBeGreaterThan(24)
  expect(edges.gaps).toHaveLength(2)
  expect(edges.gaps[1]).toBeCloseTo(edges.gaps[0], 0)
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
})

async function wireCards(page: Page, ids: string[], x = 40) {
  await page.evaluate(({ ids, x }) => {
    const store = (window as unknown as RoomWindow).__eido
    store.setState(state => ({
      cards: [...state.cards, ...ids.filter(id => !state.cards.some(c => c.id === id)).map((id, i) => ({
        id, kind: 'note' as const, blocks: [{ id: id + '-text', text: 'Youre a ' + id }],
        position: { x, y: 60 + (state.cards.length + i) * 130 }, size: { width: 220, height: 110 },
      }))],
      connections: [...state.connections, ...ids.map(id => ({
        id: 'w-' + id, from: { cardId: id }, to: { cardId: 'ask-0' }, strength: 'strong' as const, polarity: 'helps' as const,
        role: 'feeds' as const, createdAt: '2026-12-22T00:00:00.000Z', meta: { aiParticipant: { provider: 'codex', model: 'default' } },
      }))],
    }) as never)
  }, { ids, x })
}

async function unwire(page: Page, id: string) {
  await page.evaluate(id => (window as unknown as RoomWindow).__eido.setState(state => ({
    connections: state.connections.filter(c => c.id !== 'w-' + id),
  })), id)
}

test('an old question goes to the same Card again, or says who left', async ({ page }) => {
  const card = await createBoard(page)
  await wireCards(page, ['horse', 'cat', 'duck'])
  const input = card.getByRole('textbox', { name: 'Ask AI' })
  const names = card.locator('.ask-msg--user .ask-mention')
  await expect(card.locator('.ask-face')).toHaveCount(3)
  await send(card, '@Youre-a-cat plan it')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(1)
  const asked = async () => (await requests(page)).slice(-1)[0]
  const first = JSON.stringify(await asked())
  expect(first).toContain('Youre a cat')

  await input.fill('and @Youre-a-cat then @Youre-a-horse')
  await unwire(page, 'horse')
  await expect(card.locator('.ask-face')).toHaveCount(2)
  await expect(input).not.toHaveValue(/horse/)
  await expect(input).toHaveValue(/@Youre-a-cat/)
  await expect(names).toHaveText(['@Youre-a-cat'])
  await input.fill('')
  await wireCards(page, ['bird'])
  await card.getByRole('button', { name: 'Rerun', exact: true }).click()
  await expect.poll(async () => (await requests(page)).length).toBe(2)
  expect(JSON.stringify(await asked())).toContain('Youre a cat')
  expect(JSON.stringify(await asked())).not.toMatch(/Youre.a.(duck|bird)/)

  const color = (name: string) => card.locator('.ask-face').filter({ hasText: name }).evaluate(el => (el as HTMLElement).style.cssText)
  const duck = await color('duck')
  await unwire(page, 'cat')
  await expect(card.locator('.ask-face')).toHaveCount(2)
  await expect(names.last()).toHaveText('@Youre-a-cat')
  expect(await color('duck')).toBe(duck)
  await card.getByRole('button', { name: 'Rerun', exact: true }).click()
  await expect(card).toContainText('Youre-a-cat is no longer in this chat. Add it again, or ask someone else.')
  expect(await requests(page)).toHaveLength(2)

  await wireCards(page, ['cat'])
  await card.getByRole('button', { name: 'Rerun', exact: true }).click()
  await expect.poll(async () => (await requests(page)).length).toBe(3)
  expect(JSON.stringify(await asked())).toContain('Youre a cat')
})

test('the model picker stays still and the same size for every AI', async ({ page }) => {
  const card = await createBoard(page)
  await page.evaluate(() => (window as unknown as RoomWindow).__eido.setState(state => ({
    settings: { ...state.settings, apiKey: 'synthetic-key', recommendedModelCatalog: ['x-ai/grok-4.5'] },
  })))
  await card.getByRole('button', { name: 'Add files or AI', exact: true }).click()
  await page.getByText('Browse all models', { exact: true }).click()
  const popover = page.locator('.e-model-picker__popover:visible')
  await expect(popover).toBeVisible()
  await expect(popover).toHaveAttribute('data-state', 'entered')
  await popover.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => {}))))
  await popover.evaluate(el => {
    const seen = new Set<string>()
    Object.assign(window, { boxes: seen })
    const look = () => {
      const { left, top, width, height } = el.getBoundingClientRect()
      seen.add(el.isConnected ? [left, top, width, height].map(Math.round).join() : 'closed')
      requestAnimationFrame(look)
    }
    look()
  })
  const tabs = popover.getByRole('radio')
  const labels = () => popover.locator('.e-model-picker__providers').evaluate(el =>
    [...el.querySelectorAll('[role=radio]')].map(tab => Math.round(tab.getBoundingClientRect().left)).join())
  const foot = () => popover.locator('.e-model-picker__reasoning').evaluate(el => Math.round(el.getBoundingClientRect().top))
  const steady = [await labels(), await foot()]
  for (const name of ['OpenRouter', 'Claude Code', 'Codex', 'Antigravity', 'OpenRouter']) {
    await tabs.and(page.getByRole('radio', { name })).click()
    await expect(page.getByRole('radio', { name })).toHaveAttribute('aria-checked', 'true')
    await page.waitForTimeout(250)
    expect([await labels(), await foot()]).toEqual(steady)
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '/picker-' + name.replace(' ', '') + '.png' })
  }
  await expect(popover.getByRole('tab')).toHaveText(['Recommended', 'New', 'Free'])
  await expect(popover.getByRole('group').first()).toHaveAttribute('aria-label', 'Starred')
  for (const name of ['New', 'Free', 'Recommended']) {
    await popover.getByRole('tab', { name }).click()
    await page.waitForTimeout(150)
  }
  expect(await page.evaluate(() => [...(window as unknown as { boxes: Set<string> }).boxes])).toHaveLength(1)
  await popover.getByRole('tab', { name: 'New' }).focus()
  await page.keyboard.press('Enter')
  const search = popover.getByRole('textbox')
  await expect(search).toBeFocused()
  const active = await search.getAttribute('aria-activedescendant')
  await page.keyboard.press('ArrowDown')
  await expect(search).not.toHaveAttribute('aria-activedescendant', active!)
})

test('Codex and Claude share the Board folders and each receive only unseen public turns and changes', async ({ page }) => {
  const card = await createBoard(page)
  await bindStudio(page)
  await addClaude(card, page)
  await expect(card.getByRole('button', { name: 'Project folder' })).toHaveCount(0)
  await expect(card).not.toContainText('Folder access pauses')
  await send(card, '@Codex @Claude Plan an exhibition.')
  const answers = card.locator('.ask-answer-prose')
  await expect(answers).toHaveCount(2)
  const [codex, claude] = await requests(page)
  expect(codex.harness).toBe('codex')
  expect(claude).toMatchObject({ harness: 'claude-code', model: 'opus' })
  expect(codex.conversation.key).not.toBe(claude.conversation.key)
  expect(claude.conversation.message).not.toContain('Proposal 1')
  const venue = await connect(page, 'Venue', 'The gallery holds 28 visitors.')
  expect(await requests(page)).toHaveLength(2)
  await send(card, '@all Try a smaller venue.')
  await expect(answers).toHaveCount(4)
  const calls = await requests(page)
  expect(calls.map(r => r.harness)).toEqual(['codex', 'claude-code', 'codex', 'claude-code'])
  for (const call of calls) {
    expect(call.workspaceId).toBe(folderId)
    expect(call.skill).toBeUndefined()
  }
  for (const i of [2, 3]) {
    expect(calls[i].conversation).toMatchObject({
      key: calls[i - 2].conversation.key, checkpoint: expect.any(String), history: [],
    })
    expect(calls[i].conversation.message).toContain('Try a smaller venue.')
    expect(calls[i].conversation.message).toContain('28 visitors')
    expect(calls[i].conversation.message).toContain('Proposal ' + (i === 2 ? 2 : 1))
    expect(calls[i].conversation.message).not.toContain('Plan an exhibition.')
    expect(calls[i].conversation.message).not.toContain('Proposal ' + (i - 1))
  }
  await page.evaluate(id => (window as unknown as RoomWindow).__eido.getState().setCardText(id, 'Only 12 visitors.'), venue)
  await send(card, '@all Update the plan.')
  await expect(answers).toHaveCount(6)
  const edited = (await requests(page)).slice(4)
  expect(edited.map(r => r.harness)).toEqual(['codex', 'claude-code'])
  for (const call of edited) {
    expect(call.conversation.message).toContain('12 visitors')
    expect(call.conversation.message).not.toContain('28 visitors')
  }
  await card.locator('.ask-face').last().getByRole('button', { name: /^Remove / }).click()
  await expect(folderButton(page)).toContainText('Studio')
  await expect(card.getByRole('button', { name: 'Mention' })).toHaveCount(0)
})

test('private AI wires using the same model have separate sessions and private instructions', async ({ page }) => {
  const card = await createBoard(page)
  await connect(page, 'First', 'Prefer cobalt.', true)
  await connect(page, 'Second', 'Prefer amber.', true)
  await send(card, '@all Choose a colour palette.')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(3)
  const calls = await requests(page)
  expect(calls.map(r => r.harness)).toEqual(['codex', 'codex', 'codex'])
  expect(new Set(calls.map(r => r.conversation.key)).size).toBe(3)
  const cobalt = calls.find(r => r.conversation.message.includes('cobalt'))
  const amber = calls.find(r => r.conversation.message.includes('amber'))
  expect(cobalt).toBeDefined()
  expect(amber).toBeDefined()
  expect(JSON.stringify(cobalt)).not.toContain('amber')
  expect(JSON.stringify(amber)).not.toContain('cobalt')
  expect(JSON.stringify(calls.filter(r => r !== cobalt && r !== amber))).not.toMatch(/cobalt|amber/)
  await expect(card.locator('.ask-thread')).not.toContainText(/cobalt|amber/)
})

test('every AI joins and leaves the same way, and nobody else moves', async ({ page }) => {
  const card = await createBoard(page, 2)
  await wireCards(page, ['horse'], 900)
  await page.evaluate(() => (window as unknown as RoomWindow).__eido.setState(state => ({
    cards: state.cards.flatMap(c => c.id === 'ask-1' ? [] : [c.id === 'ask-0' ? { ...c, size: { width: 620, height: 560 } } : c]),
  })))
  const faces = card.locator('.ask-face')
  await expect(faces).toHaveCount(2)
  const colour = () => faces.evaluateAll(all => Object.fromEntries(all.map(f => [
    f.querySelector('button')!.getAttribute('aria-label'), (f as HTMLElement).style.getPropertyValue('--card-header-color')])))
  const before = await colour()
  await addClaude(card, page)
  await expect(faces).toHaveCount(3)
  expect(await colour()).toMatchObject(before)
  await expect(card.getByRole('button', { name: /^Remove / })).toHaveCount(3)
  await send(card, '@all draft')
  await expect(card.getByRole('button', { name: /is working/ })).toHaveCount(3)
  await faces.first().hover()
  await faces.first().getByRole('button', { name: /^Remove / }).click()
  await expect(faces).toHaveCount(2)
  await expect(card.getByRole('button', { name: /is working/ })).toHaveCount(2)
  await page.evaluate(() => (window as unknown as RoomWindow).complete())
  await expect(card.locator('.ask-answer-prose')).toHaveCount(2)
  await expect(card.locator('.card-run-callout')).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as RoomWindow).__eido.getState().connections.map(c => [c.id, !!c.meta?.aiParticipant])))
    .toEqual([['w-horse', false]])
  await faces.first().hover()
  await faces.first().getByRole('button', { name: /^Remove / }).click()
  await expect(faces).toHaveCount(0)
  await expect(card.locator('.ask-composer-model')).toBeVisible()
})

test('a Card that answers alone still shows who it is and can be removed', async ({ page }) => {
  const card = await createBoard(page)
  await wireCards(page, ['horse'])
  const faces = card.locator('.ask-face')
  await faces.last().hover()
  await faces.last().getByRole('button', { name: /^Remove / }).click()
  await expect(faces).toHaveCount(1)
  await expect(card.locator('.ask-composer-model')).toHaveCount(0)
  await send(card, 'Hello there')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(1)
  expect(JSON.stringify((await requests(page))[0])).toContain('Youre a horse')
  await faces.first().hover()
  await faces.first().getByRole('button', { name: /^Remove / }).click()
  await expect(faces).toHaveCount(0)
  await expect(card.locator('.ask-composer-model')).toBeVisible()
})

test('a Mod added from a Note reaches the AI that Note became, and no other', async ({ page }) => {
  const card = await createBoard(page)
  await wireCards(page, ['horse'])
  const note = page.locator('.react-flow__node[data-id="horse"]')
  await note.hover()
  await note.getByRole('button', { name: 'Add mod' }).click()
  await page.getByRole('menu').getByRole('menuitem').first().click()
  const mod = await page.evaluate(() => {
    const { cards, connections } = (window as unknown as RoomWindow).__eido.getState()
    const wire = connections.find(c => c.role === 'modifies')
    return { to: wire?.to.cardId, title: cards.find(c => c.id === wire?.from.cardId)?.modV2?.title }
  })
  expect(mod.to).toBe('horse')
  await send(card, '@all Hello')
  await expect(card.locator('.ask-answer-prose')).toHaveCount(2)
  const calls = await requests(page)
  const own = calls.filter(call => !JSON.stringify(call).includes('Youre a horse'))
  expect(own).toHaveLength(1)
  expect(JSON.stringify(calls.find(call => call !== own[0]))).toContain(mod.title)
  expect(JSON.stringify(own[0])).not.toContain(mod.title)
})
