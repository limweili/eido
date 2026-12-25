import { changeSaved, mod, picture, run } from '../lib/screens.mjs'
import { say } from '../lib/ai-runs.mjs'
import { asking, ask, boardOf, change, conversationRun, finish, group, ideaOf, keyed, look, named, rowsOf, said, small, talk } from '../lib/boards-gaps.mjs'
import { STAMP, clearSelection, connect, fitView, history, importBoard, note, openBoard, pick, readRows, shot, tracker, tray, undo, wire } from '../lib/board.mjs'

const area = 'board'
const LATER = '2026-01-04T09:00:00.000Z'
const result = (id, title, x, y, more = {}) => ({ id, kind: 'result', title, blocks: [], position: { x, y }, size: { width: 380, height: 300 }, ...more })
const version = (id, number, fromRunId, more = {}) => ({ id, number, text: `Answer ${number}`, createdAt: STAMP, fromRunId, ...more })
const spoken = (id) => [
  { id: `${id}-1`, speakerKind: 'participant', speakerName: 'Growth', participantCardId: 'a1', text: 'Friday keeps the partners happy.', turnNumber: 1 },
  { id: `${id}-2`, speakerKind: 'user', speakerName: 'You', text: 'What about support?' },
]
const thread = (id) => ({ messages: [
  { id: `${id}-f1`, role: 'user', text: 'Why not Friday?', createdAt: LATER, status: 'complete' },
  { id: `${id}-f2`, role: 'assistant', text: 'The fault is still open.\r\nSee **Beta**.', createdAt: LATER, status: 'complete', model: 'openai/gpt-5' },
] })
const applied = (modCardId, label) => ({ modCardId, controlValues: {}, appliedInstructions: [`${label} stays calm.`, 'Zwölf Wörter, 日本語.'] })

const answers = () => ({
  cards: [
    note('n1', 'Alpha', 'Alpha body', 0, 0, small), note('n2', 'Beta', 'Größe 日本語\nsecond line', 0, 200, small), note('n3', '', '', 0, 400, small),
    ask('a1', 'Asker', 320, 0), talk('c1', 'Talker', 320, 340, { conversationStyle: 'debate', conversationTurns: 3 }), talk('c2', 'Bare talk', 320, 680),
    result('r1', 'Answers', 760, 0), result('r2', 'Spoken', 760, 340), result('r3', 'Never ran', 760, 680), group('g1', 'Pack', 1200, 0, 320, 260),
    note('n4', 'Files', 'With a file', 1230, 80, { ...small, groupId: 'g1', assets: [picture('as-1', 'red.png', [220, 60, 50])] }), mod('slider', 1200, 340),
  ],
  connections: [wire('w1', 'n1', 'a1'), wire('w2', 'n2', 'a1', { polarity: 'pushesAgainst', strength: 'weak', reason: 'Too slow' }), wire('w3', 'a1', 'r1'), wire('w4', 'c1', 'r2'), wire('w5', 'mod-slider', 'a1', { role: 'modifies' })],
  outputs: [
    { id: 'o1', resultCardId: 'r1', chosenVersionId: 'v2', versions: [version('v1', 1, 'run-1'), version('v2', 2, 'run-2', { createdAt: LATER, followUpThread: thread('v2') }), version('v3', 3, 'run-3', { text: '', provisional: true, provisionalReason: 'failed', provisionalMessage: 'It stopped.' })] },
    { id: 'o2', resultCardId: 'r2', chosenVersionId: 't1', versions: [version('t1', 1, 'run-4', { text: '', transcript: spoken('t1'), followUpThread: thread('t1') }), version('t2', 2, 'run-5', { text: '', transcript: [] })] },
  ],
  runs: [
    run('run-1', 'v1', { askAiCardId: 'a1', usedCardIds: ['n1'], usedConnectionIds: ['w1'], aiAccessPhases: [{ routeClass: 'byok', policyRevision: null }] }),
    run('run-2', 'v2', { askAiCardId: 'a1', usedCardIds: ['n1', 'n2'], usedConnectionIds: ['w1', 'w2'], modIds: ['mod-slider'], appliedMods: [applied('mod-slider', 'Slider')], aiAccessPhases: [{ routeClass: 'hosted-free', policyRevision: null }, { routeClass: 'hosted-paid', policyRevision: 'paid-2.1' }] }),
    run('run-3', 'v3', { askAiCardId: 'a1', usedCardIds: [], usedConnectionIds: [], status: 'failed', errorMessage: 'It stopped.', aiAccessPhases: [{ routeClass: 'managed', policyRevision: 'policy_7' }] }),
    run('run-4', 't1', { askAiCardId: 'c1', usedCardIds: ['n1'], usedConnectionIds: [], kind: 'conversation', conversation: conversationRun('n1', 'n2') }),
    run('run-5', 't2', { askAiCardId: 'c1', usedCardIds: [], usedConnectionIds: [], kind: 'conversation', conversation: conversationRun('n1', 'n2', { sharedContext: [], topLevelMods: [], turns: [] }) }),
  ],
})

export default [{
  id: 'boards-copy-answers-as-text', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    await importBoard(world, page, 'Answers', answers())
    await save('imported')
    await fitView(page)
    const copy = async (name) => { await page.keyboard.press('Control+c'); await page.waitForTimeout(200); record(name, await world.clipboard()) }
    for (const title of ['Answers', 'Spoken', 'Never ran', 'Asker', 'Talker', 'Bare talk', 'Beta', 'Files', 'Pack']) {
      await clearSelection(page)
      await pick(page, title)
      await copy(`one-${title}`)
    }
    await clearSelection(page)
    await pick(page, 'Beta')
    await pick(page, 'Asker', 'Shift')
    await copy('two-with-a-wire')
    await clearSelection(page)
    await page.keyboard.press('Control+a')
    await copy('everything')
    await page.keyboard.press('Control+v')
    await save('pasted')
    record('pasted-screen', await shot(world))
    await undo(page)
    await save('undone')
    await finish(world, record)
  },
}, {
  id: 'boards-old-wire-order', area,
  async run(world, record) {
    const page = await openBoard(world)
    const save = tracker(world, record)
    const orders = { Gapped: [5, 2, 9], Doubled: [1, 1, 0], Halves: [0.5, -3, 2], Huge: [0, Number.MAX_SAFE_INTEGER, 1], Some: [null, 4, null], None: [null, null, null] }
    const askers = Object.keys(orders)
    const notes = ['One', 'Two', 'Three'].map((title, index) => note(`n${index}`, title, `${title} body`, 0, index * 220, small))
    await importBoard(world, page, 'Orders', {
      cards: [...notes, note('n9', 'Four', 'Four body', 0, 660, small), note('n8', 'Five', 'Five body', 0, 880, small), ...askers.map((title, index) => note(`a${index}`, title, `${title} asks`, 420 + (index % 2) * 420, Math.floor(index / 2) * 340, small))],
      connections: askers.flatMap((_, at) => orders[askers[at]].map((order, index) => wire(`w${at}-${index}`, `n${index}`, `a${at}`, order === null ? {} : { meta: { contextOrder: order } }))),
    })
    await save('imported')
    await fitView(page)
    const ideaId = ideaOf(world, 'Orders')
    const id = named(world, ideaId)
    for (const title of askers) {
      await connect(page, 'Four', title)
      await save(`drawn-${title}`)
    }
    await undo(page)
    await save('undone')
    for (const title of askers) {
      record(`command-${title}`, await change(world, ideaId, ['connection', 'create', id('Five'), id(title)]))
      await page.waitForTimeout(900)
      await save(`command-saved-${title}`)
    }
    await pick(page, 'Doubled')
    await tray(page, 'Duplicate + connections').click()
    await save('copied')
    record('screen', await shot(world))
    await finish(world, record)
  },
}, {
  id: 'boards-newer-and-broken-records', area, ...keyed,
  async run(world, record) {
    let { s, page, save } = await asking(world, record)
    const content = answers()
    content.cards.push(ask('a2', 'Reader', 1200, 700), note('n5', 'Big words', 'Old size', 0, 600, small), note('n6', 'Small words', 'Old size too', 0, 800, small))
    content.connections.push(wire('w6', 'g1', 'a2', { meta: { groupMode: 'full' } }), wire('w7', 'r1', 'a2'), wire('w8', 'r2', 'a2'), wire('w9', 'n1', 'a2'), wire('w10', 'n2', 'a2'))
    const ideaId = await boardOf(world, page, 'Broken', content)
    const id = named(world, ideaId)
    const [broken, talked, reader, big, tiny, pictured] = ['Answers', 'Spoken', 'Reader', 'Big words', 'Small words', 'Files'].map(id)
    const into = rowsOf(world, 'connection').filter(({ to }) => to.cardId === reader)
    await save()
    await world.close()
    const damage = ({ kind, id: recordId, saved }) => {
      if (kind === 'card' && (recordId === broken || recordId === talked)) return { ...saved, kind: 'hologram', body: 'Words in the body' }
      if (kind === 'card' && recordId === big) return { ...saved, fontSize: 'large' }
      if (kind === 'card' && recordId === tiny) return { ...saved, fontSize: 'small' }
      if (kind === 'card' && recordId === pictured) return { ...saved, kind: 'hologram' }
      if (kind === 'mod-instance') return { ...saved, mod: { ...saved.mod, state: { ...saved.mod.state, items: saved.mod.state.items.map((item) => ({ ...item, v: 250 })) } } }
      if (kind === 'intent-event' && saved.data?.card?.modV2) return { ...saved, data: { ...saved.data, card: { ...saved.data.card, modV2: { ...saved.data.card.modV2, state: { items: 'many' } } } } }
      if (kind === 'connection' && recordId === into[3].id) return { ...saved, strength: 'enormous' }
      if (kind === 'connection' && recordId === into[4].id) return `{"to":{"cardId":"${reader}"},"from":`
      if (kind === 'board-settings') return { ...saved, provider: 'later-ai', reasoningEffort: 'endless', providerModels: { ...saved.providerModels, 'later-ai': { model: 'x', models: ['x', 'y'] } }, laterSetting: { deep: [1] } }
      return undefined
    }
    changeSaved(world, damage)
    await s.open()
    page = s.page
    page.setDefaultTimeout(10_000)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await fitView(page)
    await save('opened')
    record('opened-screen', await shot(world))
    record('told', await page.locator('.react-flow__node').evaluateAll((nodes) => nodes.map((node) => [node.getAttribute('aria-label'), node.innerText.replace(/\s+/g, ' ')]).sort()))
    record('neighbours', await look(world, ['graph', 'neighbors', reader, '--idea', ideaId]))
    s.provider.chat(say('First things first.'), say('I read what I could.'))
    await s.ask(reader, 'What do you see?')
    await s.provider.count(2)
    await s.idle(reader)
    record('asked', said(s.sent()))
    record('asked-text', await s.text(reader))
    await save('asked-saved')
    for (const title of ['Big words', 'Small words']) {
      await clearSelection(page)
      await pick(page, title)
      const bar = page.getByRole('toolbar', { name: 'Selected card actions' })
      record(`sizes-${title}`, await bar.ariaSnapshot())
      await tray(page, 'Bigger text').click()
      await save(`larger-${title}`)
      await tray(page, 'Smaller text').click()
      await save(`smaller-${title}`)
      record(`history-${title}`, await history(page))
    }
    for (let count = await page.getByRole('button', { name: 'Convert to note' }).count(); count > 0; count--) {
      await page.getByRole('button', { name: 'Convert to note' }).first().click()
      await save(`converted-${count}`)
    }
    await clearSelection(page)
    record('converted-screen', await shot(world))
    await undo(page)
    await save('undone')
    record('rows', [...readRows(world)].filter(([key]) => key.startsWith('run ') || key.startsWith('board-settings ')))
    await s.finish()
  },
}]
