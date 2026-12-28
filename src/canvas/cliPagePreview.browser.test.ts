import { expect, test, type Page } from '@playwright/test'
import type { CleanedCliPage } from './cliWorkDocuments'

test.use({ launchOptions: { args: ['--site-per-process'] } })

async function clean(page: Page, make: string) {
  return page.evaluate(async make => {
    const { cleanCliPage } = await import(/* @vite-ignore */ '/src/canvas/cleanCliPage.ts' as string) as typeof import('./cleanCliPage')
    const content = new Function('return ' + make)() as string
    let longest = 0
    let last = performance.now()
    const beat = setInterval(() => {
      const now = performance.now()
      longest = Math.max(longest, now - last)
      last = now
    }, 5)
    const start = performance.now()
    const result = await new Promise<CleanedCliPage | null>(resolve => { cleanCliPage({ kind: 'html', name: 'a.html', content }, resolve) })
    const took = performance.now() - start
    await new Promise(resolve => setTimeout(resolve, 50))
    clearInterval(beat)
    return { size: content.length, took, longest, html: result?.html ?? null, needsBrowser: result?.needsBrowser, ran: 'pageRan' in window, frames: document.querySelectorAll('iframe[sandbox="allow-scripts"]').length }
  }, make)
}

test.beforeEach(async ({ page }) => {
  await page.route('https://**', route => route.abort())
  await page.goto('/')
})

for (const [name, make] of Object.entries({
  '40,000 attributes': `'<b' + Array.from({ length: 40000 }, (_, i) => ' on' + i.toString(36)).join('') + '>'`,
  'open tags': `'<div>'.repeat(200000)`,
  'reopened formatting': `'<p>' + Array.from({ length: 5000 }, (_, i) => '<b id=' + i + '>').join('') + '<p>x'.repeat(50000)`,
  'text direction': `'<bdi>' + '<i></i>'.repeat(140000)`,
})) {
  test('the app keeps responding to a page with ' + name, async ({ page }) => {
    const result = await clean(page, make)
    expect(result.size).toBeLessThanOrEqual(1_000_000)
    expect(result.longest).toBeLessThan(500)
    if (name !== '40,000 attributes') expect(result.html === null).toBe(true)
    expect(result.frames).toBe(0)
  })
}

test('a small page that grows too large never reaches the app', async ({ page }) => {
  const result = await clean(page, `'<p>' + Array.from({ length: 50 }, (_, i) => '<b title="' + i + '语' + 'a'.repeat(4000) + '">').join('') + '<p>x'.repeat(1200)`)
  expect(result.size).toBeLessThan(210_000)
  expect(result.longest).toBeLessThan(500)
  expect(result.html === null).toBe(true)
})

test('a page that breaks the cleaning is refused at once', async ({ page }) => {
  const result = await clean(page, `'<form><input name="attributes"></form>'`)
  expect(result.html === null).toBe(true)
  expect(result.took).toBeLessThan(4_000)
})

test('normal pages still show and their scripts never run', async ({ page }) => {
  const report = await clean(page, `'<h1>Sales</h1><img src=x onerror="pageRan = 1"><script>pageRan = 1</script><svg><rect width="4"></rect></svg><img src="data:image/png;base64,' + 'iVBORw0K'.repeat(120000) + '"><p>End 😀</p>'`)
  expect(report.html).toContain('<rect width="4">')
  expect(report.html).toContain('iVBORw0K"')
  expect(report.html).toContain('<p>End 😀</p>')
  expect(report.html).not.toMatch(/<script|onerror/)
  expect(report.needsBrowser).toBe(true)
  expect(report.ran).toBe(false)
  const table = await clean(page, `'<table>' + '<tr><td class="n">1</td><td>2</td></tr>'.repeat(24000) + '</table>'`)
  expect(table.needsBrowser).toBe(false)
  expect(table.html?.match(/<tr>/g)).toHaveLength(24_000)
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
