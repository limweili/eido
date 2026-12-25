import { DatabaseSync } from 'node:sqlite'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { callTools, hold, json, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { round, select, waitText } from '../lib/ai-runs-rooms.mjs'
import { boards, goTo, openBoards } from '../lib/ai-runs-waits.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')
const agent = ['--agent-client', 'judge', '--agent-session', 'session-one']
const AT = '2026-01-04T09:00:00.000Z'

export default [{
  id: 'ai-stop-and-board-changes', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ early: { at: [0, 0], kind: 'askAi' }, twice: { at: [420, 0], kind: 'askAi' }, gone: { at: [840, 0], kind: 'askAi' }, stays: { at: [0, 700], kind: 'askAi' }, copied: { at: [420, 700], kind: 'askAi' } })
    await s.applyTo(undefined, 'idea', 'create', 'Second Board')
    const stop = (id) => s.card(id).getByRole('button', { name: 'Stop', exact: true })
    s.provider.chat({ ...say('Too late.'), before: 'headers' })
    await s.ask(c.early, 'Stop before anything arrives')
    await s.provider.reached('headers')
    await s.stop(c.early)
    await s.idle(c.early)
    await s.provider.releaseAbandoned('headers')
    await world.settle()
    record('stopped-before-headers', await s.seen(c.early))
    s.provider.chat(say('Some text ', hold('twice'), 'more'))
    await s.ask(c.twice, 'Press Stop twice')
    await waitText(s, c.twice, 'Some text')
    await stop(c.twice).evaluate((button) => { button.click(); button.click() })
    await s.idle(c.twice)
    await s.provider.releaseAbandoned('twice')
    record('stopped-twice', await s.seen(c.twice))
    s.provider.chat(say('Going ', hold('gone'), 'gone'))
    await s.ask(c.gone, 'Delete me while I answer')
    await waitText(s, c.gone, 'Going')
    await s.edit([['card.delete', { cardId: c.gone }]])
    await s.card(c.gone).waitFor({ state: 'detached' })
    await s.provider.releaseAbandoned('gone')
    await world.settle()
    record('deleted-while-answering', { sent: s.sent(), left: Object.keys(s.saved().card).includes(c.gone) })
    s.provider.chat(say('Before the switch, ', hold('switch'), 'after the switch.'))
    await s.ask(c.stays, 'Keep going on this Board')
    await waitText(s, c.stays, 'Before the switch')
    await goTo(s, 'Second Board')
    await world.settle()
    await s.provider.releaseAbandoned('switch')
    record('other-board', { sent: s.sent(), text: await s.linesOf(s.page.locator('.react-flow').first()) })
    await world.settle()
    await goTo(s, 'Main Idea')
    await s.show(c.stays)
    await world.settle()
    record('back-again', await s.seen(c.stays))
    s.provider.chat(say('Copied half, ', hold('copy'), 'whole.'))
    await s.ask(c.copied, 'Copy the Board now')
    await waitText(s, c.copied, 'Copied half')
    await openBoards(s)
    await boards(s).getByRole('button', { name: 'Board actions "Main Idea"' }).first().click()
    await s.page.getByRole('menuitem', { name: 'Duplicate' }).click()
    await until(() => Object.values(s.saved().idea).length === 3, 'the copy to be saved')
    await world.settle()
    await s.provider.releaseAbandoned('copy')
    await world.settle()
    if (await boards(s).isVisible()) await s.page.keyboard.press('Escape')
    record('copied', { sent: s.sent(), boards: Object.values(s.saved().idea).map(({ payload }) => payload.name) })
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-group-restart', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    await world.close()
    await s.open()
    const c = await s.cards({ group: { at: [0, 0], kind: 'group', groupTitle: 'Harbour' }, note: { at: [40, 80], body: 'The harbour opens at dawn.' }, ask: { at: [900, 100], kind: 'askAi' } })
    await s.wire([c.group, c.ask, { groupMode: 'compress' }])
    for (const how of ['close', 'kill']) {
      s.provider.chat(say('Half a ', hold(how), 'summary'))
      await s.ask(c.ask, `Summary cut by a ${how}`)
      await s.provider.reached(how)
      await world.settle()
      await (how === 'kill' ? s.kill() : world.close())
      s.provider.release(how)
      record(`${how}-saved`, s.saved().card)
      s.sent()
      await s.open()
      await s.show(c.ask)
      await world.settle()
      record(`${how}-reopened`, { ask: await s.seen(c.ask), group: await s.text(c.group) })
    }
    s.provider.chat(say('A whole summary.'), say('An answer.'))
    await s.ask(c.ask, 'Now finish')
    await waitText(s, c.ask, 'An answer.')
    await s.idle(c.ask)
    record('finished', await s.seen(c.ask))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-old-ask-shapes', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const old = {
      answers: { answerVersions: [{ id: 'old-1', number: 1, prompt: 'First old question', text: 'First old answer', model: 'openai/gpt-5.6-luna', createdAt: AT }, { id: 'old-2', number: 2, prompt: 'Second old question', text: 'Second old answer', model: 'openai/gpt-5.6-luna', createdAt: AT, error: 'It broke' }], chosenAnswerVersionId: 'old-1', mode: 'answer' },
      chat: { mode: 'chat', answerVersions: [{ id: 'old-3', number: 1, prompt: 'An answer first', text: 'The answer', model: 'openai/gpt-5.6-luna', createdAt: AT }], chatMessages: [{ id: 'm1', role: 'user', text: 'Old chat question', createdAt: AT }, { id: 'm2', role: 'assistant', text: 'Old chat answer', model: 'openai/gpt-5.6-luna', createdAt: AT }, { id: 'm3', role: 'user', text: 'Old second question', createdAt: AT }, { id: 'm4', role: 'assistant', text: 'Half an old', createdAt: AT, streaming: true }] },
      debate: { mode: 'debate', debateParticipants: [{ id: 'p1', model: 'openai/gpt-5.6-luna', noteId: 'WIRED' }, { id: 'p2', model: 'google/gemini-3.7-flash', noteId: 'LOOSE' }, { id: 'p3', model: 'google/gemini-3.7-flash' }], debateMessages: [{ id: 'd1', role: 'user', text: 'Old debate topic', createdAt: AT }, { id: 'd2', role: 'speaker', participantId: 'p1', text: 'Old point one', createdAt: AT }, { id: 'd3', role: 'speaker', participantId: 'p2', text: 'Old point two', createdAt: AT }] },
      unused: { mode: 'chat', debateParticipants: [{ id: 'auto-1', model: 'openai/gpt-5.6-luna', auto: true }, { id: 'auto-2', model: 'google/gemini-3.7-flash', auto: true }], chatMessages: [] },
      emptyDebate: { mode: 'debate' },
      broken: { answerVersions: 'none', chatMessages: { not: 'a list' }, versions: null },
    }
    const names = Object.keys(old)
    const c = await s.cards({ wired: { at: [0, 0], body: 'Wired speaker.' }, loose: { at: [0, 240], body: 'Speaker without a wire.' }, ...Object.fromEntries(names.map((name, index) => [name, { at: [420 + (index % 3) * 420, Math.floor(index / 3) * 900], kind: 'askAi' }])) })
    await s.wire([c.wired, c.debate], [c.answers, c.chat])
    await world.close()
    const database = new DatabaseSync(path.join(world.root, 'profiles', 'default', 'eido-profile.sqlite'))
    for (const name of names) {
      const row = JSON.parse(database.prepare('SELECT payload_json FROM profile_records WHERE record_id = ?').get(c[name]).payload_json)
      const askV3 = JSON.parse(JSON.stringify(old[name]).replace('WIRED', c.wired).replace('LOOSE', c.loose))
      database.prepare('UPDATE profile_records SET payload_json = ? WHERE record_id = ?').run(JSON.stringify({ ...row, meta: { ...row.meta, askV3 } }), c[name])
    }
    database.close()
    await s.open()
    const opened = {}
    for (const name of names) {
      await s.show(c[name])
      opened[name] = await s.text(c[name])
    }
    record('opened', opened)
    await world.close()
    record('saved-after-opening', s.saved())
    await s.open()
    s.provider.chatAlways(say('A new answer.'))
    const speakers = { debate: ['gpt-5-6-luna', 'gemini-3-7-flash', 'gemini-3-7-flash-2'], emptyDebate: ['gpt-5-6-luna', 'gemini-3-7-flash'] }
    for (const name of names) {
      const before = s.provider.chats().length
      if (speakers[name]) await round(s, c[name], '@all A new question', speakers[name].map((speaker) => [speaker, say('A new answer.'), 'A new answer.']))
      else await s.ask(c[name], 'A new question')
      await s.provider.count(before + 1)
      await s.idle(c[name])
      await world.settle()
      const { requests, ...seen } = await s.seen(c[name])
      record(`${name}-asked`, { ...seen, requests: requests.map((request) => JSON.stringify(request)).sort() })
    }
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-result-long-thread', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    await world.close()
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi', body: 'Plan the morning' } })
    s.provider.chat(say('The plan.'))
    await s.eido('run', ask, '--idea', s.ideaId, ...agent)
    await s.delegated(1)
    s.sent()
    const result = await s.result()
    const box = () => s.card(result).getByPlaceholder('Ask a follow-up…')
    const long = (name) => Array.from({ length: 420 }, (_, index) => `${name} says that step ${index} moves boat ${index * 3}.`).join(' ')
    const small = () => s.page.evaluate((now) => localStorage.setItem('eido-v3-model-windows', JSON.stringify({ fetchedAt: now, attemptedAt: now, windows: { 'openai/gpt-5.6-luna': 16384 }, corrections: {} })), Date.UTC(2026, 0, 5, 9))
    const follow = async (text, requests, answer) => {
      await s.show(result)
      if (!await box().count()) await select(s, result)
      await box().fill(text)
      const before = s.provider.chats().length
      await box().press('Enter')
      await s.provider.count(before + requests)
      await until(async () => (await s.card(result).innerText()).includes(answer), answer)
      await until(async () => await s.card(result).getByRole('button', { name: 'Stop', exact: true }).count() === 0, 'the follow-up to finish')
      await world.settle()
    }
    const summaryOr = (answer) => (entry) => say(/writing the summary of a discussion/.test(entry.body.messages[0].content) ? 'HANDOFF: boats move three by three.' : answer)
    for (const name of ['Ada', 'Bo', 'Cy', 'Di']) {
      s.provider.chat(say(`${long(name)} End of ${name}.`))
      await follow(`What does ${name} say?`, 1, `End of ${name}.`)
    }
    s.sent()
    await small()
    await world.close()
    await s.open()
    for (const [name, text] of [['first', 'Sum it up'], ['second', 'And again']]) {
      s.provider.chatAlways(summaryOr(`The ${name} short answer.`))
      await follow(text, 1, `The ${name} short answer.`)
      record(name, s.sent())
      s.provider.clear()
    }
    await select(s, result)
    await until(async () => (await s.text(result)).includes('Use latest · The plan.'), 'the note about the newer question')
    record('thread', await s.text(result))
    await world.close()
    await s.open()
    s.provider.chatAlways(summaryOr('After the restart.'))
    await follow('Once more', 1, 'After the restart.')
    record('after-a-restart', s.sent())
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-result-web-variation', area, seedRoot: seedKeys('openrouter', 'linkup'),
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi', body: 'When do tides turn?' } })
    s.provider.chat(say('They turn at five.'))
    await s.eido('run', ask, '--idea', s.ideaId, ...agent)
    await s.delegated(1)
    s.sent()
    const result = await s.result()
    const web = s.card(ask).getByRole('button', { name: /^(Web|Web on|Research)$/ })
    const reach = async (name) => {
      await s.show(ask)
      for (let turn = 0; turn < 3 && await web.getAttribute('aria-label') !== name; turn++) await web.click()
      await world.settle()
      await s.show(result)
      await select(s, result)
    }
    const vary = () => s.card(result).getByRole('button', { name: 'Make variations', exact: true }).click()
    await reach('Web on')
    s.provider.linkup('POST /search', json({ results: [{ type: 'text', name: 'Tides', url: 'https://example.com/tides', content: 'They turn at six.' }] }))
    s.provider.chat(callTools({ name: 'search_web', args: { query: 'tides' } }), say('Still at six.'))
    await vary()
    await s.delegated(2)
    record('web-variation', { sent: s.sent(), text: await s.text(result) })
    await reach('Research')
    await vary()
    await s.card(result).getByRole('button', { name: 'Run variation' }).waitFor()
    record('research-question', { sent: s.sent(), text: await s.text(result) })
    s.provider.chat(callTools({ name: 'research', args: { query: 'Everything on tides', mode: 'research' } }), say('Written from the report.'))
    s.provider.linkup('POST /research', json({ id: 'job-1' }))
    s.provider.linkup('GET /research/job-1', json({ status: 'completed', output: { answer: 'The full report.', sources: [{ name: 'Source A', url: 'https://example.com/a', snippet: 'About A' }] } }))
    await s.card(result).getByRole('button', { name: 'Run variation' }).click()
    await s.delegated(3)
    record('research-variation', { sent: s.sent(), text: await s.text(result) })
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-import-during-run', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask, second } = await s.cards({ ask: { at: [0, 0], kind: 'askAi', body: 'A slow question' }, second: { at: [0, 400], kind: 'askAi', body: 'A second question' } })
    s.provider.chat(say('Slow ', hold('slow'), 'answer.'), say('Second answer.'))
    const [first, next] = [await s.eido('run', ask, '--idea', s.ideaId, ...agent), await s.eido('run', second, '--idea', s.ideaId, ...agent)]
    await s.provider.reached('slow')
    record('two-started', { first, next, sent: s.sent() })
    const good = { version: 1, exportedAt: AT, idea: { id: 'idea-other', name: 'Imported Board', createdAt: AT, updatedAt: AT, lastOpenedAt: AT }, board: { version: 1, cards: [{ id: 'n1', kind: 'note', blocks: [{ id: 'b1', text: 'Imported words' }], position: { x: 0, y: 0 }, size: { width: 280, height: 200 } }], connections: [], outputs: [], runs: [], updatedAt: AT } }
    const bring = async (name, content) => {
      const file = world.at('files', `${name}.json`)
      writeFileSync(file, JSON.stringify(content))
      world.answerDialog({ canceled: false, filePaths: [file] })
      await openBoards(s)
      await boards(s).getByRole('button', { name: 'More board actions' }).click()
      await s.page.getByRole('menuitem', { name: 'Import board' }).click()
      await world.settle()
      record(name, { boards: await boards(s).isVisible() ? await s.linesOf(boards(s)) : 'closed', header: await s.linesOf(s.page.locator('header').first()), names: Object.values(s.saved().idea).map(({ payload }) => payload.name) })
    }
    await bring('damaged-file-during-a-run', { ...good, version: 99 })
    await bring('import-during-a-run', good)
    s.provider.release('slow')
    await world.settle()
    await until(async () => (await s.eido('run', 'status', next.stdout.result.runId, ...agent)).stdout.result?.status !== 'running', 'the second run')
    await world.settle()
    record('status', [await s.eido('run', 'status', first.stdout.result.runId, ...agent), await s.eido('run', 'status', next.stdout.result.runId, ...agent), s.sent()])
    await bring('import-after-the-runs', { ...good, idea: { ...good.idea, id: 'idea-later', name: 'Later Board' } })
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-no-run-tools-in-mcp', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi', body: 'Plan the morning' } })
    s.provider.chat(say('The plan.'))
    const run = await s.eido('run', ask, '--idea', s.ideaId, ...agent)
    await s.delegated(1)
    s.sent()
    const result = await s.result()
    const talk = async () => {
      const call = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
      const { code, stdout, stderr } = await world.mcp([
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'judge', version: '1' } } },
        { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' },
        call(3, 'run.submit', { ideaId: s.ideaId, cardId: ask }), call(4, 'eido_run_submit', { ideaId: s.ideaId, cardId: ask }), call(5, 'agent.capabilities', {}),
        call(6, 'result.inspect', { ideaId: s.ideaId, cardId: result }), call(7, 'run.status', { runId: run.stdout.result?.runId }),
      ])
      return { code, stderr, tools: stdout.find(({ id }) => id === 2)?.result?.tools?.map(({ name }) => name), answers: JSON.parse(JSON.stringify(stdout.filter(({ id }) => id > 2)).replace(/\\"requestId\\":\\"[^"\\]*\\"/g, '\\"requestId\\":\\"<request>\\"').replace(/"requestId":"[^"]*"/g, '"requestId":"<request>"')) }
    }
    record('open', await talk())
    record('no-ai-was-called', s.sent())
    await world.close()
    record('closed', await talk())
    await s.finish()
    record('saved', s.saved())
  },
}]
