import { expect, test, type Page } from '@playwright/test'
import { activateAndRequireExactReadyMarkdownEditor } from '../performance/richCardEditorReadiness'

type NoteCard = { id: string; blocks: Array<{ text: string }> }

type DevWindow = Window & typeof globalThis & {
  __eido: {
    getState: () => { hydrated: boolean; cards: NoteCard[] }
    setState: (state: unknown) => void
  }
}

const noteSelector = '.react-flow__node-note[data-id="unsafe-link-note"]'

async function openNote(page: Page, text: string) {
  await page.goto('/')
  await page.waitForFunction(() => (
    Boolean((window as unknown as Partial<DevWindow>).__eido?.getState().hydrated)
  ))
  await page.evaluate((markdown) => {
    (window as unknown as DevWindow).__eido.setState({
      cards: [{
        id: 'unsafe-link-note',
        kind: 'note',
        title: 'Links',
        blocks: [{ id: 'unsafe-link-block', text: markdown }],
        position: { x: 120, y: 100 },
        size: { width: 460, height: 300 },
      }],
      connections: [],
      selection: null,
      selectedCardIds: [],
      undoStack: [],
      redoStack: [],
      activeTool: 'select',
    })
  }, text)
  const { editor } = await activateAndRequireExactReadyMarkdownEditor(
    page,
    noteSelector,
    () => page.locator(`${noteSelector} .note-render`).click({ position: { x: 4, y: 8 } }),
  )
  return editor
}

const waysOutOfACell = [
  { place: 'first cell', cell: 2, keys: ['ArrowRight'] },
  { place: 'first cell', cell: 2, keys: ['ArrowDown'] },
  { place: 'first cell', cell: 2, keys: ['Home', 'ArrowLeft'] },
  { place: 'last cell', cell: 5, keys: ['Home', 'ArrowLeft'] },
]

for (const link of ['[c](data:x "t")', '[a [n] b](data:x)']) {
  for (const { place, cell, keys } of waysOutOfACell) {
    test(`${keys.join(' and ')} in the ${place} with ${link} keeps the focus in the Note`, async ({ page }) => {
      const texts = ['A', 'B', 'one', 'two', 'three', 'four']
      texts[cell] = link
      const row = (start: number) => `| ${texts[start]} | ${texts[start + 1]} |`
      const editor = await openNote(page, `Top\n\n${row(0)}\n| - | - |\n${row(2)}\n${row(4)}\n\nEnd`)
      const field = editor.locator(':is(td, th):not([data-tool-cell]) [contenteditable="true"]').nth(cell)
      await expect(field).toHaveText(link)
      const box = (await field.boundingBox())!
      await page.mouse.click(box.x + box.width - 3, box.y + box.height / 2)
      await expect(field).toBeFocused()

      for (const key of keys) await page.keyboard.press(key)
      await page.waitForTimeout(100)
      await page.keyboard.type('z')
      await page.keyboard.press('Delete')

      await expect.poll(() => page.evaluate(() => (
        Boolean(document.activeElement?.closest('.markdown-card-editor-content'))
      ))).toBe(true)
      const savedLetters = () => page.evaluate(() => (
        (window as unknown as DevWindow).__eido.getState().cards
          .flatMap((card) => card.blocks.map((block) => block.text))
          .join('\n')
          .replace(/\\/g, '')
      ))
      await expect.poll(savedLetters).toContain('z')
      expect(await savedLetters()).toContain(link)
      await expect(editor.locator('a')).toHaveCount(0)
    })
  }
}
