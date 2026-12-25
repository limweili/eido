import { mod, picture, run } from '../lib/screens.mjs'
import {
  STAMP, box, card, clearSelection, closedState, emptySpot, fitView, history, importBoard, note, openBoard, paste, pick, pickWire, picked,
  pickedWires, redo, redoAll, shot, text, tracker, tray, undo, undoAll, wire,
} from '../lib/board.mjs'

const area = 'board'
const message = (id, role, value) => ({ id, role, text: value, createdAt: STAMP, ...(role === 'assistant' ? { model: 'openai/gpt-5' } : {}) })
const rich = () => ({
  cards: [
    note('n1', 'Alpha', 'Alpha has marked words inside', 0, 0, { size: { width: 260, height: 240 }, assets: [picture('as1', 'red.png', [220, 60, 50])], headerColor: '#0284c7', headerFill: 'half', zIndex: 3, createdBy: { kind: 'agent', client: 'codex', sessionId: 's1' } }),
    note('n2', 'Beta', 'Beta body', 0, 300),
    { ...mod('slider', 0, 520), id: 'm1' },
    card('askAi', 'a1', 'Asker', 420, 0, {
      model: 'openai/gpt-5', size: { width: 380, height: 420 }, blocks: [{ id: 'ba1', text: 'What next?' }],
      meta: { askV3: { standaloneParticipants: [], activeVersionId: 'av2', versions: [{ id: 'av1', number: 1, createdAt: STAMP, messages: [message('am1', 'user', 'What next?'), message('am2', 'assistant', 'First answer.')] }, { id: 'av2', number: 2, createdAt: STAMP, messages: [message('am3', 'user', 'What next?'), message('am4', 'assistant', 'Second answer.')] }] } },
    }),
    card('group', 'g1', 'Pack', 420, -300, { size: { width: 380, height: 220 }, compressionPrompt: 'Short' }),
    note('n3', 'Gamma', 'Gamma body', 450, -240, { groupId: 'g1' }),
    card('result', 'r1', 'Report', 900, 0, { size: { width: 340, height: 320 } }),
  ],
  connections: [wire('w1', 'n1', 'a1'), wire('w2', 'n2', 'a1', { polarity: 'pushesAgainst', reason: 'Old' }), wire('w3', 'm1', 'a1', { role: 'modifies' }), wire('w4', 'g1', 'a1'), wire('w5', 'a1', 'r1')],
  outputs: [{ id: 'o1', resultCardId: 'r1', chosenVersionId: 'v2', versions: [{ id: 'v1', number: 1, text: 'Draft report.', createdAt: STAMP, fromRunId: 'run-1' }, { id: 'v2', number: 2, text: 'Final report with marked words.', createdAt: STAMP, fromRunId: 'run-2', accepted: true }] }],
  runs: [run('run-1', 'v1', { askAiCardId: 'a1', usedCardIds: ['n1', 'n2'], usedConnectionIds: ['w1', 'w2'] }), run('run-2', 'v2', { askAiCardId: 'a1', usedCardIds: ['n1', 'n2'], usedConnectionIds: ['w1', 'w2'] })],
  highlightTags: [{ id: 't1', name: 'Important', color: 'yellow', createdAt: STAMP }],
  highlights: [{ id: 'h1', cardId: 'n1', tagId: 't1', text: 'marked words', occurrence: 0, createdAt: STAMP }, { id: 'h2', cardId: 'r1', tagId: 't1', text: 'marked words', occurrence: 0, createdAt: STAMP }],
})

export default [{
  id: 'board-delete-cards', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Delete', rich())
    await save()
    record('start', await shot(world))
    await pick(page, 'Alpha')
    await pick(page, 'Beta', 'Shift')
    await page.keyboard.press('Delete')
    await save('two-notes')
    await pick(page, 'Report')
    await page.keyboard.press('Backspace')
    await save('answer-with-outputs')
    await pick(page, 'Asker')
    await tray(page, 'Delete').click()
    await save('ask-by-dock')
    record('after', await shot(world))
    record('undone', await undoAll(page, save))
    record('restored', await shot(world))
    record('redone', await redoAll(page, save))
    await undoAll(page, save, 'again')
    await clearSelection(page)
    await pickWire(page, 0)
    record('wire-picked', [await pickedWires(page), await picked(page)])
    await page.keyboard.press('Delete')
    await save('wire-by-key')
    await clearSelection(page)
    await pickWire(page, 0)
    await pick(page, 'Gamma', 'Shift')
    record('card-and-wire-picked', [await pickedWires(page), await picked(page)])
    await page.keyboard.press('Delete')
    await save('card-and-wire')
    record('undone-pair', await undoAll(page, save, 'pair-undo'))
    record('history', await history(page))
    await world.close()
    record('closed', closedState(world))
    await openBoard(world)
    record('history-after-restart', await history(world.page))
    await fitView(world.page)
    record('reopened', await shot(world))
    await world.close()
    record('closed-again', closedState(world))
  },
}, {
  id: 'board-duplicate', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Copies', rich())
    await save()
    for (const title of ['Alpha', 'SLIDER', 'Asker', 'Report', 'Pack', 'Gamma']) {
      await clearSelection(page)
      await pick(page, title)
      await tray(page, 'Duplicate').click()
      await save(`duplicate-${title}`)
      record(`picked-${title}`, await picked(page))
      await clearSelection(page)
      await pick(page, title)
      const withWires = tray(page, 'Duplicate + connections')
      record(`can-keep-wires-${title}`, await withWires.count())
      if (await withWires.count()) await withWires.click()
      await save(`with-wires-${title}`)
    }
    record('screen', await shot(world))
    for (let index = 1; index <= 11; index++) { await undo(page); await save(`undo-${index}`) }
    await redo(page)
    await save('redo')
    await undo(page)
    await clearSelection(page)
    await pick(page, 'Beta')
    for (let index = 1; index <= 3; index++) { await tray(page, 'Duplicate').click(); await save(`repeat-${index}`); record(`repeat-picked-${index}`, await picked(page)) }
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-copy-paste', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Other', { cards: [note('x1', 'Elsewhere', 'Other body', 0, 0)] })
    await importBoard(world, page, 'Source', rich())
    await save()
    await pick(page, 'Alpha')
    await pick(page, 'Asker', 'Shift')
    await pick(page, 'Pack', 'Shift')
    await page.keyboard.press('Control+c')
    record('copied', await world.clipboard())
    await emptySpot(page, 1180, 600)
    await paste(world)
    await save('pasted')
    record('pasted-picked', await picked(page))
    await emptySpot(page, 1080, 560)
    await paste(world)
    await save('pasted-again')
    record('pasted-screen', await shot(world))
    await undo(page)
    await save('undo')
    await undo(page)
    await save('undo-2')
    const go = async (name) => {
      await page.keyboard.press('Control+k')
      await page.getByRole('button', { name: `Open "${name}"`, exact: true }).click()
      await page.locator('header .idea-pill', { hasText: name }).waitFor()
      await page.keyboard.press('Escape')
      await world.settle()
    }
    await go('Other')
    await emptySpot(page, 640, 620)
    await paste(world)
    await save('pasted-elsewhere')
    record('elsewhere-screen', await shot(world))
    await go('Source')
    await clearSelection(page)
    await pick(page, 'Beta')
    await page.keyboard.press('Control+c')
    await emptySpot(page, 1180, 600)
    await paste(world, text('Text from another app'))
    await save('outside-text-wins')
    await clearSelection(page)
    await page.keyboard.press('n')
    await page.keyboard.press('Escape')
    await save('empty-note')
    await clearSelection(page)
    const blank = await box(page.locator('.react-flow__node').last())
    await page.mouse.click(blank.x + blank.width * 0.66, blank.y + 5)
    record('empty-picked', await picked(page))
    await page.keyboard.press('Control+c')
    record('empty-copied', await world.clipboard())
    await emptySpot(page, 1180, 300)
    await paste(world)
    await save('empty-pasted')
    await clearSelection(page)
    await pick(page, 'Beta')
    await page.keyboard.press('Control+c')
    record('beta-copied', await world.clipboard())
    await page.evaluate(() => {
      const range = document.createRange()
      range.selectNodeContents([...document.querySelectorAll('.react-flow__node p')].find((item) => item.textContent.includes('Second answer')))
      getSelection().removeAllRanges()
      getSelection().addRange(range)
    })
    await page.keyboard.press('Control+c')
    record('page-text-copied', await world.clipboard())
    await page.evaluate(() => getSelection().removeAllRanges())
    await clearSelection(page)
    await pick(page, 'Beta')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+v')
    await save('text-then-cards')
    const kept = await world.clipboard()
    await world.close()
    record('closed', closedState(world))
    const again = await openBoard(world)
    await save('reopened')
    await emptySpot(again, 1100, 640)
    await paste(world, ...kept)
    await save('pasted-after-restart')
    await world.close()
    record('closed-again', closedState(world))
  },
}, {
  id: 'board-select-all', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Thirty', {
      cards: Array.from({ length: 32 }, (_, index) => note(`n${index}`, `Item ${index}`, `Text ${index}`, (index % 8) * 280, Math.floor(index / 8) * 180)),
      connections: Array.from({ length: 6 }, (_, index) => wire(`w${index}`, `n${index}`, `n${index + 8}`)),
    })
    await save()
    await emptySpot(page, 640, 700)
    await page.keyboard.press('Control+a')
    record('status', await page.getByRole('status').allInnerTexts())
    record('all-screen', await shot(world))
    await page.keyboard.press('Delete')
    await save('delete-after-select-all')
    await page.keyboard.press('Backspace')
    await save('backspace-after-select-all')
    await page.keyboard.press('Control+c')
    record('all-copied', await world.clipboard())
    await page.keyboard.press('Escape')
    record('escaped', [await page.getByRole('status').allInnerTexts(), await picked(page)])
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+v')
    await save('all-pasted')
    await fitView(page)
    record('pasted-screen', await shot(world))
    await undo(page)
    await save('all-paste-undone')
    await world.close()
    record('closed', closedState(world))
  },
}]
