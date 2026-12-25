import { callTools, fail, hold, json, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { chooseReach, openBoards, boards, startResearch } from '../lib/ai-runs-waits.mjs'
import { waitText } from '../lib/ai-runs-rooms.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')
const both = seedKeys('openrouter', 'linkup')
const report = json({ status: 'completed', output: { answer: 'The full report.', sources: [{ name: 'Source A', url: 'https://example.com/a', snippet: 'About A' }] } })
const long = (name) => Array.from({ length: 1200 }, (_, index) => `${name} sentence ${index} says that part ${index * 7} moves.`).join(' ')
const found = json({ results: [{ type: 'text', name: 'One', url: 'https://example.com/one', content: 'One text' }] })

export default [{
  id: 'ai-stop-before-the-answer', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({
      group: { at: [0, 0], kind: 'group', groupTitle: 'Harbour' }, note: { at: [40, 80], body: 'The harbour opens at dawn.' },
      ask: { at: [900, 0], kind: 'askAi' }, web: { at: [1320, 0], kind: 'askAi' },
    })
    await s.wire([c.group, c.ask, { groupMode: 'compress' }])
    s.provider.chat(say('Half a ', hold('summary'), 'summary'))
    s.provider.chatFor((body) => /Stop me in the summary/.test(JSON.stringify(body)), say('This answer must never be asked for.'), true)
    await s.ask(c.ask, 'Stop me in the summary')
    await s.provider.reached('summary')
    await s.stop(c.ask)
    await s.provider.releaseAbandoned('summary')
    await world.settle()
    await s.idle(c.ask)
    record('group-summary', { seen: await s.seen(c.ask), group: await s.text(c.group) })
    s.provider.clear()
    s.provider.chat(say('A whole summary.'), say('The answer.'))
    await s.ask(c.ask, 'Now go on')
    await waitText(s, c.ask, 'The answer.')
    await s.idle(c.ask)
    record('group-summary-later', await s.seen(c.ask))
    await chooseReach(s, c.web, 'Web on')
    const wait = async (name, where, call, answer) => {
      s.provider.chat(callTools(call))
      s.provider.linkup(where, { ...answer, before: name })
      await s.ask(c.web, `Stop me in the ${name}`)
      await s.provider.reached(name)
      await s.stop(c.web)
      await s.provider.releaseAbandoned(name)
      await world.settle()
      await s.idle(c.web)
      record(name, await s.seen(c.web))
    }
    await wait('search', 'POST /search', { name: 'search_web', args: { query: 'tides', depth: 'fast' } }, found)
    await wait('page', 'POST /fetch', { name: 'fetch_page', args: { url: 'https://example.com/tides' } }, json({ markdown: 'Tide words' }))
    s.provider.chat(callTools({ name: 'search_web', args: { query: 'slow', depth: 'fast' } }))
    s.provider.linkup('POST /search', json({}, 429, { 'x-ratelimit-reset': '4' }))
    await s.ask(c.web, 'Stop me while you wait')
    await until(() => s.provider.requests.some(({ url }) => url.endsWith('/search')), 'the refused search')
    await world.settle()
    await s.stop(c.web)
    await s.idle(c.web)
    await s.page.waitForTimeout(5_000)
    record('waiting-for-the-limit', await s.seen(c.web))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-group-changes-while-waiting', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    await s.page.evaluate((now) => localStorage.setItem('eido-v3-model-windows', JSON.stringify({ fetchedAt: now, attemptedAt: now, windows: { 'openai/gpt-5.6-luna': 16384 }, corrections: {} })), Date.UTC(2026, 0, 5, 9))
    const c = await s.cards({
      group: { at: [0, 0], kind: 'group', groupTitle: 'Harbour' }, note: { at: [40, 80], body: 'The harbour opens at dawn.' }, other: { at: [40, 320], body: 'Fog closes it.' },
      ask: { at: [900, 100], kind: 'askAi' }, bare: { at: [1320, 0], kind: 'group', groupTitle: 'Nothing here' }, late: { at: [900, 800], kind: 'askAi' },
      long: { at: [0, 900], body: long('Tide') }, busy: { at: [420, 900], kind: 'askAi' },
    })
    await s.edit([['group.membership.set', { card: { cardId: c.other }, group: { cardId: c.group } }]])
    await s.wire([c.group, c.ask, { groupMode: 'compress' }], [c.bare, c.late, { groupMode: 'compress' }], [c.group, c.busy, { groupMode: 'compress' }], [c.long, c.busy])
    const change = async (name, text, commands) => {
      s.provider.clear()
      s.provider.chat(say('Summary one', hold(name), '.'), say('Summary two.'), say('Final.'), say('Never needed.'))
      await s.ask(c.ask, text)
      await s.provider.reached(name)
      await s.edit(commands)
      await world.settle()
      s.provider.release(name)
      await world.settle()
      await s.idle(c.ask)
      await world.settle()
      record(name, { seen: await s.seen(c.ask), group: await s.text(c.group) })
      await s.dismiss()
    }
    await change('member-edited', 'Edit during the summary', [['card.update-content', { cardId: c.note, body: 'The harbour opens at noon.' }]])
    await s.edit([['card.update-content', { cardId: c.other, body: 'Ice closes it.' }]])
    await change('member-removed', 'Remove during the summary', [['card.delete', { cardId: c.other }]])
    s.provider.clear()
    s.provider.chatFor((body) => /Shorten the following/.test(JSON.stringify(body)), say('SHORT ', hold('shorten'), 'TIDES'))
    s.provider.chat(say('Early summary.'), say('Newest summary.'), say('Answer with the newest summary.'), say('Never needed.'))
    await s.ask(c.busy, 'Edit while the long Note is shortened')
    await s.provider.reached('shorten')
    await s.edit([['card.update-content', { cardId: c.note, body: 'The harbour opens at midnight.' }]])
    await world.settle()
    s.provider.release('shorten')
    await world.settle()
    await s.idle(c.busy)
    await world.settle()
    record('edited-while-another-is-shortened', await s.seen(c.busy))
    await s.dismiss()
    s.provider.clear()
    s.provider.chat(say('An answer without a Group.'))
    await s.ask(c.late, 'What does the empty Group say?')
    await world.settle()
    await s.idle(c.late)
    record('empty-group', await s.seen(c.late))
    await s.dismiss()
    await s.show(c.bare)
    await s.card(c.bare).getByRole('button', { name: 'Details' }).click()
    const dialog = s.page.getByRole('dialog')
    record('empty-details', await s.linesOf(dialog))
    record('empty-compact', await dialog.getByRole('button', { name: 'Compact', exact: true }).isDisabled())
    await s.dismiss()
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-group-own-instruction', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({
      group: { at: [0, 0], kind: 'group', groupTitle: 'Harbour' }, note: { at: [40, 80], body: 'The harbour opens at dawn.' }, ask: { at: [900, 100], kind: 'askAi' },
    })
    await s.wire([c.group, c.ask, { groupMode: 'compress' }])
    const dialog = s.page.getByRole('dialog', { name: /Group/ }).first()
    const details = async () => { await s.show(c.group); await s.card(c.group).getByRole('button', { name: 'Details' }).click(); await dialog.waitFor() }
    const words = dialog.getByRole('textbox', { name: 'Compaction prompt' })
    const compact = async (name, text) => {
      s.provider.chat(say(text))
      await dialog.getByRole('button', { name: 'Compact', exact: true }).click()
      await dialog.getByText(text).first().waitFor()
      await world.settle()
      record(name, { sent: s.sent(), words: await words.inputValue(), text: await s.linesOf(dialog) })
    }
    await details()
    record('first-words', await words.inputValue())
    await words.fill('Write one line in capitals.')
    await compact('own-instruction', 'HARBOUR OPENS AT DAWN.')
    await s.dismiss()
    s.provider.chat(say('Used the capitals.'))
    await s.asked(c.ask, 'When?')
    record('ask-with-own-instruction', await s.seen(c.ask))
    await details()
    await words.fill('Write two lines.')
    await s.dismiss()
    s.provider.chat(say('Two lines.'), say('Used the two lines.'))
    await s.asked(c.ask, 'And now?')
    await waitText(s, c.ask, 'Used the two lines.')
    record('changed-instruction', await s.seen(c.ask))
    await details()
    await dialog.getByRole('button', { name: 'Reset' }).click()
    await compact('reset', 'Standard summary.')
    await words.fill('   ')
    await compact('empty-instruction', 'Still a summary.')
    await s.dismiss()
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-research-depths', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ S: { at: [0, 0], kind: 'askAi' }, L: { at: [420, 0], kind: 'askAi' }, XL: { at: [840, 0], kind: 'askAi' }, kept: { at: [1260, 0], kind: 'askAi' } })
    for (const depth of ['S', 'L', 'XL']) {
      s.provider.linkup(`GET /research/job-${depth}`, report)
      await startResearch(s, c[depth], `job-${depth}`, { depth, answer: say(`Written from ${depth}.`) })
      await waitText(s, c[depth], `Written from ${depth}.`)
      await s.idle(c[depth])
      record(depth, await s.seen(c[depth]))
    }
    await chooseReach(s, c.kept, 'Research')
    await s.box(c.kept).fill('The next job')
    await s.card(c.kept).getByRole('button', { name: 'Send', exact: true }).click()
    record('next-card-starts-with', await Promise.all(['S', 'M', 'L', 'XL'].map((name) => s.card(c.kept).getByRole('radio', { name, exact: true }).isChecked())))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-research-bad-line', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ rough: { at: [0, 0], kind: 'askAi' }, dead: { at: [420, 0], kind: 'askAi' }, refused: { at: [840, 0], kind: 'askAi' }, copied: { at: [0, 700], kind: 'askAi' } })
    const asked = (name) => s.provider.requests.filter(({ url }) => url.endsWith(`/research/${name}`))
    const start = async (name, polls, more) => {
      s.provider.linkup(`GET /research/${name}`, ...polls)
      const before = s.provider.requests.filter(({ url }) => url.endsWith('/v1/research')).length
      await startResearch(s, c[name], name, more)
      await until(() => s.provider.requests.filter(({ url }) => url.endsWith('/v1/research')).length > before, 'the paid job to start')
    }
    await start('dead', Array.from({ length: 5 }, () => fail(500, 'x')))
    await start('refused', [json({ error: { code: 'UNAUTHORIZED' } }, 401)])
    await start('rough', [fail(500, 'x'), { reset: true }, json({}, 429, { 'x-ratelimit-reset': '1' }), { status: 200, body: 'not json' }, json({ status: 'pending' }), fail(503, 'x'), report], { answer: say('Written after the trouble.') })
    await until(async () => (await s.card(c.rough).innerText()).includes('Written after the trouble.'), 'the report after a bad line', 90_000)
    for (const name of ['rough', 'dead', 'refused']) await s.idle(c[name])
    await world.settle()
    const polls = Object.fromEntries(['rough', 'dead', 'refused'].map((name) => [name, asked(name)]))
    record('chats', s.provider.chats())
    s.sent()
    for (const name of ['rough', 'dead', 'refused']) {
      await s.show(c[name])
      record(name, { polls: polls[name], text: await s.text(c[name]), job: s.saved().card[c[name]].payload.meta?.researchJob })
    }
    s.provider.linkup('GET /research/copied', { ...json({ status: 'pending' }), before: 'copied' })
    await startResearch(s, c.copied, 'copied')
    await s.provider.reached('copied')
    await until(() => s.saved().card[c.copied].payload.meta?.researchJob?.id === 'copied', 'the paid job to be saved')
    const first = Object.keys(s.saved().card)
    await openBoards(s)
    await boards(s).getByRole('button', { name: 'Board actions "Main Idea"' }).first().click()
    await s.page.getByRole('menuitem', { name: 'Duplicate' }).click()
    await until(() => Object.keys(s.saved().idea).length === 2, 'the copy to be saved')
    await world.settle()
    const now = s.saved().card
    record('copy', { jobs: Object.entries(now).map(([id, { payload }]) => [first.includes(id) ? 'first Board' : 'copy', payload.body?.slice?.(0, 40), payload.meta?.researchJob?.id ?? null]) })
    record('copy-looks', await s.linesOf(s.page.locator('.react-flow').first()))
    s.provider.release('copied')
    await s.finish()
    record('saved', s.saved())
  },
}]
