import {
  STAMP, card, cardAt, clearSelection, closedState, connect, dragCard, dragWords, fitView, importBoard, note, openBoard, pick, redo, replaceBody, tracker, tray, undo, wire,
} from '../lib/board.mjs'
import { DAY, askRestore, lane, saveBackup, startFrom } from '../lib/storage.mjs'

const area = 'storage'
const LATER = 4 * DAY
const body = (page, title) => cardAt(page, title).getByRole('textbox', { name: 'Note body' })
const version = (number, text) => ({ id: `v${number}`, number, text, createdAt: STAMP, fromRunId: `run-${number}` })
const run = (number) => ({ id: `run-${number}`, startedAt: STAMP, finishedAt: STAMP, askAiCardId: 'a1', model: 'synthetic/model', usedCardIds: ['n2'], usedConnectionIds: ['w3'], modIds: [], appliedMods: [], compiledInstruction: 'Report on the quay.', producedVersionId: `v${number}`, status: 'done', kind: 'ask' })
const tag = (id, name, color) => ({ id, name, color, createdAt: STAMP })
const mark = (id, cardId, tagId, text, occurrence = 0) => ({ id, cardId, tagId, text, occurrence, createdAt: STAMP })

const largeBoard = (fillers) => ({
  cards: [
    note('n1', 'Alpha', 'The same words here and the same words there', 0, 0, { size: { width: 300, height: 180 } }),
    note('n2', 'Beta', 'Beta has its own line', 0, 220),
    note('n3', 'Gamma', 'Gamma waits below', 0, 440, { groupId: 'g1' }),
    card('group', 'g1', 'Quay', -20, 420, { size: { width: 330, height: 220 } }),
    card('result', 'r1', 'Report', 420, 0, { size: { width: 360, height: 300 } }),
    card('askAi', 'a1', 'Talk', 420, 340, { size: { width: 360, height: 280 } }),
    ...Array.from({ length: fillers }, (_, index) => note(`f${index}`, `Filler ${index + 1}`, `Filler words ${index + 1}`, 840, 0)),
  ],
  connections: [wire('w1', 'n1', 'r1'), wire('w2', 'n2', 'r1'), wire('w3', 'n2', 'a1')],
  outputs: [{ id: 'o1', resultCardId: 'r1', chosenVersionId: 'v2', versions: [version(1, 'The first report says **wait**.'), version(2, 'The second report says **ship** on Monday.')] }],
  runs: [run(1), run(2)],
  highlightTags: [tag('t1', 'Important', 'yellow'), tag('t2', 'Later', 'blue')],
  highlights: [mark('h1', 'n1', 't1', 'same words', 1), mark('h2', 'n2', 't2', 'own line')],
  compactionSummaries: [
    { cardId: 'a1', fingerprint: 'synthetic', summary: 'They spoke of the quay.', model: 'synthetic/model', createdAt: STAMP },
    { cardId: 'n2', fingerprint: 'synthetic-two', summary: 'Beta in short.', model: 'synthetic/model', createdAt: STAMP },
  ],
})

async function tagMenu(page) {
  const menu = page.getByRole('menu', { name: 'Highlight tags' })
  if (!await menu.count()) await page.locator('.pen-tag-chip').first().click()
  await menu.waitFor()
  return menu
}

async function remove(page, title) {
  await clearSelection(page)
  await pick(page, title)
  await tray(page, 'Delete').click()
}

async function work(world, record, fillers) {
  const page = await openBoard(world)
  const save = tracker(world, record)
  await importBoard(world, page, 'Long', largeBoard(fillers))
  await fitView(page)
  await save('brought in')
  await replaceBody(page, 'Gamma', 'Gamma was rewritten')
  await clearSelection(page)
  await save('text')
  await page.keyboard.press('h')
  await dragWords(page, body(page, 'Alpha'), 'here')
  await save('marked')
  const menu = await tagMenu(page)
  await menu.getByRole('textbox').fill('Idea')
  await menu.getByRole('textbox').press('Enter')
  await dragWords(page, body(page, 'Beta'), 'Beta has')
  await save('marked with a new tag')
  await tagMenu(page)
  await menu.getByRole('menuitem', { name: 'Tag options: Later' }).click()
  await menu.getByRole('radio', { name: 'Teal' }).click()
  await save('tag in another colour')
  await menu.getByRole('menuitem', { name: /^Delete tag/ }).click()
  const ask = page.getByRole('dialog', { name: 'Delete this tag?' }).or(page.getByRole('alertdialog', { name: 'Delete this tag?' })).last()
  await ask.getByRole('button', { name: /^Delete/ }).last().click()
  await save('tag gone with its marks')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await cardAt(page, 'Report').getByText('v1', { exact: true }).click()
  await save('older version chosen')
  await dragCard(page, 'Report', 40, 20)
  await save('moved')
  await connect(page, 'Alpha', 'Talk')
  await save('joined')
  await remove(page, 'Beta')
  await save('marked note deleted')
  await undo(page)
  await save('back')
  await redo(page)
  await save('gone again')
  await undo(page)
  await save('back again')
  await remove(page, 'Talk')
  await save('Card with a summary deleted')
  await clearSelection(page)
  await pick(page, 'Quay')
  await tray(page, 'Delete group').click()
  const sure = page.getByRole('dialog').filter({ hasText: 'Delete this group?' }).last()
  record('asked before the Group goes', await sure.innerText())
  await sure.getByRole('button', { name: 'Delete group', exact: true }).click()
  await save('Group deleted')
  await undo(page)
  await save('Group back')
  await clearSelection(page)
  const file = world.at('files', 'long.zip')
  await saveBackup(world, page, file)
  await replaceBody(page, 'Alpha', 'Nothing is left of it')
  await clearSelection(page)
  await save('marked words gone')
  await world.close()
  record('closed', closedState(world))
  const again = await openBoard(world)
  record('restored', { said: await askRestore(world, again, file), change: await save() })
  await world.close()
}

export default lane([
  { id: 'saving-long-board-edits', area, seedRoot: startFrom('0.3.0'), async run(world, record) { await world.advance(LATER); await work(world, record, 34) } },
  { id: 'saving-short-board-edits', area, seedRoot: startFrom('0.3.0'), async run(world, record) { await world.advance(LATER); await work(world, record, 1) } },
])
