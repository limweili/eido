import {
  actions, box, card, cardAt, clearSelection, closeDialog, closedState, connect, dragRow, history, importBoard, note, openBoard, openCardDialog,
  openWire, pick, picked, pills, redo, shot, tracker, tray, undo, wholePage, wire,
} from '../lib/board.mjs'

const area = 'board'
const ask = (id, title, x, y, more) => card('askAi', id, title, x, y, { size: { width: 380, height: 300 }, ...more })

export default [{
  id: 'board-connect-cards', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Joining', {
      cards: [
        note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 0, 220), ask('a1', 'First ask', 420, 0), ask('a2', 'Second ask', 900, 0), note('n3', 'Gamma', 'Gamma body', 0, 440),
      ],
    })
    await save()
    await page.keyboard.press('Escape')
    await connect(page, 'Alpha', 'First ask')
    await save('note-to-ask')
    record('note-to-ask-screen', await shot(world))
    await connect(page, 'Alpha', 'First ask')
    await save('same-pair-again')
    await connect(page, 'First ask', 'Alpha')
    await save('ask-to-note')
    const body = await box(cardAt(page, 'First ask'))
    await connect(page, 'Beta', { x: body.x + body.width / 2, y: body.y + body.height * 0.4 })
    await save('dropped-on-card-body')
    await connect(page, 'Gamma', 'Gamma')
    await save('to-itself')
    const gamma = await box(cardAt(page, 'Gamma'))
    await connect(page, 'Gamma', { x: gamma.x + gamma.width + 160, y: gamma.y + gamma.height / 2 })
    await save('to-empty-canvas')
    record('empty-canvas-screen', await shot(world))
    await page.keyboard.press('Escape')
    await connect(page, 'Alpha', 'Beta')
    await save('note-to-note')
    await connect(page, 'Beta', 'Alpha')
    await save('note-to-note-reverse')
    await connect(page, 'First ask', 'Second ask')
    await save('ask-to-ask')
    record('wires-screen', await shot(world))
    record('history', await history(page))
    let step = 0
    while (await page.getByRole('button', { name: 'Undo' }).isEnabled()) { await undo(page); await save(`undo-${++step}`) }
    for (let index = 1; index <= step; index++) { await redo(page); await save(`redo-${index}`) }
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-edit-wires', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Wires', {
      cards: [
        note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 0, 220), ask('a1', 'Asker', 560, 0),
        card('group', 'g1', 'Pack', 0, 440, { size: { width: 320, height: 220 }, compressionPrompt: 'Short' }), note('n3', 'Gamma', 'In pack', 30, 500, { groupId: 'g1', size: { width: 240, height: 120 } }),
      ],
      connections: [wire('w1', 'n1', 'a1', { meta: { contextOrder: 0, futureKey: { keep: true } } }), wire('w2', 'n2', 'a1', { meta: { contextOrder: 1 } }), wire('w3', 'g1', 'a1', { meta: { contextOrder: 2 } })],
    })
    await save()
    let editor = await openWire(page, 0)
    await editor.getByRole('radio', { name: 'Helps' }).click()
    await save('helps-again')
    await editor.getByRole('radio', { name: 'Avoid' }).click()
    await save('avoid')
    record('avoid-screen', await shot(world))
    await editor.getByRole('textbox', { name: 'Reason' }).fill('  Too slow for us  ')
    await editor.getByRole('textbox', { name: 'Reason' }).press('Enter')
    await save('reason-by-enter')
    await editor.getByRole('textbox', { name: 'Reason' }).fill('Too costly')
    await closeDialog(page)
    await save('reason-by-close')
    editor = await openWire(page, 0)
    await editor.getByRole('textbox', { name: 'Reason' }).fill('   ')
    await editor.getByRole('textbox', { name: 'Reason' }).press('Enter')
    await save('reason-blank')
    await editor.getByRole('radio', { name: 'Light' }).click()
    await save('light')
    await editor.getByRole('radio', { name: 'Light' }).press('ArrowLeft')
    await save('strong-by-key')
    await editor.getByRole('radio', { name: 'Strong' }).press('ArrowRight')
    await save('light-by-key')
    await closeDialog(page)
    editor = await openWire(page, 2)
    await editor.getByRole('radio', { name: 'Always' }).click()
    await save('group-always')
    await editor.getByRole('radio', { name: 'Auto' }).click()
    await save('group-auto')
    record('group-wire', await editor.ariaSnapshot())
    await closeDialog(page)
    editor = await openWire(page, 1)
    await editor.getByRole('menuitem', { name: 'Remove connection' }).click()
    await save('removed')
    record('removed-screen', await shot(world))
    let step = 0
    while (await page.getByRole('button', { name: 'Undo' }).isEnabled()) { await undo(page); await save(`undo-${++step}`) }
    for (let index = 1; index <= step; index++) { await redo(page); await save(`redo-${index}`) }
    record('count', await pills(page).count())
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-ai-wires', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Room', {
      cards: [...Array.from({ length: 9 }, (_, index) => note(`n${index}`, `Voice ${index}`, `Role ${index}`, 0, index * 130, { size: { width: 220, height: 120 } })), ask('a1', 'Asker', 900, 440)],
      connections: Array.from({ length: 9 }, (_, index) => wire(`w${index}`, `n${index}`, 'a1', { meta: { contextOrder: index } })),
    })
    await save()
    const toAi = async (index) => {
      const editor = await openWire(page, index)
      const choice = editor.getByRole('radio', { name: 'AI', exact: true })
      const allowed = await choice.isEnabled()
      if (allowed) await choice.click()
      return { editor, allowed }
    }
    const first = await toAi(0)
    await save('first-ai')
    record('first-ai-editor', await first.editor.ariaSnapshot())
    record('first-ai-screen', await shot(world))
    await first.editor.getByRole('combobox', { name: 'Model' }).or(first.editor.getByRole('button', { name: 'Model' })).first().click()
    record('model-list', await wholePage(page))
    await page.keyboard.press('Escape')
    await save('model-list-closed')
    if (await page.getByRole('dialog', { name: 'Connection' }).count()) await closeDialog(page)
    const allowed = []
    for (let index = 1; index < 9; index++) {
      const { editor, allowed: could } = await toAi(index)
      allowed.push(could)
      if (!could) record(`full-room-${index}`, await editor.ariaSnapshot())
      await save(`ai-${index}`)
      await closeDialog(page)
    }
    record('allowed', allowed)
    record('room-screen', await shot(world))
    const back = await openWire(page, 0)
    await back.getByRole('radio', { name: 'Helps' }).click()
    await save('ai-removed')
    await back.getByRole('radio', { name: 'AI', exact: true }).click()
    await save('ai-again')
    await back.getByRole('radio', { name: 'Avoid' }).click()
    await save('ai-to-avoid')
    await closeDialog(page)
    for (let index = 1; index <= 4; index++) { await undo(page); await save(`undo-${index}`) }
    record('history', await history(page))
    await clearSelection(page)
    await pick(page, 'Voice 0')
    await pick(page, 'Voice 1', 'Shift')
    record('room-actions', await actions(page))
    await tray(page, 'AI room').click()
    await save('room-from-notes')
    record('room-from-notes-screen', await shot(world))
    record('room-picked', await picked(page))
    await undo(page)
    await save('room-from-notes-undo')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-context-list', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Context', {
      cards: [
        note('n1', 'Alpha', 'Alpha body', 0, 0, { size: { width: 240, height: 120 } }), note('n2', 'Beta', 'Beta body', 0, 150, { size: { width: 240, height: 120 } }), note('n3', 'Delta', 'Delta body', 0, 300, { size: { width: 240, height: 120 } }), ask('a1', 'Asker', 520, 0),
        card('group', 'g1', 'Pack', 0, 450, { size: { width: 320, height: 220 }, compressionPrompt: 'Short' }), note('n4', 'Gamma', 'In pack', 30, 510, { groupId: 'g1', size: { width: 240, height: 120 } }), note('n5', 'Omega', 'Never this', 520, 420, { size: { width: 240, height: 120 } }),
      ],
      connections: [wire('w1', 'n1', 'a1'), wire('w2', 'n2', 'a1'), wire('w3', 'n3', 'a1', { strength: 'weak' }), wire('w4', 'g1', 'a1'), wire('w5', 'n5', 'a1', { polarity: 'pushesAgainst', reason: 'Old' })],
    })
    await save()
    const dialog = await openCardDialog(page, 'Asker', 'Context')
    record('opened', await dialog.ariaSnapshot())
    record('opened-screen', await shot(world))
    const grips = dialog.getByRole('list', { name: 'Strong' }).getByRole('button', { name: 'Drag to rearrange' })
    await grips.nth(0).focus()
    await page.keyboard.press('ArrowDown')
    await save('moved-down')
    await grips.nth(2).focus()
    await page.keyboard.press('ArrowUp')
    await save('moved-up')
    await dragRow(page, grips.nth(0), dialog.getByRole('list', { name: 'Strong' }).getByRole('listitem').nth(2))
    await save('dragged')
    record('dragged-rows', await dialog.ariaSnapshot())
    await dragRow(page, grips.nth(0), dialog.getByRole('list', { name: 'Strong' }).getByRole('listitem').nth(2), { key: 'Escape' })
    await save('drag-with-escape')
    record('after-escape', await page.getByRole('dialog').count())
    await dialog.getByRole('button', { name: 'Strong connection for Alpha' }).click()
    await save('alpha-light')
    await dialog.getByRole('button', { name: 'Strong connection for Delta' }).click()
    await save('delta-strong')
    await dialog.getByRole('button', { name: 'Strong connection for Omega' }).click()
    await save('omega-light')
    await dialog.getByRole('button', { name: 'Compacted group for Pack' }).click()
    await save('pack-compacted')
    await dialog.getByRole('button', { name: 'Remove connection: Beta' }).click()
    await save('beta-removed')
    record('changed-rows', await dialog.ariaSnapshot())
    await dialog.getByRole('radio', { name: 'Prompt' }).click()
    record('prompt', await dialog.ariaSnapshot())
    await dialog.getByRole('button', { name: 'Copy', exact: true }).first().click()
    record('prompt-copied', await world.clipboard())
    await dialog.getByRole('radio', { name: 'Overview' }).click()
    await dialog.getByRole('button', { name: 'Go to card: Alpha' }).click()
    await save('went-to-alpha')
    record('went-to-alpha-screen', await shot(world))
    record('went-to-alpha-picked', await picked(page))
    let step = 0
    while (await page.getByRole('button', { name: 'Undo' }).isEnabled()) { await undo(page); await save(`undo-${++step}`) }
    await world.close()
    record('closed', closedState(world))
  },
}]
