import {
  card, cardAt, clearSelection, dragCard, dragWords, fitView, history, importBoard, note, openBoard, pick, redo, replaceBody, shot, topbar, tracker, tray, undo, wire,
} from '../lib/board.mjs'
import { ask, change, finish, group, ideaOf, look, named, rowsOf, until } from '../lib/boards-gaps.mjs'

const area = 'board'
const body = (page, title) => cardAt(page, title).getByRole('textbox', { name: 'Note body' })

export default [{
  id: 'boards-undo-after-outside-changes', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Shared', {
      cards: [
        note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 0, 200), note('n3', 'Gamma', 'Gamma body', 0, 400), note('n4', 'Delta', 'Delta body', 0, 600),
        group('g1', 'Pack', 400, 0, 340, 300), note('n5', 'Inside', 'Inside body', 440, 80, { groupId: 'g1' }), ask('a1', 'Asker', 900, 0),
      ],
      connections: [wire('w1', 'n1', 'a1'), wire('w2', 'n2', 'a1'), wire('w3', 'n3', 'a1')],
    })
    await fitView(page)
    await save('start')
    const ideaId = ideaOf(world, 'Shared')
    const id = named(world, ideaId)
    const ids = Object.fromEntries(['Alpha', 'Beta', 'Gamma', 'Delta', 'Inside', 'Asker', 'Pack'].map((title) => [title, id(title)]))
    const outside = async (name, words) => {
      record(`${name}-reply`, await change(world, ideaId, words))
      await save(name)
      record(`${name}-history`, await history(page))
    }
    const back = async (name) => {
      for (let step = 1; step <= 8 && (await history(page)).undo; step++) { await undo(page); await save(`${name}-undo-${step}`) }
      record(`${name}-undone`, await history(page))
    }
    const forward = async (name) => {
      for (let step = 1; step <= 8 && (await history(page)).redo; step++) { await redo(page); await save(`${name}-redo-${step}`) }
      record(`${name}-redone`, await history(page))
    }

    await replaceBody(page, 'Alpha', 'Alpha by hand')
    await clearSelection(page)
    await save('typed')
    await dragCard(page, 'Beta', 40, 30)
    await save('moved')
    await outside('other-card', ['card', 'update', ids.Delta, '--body', 'Delta from outside'])
    await back('other-card')
    await forward('other-card')

    await outside('same-card', ['card', 'update', ids.Alpha, '--body', 'Alpha from outside'])
    await back('same-card')
    await outside('after-undo', ['card', 'arrange', '--frames', JSON.stringify([{ card: ids.Beta, x: -60, y: 240 }])])
    await forward('after-undo')

    await clearSelection(page)
    await pick(page, 'Beta')
    await page.keyboard.press('Delete')
    await save('middle-deleted')
    await outside('later-card', ['card', 'update', ids.Gamma, '--body', 'Gamma from outside'])
    await outside('new-card', ['card', 'create', '--kind', 'note', '--x', '0', '--y', '820', '--body', 'Made outside'])
    await back('middle-deleted')
    record('middle-undone-screen', await shot(world))
    await forward('middle-deleted')
    await clearSelection(page)
    await fitView(page)
    await cardAt(page, 'Made outside').or(page.locator('.react-flow__node').filter({ hasText: 'Made outside' })).first().click({ position: { x: 60, y: 12 } })
    await page.keyboard.press('Delete')
    await save('last-deleted')
    await outside('after-last-deleted', ['card', 'update', ids.Delta, '--body', 'Delta once more'])

    await clearSelection(page)
    await pick(page, 'Pack')
    await page.keyboard.press('Delete')
    await page.getByRole('button', { name: 'Delete group', exact: true }).click()
    await save('group-deleted')
    await outside('member-changed', ['card', 'update', ids.Inside, '--body', 'Inside from outside'])

    await clearSelection(page)
    await dragCard(page, 'Delta', 60, 0)
    await save('delta-moved')
    await outside('delta-arranged', ['card', 'arrange', '--frames', JSON.stringify([{ card: ids.Delta, x: 10, y: 640, width: 300, height: 180 }])])
    await back('delta-arranged')
    const saved = await look(world, ['graph', 'query', '--idea', ideaId, '--kind', 'card'])
    record('read-back', saved)
    await fitView(page)
    record('screen', await shot(world))
    await finish(world, record)
  },
}, {
  id: 'boards-undo-delete-then-command', area,
  async run(world, record) {
    let page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Shared', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 0, 200), note('n3', 'Gamma', 'Gamma body', 0, 400)] })
    await save('start')
    const ideaId = ideaOf(world, 'Shared')
    const alpha = named(world, ideaId)('Alpha')
    await pick(page, 'Beta')
    await page.keyboard.press('Delete')
    await save('deleted')
    await undo(page)
    await save('undone')
    const texts = () => rowsOf(world, 'block').map(({ text }) => text).sort()
    record('texts-before', texts())
    record('command', await change(world, ideaId, ['card', 'update', alpha, '--body', 'Alpha from outside']))
    record('app-closed-itself', await until(() => world.electron.windows().length === 0, 'the app to close', 20_000).then(() => true, () => false))
    record('texts-after', texts())
    await world.kill().catch(() => {})
    page = await openBoard(world)
    await cardAt(page, 'Beta').waitFor()
    await world.settle()
    record('restarted-texts', texts())
    record('command-after-restart', await change(world, ideaId, ['card', 'update', alpha, '--body', 'Alpha from outside']))
    await cardAt(page, 'Alpha').getByText('Alpha from outside').waitFor()
    record('screen', await shot(world))
    await finish(world, record)
  },
}, {
  id: 'boards-small-steps', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Small', {
      cards: [
        card('title', 't1', undefined, 0, -140, { blocks: [{ id: 'bt', text: 'Heading' }], size: { width: 320, height: 82 } }),
        note('n1', 'Alpha', 'Alpha has its own line here', 0, 0), note('n2', 'Beta', 'Beta body', 0, 200, { lastModifiedBy: undefined }),
        ask('a1', 'Asker', 420, 0), group('g1', 'Pack', 900, 0, 340, 300), note('n5', 'Inside', 'Inside body', 940, 80, { groupId: 'g1' }),
      ],
    })
    await fitView(page)
    await save('start')
    const ideaId = ideaOf(world, 'Small')
    const heading = page.locator('.react-flow__node').filter({ hasText: 'Heading' }).first()
    await heading.click({ position: { x: 6, y: 6 } })
    await tray(page, 'Duplicate').click()
    await save('heading-copied')
    record('heading-history', await history(page))
    await undo(page)
    await save('heading-copy-undone')

    await clearSelection(page)
    await page.keyboard.press('h')
    const tag = async (name) => {
      const menu = page.getByRole('menu', { name: 'Highlight tags' })
      if (!await menu.count()) await page.locator('.pen-tag-chip').first().click()
      await menu.waitFor()
      await menu.getByRole('textbox').fill(name)
      await menu.getByRole('textbox').press('Enter')
    }
    await dragWords(page, body(page, 'Alpha'), 'own line')
    await save('marked')
    await tag('Second')
    await save('second-tag')
    await dragWords(page, body(page, 'Alpha'), 'own line')
    await save('marked-again-other-tag')
    await dragWords(page, body(page, 'Alpha'), 'own line')
    await save('marked-again-same-tag')
    await dragWords(page, body(page, 'Alpha'), 'own', { until: 'here' })
    await save('marked-wider')
    record('marks-screen', await shot(world))
    await page.keyboard.press('v')

    record('outside-note', await change(world, ideaId, ['card', 'create', '--kind', 'note', '--x', '0', '--y', '460', '--body', 'Line one\nÜber die Tür']))
    record('outside-ask', await change(world, ideaId, ['card', 'create', '--kind', 'askAi', '--x', '420', '--y', '460', '--body', 'Outside question']))
    await save('outside-cards')
    await topbar(page).getByRole('button', { name: 'Search' }).click()
    const panel = page.getByRole('search')
    await panel.waitFor()
    record('search-all', await panel.ariaSnapshot())
    const filters = panel.getByRole('radio')
    const names = await filters.evaluateAll((items) => items.map((item) => item.getAttribute('aria-label') ?? item.textContent))
    record('creators', names)
    const field = panel.getByRole('searchbox').or(panel.getByRole('textbox')).first()
    for (const words of ['', 'über', 'body', 'missing']) {
      await field.fill(words)
      for (let index = 0; index < names.length; index++) {
        await filters.nth(index).click()
        await page.waitForTimeout(200)
        record(`search-${words || 'blank'}-${names[index]}`, await panel.ariaSnapshot())
      }
    }
    await page.keyboard.press('Escape')
    await save('searched')
    await fitView(page)
    record('screen', await shot(world))
    await finish(world, record)
  },
}]
