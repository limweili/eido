import { writeFileSync } from 'node:fs'
import { boardFile, boards, cardAt, clearSelection, closeBoards, closedState, endState, importBoard, note, openBoard, pick, tracker, until } from '../lib/board.mjs'
import { faceValues, modAt, spokenMods } from '../lib/mods-gaps.mjs'

const area = 'board'
const REFUSED = "Couldn't import that Board. Try another file."
const kinds = {
  slider: 'sliderStops', dial: 'dial', count: 'countRatio', switch: 'switches', pad: 'padNamed', select: 'selectOwn', order: 'orderTurned', filter: 'filterThree', mixer: 'mixerRising', radar: 'radar', matrix: 'matrixNamed',
}
const parts = { select: 'options', filter: 'lanes', radar: 'axes' }
const hurt = {
  slider: (state) => { state.steps = 1; state.stops = [1]; state.items = [{ v: 140 }, 'gone'] },
  dial: (state) => { state.items = Array.from({ length: 14 }, (_, index) => ({ id: 'same', label: `D${index}`, v: -3 })) },
  count: (state) => { state.mode = 'share'; state.steps = 99; state.items[0].n = 2.6; state.items[1].frame = null },
  switch: (state) => { state.items[0].on = 'yes'; state.items[1].id = state.items[0].id; delete state.items[2].label },
  pad: (state) => { state.v = { x: 'far', y: 400 }; state.axes.x.steps = 1; delete state.axes.y },
  select: (state) => { state.picked = 9; state.options = [{ frame: 4 }] },
  order: (state) => { state.perm = [0, 0, 7, 'x']; delete state.frame },
  filter: (state) => { state.steps = 1; state.lanes = [{ mode: 'around', lo: 80, hi: 20 }, { mode: 'between', lo: 50, hi: 51 }, { mode: 'at-least', lo: 10, hi: 20 }, { mode: 'no-more-than', lo: 10, hi: 20 }] },
  mixer: (state) => { state.items.forEach((item, index) => { item.v = index ? 80 : -5 }) },
  radar: (state) => { state.axes = [{ frame: 'x {value}' }, { id: 'a', v: 101 }] },
  matrix: (state) => { state.steps = 5; state.stepNames = ['none', 3]; state.cells = [[9, 1.4], 'x']; state.rows = [{ label: 4 }] },
}
const clone = (value) => JSON.parse(JSON.stringify(value))
const damaged = Object.fromEntries(Object.entries(kinds).flatMap(([kind, name]) => {
  const change = (work) => { const mod = clone(spokenMods[name]); work(mod); return mod }
  return [
    [`${kind} broken`, change((mod) => hurt[kind](mod.state))],
    [`${kind} without a state`, change((mod) => { mod.state = null })],
    ...(kind === 'pad' ? [] : [[`${kind} without parts`, change((mod) => { delete mod.state[kind === 'matrix' ? 'cols' : parts[kind] ?? 'items'] })]]),
  ]
}))
Object.assign(damaged, {
  'mixer all zero': { ...clone(spokenMods.mixerRising), state: { frame: '', items: spokenMods.mixerRising.state.items.map((item) => ({ ...item, v: 0 })) } },
  'unknown kind': { ...clone(spokenMods.radar), kind: 'wheel' },
  'own id': { ...clone(spokenMods.radar), id: 'radar-1' },
  'blank colour': { ...clone(spokenMods.radar), accent: ' ' },
  'no title': { ...clone(spokenMods.radar), title: undefined },
  'blank guide': { ...clone(spokenMods.radar), treatOverride: '  ' },
  'a word': 'radar',
})

export default [{
  id: 'mods-damaged-import', area,
  async run(world, record) {
    const page = await openBoard(world)
    await importBoard(world, page, 'Kept', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), modAt('m1', 320, 0, spokenMods.radar)] })
    const before = JSON.stringify(endState(world))
    const file = world.at('files', 'damaged.json')
    const refused = page.getByText(REFUSED)
    for (const [name, mod] of Object.entries(damaged)) {
      writeFileSync(file, JSON.stringify(boardFile('Damaged', { cards: [modAt('m1', 0, 0, mod), note('n1', 'Alpha', 'Alpha body', 320, 0)] })))
      world.answerDialog({ canceled: false, filePaths: [file] })
      await boards(page)
      await page.getByRole('button', { name: 'More board actions' }).click()
      await page.getByRole('menuitem', { name: 'Import board' }).click()
      let outcome
      await until(async () => (outcome = await refused.count() ? 'refused' : (await page.locator('header .idea-pill').innerText()).trim() === 'Damaged' ? 'imported' : null), `${name} to be answered`)
      record(name, { outcome, dialog: await page.getByRole('dialog', { name: 'Boards' }).ariaSnapshot() })
      await closeBoards(page)
      if (outcome === 'imported') break
      await until(async () => await refused.count() === 0, 'the message to go')
    }
    await world.settle()
    record('nothing changed', JSON.stringify(endState(world)) === before)
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'mods-odd-but-valid-import', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    const extra = clone(spokenMods.sliderSmooth)
    extra.state.items[0].later = { kept: true }
    extra.state.newer = [1, 2]
    const far = clone(spokenMods.mixerRising)
    far.title = 'FAR'
    far.accent = 'rebeccapurple'
    far.treatOverride = 'The channels are one mix. Shares sum to 100% and set proportion, not order.'
    const twin = clone(spokenMods.mixerRising)
    twin.title = 'TWIN'
    await importBoard(world, page, 'Odd', { cards: [modAt('m1', 0, 0, extra), modAt('m2', 380, 0, spokenMods.mixerRising), modAt('m3', 760, 0, twin), modAt('m4', 0, 420, far), modAt('m5', 380, 420, spokenMods.sliderHalfNamed)] })
    await save('imported')
    for (const title of ['SLIDER', 'MIXER', 'TWIN', 'FAR', 'SLIDER HALF']) {
      await clearSelection(page)
      await pick(page, title)
      const slider = cardAt(page, title).getByRole('slider').first()
      await slider.focus()
      await slider.press('ArrowRight')
      await save(`${title} moved`)
      record(`${title} face`, await faceValues(cardAt(page, title)))
      await cardAt(page, title).getByRole('button', { name: 'Mod context' }).click()
      record(`${title} context`, await page.getByRole('dialog', { name: 'Mod context' }).innerText())
      await page.keyboard.press('Escape')
    }
    await world.close()
    record('closed', closedState(world))
  },
}]
