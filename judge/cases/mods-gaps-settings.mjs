import { clearSelection, closedState, importBoard, openBoard, tracker } from '../lib/board.mjs'
import { closeSheet, modAt, openSheet, sheetSteps, spokenMods, walkHistory } from '../lib/mods-gaps.mjs'

const area = 'board'

async function guide(step) {
  await step('guide opened', () => step.press('AI guide'))
  const field = (sheet) => sheet.getByRole('textbox', { name: 'AI guide' })
  await step('guide written', async (sheet) => { await field(sheet).fill('Read <it> as a wish.\n\nNot a rule.'); await field(sheet).press('Control+Enter') })
  await step('guide blank', async (sheet) => { await field(sheet).fill('   '); await field(sheet).press('Control+Enter') })
  await step('guide again', async (sheet) => { await field(sheet).fill('Second guide'); await field(sheet).press('Tab') })
  await step('guide closed', () => step.press('AI guide'))
  await step('guide reset', () => step.press('Reset AI guide'))
}

async function names(step, first, second, tail = 'prompt') {
  await step('renamed', () => step.write(`${first} title`, 'nEw Name'))
  await step('renamed blank', () => step.write('New name title', '   '))
  await step('prompt written', () => step.prompt(`New name ${tail}`, 'Set {value} & keep {value}'))
  await step('renamed with a written prompt', () => step.write('New name title', 'Who? <b>'))
  await step('prompt without a value', () => step.prompt(`Who? <b> ${tail}`, 'No number here'))
  await step('prompt reset', () => step.press(`Reset Who? <b> ${tail}`))
  await step('same name as another', () => step.write('Who? <b> title', second))
}

async function moves(step, name, more = ['ArrowDown']) {
  await step(`${name} moved`, () => step.press(new RegExp(`^Move ${name}, `), ...more))
  await step(`${name} up`, () => step.press(new RegExp(`^Move ${name}, `), 'ArrowUp'))
  await step(`${name} at the top`, () => step.press(new RegExp(`^Move ${name}, `), 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp'))
}

const scripts = {
  async sliderStops(step, page) {
    await names(step, 'Warmth', 'Formality')
    await moves(step, 'Formality 2', ['ArrowDown', 'ArrowDown'])
    await step('stop renamed', () => step.write('Stop label at 50%', '  Half WAY '))
    await step('stop cleared', () => step.write('Stop label at 100%', '', 'Tab'))
    await step('fewer stops', () => step.press('Fewer stops', 'Enter', 'Space'))
    await step('fewest stops', () => step.press('Fewer stops', 'Enter'))
    await closeSheet(page)
    await openSheet(page, step.title)
    await step('stops back after closing', () => step.press('More stops', 'Enter', 'Enter', 'Enter'))
    await step('most stops', async (sheet) => { const more = sheet.getByRole('button', { name: 'More stops' }); while (await more.isEnabled()) await more.press('Enter') })
  },
  async dial(step) {
    await step('stops from smooth', () => step.press('More stops', 'Enter'))
    await step('a stop named', () => step.write('Stop label at 50%', 'middle'))
    await step('back to smooth', () => step.press('Fewer stops', 'Enter'))
    await step('stops again', () => step.press('More stops', 'Enter'))
    await moves(step, 'Humor')
  },
  async countPercent(step, page) {
    await names(step, 'Stories', 'Data')
    const scale = async (label, times) => { for (let turn = 0; turn < times; turn++) await step.press(label) }
    await step('scale down', () => scale('Lower scale max', 3))
    await step('scale up again', () => scale('Raise scale max', 3))
    await step('scale down to two', () => scale('Lower scale max', 6))
    await step('scale to ten', () => scale('Raise scale max', 8))
    await step('ratio by click', (sheet) => sheet.getByRole('radio', { name: 'Ratio' }).click())
    await step('number by keys', (sheet) => sheet.getByRole('radio', { name: 'Ratio' }).press('ArrowRight'))
    await step('ratio by keys', (sheet) => sheet.getByRole('radio', { name: 'Number' }).press('ArrowLeft'))
    await step('scale in ratio', () => scale('Lower scale max', 5))
    await step('home', (sheet) => sheet.getByRole('radio', { name: 'Ratio' }).press('Home'))
    await step('end', (sheet) => sheet.getByRole('radio', { name: 'Number' }).press('End'))
    await step('up', (sheet) => sheet.getByRole('radio', { name: 'Ratio' }).press('ArrowUp'))
    await step('down', (sheet) => sheet.getByRole('radio', { name: 'Percent' }).press('ArrowDown'))
    await step('other key', (sheet) => sheet.getByRole('radio', { name: 'Ratio' }).press('x'))
    await moves(step, 'Data 2')
  },
  async switches(step) {
    await names(step, 'Summary at the end', 'Footnotes')
    await moves(step, 'Stay calm!')
    await step('starter wording under a new name', () => step.write('Cite sources title', 'Quote people'))
    await step('starter wording under its own name again', () => step.write('Quote people title', 'cite sources'))
  },
  async filterThree(step) {
    await names(step, 'Length', 'Depth')
    await moves(step, 'Range')
    await step('fewer stops', () => step.press('Fewer stops', 'Enter', 'Enter'))
    await step('stop renamed', () => step.write('Stop label at 100%', 'the lot'))
    await step('smooth', () => step.press('Fewer stops', 'Enter'))
    await step('stops back', () => step.press('More stops', 'Enter', 'Enter', 'Enter', 'Enter'))
  },
  async mixerPhrases(step) {
    await step('overall prompt', () => step.prompt('Overall prompt', 'Mix it as {value}.'))
    await step('overall reset', () => step.press('Reset overall prompt'))
    await step('value put back', () => step.press(/^Insert 47% into/))
    await names(step, 'Calm', 'Loud', 'phrase')
    await moves(step, 'Odd {value}'.replace(/[{}]/g, '\\$&'))
  },
  async padNamed(step) {
    await step('low end cleared', () => step.write('X low end', ''))
    await step('high end cleared', () => step.write('X high end', '', 'Tab'))
    await step('one end named', () => step.write('X high end', ' hot '))
    await step('both ends named', () => step.write('X low end', 'ice'))
    await step('y renamed', () => step.write('Y Depth title', 'Reach'))
    await step('prompt written', () => step.prompt('Warmth prompt', 'Sit {value}'))
    await step('swapped', () => step.press(/^Move Warmth, /, 'ArrowDown'))
    await step('swapped back', () => step.press(/^Move Warmth, /, 'ArrowUp'))
    await step('grid stops from uneven', () => step.press('More grid stops', 'Enter'))
    await step('grid stops up', () => step.press('More grid stops', 'Enter', 'Enter', 'Enter'))
    await step('grid stops down', () => step.press('Fewer grid stops', 'Enter', 'Enter', 'Enter', 'Enter'))
    await step('prompt reset', () => step.press('Reset Warmth prompt'))
  },
  async selectOwn(step) {
    await names(step, 'Client', 'Founder')
    await step('picked option renamed', () => step.write('Teammate title', 'Peer'))
    await moves(step, 'Peer')
  },
  async orderTurned(step) {
    await step('overall prompt', () => step.prompt('Overall prompt', 'Rank {value} strictly'))
    await names(step, 'Clarity', 'Brevity', 'phrase')
    await moves(step, 'Depth')
    await step('overall reset', () => step.press('Reset overall prompt'))
  },
  async radar(step) {
    await names(step, 'Warmth', 'Detail', 'phrase')
    await step('value put back', () => step.press(/^Insert 0% into/))
    await moves(step, 'Pace')
    await step('rings', () => step.press('More snap rings', 'Enter', 'Enter', 'Enter'))
    await step('fewer rings', () => step.press('Fewer snap rings', 'Enter', 'Enter', 'Enter'))
  },
  async matrixNamed(step) {
    await step('level renamed', () => step.write('Level 2 name', ' Very '))
    await step('empty level renamed', () => step.write('Level 0 name, empty cells', ''))
    await step('fewest levels', () => step.press('Fewer levels', 'Enter'))
    await step('levels back', () => step.press('More levels', 'Enter', 'Enter', 'Enter'))
    await step('top level cleared', () => step.write('Level 4 name', 'x'))
    await step('row renamed', () => step.write('Row Warmth title', 'Heat'))
    await step('column renamed', () => step.write('Column Intro title', 'Start', 'Tab'))
    await step('row blank', () => step.write('Row Detail title', ' '))
    await step('row moved', () => step.press(/^Move row Heat, /, 'ArrowDown'))
    await step('row moved past the end', () => step.press(/^Move row Heat, /, 'ArrowDown', 'ArrowDown'))
    await step('column moved', () => step.press(/^Move column Close, /, 'ArrowUp'))
    await step('column at the top', () => step.press(/^Move column Close, /, 'ArrowUp'))
  },
}

const settingsCase = (id, names, withGuide) => ({
  id, area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Sheets', { cards: names.map((name, index) => modAt(`m${index}`, (index % 3) * 420, Math.floor(index / 3) * 520, spokenMods[name])) })
    await save()
    for (const name of names) {
      const { title } = spokenMods[name]
      await openSheet(page, title)
      const step = sheetSteps(page, record, title)
      await step('opened')
      await scripts[name](step, page)
      if (withGuide.includes(name)) await guide(step)
      await closeSheet(page)
      await clearSelection(page)
      await save(`${title} saved`)
    }
    await walkHistory(page, record, 'all')
    await save('after undo and redo')
    await world.close()
    record('closed', closedState(world))
  },
})

export default [
  settingsCase('mods-settings-values', ['sliderStops', 'dial', 'countPercent', 'switches', 'filterThree'], ['countPercent']),
  settingsCase('mods-settings-shapes', ['mixerPhrases', 'padNamed', 'selectOwn', 'orderTurned', 'radar', 'matrixNamed'], ['mixerPhrases']),
]
