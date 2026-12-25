import {
  actions, box, card, cardAt, clearSelection, closeDialog, closedState, drag, dragCard, dragRow, fitView, grip, groupMenu, history, importBoard,
  middle, note, openBoard, openCardDialog, pick, picked, redo, shot, tracker, tray, undo, wire, zoomOut,
} from '../lib/board.mjs'

const area = 'board'
const group = (id, title, x, y, width, height, more) => card('group', id, title, x, y, { size: { width, height }, compressionPrompt: 'Short', ...more })

export default [{
  id: 'board-make-groups', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Making', {
      cards: [
        note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 320, 60), note('n3', 'Gamma', 'Gamma body', 640, 0), note('n4', 'Delta', 'Delta body', 0, 380),
        card('title', 't1', undefined, 320, 400, { blocks: [{ id: 'bt', text: 'Banner' }], size: { width: 320, height: 82 } }), group('g1', 'Old', 700, 340, 320, 220),
      ],
    })
    await save()
    await pick(page, 'Alpha')
    record('one-card-actions', await actions(page))
    await pick(page, 'Beta', 'Shift')
    record('two-card-actions', await actions(page))
    await tray(page, 'Group').click()
    await save('grouped-two')
    record('grouped-two-picked', await picked(page))
    record('grouped-screen', await shot(world))
    await undo(page)
    await save('grouped-undo')
    await redo(page)
    await save('grouped-redo')
    await clearSelection(page)
    await pick(page, 'Delta')
    await pick(page, 'Banner', 'Shift')
    record('note-and-title-actions', await actions(page))
    await pick(page, 'Old', 'Shift')
    await pick(page, 'Gamma', 'Shift')
    record('mixed-picked', await picked(page))
    await tray(page, 'Group').click()
    await save('grouped-mixed')
    await clearSelection(page)
    await zoomOut(page)
    await fitView(page)
    record('mixed-screen', await shot(world))
    record('history', await history(page))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-group-members', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Members', {
      cards: [
        group('g1', 'Large', 0, 0, 760, 460), group('g2', 'Small', 420, 60, 320, 300), group('g3', 'Far', 0, 520, 420, 260),
        note('n1', 'Alpha', 'Alpha body', 40, 80, { groupId: 'g1', size: { width: 220, height: 120 } }), note('n2', 'Beta', 'Beta body', 860, 60, { size: { width: 220, height: 120 } }), note('n3', 'Gamma', 'Gamma body', 860, 300, { size: { width: 220, height: 120 } }),
      ],
    })
    await save()
    const place = async (title, x, y) => {
      const [from, to] = [await grip(page, title), await box(page.getByRole('group', { name: /: Large/ }).first())]
      const zoom = to.width / 760
      const at = await box(cardAt(page, title))
      await drag(page, from, { x: from.x + to.x + x * zoom - at.x, y: from.y + to.y + y * zoom - at.y })
      await clearSelection(page)
    }
    await place('Beta', 60, 280)
    await save('into-large')
    await place('Beta', 470, 140)
    await save('into-small-inside-large')
    await place('Beta', 860, 60)
    await save('out-again')
    await dragCard(page, 'Large', 30, 20)
    await save('group-dragged')
    await clearSelection(page)
    await zoomOut(page)
    await fitView(page)
    record('dragged-screen', await shot(world))
    for (let index = 1; index <= 4; index++) { await undo(page); await save(`undo-${index}`) }
    await clearSelection(page)
    await pick(page, 'Gamma')
    await groupMenu(page)
    record('group-menu', await page.getByRole('menu', { name: 'Group' }).ariaSnapshot())
    await page.getByRole('menuitemradio', { name: 'Far' }).click()
    await save('menu-into-far')
    record('menu-screen', await shot(world))
    await groupMenu(page)
    await page.getByRole('menuitemradio', { name: 'Large' }).click()
    await save('menu-into-large')
    await groupMenu(page)
    await page.getByRole('menuitemradio', { name: 'No group' }).click()
    await save('menu-no-group')
    for (let index = 1; index <= 3; index++) { await undo(page); await save(`menu-undo-${index}`) }
    record('history', await history(page))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-group-details', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Details', {
      cards: [
        group('g1', 'Pack', 0, 0, 620, 420), note('n1', 'Alpha', 'Alpha body', 30, 60, { groupId: 'g1' }), note('n2', 'Beta', 'Beta body', 320, 60, { groupId: 'g1' }), note('n3', 'Gamma', 'Gamma body', 30, 240, { groupId: 'g1', size: { width: 260, height: 140 } }),
        card('askAi', 'a1', 'Asker', 720, 0, { size: { width: 380, height: 300 } }), group('g2', 'Spare', 0, 480, 320, 220), note('n4', 'Delta', 'In spare', 20, 540, { groupId: 'g2', size: { width: 260, height: 120 } }),
      ],
      connections: [wire('w1', 'g1', 'a1'), wire('w2', 'n1', 'a1')],
    })
    await save()
    let dialog = await openCardDialog(page, 'Pack', 'Details')
    record('details', await dialog.ariaSnapshot())
    record('details-screen', await shot(world))
    const name = dialog.getByRole('textbox', { name: 'Name', exact: true })
    await name.fill('Renamed pack')
    await name.press('Tab')
    await save('renamed')
    const prompt = dialog.getByRole('textbox', { name: 'Compaction prompt' })
    await prompt.fill('Only the dates.')
    await prompt.press('Tab')
    await save('prompt')
    await dialog.getByRole('button', { name: 'View compaction prompt' }).click()
    record('raw-prompt', await dialog.getByRole('region', { name: 'Compaction prompt' }).ariaSnapshot())
    await dialog.getByRole('button', { name: 'Reset' }).click()
    await save('prompt-reset')
    const grips = dialog.getByRole('button', { name: 'Drag to rearrange' })
    record('rows', [await grips.count(), await dialog.getByRole('list', { name: 'Context' }).ariaSnapshot()])
    if (await grips.count()) {
      await grips.nth(0).focus()
      await page.keyboard.press('ArrowDown')
      await save('row-down')
      await grips.nth(2).focus()
      await page.keyboard.press('ArrowUp')
      await save('row-up')
      const rows = dialog.getByRole('list', { name: 'Context' }).getByRole('listitem')
      await dragRow(page, grips.nth(0), rows.nth(2))
      await save('row-dragged')
      record('rows-dragged', await dialog.getByRole('list', { name: 'Context' }).ariaSnapshot())
    }
    await closeDialog(page)
    await clearSelection(page)
    await undo(page)
    await save('undo-order')
    record('history', await history(page))
    dialog = await openCardDialog(page, 'Renamed pack', 'Details')
    await dialog.getByRole('button', { name: 'Go to card: Gamma' }).click()
    record('go-to-card', await picked(page))
    await page.waitForTimeout(600)
    record('go-to-card-screen', await shot(world))
    await save('went-to-card')
    await page.getByRole('button', { name: 'Fit View' }).click()
    await clearSelection(page)
    dialog = await openCardDialog(page, 'Renamed pack', 'Details')
    await dialog.getByRole('button', { name: 'Delete group' }).click()
    const ask = page.getByRole('dialog', { name: 'Delete group' }).or(page.getByRole('alertdialog', { name: 'Delete group' })).last()
    record('confirm', await ask.ariaSnapshot())
    await ask.getByRole('button', { name: 'Cancel' }).click()
    await save('delete-cancelled')
    await page.keyboard.press('Escape')
    await clearSelection(page)
    const other = await middle(cardAt(page, 'Asker'))
    await pick(page, 'Renamed pack')
    await page.keyboard.press('Delete')
    await ask.waitFor()
    await page.mouse.click(other.x, other.y)
    record('confirm-still-open', await ask.count())
    if (!await ask.count()) await page.keyboard.press('Delete')
    await ask.getByRole('button', { name: 'Delete group' }).click()
    await save('deleted-by-key')
    record('deleted-screen', await shot(world))
    await undo(page)
    await save('delete-undone')
    await clearSelection(page)
    await pick(page, 'Spare')
    await tray(page, 'Delete group').click()
    await ask.getByRole('button', { name: 'Delete group' }).click()
    await save('deleted-by-dock')
    record('redo-after-new-delete', await history(page))
    dialog = await openCardDialog(page, 'Renamed pack', 'Details')
    await dialog.getByRole('button', { name: 'Delete group' }).click()
    await ask.getByRole('button', { name: 'Delete group' }).click()
    await save('deleted-in-details')
    await undo(page)
    await save('undo-details-delete')
    await undo(page)
    await save('undo-dock-delete')
    await world.close()
    record('closed', closedState(world))
  },
}]
