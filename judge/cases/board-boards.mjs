import { mod, picture } from '../lib/screens.mjs'
import {
  appendToBody, boards, card, cardAt, clearSelection, closeBoards, closedState, dock, dragCard, editBody, endState, fitView, goToBoard, history,
  ideaNames, importBoard, note, onBoard, openBoard, pick, readRows, shot, tileMenu, topbar, tracker, undo, until, wire,
} from '../lib/board.mjs'

const area = 'board'
const small = (title) => ({ cards: [note(`${title}-1`, title, `${title} body`, 0, 0)] })
const titlesAndText = (world) => [...readRows(world)].filter(([key]) => /^(card|block) /.test(key)).map(([, { payload }]) => payload.title ?? payload.text).sort()
const confirmDelete = (page) => page.getByRole('dialog', { name: /^Delete "/ }).getByRole('button', { name: 'Delete', exact: true }).click()

async function rename(page, name, label) {
  const at = page.getByRole('group', { name: new RegExp(`: ${name}`) }).first()
  if (!await at.getByRole('button', { name: label }).count()) return
  const from = await at.boundingBox()
  await page.mouse.click(from.x + from.width * 0.66, from.y + 5)
  await at.getByRole('button', { name: label }).click()
  const field = page.getByRole('textbox', { name: label })
  await field.fill(name)
  await field.press('Enter')
  await field.waitFor({ state: 'detached' })
}

export default [{
  id: 'board-delete-board', area,
  async run(world, record) {
    let page = await openBoard(world)
    const save = tracker(world, record)
    for (const name of ['Garden', 'Kitchen', 'Attic', 'Cellar', 'Porch']) await importBoard(world, page, name, small(name))
    await save()
    const remove = async (name) => { await tileMenu(page, name, 'Delete'); await confirmDelete(page) }
    const kept = (name) => record(name, ideaNames(world))
    await tileMenu(page, 'Garden', 'Delete')
    await page.getByRole('dialog', { name: /^Delete "/ }).getByRole('button', { name: 'Cancel', exact: true }).click()
    await save('cancelled')
    await remove('Garden')
    await page.getByText('Deleted "Garden".').waitFor()
    record('waiting-screen', await shot(world))
    kept('waiting-still-saved')
    await page.getByRole('dialog', { name: 'Boards' }).getByRole('button', { name: 'Undo', exact: true }).click()
    await page.waitForTimeout(4600)
    await save('undone')
    await remove('Garden')
    await until(() => !ideaNames(world).includes('Garden'), 'the Board to go after the wait')
    await save('waited')
    await remove('Kitchen')
    await page.getByText('Deleted "Kitchen".').waitFor()
    await closeBoards(page)
    await until(() => !ideaNames(world).includes('Kitchen'), 'the Board to go when the list closes')
    await save('closed-early')
    await remove('Attic')
    await page.getByText('Deleted "Attic".').waitFor()
    await world.kill()
    kept('killed-while-waiting')
    page = await openBoard(world)
    await save('after-kill')
    await remove('Attic')
    await page.getByText('Deleted "Attic".').waitFor()
    await remove('Cellar')
    await until(() => !ideaNames(world).includes('Cellar') && !ideaNames(world).includes('Attic'), 'both Boards to go')
    await save('two-in-a-row')
    await goToBoard(page, 'Porch')
    await remove('Porch')
    await until(() => !ideaNames(world).includes('Porch'), 'the open Board to go')
    await save('current')
    record('current-screen', await shot(world))
    await boards(page)
    await page.getByRole('button', { name: /^Board actions "/ }).click()
    record('last-board-actions', await page.getByRole('menuitem').allInnerTexts())
    await page.keyboard.press('Escape')
    await closeBoards(page)
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-make-and-switch', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await save('first')
    const panel = () => page.getByRole('dialog', { name: 'Boards' })
    const field = () => page.getByRole('textbox', { name: 'Board name' })
    await page.keyboard.press('Control+k')
    await panel().getByRole('button', { name: 'New', exact: true }).click()
    await onBoard(page, 'Untitled board')
    await page.waitForTimeout(400)
    record('new-board-list', [await panel().count(), await field().count()])
    await boards(page)
    await page.waitForTimeout(400)
    record('new-board-reopened', await field().count())
    if (!await field().count()) await tileMenu(page, 'Untitled board', 'Rename')
    await field().fill('Zebra')
    await field().press('Enter')
    await onBoard(page, 'Zebra')
    await save('created')
    const rename = async (from, to, key) => { await tileMenu(page, from, 'Rename'); await field().fill(to); await field().press(key); await field().waitFor({ state: 'detached' }) }
    await rename('Zebra', 'Thrown away', 'Escape')
    await save('rename-escape')
    await rename('Zebra', '   ', 'Enter')
    await save('rename-blank')
    const search = page.getByRole('textbox', { name: 'Find a board' })
    await search.fill('Apple')
    await panel().getByRole('button', { name: 'Create "Apple"' }).click()
    await onBoard(page, 'Apple')
    await save('created-from-search')
    await rename('Apple', 'Zebra', 'Enter')
    await save('rename-same-name')
    await rename('Zebra', 'Apple', 'Enter').then(() => record('renamed-back', true), async () => { record('renamed-back', false); await page.keyboard.press('Escape') })
    await save('rename-back')
    await closeBoards(page)
    await importBoard(world, page, 'One', small('One'))
    await importBoard(world, page, 'Two', small('Two'))
    await save('two-more')
    await appendToBody(page, 'Two', ' typed just before switching')
    await boards(page)
    await panel().getByRole('button', { name: 'Open "One"', exact: true }).click()
    await onBoard(page, 'One')
    await closeBoards(page)
    await save('typed-then-switched')
    record('switched-screen', await shot(world))
    await dragCard(page, 'One', 60, 40)
    await goToBoard(page, 'Two')
    record('history-after-switch', await history(page))
    record('text-on-return', await cardAt(page, 'Two').getByRole('textbox', { name: 'Note body' }).innerText())
    await save('moved-then-switched')
    const order = async (name) => {
      await boards(page)
      await page.getByRole('button', { name: 'More board actions' }).click()
      await page.getByRole('menuitem', { name: `Sort by ${name}` }).click()
      record(`by-${name}`, await panel().getByRole('button', { name: /^Open "/ }).evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute('aria-label'))))
    }
    await order('name')
    await order('recent')
    await closeBoards(page)
    await save('sorted')
    await world.close()
    await openBoard(world)
    await save('restarted')
    await fitView(world.page)
    record('restarted-screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-copy-board', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Rich', {
      cards: [
        note('n1', 'Alpha', 'Alpha has marked words', 0, 0, { headerColor: '#0284c7', headerFill: 'half', meta: { kept: 'yes' } }), note('n2', 'Beta', 'Beta body', 400, 0, { assets: [picture('p1', 'red.png', [220, 60, 50])], size: { width: 260, height: 300 } }),
        { id: 'g1', kind: 'group', title: 'Pile', blocks: [], compressionPrompt: 'Keep the numbers.', position: { x: 0, y: 360 }, size: { width: 420, height: 280 } }, note('n3', 'Inside', 'Inside body', 40, 420, { groupId: 'g1' }),
        card('askAi', 'a1', 'Asker', 760, 0, { size: { width: 380, height: 300 }, model: 'openai/gpt-5' }), { id: 'r1', kind: 'result', title: 'Answer', blocks: [], position: { x: 760, y: 340 }, size: { width: 380, height: 260 } }, mod('slider', 1200, 0),
      ],
      connections: [wire('w1', 'n1', 'a1', { reason: 'It explains', meta: { contextOrder: 0 } }), wire('w2', 'a1', 'r1'), wire('w3', 'mod-slider', 'a1', { role: 'modifies' })],
      outputs: [{ id: 'o1', resultCardId: 'r1', chosenVersionId: 'v1', versions: [{ id: 'v1', number: 1, text: 'The answer', createdAt: '2026-01-04T08:00:00.000Z', fromRunId: 'run-1' }] }],
      highlightTags: [{ id: 'tag', name: 'Important', color: 'yellow', createdAt: '2026-01-04T08:00:00.000Z' }],
      highlights: [{ id: 'hl', cardId: 'n1', tagId: 'tag', text: 'marked words', occurrence: 0, createdAt: '2026-01-04T08:00:00.000Z' }],
      aiSettings: { systemPrompt: 'Speak plainly' },
    })
    await save('rich')
    await tileMenu(page, 'Rich', 'Duplicate')
    await onBoard(page, 'Rich copy')
    await closeBoards(page)
    await save('copy')
    await fitView(page)
    record('copy-screen', await shot(world))
    record('copy-history', await history(page))
    await appendToBody(page, 'Alpha', ' in the copy')
    await clearSelection(page)
    await dragCard(page, 'Beta', 40, 40)
    await pick(page, 'Inside')
    await page.keyboard.press('Delete')
    await save('copy-edited')
    await goToBoard(page, 'Rich')
    await fitView(page)
    record('original-screen', await shot(world))
    await tileMenu(page, 'Rich', 'Duplicate')
    await until(async () => await topbar(page).locator('.idea-pill').innerText() !== 'Rich', 'the second copy')
    record('second-name', await topbar(page).locator('.idea-pill').innerText())
    await closeBoards(page)
    await save('second-copy')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-undo-delete-then-copy', area,
  async run(world, record) {
    let page = await openBoard(world)
    const pair = (name) => ({ cards: [note(`${name}-1`, 'Alpha', 'Alpha body', 0, 0), note(`${name}-2`, 'Beta', 'Beta body', 340, 0)] })
    const look = async (name) => {
      const { code, stdout } = await world.cli(['status'])
      const said = JSON.parse(stdout)
      record(name, { says: (await page.locator('body').innerText()).split('\n').slice(0, 4), names: ideaNames(world), text: titlesAndText(world), cli: [code, said.ok, said.error?.code ?? ''] })
    }
    const settled = () => until(async () => /Couldn't save|Saved/.test(await page.locator('body').innerText()), 'the save state')
    const duplicate = async (name) => {
      await tileMenu(page, name, 'Duplicate')
      await page.waitForTimeout(3000)
      await settled()
      await closeBoards(page)
    }
    await importBoard(world, page, 'Bystander', pair('Bystander'))
    await importBoard(world, page, 'Undone', pair('Undone'))
    await dock(page, 'Add note').click()
    await clearSelection(page)
    await world.advance()
    await duplicate('Undone')
    await look('copied-before')
    await goToBoard(page, 'Undone')
    await pick(page, 'Beta')
    await page.keyboard.press('Delete')
    await world.advance()
    await undo(page)
    await world.advance()
    await look('undone')
    await duplicate('Undone')
    await look('copied-after')
    record('copied-after-screen', await shot(world))
    if (await topbar(page).count()) {
      await appendToBody(page, 'Alpha', ' typed after the failed copy').then(() => record('typed', true), (error) => record('typed', error.message.split('\n')[0]))
      await clearSelection(page)
    }
    await page.waitForTimeout(5000)
    await look('typed-after')
    record('typed-after-screen', await world.screen())
    const retry = topbar(page).getByRole('button', { name: 'Retry' })
    record('retry-offered', await retry.count())
    if (await retry.count()) { await retry.click(); await page.waitForTimeout(3000); await look('retried') }
    await world.kill()
    record('after-kill', titlesAndText(world))
    page = await openBoard(world)
    await world.settle()
    await look('restarted')
    await fitView(world.page)
    record('restarted-screen', await shot(world))
    await duplicate('Bystander')
    await look('copied-another-after-restart')
    await world.kill()
  },
}, {
  id: 'board-ai-guidance', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Other', small('Other'))
    await importBoard(world, page, 'Guided', { ...small('Guided'), aiSettings: { systemPrompt: 'From the file', unknownKey: { kept: true } } })
    await save('start')
    const dialog = page.getByRole('dialog', { name: 'Settings' })
    const inSettings = async (name, act) => {
      await topbar(page).getByRole('button', { name: 'Settings', exact: true }).click()
      await dialog.getByRole('navigation').getByRole('button', { name: 'Board', exact: true }).click()
      await act()
      await dialog.getByRole('button', { name: 'Done', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      await save(name)
    }
    const guidance = dialog.getByRole('textbox', { name: 'Guidance for AI' })
    await inSettings('prompt', async () => { record('prompt-before', await guidance.inputValue()); await guidance.fill('  Speak like a puppy \u{1F436}  ') })
    record('history', await history(page))
    for (const choice of ['Off', 'Early', 'Auto']) await inSettings(`compaction-${choice}`, () => dialog.getByRole('radio', { name: new RegExp(`^${choice}`) }).click())
    const limit = dialog.getByRole('spinbutton', { name: 'Confirm before running' })
    await inSettings('limit-more', async () => { for (let index = 0; index < 3; index++) await dialog.getByRole('button', { name: 'More cards before confirming' }).click() })
    await inSettings('limit-least', async () => { await limit.focus(); await page.keyboard.press('Home'); record('limit-home', await limit.innerText()) })
    await inSettings('limit-most', async () => { await limit.focus(); await page.keyboard.press('End'); record('limit-end', await limit.innerText()) })
    await goToBoard(page, 'Other')
    await inSettings('other-board', async () => { record('other-prompt', await guidance.inputValue()); await guidance.fill('Only for the other Board') })
    await goToBoard(page, 'Guided')
    await inSettings('blank', async () => { record('prompt-on-return', await guidance.inputValue()); await guidance.fill('   ') })
    await topbar(page).getByRole('button', { name: 'Settings', exact: true }).click()
    await dialog.getByRole('navigation').getByRole('button', { name: 'Ask AI', exact: true }).click()
    await dialog.getByText('Models & reasoning').click()
    for (const effort of ['High', 'Off', 'Medium']) { await dialog.getByRole('radiogroup', { name: 'Reasoning' }).getByRole('radio', { name: effort, exact: true }).click(); await save(`effort-${effort}`) }
    await dialog.getByRole('button', { name: 'Done', exact: true }).click()
    record('history-after', await history(page))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-first-launch', area,
  async run(world, record) {
    await openBoard(world)
    record('first', endState(world))
    record('first-screen', await shot(world))
    await world.close()
    record('first-closed', world.dump())
    await openBoard(world)
    await world.settle()
    record('second', endState(world))
    record('second-screen', await shot(world))
    await world.close()
    record('second-closed', world.dump())
  },
}, {
  id: 'board-type-then-close', area,
  async run(world, record) {
    let page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Quick', { cards: [note('n1', 'Alpha', 'Start', 0, 0), note('n2', 'Beta', 'Beta body', 300, 0), { id: 'g1', kind: 'group', title: 'Pile', blocks: [], compressionPrompt: '', position: { x: 0, y: 260 }, size: { width: 420, height: 280 } }] })
    await save()
    const type = {
      note: async (words) => { await editBody(page, 'Alpha'); await page.keyboard.press('Control+End'); await page.keyboard.type(words) },
      title: async (words) => { await pick(page, 'Beta'); await cardAt(page, 'Beta').getByRole('button', { name: 'Note title' }).click(); await page.getByRole('textbox', { name: 'Note title' }).waitFor(); await page.keyboard.press('End'); await page.keyboard.type(words) },
      group: async (words) => { await pick(page, 'Pile'); await cardAt(page, 'Pile').getByRole('button', { name: 'Group title' }).click(); await page.getByRole('textbox', { name: 'Group title' }).waitFor(); await page.keyboard.press('End'); await page.keyboard.type(words) },
    }
    for (const [what, delay] of [['note', 0], ['note', 100], ['note', 700], ['note', 3900], ['title', 0], ['group', 0]]) {
      await type[what](` ${delay}`)
      await page.waitForTimeout(delay)
      await world.closeNow()
      record(`${what}-${delay}`, titlesAndText(world))
      page = await openBoard(world)
      await world.settle()
      if (what === 'title') await rename(page, 'Beta', 'Note title')
      if (what === 'group') await rename(page, 'Pile', 'Group title')
    }
    await save('end')
    record('end-screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
  },
}]
