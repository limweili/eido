import { mkdirSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { hold, json, png, raw, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { eventFrame } from '../lib/ai-runs-server.mjs'
import { claude, localAis, sent } from '../lib/ai-runs-local.mjs'
import { chooseReach } from '../lib/ai-runs-waits.mjs'
import { keyFiles, pickModel } from '../lib/ai-runs-settings.mjs'
import { STAMP, card, cardAt, importBoard, note, openBoard, paste, readRows, spots, text, wire, zoomOut } from '../lib/board.mjs'
import { attachFiles, nameCard, onBoard, resultOf, sizedThen, steadyIds } from '../lib/ai-gaps.mjs'
import { select } from '../lib/ai-runs-rooms.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')
const both = seedKeys('openrouter', 'linkup')
const FAKE = 'sk-or-v1-judge-fake'
const idOf = (s, title) => Object.entries(s.saved().card).find(([, { payload }]) => payload.title === title)[0]

export default [{
  id: 'ai-local-odd-names-and-effort', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const ask = (id, title, x, effort) => card('askAi', id, title, x, 0, { size: { width: 380, height: 300 }, blocks: [{ id: `block-${id}`, text: '' }], meta: { aiProvider: 'claude-code', ...(effort ? { cliReasoningEffort: effort } : {}) } })
    const levels = ['none', 'minimal', 'low', 'high', 'xhigh', 'max', 'huge']
    await importBoard(world, s.page, 'Efforts', { cards: levels.map((level, index) => ask(`a${index}`, `Level ${level}`, index * 450, level)).concat(ask('a9', 'Files', 4000)), connections: [] })
    onBoard(s, 'Efforts')
    for (const level of levels) {
      const id = idOf(s, `Level ${level}`)
      const from = local.runs().length
      local.turn('claude', ...claude.says(`Said at ${level}.`))
      await s.show(id)
      await sent(s, local, id, `Work at ${level}`)
      record(`level-${level}`, { args: local.runs(from), text: await s.text(id) })
      await s.dismiss()
    }
    const files = idOf(s, 'Files')
    await s.show(files)
    for (const [name, list] of Object.entries({ 'no-latin-letter': [['東京', 'image/png', png(20, 90, 200)], ['Größe', 'text/plain', Buffer.from('Words')]], 'long-name': [[`${'a'.repeat(200)}.png`, 'image/png', png(200, 20, 20)]], 'only-an-ending': [['.png', 'image/png', png(9, 9, 9)]] })) {
      const from = local.runs().length
      await attachFiles(s, files, list)
      await world.settle()
      local.turn('claude', ...claude.says('Read.'))
      await sent(s, local, files, `Read ${name}`)
      record(name, { runs: local.runs(from), seen: await s.seen(files) })
      await s.dismiss()
    }
    await s.finish()
  },
}, {
  id: 'ai-conversation-pictures-and-restarts', area, seedRoot: key,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ ada: { at: [380, 0], kind: 'askAi', body: 'You are the harbour master.' }, ben: { at: [380, 420], kind: 'askAi', body: 'You run the fleet.' }, avoid: { at: [0, 0], body: 'This was tried.' }, plain: { at: [0, 400], body: 'This helps.' }, bare: { at: [0, 800], body: '' }, talk: { at: [780, 100], kind: 'conversation', topic: 'When should boats leave?', conversationStyle: 'debate', conversationTurns: 1 }, reader: { at: [1300, 1100], kind: 'askAi' } })
    await s.pasteFile(c.avoid, 'tried.png', 'image/png', png(200, 30, 30))
    await s.pasteFile(c.plain, 'helps.png', 'image/png', png(20, 90, 200))
    await s.pasteFile(c.bare, 'bare.png', 'image/png', png(20, 200, 90))
    await nameCard(s, c.ada, 'Ada')
    await nameCard(s, c.ben, 'Ben')
    await s.wire([c.avoid, c.talk, { polarity: 'pushesAgainst', reason: 'Too dear' }], [c.plain, c.talk], [c.bare, c.talk], [c.ada, c.talk], [c.ben, c.talk], [c.bare, c.reader], [c.avoid, c.reader, { polarity: 'pushesAgainst' }])
    await pickModel(s, c.ben, 'Claude Code', 'Sonnet')
    s.provider.chatFor(() => true, say(hold('first-size'), 'Ada says six.'))
    s.provider.chatAlways(say('Ada says six.'))
    const [first, ...rest] = claude.says('Half a thought. ')
    local.turn('claude', first, ...rest.slice(0, -1), ...claude.says('Ben says seven.'))
    await s.show(c.talk)
    await s.card(c.talk).getByRole('button', { name: 'Start', exact: true }).click()
    await sizedThen(s, 'first-size')
    await until(() => s.runs().length > 0 && s.runs().every(({ status }) => status !== 'running'), 'the talk to end')
    await world.settle()
    const result = Object.entries(s.saved().card).find(([, { payload }]) => payload.kind === 'result')[0]
    await s.show(result)
    await select(s, result)
    record('talk', { sent: s.sent(), local: local.runs(), text: await s.text(result), runs: s.runs().map(({ status, error }) => [status, error ?? null]) })
    s.provider.clear()
    s.provider.chat(say('Seen.'))
    await s.asked(c.reader, 'What is in the picture without words?')
    record('picture-without-words', await s.seen(c.reader))
    await s.finish()
  },
}, {
  id: 'ai-old-settings-with-only-a-key', area,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const look = async (name) => {
      const dialog = await s.openSettings('Ask AI')
      const lines = await s.linesOf(dialog)
      await s.closeSettings()
      record(name, { lines, files: keyFiles(world.root), settings: await s.page.evaluate(() => localStorage.getItem('eido-v3-settings')) })
    }
    await look('before')
    for (const [name, value] of Object.entries({ 'only-a-key': { apiKey: FAKE }, 'only-spaces': { apiKey: '  ' }, 'not-words': { apiKey: 7 }, 'with-more': { apiKey: ` ${FAKE} `, model: 'openai/gpt-5', models: ['openai/gpt-5'] } })) {
      await s.page.evaluate((words) => localStorage.setItem('eido-v3-settings', words), JSON.stringify(value))
      await world.settle()
      await world.close()
      await s.open()
      await look(name)
    }
    await s.finish()
  },
}, {
  id: 'ai-group-of-old-things', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const inside = { groupId: 'g1' }
    const mod = (id, x, modV2) => ({ id, kind: 'mod', blocks: [], position: { x, y: 500 }, ...inside, modV2: { accent: '#b45309', treatOverride: null, ...modV2 } })
    const answer = (id, number, words, more = {}) => ({ id, number, text: words, model: 'openai/gpt-5', createdAt: STAMP, ...more })
    const cards = [
      card('group', 'g1', 'Old things', 0, 0, { size: { width: 1800, height: 1100 } }), note('n1', 'Fact', 'Boats leave at six.', 40, 80, inside),
      mod('m1', 40, { kind: 'slider', title: 'TONE', state: { steps: 0, stops: [], items: [{ id: 's1', label: 'WARMTH', v: 62, frame: '' }] } }),
      mod('m2', 400, { kind: 'switch', title: 'MOOD', state: { items: [{ id: 'w1', label: 'ON', on: false, frame: 'Never sent.' }] } }),
      mod('m3', 760, { kind: 'slider', title: 'OWN', treatOverride: 'Read it my way.', state: { steps: 0, stops: [], items: [{ id: 's2', label: 'SPEED', v: 10, frame: '' }] } }),
      card('askAi', 'a1', '', 400, 80, { ...inside, blocks: [{ id: 'b1', text: 'The words now' }], meta: { askV3: { mode: 'answer', answerVersions: [answer('v1', 1, 'Only answer.')], chosenAnswerVersionId: 'v1' } } }),
      card('askAi', 'a2', '', 800, 80, { ...inside, blocks: [{ id: 'b2', text: 'Asked twice' }], meta: { askV3: { mode: 'answer', answerVersions: [answer('w1', 1, 'Answer one.'), answer('w2', 2, 'Answer two.')], chosenAnswerVersionId: 'w1' } } }),
      card('result', 'r1', 'Nothing yet', 1200, 80, inside), card('askAi', 'reader', 'Reader', 2000, 0),
    ]
    await importBoard(world, s.page, 'Old group', { cards, connections: [wire('c1', 'g1', 'reader', { meta: { groupMode: 'compress' } }), wire('c2', 'm1', 'a1', { role: 'modifies' })] })
    const board = onBoard(s, 'Old group')
    const [reader, group, fact] = ['Reader', 'Old things', 'Fact'].map((title) => idOf(s, title))
    const mods = () => Object.entries(s.saved()).filter(([kind]) => /mod/.test(kind))
    record('mods', mods())
    const turn = async (name) => {
      s.provider.clear()
      s.provider.chatAlways(say(`Words for ${name}.`))
      await s.asked(reader, `Read: ${name}`)
      record(name, { seen: await s.seen(reader), group: await s.text(group) })
    }
    await turn('first')
    await turn('unchanged')
    await world.close()
    await s.open()
    await turn('reopened')
    await board.edit([['card.update-content', { cardId: fact, body: 'Boats leave at seven.' }]])
    await turn('fact-changed')
    record('mods-kept', mods())
    await s.finish()
  },
}, {
  id: 'ai-follow-up-saved-links', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const preview = (url, more) => ({ url, status: 'ready', ...more })
    const cards = [
      card('askAi', 'a1', 'Asker', 0, 0, { blocks: [{ id: 'b1', text: 'Plan the morning' }] }),
      note('n1', 'Linked', 'Words without the address.', 500, 0, { linkPreview: preview('https://example.com/times', { title: 'The timetable', description: 'When boats leave', siteName: 'Harbour' }) }),
      note('n2', 'Written', 'See https://example.com/map for the map.', 500, 300, { linkPreview: preview('https://example.com/map', { title: 'The map' }) }),
      note('n3', 'Bare link', 'Nothing about it.', 500, 600, { linkPreview: preview('https://example.com/bare', {}) }),
      note('n4', 'From a page', 'Words kept from a page.', 500, 900, { source: { url: 'https://example.com/kept', retrievedAt: STAMP, title: 'Kept page' } }),
      note('n5', 'Says where', 'Words from https://example.com/told here.', 500, 1200, { source: { url: 'https://example.com/told', retrievedAt: STAMP } }),
    ]
    await importBoard(world, s.page, 'Links', { cards, connections: [] })
    s.provider.chat(say('The plan.'))
    const { ideaId } = onBoard(s, 'Links')
    await s.eido('run', idOf(s, 'Asker'), '--idea', ideaId, '--agent-client', 'judge', '--agent-session', 'session-one')
    await until(() => Object.values(s.saved().card).some(({ payload }) => payload.kind === 'result') && s.runs().every(({ status }) => status === 'done'), 'the plan')
    await world.settle()
    s.sent()
    const result = Object.entries(s.saved().card).find(([, { payload }]) => payload.kind === 'result')[0]
    const thread = resultOf(world, s, result)
    await thread.press('Follow up')
    const picker = s.page.getByRole('dialog', { name: 'Add Card' })
    for (const title of ['Linked', 'Written', 'Bare link', 'From a page', 'Says where']) {
      await thread.card.getByRole('button', { name: 'Add Card' }).click()
      await picker.waitFor()
      const choice = picker.getByRole('button', { name: new RegExp(`^${title}`) }).first()
      await choice.click()
      const copy = s.page.getByRole('dialog').last()
      const add = copy.getByRole('button', { name: 'Add to next message' })
      await add.waitFor()
      record(`copy-of-${title}`, await s.linesOf(copy))
      await add.click()
      await copy.waitFor({ state: 'detached' })
    }
    s.provider.chat(say('Read them all.'))
    await thread.follow('Use these')
    await thread.idle()
    record('sent', await thread.seen())
    await s.finish()
  },
}, {
  id: 'ai-thinking-cut-at-a-word', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { web } = await s.cards({ web: { at: [0, 0], kind: 'askAi' } })
    await chooseReach(s, web, 'Web on')
    const plans = { words: 'A thought with words. '.repeat(200), 'one-long-word': 'x'.repeat(5000), 'other-letters': '東京の港で考える。'.repeat(400), 'exactly-the-limit': 'y'.repeat(2000), 'one-over': 'z '.repeat(1000) + 'end' }
    for (const [name, words] of Object.entries(plans)) {
      const call = eventFrame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'one', type: 'function', function: { name: 'search_web', arguments: '{"query":"tides","depth":"fast"}' } }] } }] })
      s.provider.chat(raw(eventFrame({ choices: [{ delta: { reasoning_details: [{ type: 'reasoning.text', id: 'r1', text: words }] } }] }), call, eventFrame('[DONE]')), say(`Written after ${name}.`))
      s.provider.linkup('POST /search', json({ results: [{ type: 'text', name: 'One', url: 'https://example.com/one', content: 'One text' }] }))
      await s.asked(web, `Think in ${name}`)
      record(name, await s.seen(web))
      s.provider.clear()
      await s.dismiss()
    }
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-local-page-with-a-heavy-picture', area,
  async run(world, record) {
    const page = await openBoard(world)
    await importBoard(world, page, 'Heavy pages', { cards: [note('n1', 'Alpha', 'Alpha body', 0, 0)] })
    const folder = world.at('files', 'pages')
    mkdirSync(folder, { recursive: true })
    const pages = { 'heavy.html': '<!doctype html><title>Heavy</title><body style="margin:0;overflow:hidden"><svg width="1200" height="675"><filter id="dots" x="0" y="0" width="1" height="1"><feTurbulence type="fractalNoise" baseFrequency="1.37" numOctaves="3"/><feColorMatrix values="60 0 0 0 -30 0 60 0 0 -30 0 0 60 0 -30 0 0 0 0 1"/></filter><rect width="1200" height="675" filter="url(#dots)"/></svg>', 'nameless.html': '<!doctype html><body style="background:#cde"><h1>No title</h1>', 'blank-title.html': '<!doctype html><title>   </title><body style="background:#edc">x' }
    await zoomOut(page)
    const nextSpot = spots(page)
    for (const [name, words] of Object.entries(pages)) {
      const file = path.join(folder, name)
      writeFileSync(file, words)
      utimesSync(file, new Date(STAMP), new Date(STAMP))
      await nextSpot()
      await paste(world, text(file))
      await until(() => JSON.stringify([...readRows(world)]).includes(`"name":"${name}"`), `${name} to be saved`, 30_000)
      await until(() => !JSON.stringify([...readRows(world)].filter(([row]) => row.startsWith('card '))).includes('"status":"loading"'), `${name} to finish`, 60_000)
      await world.settle()
      const picture = cardAt(page, name).locator('img').first()
      await picture.waitFor({ state: 'attached' })
      const weight = await picture.evaluate((image) => image.src.length * 0.75)
      record(name, { shown: await cardAt(page, name).ariaSnapshot(), small: weight < 720_000 })
    }
    await world.close()
  },
}]
