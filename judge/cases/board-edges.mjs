import { mod, picture, solidPng } from '../lib/screens.mjs'
import { seedKeys } from '../lib/ai-runs.mjs'
import { drawn, noisy, webPage, website } from '../lib/board-web.mjs'
import {
  STAMP, actions, appendToBody, box, card, cardAt, clearSelection, closeDialog, closedState, connect, dock, drag, dragCard, emptySpot, file, fitView, grip, groupMenu, history, idOf, importBoard,
  marquee, middle, note, openBoard, openWire, outside, paste, pick, picked, pickedWires, readRows, redo, redoAll, shot, stillCamera, text, topbar, tracker,
  tray, undo, undoAll, until, wire, zoomOut,
} from '../lib/board.mjs'

const area = 'board'
const small = { size: { width: 220, height: 120 } }
const group = (id, title, x, y, width, height) => card('group', id, title, x, y, { size: { width, height }, compressionPrompt: 'Short' })
const ask = (id, title, x, y, more = {}) => card('askAi', id, title, x, y, { size: { width: 380, height: 300 }, ...more })
const ideaOf = (world, name) => [...readRows(world)].find(([key, { payload }]) => key.startsWith('idea ') && payload.name === name)[1].payload.id
const named = (page, words) => page.getByRole('group', { name: new RegExp(words) }).first()
const signed = (ideaId) => ['--idea', ideaId, '--agent-client', 'judge', '--agent-session', 'session-1']

async function fromCli(world, ideaId, words) {
  await world.settle()
  const { revision } = JSON.parse((await world.cli(['status'])).stdout).result
  const reply = await world.cli([...words, ...signed(ideaId), '--expected-revision', String(revision), '--apply'])
  return [reply.code, JSON.parse(reply.stdout || '{}').error?.code ?? '']
}

async function pull(page, title, corner, dx, dy) {
  const from = await middle(cardAt(page, title).getByRole('button', { name: `Resize card from ${corner}` }))
  await drag(page, from, { x: from.x + dx, y: from.y + dy })
}

const rowsNow = (world) => JSON.stringify([...readRows(world)])

const holdMessages = (world) => world.electron.evaluate(({ BrowserWindow }) => {
  const contents = BrowserWindow.getAllWindows()[0].webContents
  const send = contents.send
  let passed = false
  globalThis.judgeWaiting = []
  contents.send = (...words) => {
    if (passed) { globalThis.judgeWaiting.push(words); return }
    passed = true
    send.apply(contents, words)
  }
  globalThis.judgeRelease = () => {
    delete contents.send
    for (const words of globalThis.judgeWaiting) contents.send(...words)
  }
})

const facts = (page) => page.locator('.react-flow__node').evaluateAll((nodes) => nodes.map((node) => [node.getAttribute('aria-label'), node.style.transform, node.offsetWidth, node.offsetHeight, node.style.zIndex, (node.innerText || '').replace(/\s+/g, ' ').slice(0, 80)]).sort())
const wires = (page) => page.locator('.react-flow__edge').evaluateAll((edges) => edges.map((edge) => [edge.getAttribute('aria-label'), edge.querySelector('path')?.getAttribute('d'), (edge.textContent || '').trim()]).sort())

export default [{
  id: 'board-playback-every-change', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Told', {
      cards: [note('n1', 'Alpha', 'Alpha body', 0, 0, small), note('n2', 'Beta', 'Beta body', 0, 200, small), note('n3', 'Gamma', 'Gamma body', 0, 400, small), ask('a1', 'Asker', 420, 0), group('g1', 'Pack', 420, 380, 420, 240), note('n4', 'Delta', 'In pack', 450, 440, { ...small, groupId: 'g1' })],
      connections: [wire('w1', 'n1', 'a1'), wire('w2', 'n2', 'a1')],
    })
    await save()
    const ideaId = ideaOf(world, 'Told')
    await pick(page, 'Gamma')
    await pull(page, 'Gamma', 'bottom right', 60, 50)
    await save('resized')
    await groupMenu(page)
    await page.getByRole('menuitemradio', { name: 'Pack' }).click()
    await save('joined-group')
    await groupMenu(page)
    await page.getByRole('menuitemradio', { name: 'No group' }).click()
    await save('left-group')
    await clearSelection(page)
    const editor = await openWire(page, 0)
    await editor.getByRole('radio', { name: 'Avoid' }).click()
    await closeDialog(page)
    await save('wire-avoid')
    const second = await openWire(page, 1)
    await second.getByRole('menuitem', { name: 'Remove connection' }).click()
    await save('wire-removed')
    await clearSelection(page)
    await pick(page, 'Alpha')
    await pick(page, 'Beta', 'Shift')
    await tray(page, 'Group').click()
    await save('grouped')
    await clearSelection(page)
    record('arranged', await fromCli(world, ideaId, ['card', 'arrange', '--frames', JSON.stringify([{ card: idOf(save, 'Asker'), x: 900, y: 40 }, { card: idOf(save, 'Gamma'), x: 900, y: 420 }])]))
    await page.waitForTimeout(1500)
    await save('arranged-rows')
    record('layered', await fromCli(world, ideaId, ['card', 'layer', 'back', idOf(save, 'Gamma')]))
    await page.waitForTimeout(1500)
    await save('layered-rows')
    await pick(page, 'Pack')
    await page.keyboard.press('Delete')
    await page.getByRole('dialog', { name: 'Delete group' }).or(page.getByRole('alertdialog', { name: 'Delete group' })).last().getByRole('button', { name: 'Delete group' }).click()
    await save('group-deleted')
    await clearSelection(page)
    await fitView(page)
    const saved = rowsNow(world)
    await topbar(page).getByRole('button', { name: 'Playback' }).click()
    const panel = page.getByRole('group', { name: 'Playback' })
    const place = panel.getByRole('progressbar')
    await place.waitFor()
    const total = Number(await place.getAttribute('aria-valuemax'))
    const scene = async (name) => {
      await page.waitForTimeout(700)
      record(name, { at: await place.getAttribute('aria-label'), cards: await facts(page), wires: await wires(page) })
      record(`${name}-screen`, await shot(world))
    }
    for (let index = total; index > 0; index--) { await page.keyboard.press('ArrowLeft'); if (index % 2) await scene(`back-${index}`) }
    await scene('start')
    for (let index = 1; index <= total; index++) { await page.keyboard.press('ArrowRight'); await scene(`event-${index}`) }
    await page.keyboard.press('Escape')
    await panel.waitFor({ state: 'hidden' })
    record('after', [await facts(page), await wires(page)])
    await world.settle()
    record('nothing-saved', rowsNow(world) === saved)
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-marquee-wires', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Boxed', {
      cards: [note('n1', 'Alpha', 'Alpha body', 0, 0, small), note('n2', 'Beta', 'Beta body', 0, 260, small), ask('a1', 'Asker', 620, 0), note('n3', 'Gamma', 'Gamma body', 620, 420, small)],
      connections: [wire('w1', 'n1', 'a1'), wire('w2', 'n2', 'a1'), wire('w3', 'n2', 'n3')],
    })
    await save()
    const [beta, asker, gamma] = [await box(cardAt(page, 'Beta')), await box(cardAt(page, 'Asker')), await box(cardAt(page, 'Gamma'))]
    const left = beta.x + beta.width + 30
    const right = asker.x - 30
    const chosen = async (name) => { record(name, [await pickedWires(page), await picked(page)]); record(`${name}-screen`, await shot(world)) }
    await marquee(page, { x: left, y: beta.y + beta.height + 90 }, { x: right, y: beta.y + 70 })
    await chosen('lower-wires')
    await page.keyboard.press('Delete')
    await save('lower-wires-deleted')
    await undo(page)
    await save('lower-wires-back')
    await clearSelection(page)
    await marquee(page, { x: left, y: asker.y - 20 }, { x: right, y: gamma.y + gamma.height })
    await chosen('all-wires')
    await clearSelection(page)
    await marquee(page, { x: left, y: gamma.y + gamma.height + 20 }, { x: gamma.x + 60, y: gamma.y + 10 })
    await chosen('wire-and-card')
    await page.keyboard.press('Delete')
    await save('wire-and-card-deleted')
    await undoAll(page, save)
    await redoAll(page, save)
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-move-group-and-member', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Together', {
      cards: [group('g1', 'Pack', 0, 0, 560, 300), note('n1', 'Alpha', 'Alpha body', 30, 80, { ...small, groupId: 'g1' }), note('n2', 'Beta', 'Beta body', 290, 80, { ...small, groupId: 'g1' }), note('n3', 'Gamma', 'Gamma body', 700, 60, small), note('n4', 'Delta', 'Delta body', 700, 360, small)],
      connections: [wire('w1', 'n1', 'n3'), wire('w2', 'n4', 'n2')],
    })
    await save()
    await pick(page, 'Pack')
    await pick(page, 'Alpha', 'Shift')
    await pick(page, 'Gamma', 'Shift')
    record('picked', await picked(page))
    await dragCard(page, 'Gamma', 60, 90)
    await save('moved')
    record('moved-screen', await shot(world))
    await dragCard(page, 'Alpha', -20, 40)
    await save('moved-by-member')
    record('actions', await actions(page))
    await page.keyboard.press('Control+c')
    await emptySpot(page, 700, 620)
    await paste(world)
    await save('pasted')
    record('pasted-picked', await picked(page))
    await undoAll(page, save)
    await redoAll(page, save)
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-agent-cards-touched', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Handed', { cards: [group('g1', 'Pack', 300, 620, 420, 240), note('n1', 'Alpha', 'Alpha body', 800, 640, small)] })
    await save()
    const ideaId = ideaOf(world, 'Handed')
    const names = ['front', 'back', 'colour', 'resize', 'bigger', 'grouped', 'joined', 'wired', 'deleted', 'duplicated', 'titled']
    record('made', await outside(world, 'touched', names.map((name, index) => ['card.create', { ideaId, kind: 'note', body: `Agent ${name}`, position: { x: (index % 5) * 300, y: Math.floor(index / 5) * 300 } }])))
    await named(page, 'Agent titled').waitFor()
    await fitView(page)
    await save('made-rows')
    const take = async (name) => { await clearSelection(page); await pick(page, `Agent ${name}`) }
    await take('front')
    await tray(page, 'Bring forward').click()
    await save('brought-front')
    await take('back')
    await tray(page, 'Send back').click()
    await save('sent-back')
    await take('colour')
    await cardAt(page, 'Agent colour').getByRole('button', { name: 'Card colour' }).click()
    await page.locator('.card-color-popover').getByRole('radio', { name: 'Blue' }).click()
    await page.keyboard.press('Escape')
    await save('coloured')
    await take('resize')
    await pull(page, 'Agent resize', 'bottom right', 30, 30)
    await save('resized')
    await take('bigger')
    await tray(page, 'Bigger text').click()
    await save('bigger-text')
    await take('grouped')
    await pick(page, 'Alpha', 'Shift')
    await tray(page, 'Group').click()
    await save('grouped')
    await take('joined')
    await groupMenu(page)
    await page.getByRole('menuitemradio', { name: 'Pack' }).click()
    await save('joined')
    await clearSelection(page)
    await connect(page, 'Agent wired', 'Agent colour')
    await save('wired')
    await take('deleted')
    await page.keyboard.press('Delete')
    await save('deleted')
    await undo(page)
    await save('deleted-undone')
    await take('duplicated')
    await tray(page, 'Duplicate').click()
    await save('duplicated')
    await take('titled')
    await cardAt(page, 'Agent titled').getByRole('button', { name: 'Note title' }).click()
    await cardAt(page, 'Agent titled').getByRole('textbox', { name: 'Note title' }).fill('Mine now')
    await page.keyboard.press('Enter')
    await save('titled')
    await clearSelection(page)
    record('screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-undo-keeps-ai-choices', area, seedRoot: seedKeys('openrouter', 'linkup'),
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Chosen', {
      cards: [note('n1', 'Alpha', 'Alpha body', 620, 0, small), ask('a1', 'Asker', 0, 0, { size: { width: 480, height: 420 }, model: 'openai/gpt-5' }), note('n2', 'Beta', 'Beta body', 620, 300, small)],
      connections: [wire('w1', 'n1', 'a1')],
    })
    await save('start')
    await dragCard(page, 'Asker', 30, 60)
    await save('moved')
    await clearSelection(page)
    await pick(page, 'Alpha')
    await page.keyboard.press('Delete')
    await save('note-deleted')
    const at = cardAt(page, 'Asker')
    await pick(page, 'Asker')
    const model = at.getByRole('combobox', { name: 'Model' })
    const reasoning = page.getByRole('radiogroup', { name: 'Reasoning' })
    await model.press('Enter')
    await reasoning.waitFor()
    await page.getByRole('option', { name: 'Gemini 3.7 Flash' }).first().click()
    await save('model')
    if (!await reasoning.count()) { await model.press('Enter'); await reasoning.waitFor() }
    await reasoning.getByRole('radio', { name: 'High', exact: true }).click()
    await save('effort')
    if (await reasoning.count()) await page.keyboard.press('Escape')
    await at.getByRole('button', { name: /^(Web|Web on|Research)$/ }).click()
    await save('reach')
    await clearSelection(page)
    await appendToBody(page, 'Beta', ' typed since')
    await clearSelection(page)
    await save('beta-typed')
    record('history', await history(page))
    await undo(page)
    await save('undo-delete')
    record('after-undo', await at.ariaSnapshot())
    await undo(page)
    await save('undo-move')
    await redo(page)
    await redo(page)
    await save('redo-both')
    await clearSelection(page)
    await pick(page, 'Asker')
    await page.keyboard.press('Delete')
    await save('deleted')
    await undo(page)
    await save('delete-undone')
    await clearSelection(page)
    record('screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-old-text-sizes', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    const sizes = ['small', 'medium', 'large']
    await importBoard(world, page, 'Old sizes', {
      cards: [...sizes.map((fontSize, index) => note(`n${index}`, `Text ${fontSize}`, `Words that are ${fontSize}`, index * 290, 0, { fontSize })), note('n3', 'Text both', 'Words with both', 870, 0, { fontSize: 'large', meta: { noteFontSize: 1 } }), ...[0, 4, 5, 'large', 'huge'].map((step, index) => note(`s${index}`, `Step ${step}`, `Words at step ${step}`, index * 290, 240, { meta: { noteFontSize: step } }))],
    })
    await save('imported')
    record('screen', await shot(world))
    for (const name of ['Text small', 'Text large', 'Text both', 'Step huge', 'Step 0']) {
      await clearSelection(page)
      await pick(page, name)
      for (const button of ['Bigger text', 'Smaller text']) {
        const on = await tray(page, button).isEnabled()
        record(`${name}-${button}`, on)
        if (on) { await tray(page, button).click(); await save(`${name}-${button}-saved`) }
      }
    }
    await clearSelection(page)
    record('changed-screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-copy-everything', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    const shown = await drawn(page, 'image/jpeg')
    const voice = (id, owner, value) => ({ id, role: 'assistant', text: value, model: 'openai/gpt-5', createdAt: STAMP, participantId: `wire:${owner === 'n1' ? 'w1' : 'w2'}`, noteId: owner })
    await importBoard(world, page, 'Whole', {
      cards: [
        note('n1', 'Alpha', 'Voice one', 0, 0, { size: { width: 260, height: 300 }, assets: [{ id: 'p1', kind: 'image', name: 'page.html preview.jpg', mimeType: 'image/jpeg', dataUrl: `data:image/jpeg;base64,${shown.toString('base64')}`, size: shown.length, createdAt: STAMP, width: 64, height: 48 }, picture('p2', 'red.png', [220, 60, 50])], localHtmlPreview: { sourceId: 'source-1', name: 'page.html', status: 'ready', title: 'A page', assetId: 'p1' } }),
        note('n2', 'Beta', 'Voice two', 0, 340, { ...small, meta: { unknownKey: { kept: true }, noteFontSize: 3, linkPreviewDismissedUrls: ['https://judge.invalid/a'] } }),
        ask('a1', 'Room', 420, 0, {
          size: { width: 420, height: 460 }, blocks: [{ id: 'b1', text: 'Who is right?' }],
          meta: { askV3: { ownAiRemoved: true, standaloneParticipants: [{ id: 'extra', model: 'google/gemini-3.7-flash' }], names: [{ owner: 'n1', card: true, name: 'Ann' }], activeVersionId: 'v1', versions: [{ id: 'v1', number: 1, createdAt: STAMP, messages: [{ id: 'm1', role: 'user', text: 'Who is right?', createdAt: STAMP }, voice('m2', 'n1', 'I am.'), voice('m3', 'n2', 'No, me.')], sourceContext: { version: 1, sources: [{ cardId: 'n1', label: 'Alpha', kind: 'note', hash: 'older' }] } }] } },
        }),
        ask('a2', 'Plain', 420, 500, { size: { width: 420, height: 260 } }),
        { ...mod('slider', 900, 0), id: 'm1' },
      ],
      connections: [wire('w1', 'n1', 'a1', { meta: { aiParticipant: { model: 'openai/gpt-5' } } }), wire('w2', 'n2', 'a1', { meta: { aiParticipant: { model: 'openai/gpt-5' }, contextOrder: 1 } }), wire('w3', 'm1', 'a1', { role: 'modifies' })],
    })
    await save('imported')
    await fitView(page)
    for (const title of ['Room', 'Alpha', 'Plain']) {
      await clearSelection(page)
      await pick(page, title)
      await tray(page, 'Duplicate').click()
      await save(`duplicate-${title}`)
      await undo(page)
      await clearSelection(page)
      await pick(page, title)
      const withWires = tray(page, 'Duplicate + connections')
      if (await withWires.count()) { await withWires.click(); await save(`with-wires-${title}`); await undo(page) }
    }
    await save('undone')
    await clearSelection(page)
    await pick(page, 'Alpha')
    for (const title of ['Beta', 'Room', 'Plain', 'SLIDER']) await pick(page, title, 'Shift')
    record('picked', await picked(page))
    await page.keyboard.press('Control+c')
    await emptySpot(page, 1180, 640)
    await paste(world)
    await save('pasted')
    record('many-actions', await actions(page))
    await clearSelection(page)
    await zoomOut(page)
    await fitView(page)
    record('screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-linked-view', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Away', { cards: [note('t1', 'Goal', 'Goal body', 1500, 900)] })
    await save()
    const [away, goal] = [ideaOf(world, 'Away'), idOf(save, 'Goal')]
    await importBoard(world, page, 'Home', { cards: [note('s1', 'Links', 'Links:', 0, 0, { size: { width: 520, height: 300 } }), note('s2', 'Near', 'Near body', 900, 500)] })
    await save()
    const [home, near] = [ideaOf(world, 'Home'), idOf(save, 'Near')]
    const base = page.url().split(/[?#]/)[0]
    const link = (idea, id, more = '') => `${base}?idea=${idea}&card=${id}${more}`
    await cardAt(page, 'Links').getByRole('textbox', { name: 'Note body' }).click()
    await page.locator('[contenteditable="true"]').first().waitFor()
    await page.keyboard.press('Control+End')
    await paste(world, text(` [placed](${link(home, near, '&x=-120.5&y=40.25&zoom=0.62')}) [half](${link(home, near, '&x=10&y=20')}) [words](${link(home, near, '&x=a&y=b&zoom=c')}) [far](${link(away, goal, '&x=-700&y=-300&zoom=0.8')})`))
    await clearSelection(page)
    await save('links')
    const back = page.getByRole('button', { name: 'Back', exact: true })
    for (const name of ['placed', 'half', 'words']) {
      await cardAt(page, 'Links').getByRole('link', { name, exact: true }).click()
      await page.waitForTimeout(800)
      record(name, [await stillCamera(page), await picked(page)])
      record(`${name}-screen`, await shot(world))
      if (await back.count()) { await back.click(); await page.waitForTimeout(500) }
      await fitView(page)
      await clearSelection(page)
    }
    await cardAt(page, 'Links').getByRole('link', { name: 'far', exact: true }).click()
    await page.locator('header .idea-pill', { hasText: 'Away' }).waitFor()
    await world.settle()
    await page.waitForTimeout(1500)
    record('far', [await stillCamera(page), await picked(page)])
    await save('end')
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-agent-writes-mid-drag', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Held', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0, small), note('n2', 'Beta', 'Beta body', 300, 0, small), note('n3', 'Gamma', 'Gamma body', 600, 0, small)] })
    await save()
    const ideaId = ideaOf(world, 'Held')
    const [alpha, beta] = ['Alpha', 'Beta'].map((title) => idOf(save, title))
    const hold = async (name, title, act) => {
      await fitView(page)
      await zoomOut(page)
      const from = await grip(page, title)
      await drag(page, from, { x: from.x + 40, y: from.y - 120 }, { hold: true })
      record(name, [await act(1), await act(2)])
      await page.waitForTimeout(2500)
      record(`${name}-while-held`, await facts(page))
      await page.mouse.move(from.x + 60, from.y - 140, { steps: 3 })
      await page.mouse.up()
      await page.waitForTimeout(500)
      await clearSelection(page)
      await save(`${name}-rows`)
      record(`${name}-screen`, await shot(world))
    }
    await hold('same-card-moved', 'Alpha', (turn) => fromCli(world, ideaId, ['card', 'arrange', '--frames', JSON.stringify([{ card: alpha, x: 0, y: 400 + turn }])]))
    await hold('same-card-written', 'Alpha', (turn) => outside(world, `held-text-${turn}`, [['card.update-content', { ideaId, cardId: alpha, body: `Alpha from the agent ${turn}` }]]))
    await hold('other-card-moved', 'Alpha', (turn) => fromCli(world, ideaId, ['card', 'arrange', '--frames', JSON.stringify([{ card: beta, x: 300, y: 400 + turn }])]))
    await hold('held-card-deleted', 'Gamma', (turn) => outside(world, `held-delete-${turn}`, [['card.delete', { ideaId, cardId: idOf(save, 'Gamma') }]]))
    record('history', await history(page))
    await undoAll(page, save)
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-edits-during-an-agent-write', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Crossed', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0, small), note('n2', 'Beta', 'Beta body', 300, 0, small), note('n3', 'Gamma', 'Gamma body', 600, 0, small), note('n4', 'Delta', 'Delta body', 0, 300, small)] })
    await save()
    const ideaId = ideaOf(world, 'Crossed')
    const ids = Object.fromEntries(['Alpha', 'Beta', 'Gamma', 'Delta'].map((title) => [title, idOf(save, title)]))
    const cross = async (name, commands, edit) => {
      await clearSelection(page)
      await fitView(page)
      await world.settle()
      const before = rowsNow(world)
      const answer = outside(world, name, commands, () => holdMessages(world))
      await until(() => rowsNow(world) !== before, 'the agent write to be saved')
      await edit()
      record(`${name}-before`, await facts(page))
      await world.electron.evaluate(() => globalThis.judgeRelease())
      record(name, await answer)
      await save(`${name}-rows`)
      record(`${name}-after`, await facts(page))
    }
    const typed = (title, text) => async () => { await appendToBody(page, title, text); await clearSelection(page) }
    const content = (title, body) => ['card.update-content', { ideaId, cardId: ids[title], body }]
    await cross('same-text', [content('Alpha', 'Alpha from the agent')], typed('Alpha', ' typed by me'))
    await cross('other-text', [content('Beta', 'Beta from the agent')], typed('Alpha', ' and more'))
    await cross('moved-and-written', [content('Beta', 'Beta again from the agent')], () => dragCard(page, 'Beta', 40, 200))
    await cross('new-card', [['card.create', { ideaId, kind: 'note', body: 'Agent new', position: { x: 600, y: 300 } }]], typed('Alpha', ' at the end'))
    await cross('deleted-by-me', [content('Gamma', 'Gamma from the agent')], async () => { await pick(page, 'Gamma'); await page.keyboard.press('Delete') })
    await cross('deleted-by-agent', [['card.delete', { ideaId, cardId: ids.Delta }]], typed('Delta', ' half a thought'))
    record('screen', await shot(world))
    await undoAll(page, save)
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-crash-while-typing', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Typing', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0, small)] })
    await save()
    const saved = () => Object.values(Object.fromEntries(readRows(world))).map(({ payload }) => payload.text ?? '').find((words) => words.startsWith('Alpha body')) ?? ''
    await appendToBody(page, 'Alpha', ' first')
    let typing = true
    const typist = (async () => { while (typing) await page.keyboard.type('x', { delay: 60 }) })()
    try { await until(() => saved().includes('firstx'), 'typing to be saved without a pause', 15_000); record('saved-without-a-pause', true) } catch { record('saved-without-a-pause', false) }
    typing = false
    await typist
    await page.keyboard.type(' last words')
    try { await until(() => saved().endsWith('last words'), 'the last words to be saved', 10_000); record('saved-after-a-pause', true) } catch { record('saved-after-a-pause', false) }
    record('still-typing', await page.evaluate(() => document.activeElement?.getAttribute('aria-label')))
    await world.kill()
    const again = await openBoard(world)
    record('after-the-crash', (await cardAt(again, 'Alpha').innerText()).replace(/x+/, 'x'))
    record('history', await history(again))
    await world.close()
  },
}, {
  id: 'board-panels-grow-once', area,
  async run(world, record) {
    const site = await website(world, { '/one': webPage('One', 'First'), '/two': webPage('Two', 'Second') })
    try {
      const page = await openBoard(world)
      const save = tracker(world, record)
      await importBoard(world, page, 'Growing', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0), note('n2', 'Had one', 'Beta body', 400, 0, { assets: [picture('p1', 'red.png', [220, 60, 50])] })] })
      await save('start')
      const add = async (title, name) => {
        await clearSelection(page)
        await cardAt(page, title).getByRole('textbox', { name: 'Note body' }).focus()
        await paste(world, file('image/png', `${name}.png`, solidPng(40, 30, [20, 140, 60])))
        await cardAt(page, title).getByRole('region', { name: 'Attached images' }).waitFor()
        await save(name)
      }
      const drop = async (title, panel, button, name) => {
        await cardAt(page, title).getByRole('region', { name: panel }).getByRole('button', { name: button }).first().press('Enter')
        await save(name)
        await clearSelection(page)
      }
      await add('Alpha', 'first-picture')
      await add('Alpha', 'second-picture')
      await drop('Alpha', 'Attached images', 'Remove asset', 'one-left')
      await drop('Alpha', 'Attached images', 'Remove asset', 'none-left')
      await add('Alpha', 'picture-again')
      await drop('Had one', 'Attached images', 'Remove asset', 'old-picture-gone')
      await add('Had one', 'old-note-new-picture')
      for (const name of ['one', 'two']) {
        await appendToBody(page, 'Alpha', ` http://example.com/${name} `)
        await clearSelection(page)
        await cardAt(page, 'Alpha').getByRole('region', { name: 'Attached previews' }).getByText(name === 'one' ? 'First' : 'Second').first().waitFor()
        await save(`link-${name}`)
        await drop('Alpha', 'Attached previews', 'Remove preview', `link-${name}-removed`)
      }
      await clearSelection(page)
      record('screen', await shot(world))
      await undoAll(page, save)
      await world.close()
      record('closed', closedState(world))
      await openBoard(world)
      await save('reopened')
      await world.close()
    } finally { await site.close() }
  },
}, {
  id: 'board-heavy-pictures', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Heavy', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0, small)] })
    await save()
    await zoomOut(page)
    const put = async (name, type, options, x) => {
      await emptySpot(page, x, 460)
      await paste(world, file(type, `${name}.${type.split('/')[1]}`, await noisy(page, type, options)))
      await until(() => page.locator('.react-flow__node img').count(), 'the picture')
      await page.waitForTimeout(1500)
      await save(name)
    }
    await put('half-clear', 'image/png', { clear: true }, 400)
    await put('solid', 'image/png', {}, 700)
    await put('photo', 'image/jpeg', { width: 2600, height: 900 }, 1000)
    await clearSelection(page)
    await fitView(page)
    record('screen', await shot(world))
    await world.close()
    record('closed', closedState(world))
  },
}, {
  id: 'board-undo-wire-steps', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Many steps', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0, small), ask('a1', 'Asker', 420, 0)], connections: [wire('w1', 'n1', 'a1')] })
    await save()
    await dragCard(page, 'Alpha', 0, 60)
    await save('first-step')
    const editor = await openWire(page, 0)
    for (let index = 0; index < 101; index++) {
      const name = index % 2 ? 'Strong' : 'Light'
      await editor.getByRole('radio', { name }).click()
      await until(async () => await editor.getByRole('radio', { name }).getAttribute('aria-checked') === 'true', `${name} to be chosen`)
    }
    await closeDialog(page)
    await clearSelection(page)
    await save('changed')
    const count = async (button) => {
      let steps = 0
      while (await dock(page, button).isEnabled() && steps < 200) { await dock(page, button).click(); steps++ }
      return steps
    }
    record('undo-steps', await count('Undo'))
    await save('undone')
    record('redo-steps', await count('Redo'))
    await save('redone')
    await world.close()
    record('closed', closedState(world))
  },
}]
