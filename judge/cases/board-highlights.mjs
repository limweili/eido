import {
  STAMP, card, cardAt, clearSelection, closedState, dragWords, fitView, history, importBoard, note, openBoard, parkPointer, picked, replaceBody, shot,
  tracker, undo, wholePage,
} from '../lib/board.mjs'

const area = 'board'
const board = (more) => ({
  cards: [
    note('n1', 'Alpha', 'The same words here and the same words there with **bold part** after', 0, 0, { size: { width: 320, height: 200 } }), note('n2', 'Beta', 'Beta has its own line', 0, 240),
    card('result', 'r1', 'Report', 420, 0, { size: { width: 360, height: 300 } }),
  ],
  outputs: [{ id: 'o1', resultCardId: 'r1', chosenVersionId: 'v1', versions: [{ id: 'v1', number: 1, text: 'The report says **ship** on Monday.', createdAt: STAMP, fromRunId: 'run-1' }] }],
  ...more,
})
const body = (page, title) => cardAt(page, title).getByRole('textbox', { name: 'Note body' })
const tags = async (page) => {
  const menu = page.getByRole('menu', { name: 'Highlight tags' })
  if (!await menu.count()) await page.locator('.pen-tag-chip').first().click()
  await menu.waitFor()
  return menu
}

export default [{
  id: 'board-highlights', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Marks', board())
    await save()
    await page.keyboard.press('h')
    record('tray', await wholePage(page))
    await dragWords(page, body(page, 'Alpha'), 'same words', { nth: 1 })
    await save('second-of-two')
    await dragWords(page, body(page, 'Alpha'), 'same words')
    await save('first-of-two')
    await dragWords(page, body(page, 'Alpha'), 'with', { until: 'after' })
    await save('across-bold')
    await dragWords(page, cardAt(page, 'Report'), 'report says', { until: 'Monday' })
    await save('in-report')
    await parkPointer(page)
    record('marked-screen', await shot(world))
    record('history', await history(page))
    let menu = await tags(page)
    record('menu', await menu.ariaSnapshot())
    await menu.getByRole('textbox').fill('Idea')
    await menu.getByRole('textbox').press('Enter')
    await save('tag-made')
    await dragWords(page, body(page, 'Alpha'), 'same words', { back: true })
    await save('same-place-other-tag')
    await dragWords(page, body(page, 'Beta'), 'own line')
    await save('other-card')
    menu = await tags(page)
    await menu.getByRole('textbox').fill('  iDEA ')
    await menu.getByRole('textbox').press('Enter')
    await save('same-name-other-case')
    menu = await tags(page)
    await menu.getByRole('textbox').fill('   ')
    await menu.getByRole('textbox').press('Enter')
    await save('blank-name')
    await menu.getByRole('menuitem', { name: 'Tag options: Idea' }).click()
    record('options', await menu.ariaSnapshot())
    await menu.getByRole('textbox', { name: 'Tag name' }).fill('important')
    await menu.getByRole('textbox', { name: 'Tag name' }).press('Enter')
    await save('rename-to-taken-name')
    await menu.getByRole('menuitem', { name: 'Tag options: Idea' }).click()
    await menu.getByRole('textbox', { name: 'Tag name' }).fill('Plan')
    await menu.getByRole('button', { name: 'Done' }).click()
    await save('renamed')
    await menu.getByRole('menuitem', { name: 'Tag options: Plan' }).click()
    await menu.getByRole('radio', { name: 'Teal' }).click()
    await save('recoloured')
    await parkPointer(page)
    record('recoloured-screen', await shot(world))
    await menu.getByRole('menuitem', { name: /^Delete tag/ }).click()
    const ask = page.getByRole('dialog', { name: 'Delete this tag?' }).or(page.getByRole('alertdialog', { name: 'Delete this tag?' })).last()
    record('delete-asked', await ask.ariaSnapshot())
    await ask.getByRole('button', { name: 'Cancel' }).click()
    await save('delete-cancelled')
    menu = await tags(page)
    if (!await menu.getByRole('menuitem', { name: /^Delete tag/ }).count()) await menu.getByRole('menuitem', { name: 'Tag options: Plan' }).click()
    await menu.getByRole('menuitem', { name: /^Delete tag/ }).click()
    await ask.getByRole('button', { name: /^Delete/ }).last().click()
    await save('tag-deleted')
    for (let index = 1; index <= 11; index++) {
      menu = await tags(page)
      await menu.getByRole('textbox').fill(`Tag ${index}`)
      await menu.getByRole('textbox').press('Enter')
    }
    await save('many-tags')
    record('many-menu', await (await tags(page)).ariaSnapshot())
    await page.keyboard.press('Escape')
    const line = await dragWords(page, body(page, 'Beta'), 'Beta has')
    await save('before-erase')
    await page.mouse.move(line.x1 + 12, line.y1, { steps: 4 })
    const erase = cardAt(page, 'Beta').getByRole('button', { name: 'Remove highlight' })
    await erase.click()
    await save('erased')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(500)
    await replaceBody(page, 'Alpha', 'Nothing left')
    await clearSelection(page)
    await save('words-gone')
    await parkPointer(page)
    record('words-gone-screen', await shot(world))
    record('history-after', await history(page))
    await world.close()
    record('closed', closedState(world))
    await openBoard(world)
    await fitView(world.page)
    record('reopened-screen', await shot(world))
    await world.close()
  },
}, {
  id: 'board-highlight-panel', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Panel', board({
      highlightTags: [{ id: 't1', name: 'Important', color: 'yellow', createdAt: STAMP }, { id: 't2', name: 'Later', color: 'blue', createdAt: STAMP }],
      highlights: [
        { id: 'h1', cardId: 'n1', tagId: 't1', text: 'same words', occurrence: 1, createdAt: STAMP }, { id: 'h2', cardId: 'n2', tagId: 't1', text: 'own line', occurrence: 0, createdAt: STAMP },
        { id: 'h3', cardId: 'r1', tagId: 't2', text: 'ship on Monday', occurrence: 0, createdAt: STAMP },
      ],
    }))
    await save()
    const panel = page.getByRole('complementary', { name: 'Highlights' })
    const open = async () => { if (!await panel.count()) await page.getByRole('button', { name: /^Highlights/ }).first().click(); await panel.waitFor() }
    await open()
    record('panel', await panel.ariaSnapshot())
    record('panel-screen', await shot(world))
    const row = (words) => panel.getByRole('listitem').filter({ hasText: words })
    await row('own line').getByRole('button', { name: 'Go to card' }).press('Enter')
    await save('went-to-card')
    record('went-to-card-picked', await picked(page))
    record('went-to-card-screen', await shot(world))
    await open()
    await row('ship on Monday').getByRole('button', { name: 'Turn into a note' }).press('Enter')
    await save('made-note')
    record('made-note-screen', await shot(world))
    await undo(page)
    await save('undo-1')
    await undo(page)
    await save('undo-2')
    record('history', await history(page))
    await open()
    await row('same words').getByRole('button', { name: 'Remove highlight' }).press('Enter')
    await save('removed')
    await panel.getByRole('button', { name: 'Delete tag: Later' }).press('Enter')
    const ask = page.getByRole('dialog', { name: 'Delete this tag?' }).or(page.getByRole('alertdialog', { name: 'Delete this tag?' })).last()
    if (await ask.count()) await ask.getByRole('button', { name: /^Delete/ }).last().click()
    await save('tag-deleted')
    record('panel-after', await panel.ariaSnapshot())
    await row('own line').getByRole('button', { name: 'Remove highlight' }).press('Enter')
    await save('last-removed')
    record('panel-empty', await panel.ariaSnapshot())
    await panel.getByRole('button', { name: 'Close' }).click()
    await importBoard(world, page, 'Old marks', { cards: [note('n1', 'Alpha', 'Keep this ==marked text== and == not this== plus ==two==', 0, 0), note('n2', 'Beta', '```\n==code==\n```\nand ==open', 320, 0)] })
    await save('old-marks')
    await fitView(page)
    record('old-marks-screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
    await openBoard(world)
    await save('old-marks-reopened')
    await fitView(world.page)
    record('reopened-screen', await shot(world))
    await world.close()
    record('closed-again', closedState(world))
  },
}]
