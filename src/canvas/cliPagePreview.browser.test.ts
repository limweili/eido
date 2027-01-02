import { expect, test } from '@playwright/test'

test.use({ launchOptions: { args: ['--site-per-process'] } })

test.beforeEach(async ({ page }) => {
  await page.route('https://**', route => route.abort())
  await page.goto('/')
})

test('a page works like one in a browser, and cannot reach Eido', async ({ page }) => {
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const [{ CliWorkPreview }, { OverlayProvider }, { createElement }, { createRoot }] = await Promise.all([
      load('/src/canvas/CliWorkPreview.tsx'), load('/src/ui/overlays/index.ts'), load('/@id/react').then(module => module.default), load('/@id/react-dom/client').then(module => module.default),
    ])
    const content = `<!doctype html><button onclick="this.textContent = 'Pressed'">Press</button>
      <form onsubmit="event.preventDefault(); said.textContent = 'Hello ' + who.value"><input id="who" aria-label="Name"><button>Send</button></form>
      <p id="said"></p><details><summary>More</summary>Inside</details><p id="reach"></p>
      <script>try { reach.textContent = parent.document.title + 'open' } catch { reach.textContent = 'closed' }</script>`
    createRoot(document.body.appendChild(document.createElement('div'))).render(createElement(OverlayProvider, null, createElement(CliWorkPreview, {
      name: 'page.html', document: { kind: 'html', name: 'page.html', content }, loading: false, onRetry() {}, onClose() {},
    })))
  })
  const shown = page.frameLocator('.cli-preview__frame')
  await expect(async () => {
    await shown.getByRole('button', { name: 'Press' }).click()
    await expect(shown.getByRole('button', { name: 'Pressed' })).toBeVisible({ timeout: 500 })
  }).toPass()
  await shown.getByRole('textbox', { name: 'Name' }).fill('Ann')
  await shown.getByRole('button', { name: 'Send' }).click()
  await expect(shown.getByText('Hello Ann')).toBeVisible()
  await shown.getByText('More').click()
  await expect(shown.getByText('Inside')).toBeVisible()
  await expect(shown.getByText('closed')).toBeVisible()
  await page.getByRole('button', { name: 'View code' }).click()
  await expect(page.getByLabel('File contents')).toContainText('onsubmit')
  await page.getByRole('button', { name: 'Back to preview' }).click()
  await expect(shown.getByText('Hello Ann')).toBeVisible()
})

test('selecting text past the edge of the panel keeps it open', async ({ page }) => {
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const [{ CliWorkPreview }, { OverlayProvider }, { createElement, useState }, { createRoot }] = await Promise.all([
      load('/src/canvas/CliWorkPreview.tsx'), load('/src/ui/overlays/index.ts'), load('/@id/react').then(module => module.default), load('/@id/react-dom/client').then(module => module.default),
    ])
    const Panel = () => {
      const [open, setOpen] = useState(true)
      return open ? createElement(CliWorkPreview, {
        name: 'notes.txt', document: { kind: 'text', name: 'notes.txt', content: 'words to select\n'.repeat(60) },
        loading: false, onRetry() {}, onClose: () => setOpen(false),
      }) : null
    }
    createRoot(document.body.appendChild(document.createElement('div'))).render(createElement(OverlayProvider, null, createElement(Panel)))
  })
  const text = page.getByLabel('File contents')
  const { x, y } = (await text.boundingBox())!
  const outside = { x: x - 120, y: y + 200 }
  await page.mouse.move(x + 90, y + 100)
  await page.mouse.down()
  await page.mouse.move(outside.x, outside.y, { steps: 6 })
  await page.mouse.up()
  await expect(text).toBeVisible()
  expect(await page.evaluate(() => getSelection()!.toString())).toContain('words to select')
  await page.mouse.click(outside.x, outside.y)
  await expect(text).toBeHidden()
})
