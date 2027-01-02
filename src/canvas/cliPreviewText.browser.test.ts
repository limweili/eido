import { expect, test, type Page } from '@playwright/test'

async function show(page: Page, make: string) {
  return page.evaluate(async make => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const [{ CliPreviewText }, { createElement }, { createRoot }] = await Promise.all([
      load('/src/canvas/CliPreviewText.tsx'), load('/@id/react').then(module => module.default), load('/@id/react-dom/client').then(module => module.default),
    ])
    const text = new Function('return ' + make)() as string
    const box = () => {
      const node = document.createElement('div')
      node.className = 'cli-preview__body'
      node.style.cssText = 'position:fixed;inset:0 auto auto 0;width:420px;height:500px'
      document.body.append(node)
      return node
    }
    const pause = (time: number) => new Promise(resolve => setTimeout(resolve, time))
    let longest = 0
    let last = performance.now()
    const beat = setInterval(() => {
      const now = performance.now()
      longest = Math.max(longest, now - last)
      last = now
    }, 5)
    const body = box()
    createRoot(body).render(createElement(CliPreviewText, { text, code: true }))
    await pause(200)
    const height = body.scrollHeight
    for (const part of [0.5, 1]) {
      body.scrollTop = body.scrollHeight * part
      await pause(100)
    }
    clearInterval(beat)
    if (text.length > 300_000) return { longest, height }
    const copy = (node: Element) => {
      getSelection()!.selectAllChildren(node.querySelector('pre')!)
      return getSelection()!.toString()
    }
    const whole = box()
    whole.innerHTML = '<pre class="cli-preview__text cli-preview__text--code t-prose-s"></pre>'
    whole.firstElementChild!.textContent = text
    const [first, second] = [...body.querySelectorAll('pre > span')].map(piece => piece.getBoundingClientRect())
    return { longest, height, gap: second && second.top - first.bottom, copied: copy(body) === copy(whole), wholeHeight: whole.scrollHeight }
  }, make)
}

async function showWithFontsReady(page: Page, make: string) {
  const first = await show(page, make)
  return first.longest < 500 ? first : show(page, make)
}

test.beforeEach(async ({ page }) => {
  await page.route('https://**', route => route.abort())
  await page.goto('/')
})

for (const [name, make] of Object.entries({
  'mixed directions on one line': `'אa'.repeat(500000)`,
  'mixed directions on short lines': `('אa'.repeat(39) + '\\n').repeat(12600)`,
  'direction marks': `'\\u2067a\\u2069'.repeat(333000)`,
  'Chinese and Latin letters': `'a语'.repeat(500000)`,
  'Hindi letters': `'क्षि'.repeat(250000)`,
  'Arabic letters': `'ب'.repeat(1000000)`,
  'line ends only': `'\\n'.repeat(1000000)`,
  'one plain line': `'{"total":1},'.repeat(83000)`,
  'tabs on one line': `'a\\t'.repeat(500000)`,
  'accents and quotes on one line': `'{"a":"é–“'.repeat(110000)`,
  'short plain lines': `'a\\n'.repeat(500000)`,
  'accented letters': `'aéßłĳ'.repeat(200000)`,
  'letters from every script': `Array.from({ length: 1000000 }, (_, i) => String.fromCharCode(0x250 + i % 0xd000)).join('')`,
})) {
  test('the app keeps responding to 1 MB of ' + name, async ({ page }) => {
    const result = await showWithFontsReady(page, make)
    expect(result.height).toBeGreaterThan(10_000)
    expect(result.longest).toBeLessThan(500)
  })
}

for (const [name, start] of Object.entries({ 'Samaritan and Mandaic': 0x800, 'Limbu and Tai Le': 0x1900 })) {
  test('the app keeps responding to mixed letters of ' + name + ', which have no fast font', async ({ page }) => {
    const plain = await show(page, code + '.repeat(7000)')
    const letters = `Array.from({ length: 180000 }, (_, i) => String.fromCharCode(${start} + i * 37 % 128) + (i % 8 ? '' : ' ')).join('')`
    expect((await showWithFontsReady(page, letters + ` + 'word '.repeat(25000)`)).longest).toBeLessThan(plain.longest * 15)
  })
}

const code = `'export function total(rows: number[]) {\\n\\treturn rows.reduce((sum, row) => sum + row, 0) // a line that is long enough to wrap in a narrow panel\\n}\\n\\n'`

for (const [name, make] of Object.entries({
  'a code file': code + '.repeat(330)',
  'a mixed letter': `'שלום abc, 123.\\r\\n\\n  Regards\\n'.repeat(300) + 'end'`,
})) {
  test(name + ' looks and copies as one text', async ({ page }) => {
    const result = await show(page, make)
    expect(result.copied).toBe(true)
    expect(result.height).toBe(result.wholeHeight)
  })
}

for (const [name, make] of Object.entries({
  'long Hindi words': `'क्षि'.repeat(5000)`,
  'Hindi text': `'हिन्दी में abc '.repeat(22000)`,
  'Chinese and Latin letters': `'a语'.repeat(75000)`,
  'short lines': `'a\\n'.repeat(199000)`,
})) {
  test('a file just below the limit is not much slower than plain code: ' + name, async ({ page }) => {
    const plain = await show(page, code + '.repeat(7000)')
    expect((await showWithFontsReady(page, make)).longest).toBeLessThan(plain.longest * 6)
  })
}

for (const [name, make] of Object.entries({
  'a long code file, also the part that is not drawn yet': code + '.repeat(1700)',
  'one line that is longer than a piece': `'word 语 '.repeat(3000) + 'end'`,
  'a long Hindi file': `'हिन्दी में abc\\n'.repeat(4000) + 'क'.repeat(20001)`,
})) {
  test('copies in full: ' + name, async ({ page }) => {
    const result = await show(page, make)
    expect(result.copied).toBe(true)
    expect(result.gap).toBe(0)
  })
}

async function openPanel(page: Page) {
  await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path)
    const [{ CliWork }, { OverlayProvider }, { createElement }, { createRoot }] = await Promise.all([
      load('/src/canvas/CliWork.tsx'), load('/src/ui/overlays/index.ts'), load('/@id/react').then(module => module.default), load('/@id/react-dom/client').then(module => module.default),
    ])
    const code = Array.from({ length: 2500 }, (_, i) => `  const value${i} = rows.reduce((sum, row) => sum + row, ${i}) // यह एक छोटी टिप्पणी है and it is long enough to wrap\n`).join('') + 'क'.repeat(20_001) + '\n'
    const chinese = 'क'.repeat(20_001) + '\n' + ('语言'.repeat(40) + '\n').repeat(1300)
    const root = document.body.appendChild(document.createElement('div'))
    root.id = 'answer'
    root.style.cssText = 'position:fixed;inset:0 auto auto 0;z-index:9999;width:300px;background:white'
    createRoot(root).render(createElement(OverlayProvider, null, createElement(CliWork, { workKey: 'long', text: '```ts\n' + code + '```\n\n```ts\n' + chinese + '```\n' })))
  })
  await page.getByRole('button', { name: 'Code 1' }).click()
  await page.locator('#answer').evaluate(node => { node.style.zIndex = '-1' })
  const body = page.getByLabel('File contents')
  const settle = () => page.waitForTimeout(400)
  return {
    body, settle,
    open: async (name: string) => {
      await page.getByRole('tab', { name }).click()
      await settle()
    },
    line: () => body.evaluate(node => {
      const { left, top } = node.getBoundingClientRect()
      const range = document.caretRangeFromPoint(left + 60, top + 30)!
      const text = range.startContainer.textContent!
      return text.slice(text.lastIndexOf('\n', range.startOffset) + 1).split('\n')[0]
    }),
    toPiece: async (index: number, top: number) => {
      for (let i = 0; i < 3; i++) {
        await body.evaluate((node, [index, top]) => {
          node.scrollTop += node.querySelectorAll('pre > span')[index].getBoundingClientRect().top - node.getBoundingClientRect().top - top
        }, [index, top])
        await page.waitForTimeout(100)
      }
    },
    selected: () => page.evaluate(() => getSelection()!.getRangeAt(0).toString().trim()),
    selectedPieces: () => body.evaluate(node => [...node.querySelectorAll('pre > span')].filter(piece => getSelection()!.getRangeAt(0).intersectsNode(piece)).length),
    copied: async () => {
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
      await page.keyboard.press('Control+c')
      return page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r/g, '').trim())
    },
    fromEnd: () => body.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop),
  }
}

test('a long file keeps the line that was read after a jump', async ({ page }) => {
  const { body, settle, open, line } = await openPanel(page)
  await settle()
  for (const part of [0.6, 0.3]) {
    await body.evaluate((node, part) => { node.scrollTop = node.scrollHeight * part }, part)
    await settle()
    const read = await line()
    expect(read).toContain('const value')
    for (let visit = 0; visit < 2; visit++) {
      await open('Code 2')
      await open('Code 1')
      expect(await line()).toBe(read)
    }
  }
})

for (const width of [420, 1280]) {
  test('End reaches the end of a long Chinese file and stays there in a window of ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 })
    const { body, settle, open, fromEnd } = await openPanel(page)
    await open('Code 2')
    await body.press('End')
    await settle()
    expect(await fromEnd()).toBeLessThanOrEqual(2)
    await open('Code 1')
    await open('Code 2')
    expect(await fromEnd()).toBeLessThanOrEqual(2)
    await body.press('PageUp')
    await settle()
    expect(await fromEnd()).toBeGreaterThan(100)
  })
}

test('one drag that slips back over a piece copies all that is selected', async ({ page }) => {
  const { body, settle, toPiece, selected, selectedPieces, copied } = await openPanel(page)
  await settle()
  await toPiece(9, 200)
  const { x, y, height } = (await body.boundingBox())!
  await page.mouse.move(x + 90, y + 230)
  await page.mouse.down()
  await page.mouse.move(x + 90, y + 150, { steps: 4 })
  await page.waitForTimeout(60)
  expect(await selectedPieces()).toBe(2)
  await page.mouse.move(x + 90, y + 300, { steps: 4 })
  await page.mouse.move(x + 100, y + height + 15, { steps: 4 })
  await page.waitForTimeout(1500)
  await page.mouse.move(x + 100, y + height - 40)
  await page.mouse.up()
  const text = await selected()
  expect(text.length).toBeGreaterThan(3_000)
  expect(await copied()).toBe(text)
})

test('text selected with clicks is copied and dragged out in full', async ({ page }) => {
  const { body, settle, toPiece, selected, copied } = await openPanel(page)
  await settle()
  const { x, y } = (await body.boundingBox())!
  for (const piece of [15, 2, 8]) {
    await toPiece(piece, 60)
    if (piece !== 15) await page.keyboard.down('Shift')
    await page.mouse.click(x + 90, y + 200)
    await page.keyboard.up('Shift')
  }
  await toPiece(15, 60)
  const text = await selected()
  expect(text.length).toBeGreaterThan(10_000)
  const dragged = page.evaluate(() => new Promise<string>(resolve => {
    document.addEventListener('dragstart', event => resolve(event.dataTransfer!.getData('text/plain').replace(/\r/g, '').trim()), { once: true })
  }))
  await page.mouse.move(x + 90, y + 100)
  await page.mouse.down()
  await page.mouse.move(x + 110, y + 104, { steps: 4 })
  expect(await dragged).toBe(text)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  expect(await copied()).toBe(text)
})

for (const parts of [[0.5], [0.3, 0.5, 0.7]]) {
  test('selecting past the top edge after a jump to ' + parts.join(', then ') + ', or all, keeps the view', async ({ page }) => {
    const { body, settle, line, selected } = await openPanel(page)
    await settle()
    const { x, y } = (await body.boundingBox())!
    const number = async () => Number(/value(\d+)/.exec(await line())![1])
    for (const part of parts) {
      await body.evaluate((node, part) => { node.scrollTop = node.scrollHeight * part }, part)
      await settle()
      const read = await number()
      await page.mouse.move(x + 90, y + 400)
      await page.mouse.down()
      await page.mouse.move(x + 90, y + 100, { steps: 4 })
      await page.mouse.move(x + 90, y - 15, { steps: 2 })
      await page.waitForTimeout(300)
      await page.mouse.move(x + 90, y + 100)
      await page.mouse.up()
      await settle()
      expect(Math.abs(await number() - read)).toBeLessThan(100)
      expect((await selected()).length).toBeLessThan(10_000)
    }
    await body.evaluate(node => { node.scrollTop = node.scrollHeight * 0.8 })
    await settle()
    const read = await number()
    await page.keyboard.press('Control+a')
    await settle()
    expect(await number()).toBe(read)
  })
}

test('selecting to the end or the start of a long file with the keyboard moves the view as in a short one', async ({ page }) => {
  const { body, settle, line, fromEnd } = await openPanel(page)
  await settle()
  const { x, y } = (await body.boundingBox())!
  const jumpAndSelect = async () => {
    await body.evaluate(node => { node.scrollTop = node.scrollHeight * 0.5 })
    await settle()
    await page.mouse.move(x + 190, y + 300)
    await page.mouse.down()
    await page.mouse.move(x + 90, y + 330, { steps: 3 })
    await page.mouse.up()
    await settle()
  }
  await jumpAndSelect()
  await page.keyboard.press('Control+Shift+End')
  await settle()
  expect(await fromEnd()).toBeLessThan(100)
  await jumpAndSelect()
  const read = await line()
  await page.keyboard.press('Control+Shift+Home')
  await settle()
  expect(await line()).toBe(read)
})

for (const [name, note] of Object.entries({ 'an ordinary': 'é', 'a long Hindi': 'यह एक छोटी टिप्पणी है ' })) {
  test('an open file in ' + name + ' text that grows keeps the lines that were read at its end', async ({ page }) => {
    await page.evaluate(async note => {
      const load = (path: string) => import(/* @vite-ignore */ path)
      const [{ CliWorkPreview }, { OverlayProvider }, { createElement }, { createRoot }] = await Promise.all([
        load('/src/canvas/CliWorkPreview.tsx'), load('/src/ui/overlays/index.ts'), load('/@id/react').then(module => module.default), load('/@id/react-dom/client').then(module => module.default),
      ])
      const panel = createRoot(document.body.appendChild(document.createElement('div')))
      const lines = (count: number) => Array.from({ length: count }, (_, i) => `line ${i} const value = rows.reduce((sum, row) => sum + row) ${note.repeat(1 + i % 5 * (i % 7))}\n`).join('')
      const show = (count: number) => panel.render(createElement(OverlayProvider, null, createElement(CliWorkPreview, {
        name: 'notes.txt', document: { kind: 'text', name: 'notes.txt', content: lines(count) }, loading: false, onClose() {}, onRetry() {},
      })))
      show(2000)
      document.addEventListener('grow', () => show(2100))
    }, note)
    const body = page.getByLabel('File contents')
    const place = () => body.evaluate(node => {
      const { left, top } = node.getBoundingClientRect()
      const range = document.caretRangeFromPoint(left + 40, top + 40)!
      const text = range.startContainer.textContent!
      return { line: text.slice(text.lastIndexOf('\n', range.startOffset - 1) + 1).split('\n')[0], fromEnd: node.scrollHeight - node.clientHeight - node.scrollTop }
    })
    await body.press('End')
    await page.waitForTimeout(400)
    const read = await place()
    expect(read.line).toContain('line 19')
    expect(read.fromEnd).toBeLessThanOrEqual(2)
    await page.evaluate(() => document.dispatchEvent(new Event('grow')))
    await page.waitForTimeout(400)
    const after = await place()
    expect(after.line).toBe(read.line)
    expect(after.fromEnd).toBeGreaterThan(1_000)
    await body.press('End')
    await page.waitForTimeout(400)
    expect((await place()).line).toContain('line 20')
  })
}
