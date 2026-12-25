import { closedState, importBoard, openBoard, tracker } from '../lib/board.mjs'
import { big, changeOutside, closeSheet, compose, mixer, modAt, openSheet, select, slider, walkHistory, wording } from '../lib/mods-gaps.mjs'

const area = 'board'
const board = [
  slider('SLIDER', 0, [], [['WARMTH', 62], ['PACE', 35, 'Keep the pace at {value}, never over {value}.']]),
  mixer('MIXER', [['CALM', 60, 'calm at {value}, please.'], ['LOUD', 40, 'loud']]),
  select('SELECT', 0, [['FOUNDER', 'Write for a founder.'], ['CLIENT']]),
]

async function start(world, record, name) {
  const page = await openBoard(world, big)
  const save = tracker(world, record)
  await importBoard(world, page, name, { cards: board.map((mod, index) => modAt(`m${index}`, index * 340, 0, mod)) })
  await save()
  return { page, save }
}
async function finish(world, record, page) {
  await walkHistory(page, record, 'wording')
  await world.close()
  record('closed', closedState(world))
}
const pillOf = (editor, nth = 0) => editor.locator('.mod-token').nth(nth)
const mime = 'text/plain'

export default [{
  id: 'mods-wording-keys', area,
  async run(world, record) {
    const { page, save } = await start(world, record, 'Keys')
    await openSheet(page, 'SLIDER')
    let step = wording(page, record, 'SLIDER', 'Pace prompt')
    const { keys, fresh } = step
    await step('opened', (editor) => editor.click())
    await step('one Backspace after the last value', () => keys('End', 'ArrowLeft', 'Backspace'))
    await step('another key', () => keys('ArrowLeft'))
    await step('Backspace, then a press elsewhere', async () => { await keys('End', 'ArrowLeft', 'Backspace'); await page.getByRole('dialog', { name: 'Mod settings' }).getByRole('heading', { name: 'Prompts' }).click() })
    await step('Backspace twice', async (editor) => { await editor.click(); await keys('End', 'ArrowLeft', 'Backspace', 'Backspace') })
    await step('Delete once', () => keys('Home', ...Array(17).fill('ArrowRight'), 'Delete'))
    await step('Delete twice', () => keys('Delete'))
    await step('Backspace with nothing before', () => keys('Home', 'Backspace'))
    await step('Tab to the value', () => keys('End', 'Tab'))
    await step('value put back with a key', () => keys('Enter'))
    await step('local undo', () => keys('Control+z'))
    await step('local undo again', () => keys('Control+z', 'Control+z'))
    await step('local redo', () => keys('Control+Shift+z'))
    await step('local redo again', () => keys('Control+y', 'Control+y', 'Control+y'))
    await step('kept with Enter', () => keys('Enter'))
    await save('Pace saved')

    await step('typed slowly', async (editor) => {
      await editor.click()
      await keys('End')
      await page.keyboard.type(' One')
      await world.advance(1)
      await page.keyboard.type(' two')
      await world.advance(1)
      await keys('Backspace', 'Backspace')
    })
    for (const turn of [1, 2, 3, 4, 5, 6, 7, 8]) await step(`typing undone ${turn}`, () => keys('Control+z'))
    for (const turn of [1, 2, 3, 4]) await step(`typing redone ${turn}`, () => keys('Control+y'))
    await step('typed after an undo', async () => { await keys('Control+z'); await page.keyboard.type('!'); await keys('Control+y') })
    await step('slot typed', () => page.keyboard.type(' and {value} more'))
    await step('slot undone', () => keys('Control+z', 'Control+z'))
    await step('words back', () => fresh('Go {value}{value} now {value}'))
    await step('word deleted back to a value', () => keys('ArrowLeft', 'ArrowLeft', 'Control+Backspace', 'Control+Backspace', 'Control+Backspace'))
    await step('word deleted forward to a value', () => keys('Home', 'Control+Delete', 'Control+Delete', 'Control+Delete'))
    await step('word deleted in plain words', async () => { await fresh('one two three'); await keys('Control+Backspace') })
    await step('word deleted across a value', async () => { await fresh('ab{value}cd'); await keys('Control+Backspace'); })
    await step('word deleted forward across a value', async () => { await fresh('ab{value}cd'); await keys('Home', 'Control+Delete') })
    await step('selection over a value replaced', async () => { await fresh('from {value} to there'); await keys('Home', ...Array(4).fill('ArrowRight'), ...Array(3).fill('Shift+ArrowRight')); await page.keyboard.type('X') })
    await step('selection deleted', async () => { await fresh('from {value} to there'); await keys('Home', ...Array(4).fill('Shift+ArrowRight'), 'Delete') })
    await step('all deleted', () => keys('Control+a', 'Delete'))
    await step('typed over the automatic words', () => page.keyboard.type('Zed'))
    await step('deleted letter by letter', () => keys('Backspace', 'Backspace', 'Backspace'))
    await step('back to the saved words', () => keys('Control+z'))
    await step('line keys', async () => { await fresh('no {value} lines'); await keys('Shift+Enter') })
    await save('line keys saved')
    await step('bold and italic', async (editor) => { await editor.click(); await keys('Control+a', 'Control+b', 'Control+i', 'Control+u') })
    await step('left by Tab', async () => { await fresh('only words'); await keys('Tab', 'Tab') })
    await save('Tab saved')
    await step('value put back by a click', async (editor) => { await editor.click(); await keys('Home', ...Array(4).fill('ArrowRight')); await page.getByRole('button', { name: /^Insert .* into Pace prompt/ }).click() })
    await step('value put back inside a word', async () => { await fresh('wordword(word)'); await keys('Home', ...Array(4).fill('ArrowRight')); await page.getByRole('button', { name: /^Insert .* into Pace prompt/ }).click() })
    await step('value put back after a mark', async () => { await fresh('wordword(word)'); await keys('Home', ...Array(9).fill('ArrowRight')); await page.getByRole('button', { name: /^Insert .* into Pace prompt/ }).click() })
    await step('words from other languages', () => fresh('Zażółć 日本語 {value} 👩‍👩‍👧 é'))
    await step('emoji deleted', () => keys('ArrowLeft', 'ArrowLeft', 'Backspace'))
    await step('kept', () => keys('Enter'))
    await closeSheet(page)
    await save('SLIDER saved')
    await openSheet(page, 'SELECT')
    step = wording(page, record, 'SELECT', 'Founder prompt')
    await step('slot typed as words', async (editor) => { await editor.click(); await keys('Control+a'); await page.keyboard.type('Say {value}') })
    await step('all deleted', () => keys('Control+a', 'Backspace'))
    await step('kept', () => keys('Enter'))
    await closeSheet(page)
    await openSheet(page, 'MIXER')
    step = wording(page, record, 'MIXER', 'Calm phrase')
    await step('value removed', async (editor) => { await editor.click(); await keys('Home', ...Array(8).fill('ArrowRight'), 'Delete', 'Delete') })
    await step('typed around', async () => { await page.keyboard.type('now'); await keys('Tab', 'Enter') })
    await step('left', () => keys('Enter'))
    await closeSheet(page)
    await save('others saved')
    await finish(world, record, page)
  },
}, {
  id: 'mods-wording-hands', area,
  async run(world, record) {
    const { page, save } = await start(world, record, 'Hands')
    await openSheet(page, 'SLIDER')
    const step = wording(page, record, 'SLIDER', 'Pace prompt')
    const { keys, fresh } = step
    const tell = (kind) => page.evaluate((name) => { document.execCommand(name) }, kind)
    const clip = async () => record(`clipboard ${clip.turn = (clip.turn ?? 0) + 1}`, await world.clipboard())
    await step('left side of a value pressed', async (editor) => { const { height } = await pillOf(editor).boundingBox(); await pillOf(editor).click({ position: { x: 2, y: height / 2 } }) })
    await step('right side of a value pressed', async (editor) => { const { width, height } = await pillOf(editor, 1).boundingBox(); await pillOf(editor, 1).click({ position: { x: width - 2, y: height / 2 } }) })
    await step('typed beside the value', () => page.keyboard.type('Q'))
    await step('copied', () => keys('Control+a').then(() => tell('copy')))
    await clip()
    await step('nothing selected', async () => { await keys('End'); await tell('copy'); await tell('cut') })
    await clip()
    await step('cut', async () => { await keys('Home', ...Array(5).fill('Shift+ArrowRight')); await tell('cut') })
    await clip()
    await step('cut undone', () => keys('Control+z'))
    const paste = async (value) => { await world.setClipboard({ type: mime, value }); await tell('paste') }
    await step('pasted lines', async () => { await keys('End'); await paste('first\r\nsecond\n\n\tthird\u2028end') })
    await step('pasted a slot', async () => { await keys('Home'); await paste('{value} first, ') })
    await step('pasted over everything', async () => { await keys('Control+a'); await paste('<b>Only</b> &amp; {value}') })
    await step('pasted nothing', async () => { await paste('') })
    await step('pasted only a picture', async () => { await world.setClipboard({ type: 'text/html', value: '<b>rich</b>' }); await tell('paste') })
    await step('kept', () => keys('Enter'))
    await save('pasted')

    const drop = async (from, to, end = () => page.mouse.up()) => {
      const a = await from.boundingBox()
      await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
      await page.mouse.down()
      await page.mouse.move(a.x + a.width / 2 + 6, a.y + a.height / 2, { steps: 2 })
      const place = typeof to === 'function' ? await to() : to
      await page.mouse.move(place.x, place.y, { steps: 4 })
      await end()
      await world.advance(1)
    }
    const spotIn = (editor, words) => async () => editor.evaluate((prose, text) => {
      for (const node of prose.childNodes) {
        const at = node.nodeType === 3 ? node.data.indexOf(text) : -1
        if (at < 0) continue
        const range = document.createRange()
        range.setStart(node, at)
        range.setEnd(node, at + 1)
        const { left, top, height } = range.getBoundingClientRect()
        return { x: left + 1, y: top + height / 2 }
      }
      throw new Error(`No ${text}`)
    }, words)
    await step('drag prepared', () => fresh('Aim (for) {value} today, or {value}.'))
    await step('value dragged back', (editor) => drop(pillOf(editor), spotIn(editor, 'for')))
    await step('value dragged ahead', (editor) => drop(pillOf(editor), spotIn(editor, 'or ')))
    await step('value held over the words', (editor) => drop(pillOf(editor), spotIn(editor, 'today'), async () => undefined))
    await step('value let go there', () => page.mouse.up())
    await step('value dropped where it was', (editor) => drop(pillOf(editor), async () => { const { x, y, height } = await pillOf(editor).boundingBox(); return { x: x + 1, y: y + height / 2 } }))
    await step('value dropped on another value', (editor) => drop(pillOf(editor), async () => { const { x, y, width, height } = await pillOf(editor, 1).boundingBox(); return { x: x + width - 2, y: y + height / 2 } }))
    await step('value dropped outside', (editor) => drop(pillOf(editor), { x: 1300, y: 1150 }))
    await step('value drag escaped', (editor) => drop(pillOf(editor), spotIn(editor, 'today'), async () => { await keys('Escape'); await page.mouse.up() }))
    await step('drag undone', async (editor) => { await editor.click(); await keys('Control+z') })
    await step('words dragged', async (editor) => { await editor.dblclick({ position: { x: 14, y: 14 } }); await drop(editor, spotIn(editor, 'today')) })
    await step('kept after the drags', async (editor) => { await editor.click(); await keys('Enter') })
    await save('dragged')

    await step('composing', async (editor) => { await editor.click(); await keys('End'); await compose(page, 'に'); await compose(page, 'にほ') })
    await step('composed', () => page.keyboard.insertText('日本'))
    await step('composition undone', () => keys('Control+z'))
    await step('composition thrown away', async () => { await compose(page, 'か'); await compose(page, '') })
    await step('composing over a value', async () => { await keys('Control+a'); await compose(page, 'ぜんぶ'); await page.keyboard.insertText('全部') })
    await step('value changed while composing', async () => { await compose(page, ' ま'); await changeOutside(world, 'while-composing', 'SLIDER', (mod) => { mod.state.items[1].v = 80 }) })
    await step('composed after the change', () => page.keyboard.insertText(' また'))
    await step('composing as focus leaves', async (editor) => { await compose(page, ' おわり'); await editor.evaluate((prose) => prose.blur()) })
    await save('composed')
    await step('composing as the sheet closes', async (editor) => { await editor.click(); await keys('End'); await compose(page, ' さい') })
    await step('Escape while composing', () => keys('Escape'))
    await page.mouse.click(1300, 1150)
    await save('closed while composing')
    await openSheet(page, 'SLIDER')
    await step('opened again')

    await step('changed outside while typing', async () => { await fresh('Half {value} done'); await changeOutside(world, 'while-typing', 'SLIDER', (mod) => { mod.state.items[1].v = 5; mod.state.items[1].frame = 'Written outside {value}' }) })
    await step('kept over the outside words', () => keys('Enter'))
    await step('changed outside while resting', async (editor) => { await editor.click(); await changeOutside(world, 'while-resting', 'SLIDER', (mod) => { mod.state.items[1].frame = 'Fresh {value} from outside' }) })
    await step('left after resting', () => keys('Enter'))
    await step('reset while typing', async () => { await fresh('Never {value} saved'); await page.getByRole('button', { name: 'Reset Pace prompt' }).click() })
    await step('typed the automatic words', async () => { await fresh('Pace: {value}.'); await keys('Enter') })
    await closeSheet(page)
    await save('SLIDER saved')
    await finish(world, record, page)
  },
}]
