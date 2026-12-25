import { mod } from '../lib/screens.mjs'
import {
  appendToBody, cardAt, clearSelection, closedState, dragCard, editBody, fitView, history, idOf, importBoard, note, openBoard, outside, parkPointer,
  pick, readRows, shot, tracker, undo, until,
} from '../lib/board.mjs'

const area = 'board'
const ideaOf = (world, name) => [...readRows(world)].find(([key, { payload }]) => key.startsWith('idea ') && payload.name === name)[1].payload.id
const named = (page, words) => page.getByRole('group', { name: new RegExp(words) }).first()

export default [{
  id: 'board-agent-cards', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Shared', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0)] })
    await save()
    const ideaId = ideaOf(world, 'Shared')
    const make = (body, x) => ['card.create', { ideaId, kind: 'note', body, position: { x, y: 300 } }]
    record('made', await outside(world, 'made', [make('Agent one', 0), make('Agent two', 340), make('Agent three', 680)]))
    await named(page, 'Agent three').waitFor()
    await save('made-rows')
    await fitView(page)
    record('made-screen', await shot(world))
    await dragCard(page, 'Agent one', 60, 40)
    await save('moved')
    await appendToBody(page, 'Agent two', ' and my words')
    await clearSelection(page)
    await save('edited')
    await pick(page, 'Agent three')
    await save('looked')
    await clearSelection(page)
    record('touched-screen', await shot(world))
    record('history', await history(page))
    await undo(page)
    await save('undone')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-typing-while-an-agent-writes', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Busy', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 340, 0), note('n3', 'Gamma', 'Gamma body', 680, 0)] })
    await save()
    const ideaId = ideaOf(world, 'Busy')
    const [alpha, beta, gamma] = ['Alpha', 'Beta', 'Gamma'].map((title) => idOf(save, title))
    const shows = (title, words) => until(async () => (await cardAt(page, title).innerText()).includes(words), `${words} to show`)
    await appendToBody(page, 'Alpha', ' typed here')
    record('other-card', await outside(world, 'other-card', [['card.update-content', { ideaId, cardId: beta, body: 'Beta from the agent' }]]))
    await shows('Beta', 'Beta from the agent')
    await page.keyboard.insertText(' and still typing')
    await save('other-card-rows')
    record('typed-text', await cardAt(page, 'Alpha').getByRole('textbox', { name: 'Note body' }).innerText())
    record('same-card', await outside(world, 'same-card', [['card.update-content', { ideaId, cardId: alpha, body: 'Alpha from the agent' }]]))
    await page.waitForTimeout(2500)
    record('same-card-text', await cardAt(page, 'Alpha').getByRole('textbox', { name: 'Note body' }).innerText())
    await page.keyboard.insertText(' plus mine')
    await clearSelection(page)
    await save('same-card-rows')
    record('same-card-screen', await shot(world))
    record('messages', await page.getByRole('alert').or(page.getByRole('status')).allInnerTexts())
    await dragCard(page, 'Beta', 40, 60)
    await save('dragged')
    record('after-drag', await outside(world, 'after-drag', [['card.update-content', { ideaId, cardId: beta, body: 'Beta changed again' }]]))
    await shows('Beta', 'Beta changed again')
    await save('after-drag-rows')
    await undo(page)
    await save('undo')
    record('undo-history', await history(page))
    await editBody(page, 'Gamma')
    await page.keyboard.press('Control+End')
    await page.keyboard.insertText(' half a thought')
    await save('gamma-typed')
    record('deleted', await outside(world, 'deleted', [['card.delete', { ideaId, cardId: gamma }]]))
    await page.waitForTimeout(2500)
    record('deleted-cards', await page.locator('.react-flow__node').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))))
    await page.keyboard.insertText(' after the delete')
    await clearSelection(page)
    await save('deleted-rows')
    record('deleted-screen', await shot(world))
    await world.close()
    await openBoard(world)
    await save('restarted')
    await fitView(world.page)
    record('restarted-screen', await shot(world))
    await world.close()
  },
}, {
  id: 'board-mod-settings-refused', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Refused', { cards: [mod('slider', 0, 0), note('n1', 'Alpha', 'Alpha body', 700, 0)] })
    await save('start')
    const ideaId = ideaOf(world, 'Refused')
    const idea = ['--idea', ideaId, '--agent-client', 'judge', '--agent-session', 'session-1']
    const cardId = save.of('card').find(({ kind }) => kind === 'mod').id
    await pick(page, 'SLIDER')
    await cardAt(page, 'SLIDER').getByRole('button', { name: 'Mod settings' }).click()
    const sheet = page.getByRole('dialog', { name: 'Mod settings' })
    const prompt = sheet.getByRole('textbox', { name: 'Formality prompt' })
    await prompt.fill('Words not to lose')
    await world.settle()
    record('card-delete-refused', await outside(world, 'mod-card-deleted', [['card.delete', { ideaId, cardId }]]))
    const { revision } = JSON.parse((await world.cli(['status'])).stdout).result
    const gone = await world.cli(['mod', 'delete', cardId, ...idea, '--expected-revision', String(revision), '--apply'])
    record('mod-deleted', [gone.code, JSON.parse(gone.stdout || '{}').error?.code ?? ''])
    await page.waitForTimeout(2500)
    const left = await sheet.count()
    record('sheet-left', [left, left ? await sheet.ariaSnapshot() : '', await page.locator('.react-flow__node').count()])
    if (left) await prompt.press('Tab')
    await page.waitForTimeout(500)
    record('after-leaving-the-field', await sheet.count() ? await sheet.ariaSnapshot() : '')
    await parkPointer(page)
    record('sheet-screen', await shot(world))
    for (const name of ['Retry', 'Discard']) {
      const button = page.getByRole('button', { name, exact: true })
      record(`${name}-offered`, await button.count())
      if (await button.count()) { await button.first().click(); await save(name) }
    }
    await clearSelection(page)
    await save('end')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-sizes-on-open', area,
  async run(world, record) {
    let page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Sizes', {
      cards: [note('n1', 'Short', 'Short', 0, 0, { size: undefined }), note('n2', 'Long', 'A long line of words. '.repeat(120), 400, 0, { size: undefined }), note('n3', 'Sized', 'Sized', 0, 400)],
    })
    await save('imported')
    await world.close()
    const ideaId = ideaOf(world, 'Sizes')
    record('made', await outside(world, 'sizes', [['card.create', { ideaId, kind: 'note', body: 'Agent short', position: { x: 800, y: 0 } }], ['card.create', { ideaId, kind: 'note', body: 'Agent long line. '.repeat(120), position: { x: 1200, y: 0 } }], ['card.create', { ideaId, kind: 'askAi', body: 'Agent question', position: { x: 800, y: 700 } }]]))
    record('made-rows', Object.fromEntries(readRows(world)))
    page = await openBoard(world)
    await page.waitForTimeout(1500)
    await save('opened')
    record('opened-screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
    page = await openBoard(world)
    await page.waitForTimeout(1500)
    await dragCard(page, 'Sized', 30, 60)
    await save('one-moved')
    await world.close()
    record('closed-again', closedState(world))
  },
}]
