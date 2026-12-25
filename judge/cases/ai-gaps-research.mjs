import { callTools, fail, hold, json, raw, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { deltaFrame, eventFrame } from '../lib/ai-runs-server.mjs'
import { chooseReach } from '../lib/ai-runs-waits.mjs'
import { sizedThen, steadyIds } from '../lib/ai-gaps.mjs'

const area = 'ai-runs'
const both = seedKeys('openrouter', 'linkup')
const alone = { connection: 'close' }
const report = json({ status: 'completed', output: { answer: 'The full report.', sources: [{ name: 'Source A', url: 'https://example.com/a', snippet: 'About A' }] } })
const pending = json({ status: 'pending' }, 200, alone)
const drop = { reset: true }
const shown = { 'access-control-expose-headers': 'x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset' }
const jobs = (s) => s.provider.requests.filter(({ method, url }) => method === 'POST' && url.endsWith('/v1/research')).length

async function research(s, id, name, { call = { name: 'research', args: { query: name, mode: 'answer' } }, submit = json({ id: name }, 200, alone), polls = [], after = [] } = {}) {
  await chooseReach(s, id, 'Research')
  await s.box(id).fill(`Research ${name}`)
  s.provider.chat(callTools(call), ...after)
  if (submit) s.provider.linkup('POST /research', submit)
  if (polls.length) s.provider.linkup(`GET /research/${name}`, ...polls)
  const send = s.card(id).getByRole('button', { name: 'Send', exact: true })
  await send.click()
  const depth = s.card(id).getByRole('radio', { name: 'M', exact: true })
  const before = s.provider.chats().length
  await until(async () => await depth.count() || s.provider.chats().length > before, 'the depth choice or the start')
  if (await depth.count() && s.provider.chats().length === before) await send.click()
}

export default [{
  id: 'ai-research-lost-connection', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ once: { at: [0, 0], kind: 'askAi' }, often: { at: [420, 0], kind: 'askAi' }, forever: { at: [840, 0], kind: 'askAi' }, resumed: { at: [1260, 0], kind: 'askAi' } })
    const polls = (name) => s.provider.requests.filter(({ url }) => url.endsWith(`/research/${name}`)).length
    await research(s, c.once, 'once', { polls: [pending, drop, drop, drop, pending, report], after: [say('Written after one drop.')] })
    await until(async () => /Written after one drop|Couldn.t|interrupted|Resume/.test(await s.card(c.once).innerText()), 'the end of the first research', 90_000)
    await s.idle(c.once)
    record('one-drop', { answered: (await s.text(c.once)).includes('Written after one drop.'), text: await s.text(c.once), job: s.saved().card[c.once].payload.meta?.researchJob ?? null, submitted: jobs(s) })
    await s.dismiss()
    await research(s, c.often, 'often', { polls: [drop, drop, fail(500, 'x', alone), drop, drop, report], after: [say('Written after many drops.')] })
    await until(async () => /Written after many drops|Couldn.t|interrupted|Resume/.test(await s.card(c.often).innerText()), 'the end of the second research', 90_000)
    await s.idle(c.often)
    record('many-drops', { text: await s.text(c.often), job: s.saved().card[c.often].payload.meta?.researchJob ?? null, submitted: jobs(s) })
    await s.dismiss()
    await research(s, c.forever, 'forever', { polls: Array.from({ length: 30 }, () => drop) })
    await until(async () => polls('forever') >= 5 && /Couldn.t|interrupted|Resume/.test(await s.card(c.forever).innerText()), 'the end of the third research', 120_000)
    await s.idle(c.forever)
    await world.settle()
    record('no-connection', { text: await s.text(c.forever), job: s.saved().card[c.forever].payload.meta?.researchJob ?? null, submitted: jobs(s) })
    await s.dismiss()
    s.provider.clear()
    s.provider.linkup('GET /research/forever', drop, drop, drop, { ...report, before: 'resume' })
    await s.show(c.forever)
    await s.card(c.forever).getByRole('button', { name: 'Resume' }).click()
    await sizedThen(s, 'resume')
    await until(() => !s.saved().card[c.forever].payload.meta?.researchJob, 'the finished job to be saved', 90_000)
    await world.settle()
    record('resumed-over-a-drop', { text: await s.text(c.forever), submitted: jobs(s) })
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-research-too-long', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ slow: { at: [0, 0], kind: 'askAi' }, held: { at: [420, 0], kind: 'askAi' }, last: { at: [840, 0], kind: 'askAi' } })
    await research(s, c.slow, 'slow', { polls: [{ ...json({ status: 'processing' }), before: 'slow' }] })
    await s.provider.reached('slow')
    await world.advance(31)
    s.provider.release('slow')
    await s.idle(c.slow)
    await world.settle()
    record('slower-than-the-limit', { seen: await s.seen(c.slow), job: s.saved().card[c.slow].payload.meta?.researchJob ?? null })
    await s.dismiss()
    await research(s, c.held, 'held', { polls: [{ ...report, before: 'held' }], after: [say('Never written.')] })
    await s.provider.reached('held')
    await world.advance(31)
    s.provider.release('held')
    await s.idle(c.held)
    await world.settle()
    record('finished-after-the-limit', { seen: await s.seen(c.held), job: s.saved().card[c.held].payload.meta?.researchJob ?? null })
    await s.dismiss()
    s.provider.clear()
    s.provider.linkup('GET /research/held', { ...report, before: 'resume' })
    await s.show(c.held)
    await s.card(c.held).getByRole('button', { name: 'Resume' }).click()
    await sizedThen(s, 'resume')
    await until(() => !s.saved().card[c.held].payload.meta?.researchJob, 'the finished job to be saved', 60_000)
    await world.settle()
    record('resumed-later', { seen: await s.seen(c.held) })
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-research-odd-reports', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const names = ['no-sources', 'odd-sources', 'huge', 'code-only', 'empty-error', 'no-answer', 'odd-status']
    const c = await s.cards(Object.fromEntries(names.map((name, index) => [name, { at: [(index % 4) * 420, Math.floor(index / 4) * 700], kind: 'askAi' }])))
    const done = (output) => json({ status: 'completed', output })
    const source = (index) => ({ name: `Source ${index}`, url: `https://example.com/${index}`, snippet: `${`Words about ${index}. `.repeat(60)}` })
    const plans = {
      'no-sources': [done({ answer: 'Only words.', sources: 'none' })],
      'odd-sources': [done({ answer: 'Odd sources.', sources: [null, 'words', {}, { name: 'By content', url: 'https://example.com/c', content: 'Said in content' }, { url: 'https://www.example.com/no-name' }, { name: 5, url: 6, snippet: 7 }, { name: 'Größe 東京', url: 'https://example.com/ü', snippet: 'é' }] })],
      huge: [done({ answer: `${'A long report sentence. '.repeat(3000)}`, sources: Array.from({ length: 80 }, (_, index) => source(index)) })],
      'code-only': [json({ status: 'failed', error: { code: 'NO_RESULTS' } })],
      'empty-error': [json({ status: 'failed', error: {} })],
      'no-answer': [done({ answer: '  ', sources: [source(1)] })],
      'odd-status': [json({ status: 'later' }), json({}), json({ status: 5 }), json([]), json({ status: 'x' })],
    }
    for (const name of names) {
      await research(s, c[name], name, { polls: plans[name], after: [say(`Written from ${name}.`)] })
      await s.provider.count(1)
      await until(() => s.provider.requests.filter(({ url }) => url.endsWith(`/research/${name}`)).length === plans[name].length, `the reports of ${name}`, 60_000)
      await s.idle(c[name])
      await world.settle()
      record(name, { seen: await s.seen(c[name]), job: s.saved().card[c[name]].payload.meta?.researchJob ?? null })
      await s.dismiss()
      s.provider.clear()
      if (!['code-only', 'no-answer'].includes(name)) continue
      s.provider.linkup(`GET /research/${name}`, { ...plans[name][0], before: `again-${name}` })
      await s.card(c[name]).getByRole('button', { name: 'Resume' }).click()
      await sizedThen(s, `again-${name}`)
      await s.idle(c[name])
      await world.settle()
      record(`${name}-resumed`, { seen: await s.seen(c[name]), job: s.saved().card[c[name]].payload.meta?.researchJob ?? null })
      await s.dismiss()
      s.provider.clear()
    }
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-research-refused-starts', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const plans = {
      'bad-key': { submit: json({ error: { code: 'UNAUTHORIZED' } }, 401) },
      forbidden: { submit: json({ error: { code: 'FORBIDDEN' } }, 403) },
      'no-credit': { submit: json({ error: { code: 'INSUFFICIENT_FUNDS_CREDITS' } }, 402) },
      'too-many': { submit: json({ error: { code: 'TOO_MANY_REQUESTS' } }, 429, { ...shown, 'x-ratelimit-limit': '10', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '9' }) },
      broken: { submit: fail(500, 'x') },
      'no-job-id': { submit: json({ status: 'pending' }) },
      'blank-job-id': { submit: json({ id: '  ' }) },
      'not-json': { submit: fail(200, 'words') },
      lost: { submit: drop },
      'no-mode': { submit: null, call: { name: 'research', args: { query: 'tides' } } },
      'odd-mode': { submit: null, call: { name: 'research', args: { query: 'tides', mode: 'deepest' } } },
      'no-query': { submit: null, call: { name: 'research', args: { query: '  ', mode: 'answer' } } },
      'no-words': { submit: null, call: { name: 'research', args: 'not json' } },
      'other-tool': { submit: null, call: { name: 'dig', args: {} } },
    }
    const names = Object.keys(plans)
    const c = await s.cards(Object.fromEntries(names.map((name, index) => [name, { at: [(index % 5) * 420, Math.floor(index / 5) * 700], kind: 'askAi' }])))
    for (const name of names) {
      await research(s, c[name], name, { ...plans[name], after: [say(`Written after ${name}.`), say(`Written again after ${name}.`)] })
      await s.provider.count(1)
      await world.settle()
      await s.idle(c[name])
      await world.settle()
      const seen = await s.seen(c[name])
      const requests = seen.requests.filter(({ url, bytes }, index, list) => list[index - 1]?.url !== url || list[index - 1].bytes !== bytes)
      record(name, { seen: { ...seen, requests }, job: s.saved().card[c[name]].payload.meta?.researchJob ?? null })
      await s.dismiss()
      s.provider.clear()
    }
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-research-asked-twice', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ again: { at: [0, 0], kind: 'askAi' }, pair: { at: [420, 0], kind: 'askAi' }, failed: { at: [840, 0], kind: 'askAi' }, mixed: { at: [1260, 0], kind: 'askAi' }, edited: { at: [0, 700], kind: 'askAi' } })
    const second = { name: 'research', args: { query: 'more', mode: 'investigate' }, id: 'second' }
    const look = async (name) => {
      await s.idle(c[name])
      await world.settle()
      record(name, { seen: await s.seen(c[name]), job: s.saved().card[c[name]].payload.meta?.researchJob ?? null })
      await s.dismiss()
      s.provider.clear()
    }
    await research(s, c.again, 'again', { polls: [report], after: [callTools(second), callTools({ ...second, id: 'third', args: { query: 'even more', mode: 'research' } }), say('Written from one job.')] })
    await until(() => s.provider.requests.some(({ url }) => url.endsWith('/research/again')), 'the report', 60_000)
    await look('again')
    await chooseReach(s, c.pair, 'Research')
    s.provider.chat(callTools({ name: 'research', args: { query: 'first', mode: 'answer' } }, second), say('Written from the first.'))
    s.provider.linkup('POST /research', json({ id: 'pair' }))
    s.provider.linkup('GET /research/pair', report)
    const send = s.card(c.pair).getByRole('button', { name: 'Send', exact: true })
    await s.box(c.pair).fill('Research twice at once')
    await send.click()
    if (await s.card(c.pair).getByRole('radio', { name: 'M', exact: true }).count()) await send.click()
    await until(() => s.provider.requests.some(({ url }) => url.endsWith('/research/pair')), 'the report of the first', 60_000)
    await look('pair')
    await research(s, c.failed, 'failed', { polls: [json({ status: 'failed', error: { message: 'No luck' } })], after: [callTools(second), say('Never written.')] })
    await until(() => s.provider.requests.some(({ url }) => url.endsWith('/research/failed')), 'the failed job', 60_000)
    await look('failed')
    await research(s, c.mixed, 'mixed', { polls: [report], after: [callTools({ name: 'search_web', args: { query: 'tides', depth: 'fast' } }, { name: 'fetch_page', args: { url: 'https://example.com/tides' } }), say('Written from all three.')] })
    s.provider.linkup('POST /search', json({ results: [{ type: 'text', name: 'One', url: 'https://example.com/one', content: 'One text' }] }))
    s.provider.linkup('POST /fetch', json({ markdown: 'Tide words' }))
    await until(() => s.provider.requests.some(({ url }) => url.endsWith('/research/mixed')), 'the report of the mixed run', 60_000)
    await look('mixed')
    await chooseReach(s, c.edited, 'Research')
    s.provider.chat({ ...callTools({ name: 'research', args: { query: 'edited', mode: 'answer' } }), before: 'edited' }, say('Written after the change.'))
    s.provider.linkup('POST /research', json({ id: 'edited' }))
    s.provider.linkup('GET /research/edited', report)
    await s.box(c.edited).fill('Research and change')
    const go = s.card(c.edited).getByRole('button', { name: 'Send', exact: true })
    await go.click()
    if (await s.card(c.edited).getByRole('radio', { name: 'M', exact: true }).count()) await go.click()
    await s.provider.reached('edited')
    await chooseReach(s, c.edited, 'Web on').catch(() => undefined)
    s.provider.release('edited')
    await world.settle()
    await look('edited')
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-research-stopped-in-the-wait', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await research(s, ask, 'waiting', { polls: [pending, { ...report, before: 'late' }], after: [say('Never written.')] })
    await until(() => s.provider.requests.some(({ url }) => url.includes('/research/waiting')), 'the first question about the job')
    await world.settle()
    record('waiting', await s.text(ask))
    await s.stop(ask)
    await world.settle()
    s.provider.release('late')
    record('stopped', { seen: await s.seen(ask), job: s.saved().card[ask].payload.meta?.researchJob ?? null, jobs: jobs(s) })
    s.provider.clear()
    await s.dismiss()
    s.provider.linkup('GET /research/waiting', report)
    const resume = s.card(ask).getByRole('button', { name: 'Resume' })
    record('offers', await resume.count())
    if (await resume.count()) {
      await s.show(ask)
      await resume.click()
      await until(() => !s.saved().card[ask].payload.meta?.researchJob, 'the finished job to be saved', 60_000)
      await world.settle()
      record('resumed', await s.seen(ask))
    }
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-web-refusals', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await chooseReach(s, ask, 'Web on')
    const limited = (reset) => json({}, 429, { ...shown, 'x-ratelimit-limit': '10', 'x-ratelimit-remaining': '0', ...(reset === undefined ? {} : { 'x-ratelimit-reset': reset }) })
    const search = { name: 'search_web', args: { query: 'tides', depth: 'fast' } }
    const page = { name: 'fetch_page', args: { url: 'https://example.com/tides' } }
    const ask1 = async (name, calls, replies) => {
      s.provider.chat(callTools(...calls), say(`Written after ${name}.`))
      for (const [where, ...list] of replies) s.provider.linkup(where, ...list)
      await s.ask(ask, `Try ${name}`)
      await until(async () => (await s.card(ask).innerText()).includes(`Written after ${name}.`), `the answer after ${name}`, 60_000).catch(() => undefined)
      await s.idle(ask)
      await world.settle()
      record(name, await s.seen(ask))
      await s.dismiss()
      s.provider.clear()
    }
    await ask1('a-named-wait', [search], [['POST /search', limited('1'), json({ results: [{ type: 'text', name: 'Late', url: 'https://example.com/late', content: 'Late text' }] })]])
    await ask1('a-long-wait', [search], [['POST /search', limited('500'), limited('500')]])
    await ask1('an-odd-wait', [search], [['POST /search', limited('soon'), limited(undefined)]])
    await ask1('no-query', [{ name: 'search_web', args: { query: '  ' } }, { name: 'search_web', args: {} }], [])
    await ask1('no-address', [{ name: 'fetch_page', args: { url: '' } }, { name: 'fetch_page', args: { url: 'not a page' } }, { name: 'fetch_page', args: { url: 'file:///C:/secret.txt' } }], [])
    await ask1('no-results', [search], [['POST /search', json({ results: [] })]])
    await ask1('odd-results', [search], [['POST /search', json({ results: [null, 'x', { type: 'image', url: 'https://example.com/i.png' }, { type: 'text', url: 'https://www.example.com/no-name', content: 'No name' }, { type: 'text', name: 'No address', content: 'x' }, { type: 'text', name: 5, url: 5, content: 5 }] })]])
    await ask1('no-list', [search], [['POST /search', json({ results: 'none' })]])
    await ask1('many-results', [search], [['POST /search', json({ results: Array.from({ length: 120 }, (_, index) => ({ type: 'text', name: `Result ${index}`, url: `https://example.com/${index}`, content: `Text ${index} `.repeat(120) })) })]])
    await ask1('an-empty-page', [page], [['POST /fetch', json({ markdown: '   ' })]])
    await ask1('a-page-without-words', [page], [['POST /fetch', json({ html: '<p>x</p>' })]])
    await ask1('a-very-long-page', [page], [['POST /fetch', json({ markdown: `${'Größe 東京 sentence. '.repeat(8000)}` })]])
    await ask1('no-credit', [search, page], [['POST /search', json({}, 402)], ['POST /fetch', json({ error: { code: 'INSUFFICIENT_FUNDS_CREDITS' } }, 402)]])
    await ask1('bad-key', [search], [['POST /search', json({}, 401)]])
    await ask1('a-lost-line', [search], [['POST /search', drop, drop]])
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-thinking-steps', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask, web } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' }, web: { at: [420, 0], kind: 'askAi' } })
    await chooseReach(s, web, 'Web on')
    const think = (reasoning) => eventFrame({ choices: [{ delta: { reasoning } }] })
    const details = (...reasoning_details) => eventFrame({ choices: [{ delta: { reasoning_details } }] })
    const call = eventFrame({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'one', type: 'function', function: { name: 'search_web', arguments: '{"query":"tides","depth":"fast"}' } }] } }] })
    const end = eventFrame('[DONE]')
    const turns = {
      'long-words': [think('A thought with words. '.repeat(400)), call, end],
      'one-long-run': [think('x'.repeat(9000)), call, end],
      'in-parts-by-id': [details({ type: 'reasoning.text', id: 'r1', text: 'First ' }), details({ type: 'reasoning.text', id: 'r1', text: 'thought.', signature: 'sig' }), details({ type: 'reasoning.summary', id: 'r2', summary: 'Second.' }), call, end],
      'in-parts-without-names': [details({ type: 'reasoning.text', text: 'Loose ' }), details({ type: 'reasoning.text', text: 'parts.' }), details(null, 'words', { type: 5 }), call, end],
      'by-place': [details({ type: 'reasoning.text', index: 0, text: 'Zero ' }, { type: 'reasoning.encrypted', index: 1, data: 'AAA' }), details({ type: 'reasoning.text', index: 0, text: 'again.' }, { type: 'reasoning.encrypted', index: 1, data: 'BBB' }), call, end],
      'only-blank': [think('  \n '), call, end],
    }
    for (const [name, frames] of Object.entries(turns)) {
      s.provider.chat(raw(...frames), say(`Written after ${name}.`))
      s.provider.linkup('POST /search', json({ results: [{ type: 'text', name: 'One', url: 'https://example.com/one', content: 'One text' }] }))
      await s.ask(web, `Think in ${name}`)
      await until(async () => (await s.card(web).innerText()).includes(`Written after ${name}.`), 'the answer')
      await s.idle(web)
      await world.settle()
      const seen = await s.seen(web)
      const steps = s.card(web).getByRole('button', { name: /^(Worked|Thought|Searched|\d+ step)/ })
      if (await steps.count()) await steps.last().click()
      record(name, { seen, steps: await s.text(web) })
      await s.dismiss()
      s.provider.clear()
    }
    const odd = {
      'server-search-notes': [eventFrame({ choices: [{ delta: { content: 'Found it.', annotations: [{ type: 'url_citation', url_citation: { url: 'https://example.com/a', title: 'A' } }, { type: 'url_citation' }, { type: 'other' }, null] } }] }), end],
      'error-in-the-stream': [deltaFrame('Half'), eventFrame({ error: { code: 429, message: 'Slow down' } }), end],
      'error-words-in-the-stream': [eventFrame({ error: 'words' }), end],
      'no-end-mark': [deltaFrame('No end mark.')],
      'windows-lines': [deltaFrame('Größe ').replaceAll('\n', '\r\n'), ': keep alive\r\n\r\n', deltaFrame('東京').replaceAll('\n', '\r\n'), end],
      'odd-frames': ['data:\n\n', 'data: {\n\n', 'event: x\n\n', eventFrame({}), eventFrame({ choices: [] }), eventFrame({ choices: [{}] }), deltaFrame('Still here.'), end],
      'letters-cut-apart': [...Buffer.from(deltaFrame('Größe 東京 👩‍👩‍👧 مرحبا'))].map((byte) => Buffer.from([byte])).concat(Buffer.from(end)),
      'long-stop': [eventFrame({ choices: [{ delta: { content: 'Cut by length' }, finish_reason: 'length' }] }), end],
    }
    for (const [name, frames] of Object.entries(odd)) {
      s.provider.chat(raw(...frames), say('A second try.'))
      await s.ask(ask, `Read ${name}`)
      await s.provider.count(1)
      await world.settle()
      await s.idle(ask)
      await world.settle()
      record(name, await s.seen(ask))
      await s.dismiss()
      s.provider.clear()
    }
    for (const [name, script] of Object.entries({ 'no-credit': json({ error: { message: 'No credit', code: 402 } }, 402), 'bad-key': json({ error: { message: 'Bad key' } }, 401), forbidden: json({ error: { message: 'Not allowed', metadata: { reasons: ['x'] } } }, 403), 'no-model': json({ error: { message: 'No endpoints found' } }, 404), 'too-large': json({ error: { message: 'Too large' } }, 413), 'too-long': json({ error: { message: 'maximum context length is 100 tokens' } }, 400), 'slow-down': json({ error: { message: 'Slow' } }, 429, { 'retry-after': '1' }), 'broken-body': { status: 500, stream: ['{"error":', { cut: true }] }, 'html-body': fail(502, '<html>Bad gateway</html>') })) {
      s.provider.chat(script, script, script)
      await s.ask(ask, `Refused with ${name}`)
      await s.provider.count(1)
      await world.settle()
      await s.idle(ask)
      await world.settle()
      record(`refused-${name}`, await s.seen(ask))
      await s.dismiss()
      s.provider.clear()
    }
    s.provider.chat(say('Good ', hold('last'), 'again.'))
    await s.ask(ask, 'And now?')
    await s.provider.reached('last')
    s.provider.release('last')
    await s.idle(ask)
    record('fine', await s.seen(ask))
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}]
