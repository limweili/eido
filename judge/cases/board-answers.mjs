import { seedKeys } from '../lib/ai-runs.mjs'
import { mixedBoard } from '../lib/screens.mjs'
import {
  STAMP, card, cardAt, clearSelection, closedState, fitView, history, importBoard, note, openBoard, pick, redo, shot, tracker, undo,
} from '../lib/board.mjs'

const area = 'board'
const pickOnly = (kinds) => {
  const { cards, connections, outputs, runs } = mixedBoard().board
  const kept = cards.filter(({ id }) => kinds.includes(id))
  const has = (id) => kinds.includes(id)
  return { cards: kept, connections: connections.filter(({ from, to }) => has(from.cardId) && has(to.cardId)), outputs: outputs.filter(({ resultCardId }) => has(resultCardId)), runs }
}

export default [{
  id: 'board-ask-settings', area, seedRoot: seedKeys('openrouter', 'linkup'),
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Asking', {
      cards: [
        card('askAi', 'a1', 'Asker', 0, 0, { size: { width: 480, height: 420 }, meta: { unknownKey: { kept: true } } }), card('askAi', 'a2', 'Old settings', 560, 0, { size: { width: 480, height: 420 }, agentic: true, meta: { reachMode: 'research', researchDepth: 'XL', unknownKey: 1 } }),
      ],
    })
    await save('start')
    const reach = (at) => at.getByRole('button', { name: /^(Web|Web on|Research)$/ })
    for (const title of ['Asker', 'Old settings']) {
      const at = cardAt(page, title)
      await pick(page, title)
      const shown = []
      for (let index = 0; index < 4; index++) {
        shown.push(await reach(at).evaluate((button) => [button.getAttribute('aria-label'), button.getAttribute('aria-pressed')]))
        await reach(at).click()
        await save(`${title}-reach-${index}`)
      }
      record(`${title}-reach`, shown)
      record(`${title}-history`, await history(page))
    }
    const at = cardAt(page, 'Asker')
    await pick(page, 'Asker')
    while (await reach(at).getAttribute('aria-label') !== 'Research') await reach(at).click()
    await at.getByRole('textbox', { name: 'Ask AI' }).fill('What is new?')
    await page.keyboard.press('Enter')
    const depths = at.getByRole('radiogroup', { name: 'How deep to look' })
    await depths.waitFor()
    record('depths', await depths.getByRole('radio').evaluateAll((items) => items.map((item) => [item.textContent, item.getAttribute('aria-checked')])))
    record('depths-screen', await shot(world))
    for (const depth of ['XL', 'L', 'S', 'M']) { await depths.getByRole('radio', { name: depth, exact: true }).click(); await save(`depth-${depth}`) }
    await at.getByRole('textbox', { name: 'Ask AI' }).fill('')
    await reach(at).click()
    await save('reach-off')
    record('nothing-sent', world.network.filter(({ url }) => /chat|research|search/.test(url)))
    await at.getByRole('combobox', { name: 'Model' }).press('Enter')
    const reasoning = page.getByRole('radiogroup', { name: 'Reasoning' })
    await reasoning.waitFor()
    for (const effort of ['High', 'Off', 'Med']) { await reasoning.getByRole('radio', { name: effort, exact: true }).click(); await save(`effort-${effort}`); if (!await reasoning.count()) { await at.getByRole('combobox', { name: 'Model' }).press('Enter'); await reasoning.waitFor() } }
    await page.getByRole('option', { name: 'Gemini 3.7 Flash' }).first().click()
    await save('model')
    if (await reasoning.count()) await page.keyboard.press('Escape')
    record('history', await history(page))
    await world.close()
    await openBoard(world)
    await save('restarted')
    await fitView(world.page)
    record('restarted-screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-conversation-settings', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Talking', { cards: [card('conversation', 'c1', 'Talk', 0, 0, { size: { width: 360, height: 340 }, conversationStyle: 'debate', conversationTurns: 2 }), card('conversation', 'c2', 'Plain', 460, 0, { size: { width: 360, height: 340 } })] })
    await save('start')
    for (const title of ['Talk', 'Plain']) {
      const at = cardAt(page, title)
      await pick(page, title)
      const style = at.getByRole('combobox', { name: 'Style' })
      await style.click()
      const names = (await page.getByRole('option').allInnerTexts()).map((name) => name.split('\n')[0])
      record(`${title}-styles`, [await style.innerText(), names])
      await page.keyboard.press('Escape')
      for (const name of names) {
        if (!await page.getByRole('option').count()) await style.click()
        await page.getByRole('option', { name }).click()
        await save(`${title}-${name}`)
      }
      const turns = at.getByRole('spinbutton', { name: 'Turns each' })
      for (let index = 0; index < 24 && await at.getByRole('button', { name: 'Increase turns' }).isEnabled(); index++) await at.getByRole('button', { name: 'Increase turns' }).click()
      record(`${title}-most`, await turns.innerText())
      await save(`${title}-most-saved`)
      for (let index = 0; index < 24 && await at.getByRole('button', { name: 'Decrease turns' }).isEnabled(); index++) await at.getByRole('button', { name: 'Decrease turns' }).click()
      record(`${title}-least`, await turns.innerText())
      await save(`${title}-least-saved`)
      await turns.focus()
      const seen = []
      for (const key of ['End', 'ArrowUp', 'ArrowDown', 'Home', 'ArrowDown', 'ArrowUp']) { await page.keyboard.press(key); seen.push([key, await turns.innerText()]) }
      record(`${title}-keys`, seen)
      await save(`${title}-keys-saved`)
    }
    record('history', await history(page))
    record('screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-answer-versions', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    const rich = pickOnly(['plan', 'risk', 'ask', 'answer'])
    const fingerprint = (cardId, label) => ({ cardId, label, kind: 'note', hash: 'older' })
    rich.outputs[0].versions[1].sourceContext = { version: 1, sources: [fingerprint('plan', 'Plan'), fingerprint('risk', 'Risk')] }
    const group = { id: 'pile', kind: 'group', title: 'Pile', blocks: [], compressionPrompt: 'Keep the numbers.', position: { x: 0, y: 700 }, size: { width: 520, height: 320 } }
    await importBoard(world, page, 'Answers', {
      ...rich, cards: [...rich.cards, group, note('m1', 'Member', 'Member body', 40, 760, { groupId: 'pile' })],
      outputs: [...rich.outputs, { id: 'out-pile', resultCardId: 'pile', chosenVersionId: 'g2', versions: [{ id: 'g1', number: 1, text: 'First summary', createdAt: STAMP, fromRunId: 'run-1' }, { id: 'g2', number: 2, text: 'Second summary', createdAt: STAMP, fromRunId: 'run-2' }] }],
    })
    await save('start')
    const at = cardAt(page, 'Summary')
    const press = async (name, button) => { await at.getByRole('button', { name: button, exact: true }).last().press('Enter'); await save(name) }
    await pick(page, 'Summary')
    await press('version-1', 'Version 1')
    await press('kept', 'Keep this')
    record('actions-when-kept', await at.getByRole('button').evaluateAll((items) => items.map((item) => [item.getAttribute('aria-label') ?? item.textContent, item.getAttribute('aria-pressed')])))
    await at.getByRole('button', { name: /^(Keep this|Kept)$/ }).last().press('Enter')
    await save('not-kept')
    await press('version-2', 'Version 2')
    await press('unkept', 'Keep this')
    record('history-before-note', await history(page))
    await press('note-from-answer', 'Create note')
    await pick(page, 'Summary')
    await at.getByRole('group', { name: 'AI' }).getByRole('button', { name: 'Create note' }).press('Enter')
    await save('note-from-follow-up')
    await fitView(page)
    record('notes-screen', await shot(world))
    await undo(page)
    await save('undo-note')
    await undo(page)
    await save('undo-second')
    if ((await history(page)).redo) { await redo(page); await save('redo-note') }
    await pick(page, 'Summary')
    await press('follow-up-toggled', 'Follow up')
    const changed = at.getByRole('button', { name: /^Source changed/ })
    await changed.press('Enter')
    record('source-changes', await page.getByRole('dialog', { name: 'Source changed' }).ariaSnapshot())
    record('source-screen', await shot(world))
    await page.getByRole('button', { name: 'Dismiss', exact: true }).press('Enter')
    await save('source-dismissed')
    record('source-notice-left', await changed.count())
    await clearSelection(page)
    await pick(page, 'Risk')
    await page.keyboard.press('Delete')
    await save('source-deleted')
    record('source-notice-again', await changed.count())
    record('history-after', await history(page))
    const ask = cardAt(page, 'Decision')
    await pick(page, 'Decision')
    await ask.getByRole('list', { name: 'Messages' }).getByRole('button', { name: 'Create note' }).first().press('Enter')
    await save('note-from-message')
    await undo(page)
    await save('undo-message-note')
    await clearSelection(page)
    await pick(page, 'Pile')
    await cardAt(page, 'Pile').getByRole('button', { name: 'Details' }).press('Enter')
    const details = page.getByRole('dialog').last()
    await details.waitFor()
    record('group-details', await details.ariaSnapshot())
    for (const name of ['Version 1', 'Keep this', 'Create note']) {
      const button = details.getByRole('button', { name, exact: true })
      record(`group-${name}-offered`, await button.count())
      if (await button.count()) { await button.first().press('Enter'); await save(`group-${name}`) }
    }
    record('group-screen', await shot(world))
    for (let index = 0; index < 3 && await page.getByRole('dialog').count(); index++) { await page.keyboard.press('Escape'); await page.waitForTimeout(200) }
    await world.close()
    await openBoard(world)
    await save('restarted')
    await fitView(world.page)
    record('restarted-screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-room-from-notes', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Room', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Beta', 'Beta body', 0, 200), note('n3', 'Gamma', 'Gamma body', 0, 400), card('title', 't1', undefined, 0, -140, { blocks: [{ id: 'bt', text: 'Heading' }], size: { width: 320, height: 82 } })] })
    await save()
    const room = page.getByRole('toolbar').getByRole('button', { name: 'AI room', exact: true })
    await pick(page, 'Alpha')
    record('one-note', await room.count())
    await pick(page, 'Beta', 'Shift')
    await pick(page, 'Heading', 'Shift')
    record('with-a-title', await room.count())
    await clearSelection(page)
    await pick(page, 'Alpha')
    await pick(page, 'Beta', 'Shift')
    await pick(page, 'Gamma', 'Shift')
    await room.click()
    await save('room')
    await fitView(page)
    await clearSelection(page)
    record('room-screen', await shot(world))
    for (let index = 1; (await history(page)).undo && index < 8; index++) { await undo(page); await save(`undo-${index}`) }
    while ((await history(page)).redo) await redo(page)
    await save('redone')
    await world.close()
    record('closed', closedState(world))
  },
}]
