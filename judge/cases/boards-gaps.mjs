import { mod } from '../lib/screens.mjs'
import { say } from '../lib/ai-runs.mjs'
import { asking, ask, boardOf, change, finish, group, ideaOf, keyed, look, named, playback, small, talk } from '../lib/boards-gaps.mjs'
import { clearSelection, closeDialog, connect, fitView, idOf, importBoard, note, openBoard, pick, redo, shot, tracker, undo, wire } from '../lib/board.mjs'

const area = 'board'

export default [{
  id: 'boards-playback-deleted-wires', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Told', {
      cards: [note('n1', 'Alpha', 'Alpha body', 0, 0, small), note('n2', 'Beta', 'Beta body', 0, 200, small), note('n3', 'Gamma', 'Gamma body', 0, 400, small), note('n4', 'Lone', 'Lone body', 0, 600, small),
        ask('a1', 'Asker', 420, 0), ask('a2', 'Other', 420, 380), group('g1', 'Pack', -420, 0, 320, 300), note('n5', 'Inside', 'Inside body', -380, 80, { ...small, groupId: 'g1' })],
      connections: [wire('w1', 'n1', 'a1'), wire('w2', 'n2', 'a1', { polarity: 'pushesAgainst', reason: 'Too slow' }), wire('w3', 'n3', 'a2'), wire('w4', 'n1', 'a2', { strength: 'weak' }), wire('w5', 'g1', 'a1', { meta: { groupMode: 'full' } }), wire('w6', 'n5', 'a2')],
    })
    await save()
    const ideaId = ideaOf(world, 'Told')
    await connect(page, 'Lone', 'Other')
    await save('wire-drawn')
    const remove = async (title) => { await clearSelection(page); await pick(page, title); await page.keyboard.press('Delete') }
    await remove('Alpha')
    await save('two-wires-gone')
    await remove('Other')
    await save('asker-gone')
    await undo(page)
    await save('asker-back')
    await redo(page)
    await save('asker-gone-again')
    record('outside', await change(world, ideaId, ['card', 'delete', idOf(save, 'Beta')]))
    await page.waitForTimeout(1200)
    await save('outside-delete')
    await remove('Pack')
    const sure = page.getByRole('button', { name: 'Delete group' }).last()
    await sure.click()
    await save('group-gone')
    await playback(world, record, 'told', { pictures: (step) => /^on-[135]$/.test(step) })
    await finish(world, record)
  },
}, {
  id: 'boards-wires-back-to-mods', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Backwards', {
      cards: [mod('slider', 0, 0), mod('switch', 0, 360), mod('select', 0, 720), ask('a1', 'Asker', 620, 0), talk('c1', 'Talker', 620, 380), note('n1', 'Alpha', 'Alpha body', 620, 760, small), ask('a2', 'Second', 1120, 0)],
    })
    await fitView(page)
    await save('start')
    const ideaId = ideaOf(world, 'Backwards')
    record('mods', save.of('card').filter(({ kind }) => kind === 'mod').map(({ title, modV2 }) => [title, modV2?.kind]))
    const [one, two, three] = save.of('card').filter(({ kind }) => kind === 'mod').sort((left, right) => left.position.y - right.position.y)
    const near = async (saved) => record(`near-${saved.title ?? saved.id}`, await look(world, ['graph', 'neighbors', saved.id, '--idea', ideaId]))
    const nodeAt = (id, side) => page.locator(`.react-flow__node[data-id="${id}"] .react-flow__handle-${side}`)
    const between = async (from, to) => {
      const spot = async (locator) => { const { x, y, width, height } = await locator.boundingBox(); return { x: x + width / 2, y: y + height / 2 } }
      const [start, end] = [await spot(nodeAt(from, 'right')), await spot(nodeAt(to, 'left'))]
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(end.x, end.y, { steps: 8 })
      await page.mouse.up()
      await page.mouse.move(640, 60)
    }
    await between(idOf(save, 'Asker'), one.id)
    await save('asker-to-mod')
    await between(idOf(save, 'Talker'), two.id)
    await save('talker-to-mod')
    await between(idOf(save, 'Alpha'), three.id)
    await save('note-to-mod')
    record('from-command', await change(world, ideaId, ['connection', 'create', idOf(save, 'Second'), two.id]))
    record('mod-first-from-command', await change(world, ideaId, ['connection', 'create', two.id, idOf(save, 'Second')]))
    record('ask-to-note-from-command', await change(world, ideaId, ['connection', 'create', idOf(save, 'Second'), idOf(save, 'Alpha'), '--strength', 'weak']))
    await page.waitForTimeout(1200)
    await save('command-wire')
    record('mod-to-mod', await change(world, ideaId, ['connection', 'create', one.id, two.id]))
    record('same-again', await change(world, ideaId, ['connection', 'create', one.id, idOf(save, 'Asker')]))
    record('to-itself', await change(world, ideaId, ['connection', 'create', idOf(save, 'Asker'), idOf(save, 'Asker')]))
    await save('refused')
    await between(one.id, two.id)
    await between(idOf(save, 'Asker'), one.id)
    await save('drawn-again')
    for (const title of ['Asker', 'Talker', 'Alpha', 'Second']) await near(save.of('card').find((saved) => saved.title === title))
    for (const saved of [one, two, three]) await near(saved)
    record('wired-screen', await shot(world))
    const count = await page.getByRole('button', { name: 'Connection', exact: true }).count()
    record('pills', count)
    for (let index = 0; index < count; index++) {
      await page.getByRole('button', { name: 'Connection', exact: true }).nth(index).evaluate((pill) => pill.click())
      const editor = page.getByRole('dialog', { name: 'Connection' })
      await editor.waitFor()
      record(`editor-${index}`, await editor.ariaSnapshot())
      await closeDialog(page)
    }
    await undo(page)
    await save('undone')
    await finish(world, record)
  },
}, {
  id: 'boards-mod-inside-group', area, ...keyed,
  async run(world, record) {
    const { s, page, save } = await asking(world, record)
    const inside = (id, title, text, x, y, groupId) => note(id, title, text, x, y, { ...small, groupId })
    const ideaId = await boardOf(world, page, 'Shaped', {
      cards: [group('g1', 'Pack', 0, 0, 560, 200), inside('n1', 'Alpha', 'The launch is on Friday.', 20, 50, 'g1'), inside('n2', 'Beta', 'Twelve bugs are open.', 300, 50, 'g1'),
        mod('slider', 0, 300), mod('select', 380, 300), mod('switch', 760, 640), note('n3', 'Loose', 'Loose words', 0, 700, small), ask('a1', 'Asker', 760, 0), ask('a2', 'Reads group', 760, 300)],
      connections: [wire('w1', 'g1', 'a1', { meta: { groupMode: 'full' } }), wire('w2', 'mod-slider', 'n1', { role: 'modifies' }), wire('w3', 'mod-select', 'g1', { role: 'modifies' }), wire('w4', 'mod-switch', 'n3', { role: 'modifies' }), wire('w5', 'n3', 'g1'), wire('w6', 'n2', 'a2')],
    })
    await save('start')
    const id = named(world, ideaId)
    s.provider.chat(say('Ship on Monday.'))
    await s.asked(id('Asker'), 'When do we ship?')
    record('full-group', await s.seen(id('Asker')))
    await save('asked')
    record('neighbours', await look(world, ['graph', 'neighbors', id('Asker'), '--idea', ideaId]))
    s.provider.chat(say('Beta says twelve.'))
    await s.asked(id('Reads group'), 'How many bugs?')
    record('one-note-in-group', await s.seen(id('Reads group')))
    await s.show(id('Asker'))
    await s.card(id('Asker')).getByRole('button', { name: 'Context', exact: true }).press('Enter')
    const dialog = page.getByRole('dialog').last()
    await dialog.waitFor()
    record('context-view', await dialog.ariaSnapshot())
    record('context-screen', await shot(world))
    await s.dismiss()
    await s.finish()
  },
}]
