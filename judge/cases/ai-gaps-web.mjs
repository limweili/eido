import { callTools, eventFrame, fail, hold, json, png, raw, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { chooseReach } from '../lib/ai-runs-waits.mjs'
import { smallWindow, steadyIds } from '../lib/ai-gaps.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')
const both = seedKeys('openrouter', 'linkup')
const about = (words) => (body) => JSON.stringify(body?.messages?.at(-1) ?? '').includes(words)
const summary = (body) => /You are writing a handoff note/.test(JSON.stringify(body?.messages?.[0] ?? ''))
const search = (query, tokens = 10, words) => raw(
  ...(words ? [eventFrame({ choices: [{ delta: { content: words } }] })] : []),
  eventFrame({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call-${query}`, type: 'function', function: { name: 'search_web', arguments: JSON.stringify({ query, depth: 'fast' }) } }] } }] }),
  eventFrame({ choices: [{ delta: {} }], usage: { prompt_tokens: tokens, completion_tokens: 20 } }), eventFrame('[DONE]'))
const found = (name, size) => json({ results: Array.from({ length: 12 }, (_, index) => ({ type: 'text', name: `${name} ${index}`, url: `https://example.com/${name}/${index}`, content: `${name} says part ${index}. `.repeat(size) })) })

export default [{
  id: 'ai-web-long-run', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    await smallWindow(s, 16_384)
    await world.close()
    await s.open()
    const plans = ['reduced', 'twice', 'still-too-long', 'summary-fails', 'summary-empty', 'stopped']
    const c = await s.cards({ picture: { at: [0, 0], body: 'A map of the harbour.' }, ...Object.fromEntries(plans.map((name, index) => [name, { at: [420 * (index + 1), 0], kind: 'askAi' }])) })
    await s.pasteFile(c.picture, 'map.png', 'image/png', png(20, 90, 200))
    await s.wire([c.picture, c.reduced])
    const go = async (name, scripts, summaries, { size = 90, end } = {}) => {
      await chooseReach(s, c[name], 'Web on')
      s.provider.clear()
      for (const script of summaries) s.provider.chatFor(summary, script)
      s.provider.chat(...scripts)
      for (let index = 0; index < 8; index++) s.provider.linkup('POST /search', found(`${name}-${index}`, size))
      await s.ask(c[name], `Search a lot: ${name}`)
      await end?.()
      await s.idle(c[name], 60_000)
      await world.settle()
      record(name, await s.seen(c[name]))
      s.provider.clear()
      await s.dismiss()
    }
    await go('reduced', [search('one'), search('two', 9000, 'I look further.'), say('Written after one note.')], [say('Handoff one.')])
    await go('twice', [search('one'), search('two', 9000), search('three', 12_000), search('four', 12_500), say('Written after two notes.')], [say('Handoff one.'), say('Handoff two.'), say('Handoff three.')])
    await go('still-too-long', [search('one'), search('two', 12_000), say('Written without room.')], [say('Handoff words. '.repeat(4000))])
    await go('summary-fails', [search('one'), search('two', 12_000), search('three', 12_500), search('four', 12_600), say('Written with everything.')], [fail(500, 'boom'), fail(500, 'boom'), say('Never asked.')])
    await go('summary-empty', [search('one'), search('two', 12_000), say('Written with everything.')], [say('  ')])
    await go('stopped', [search('one'), search('two', 12_000), say('Never written.')], [say('Handoff ', hold('summary'), 'never.')], { end: async () => { await s.provider.reached('summary'); await s.stop(c.stopped); await s.provider.releaseAbandoned('summary') } })
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-web-wrong-calls', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const plans = { 'many-at-once': 'Web on', 'one-after-another': 'Web on', 'unreadable-words': 'Web on', 'wrong-then-right': 'Web on', 'research-many-at-once': 'Research', 'research-one-after-another': 'Research', 'research-wrong-then-right': 'Research' }
    const c = await s.cards(Object.fromEntries(Object.keys(plans).map((name, index) => [name, { at: [420 * index, 0], kind: 'askAi' }])))
    const wrong = (index) => ({ name: 'find_boats', id: `wrong-${index}`, args: { query: `boats ${index}` } })
    const page = { name: 'search_web', id: 'right', args: { query: 'tides', depth: 'fast' } }
    const scripts = {
      'many-at-once': [callTools(...Array.from({ length: 6 }, (_, index) => wrong(index)), page), say('Written without a search.')],
      'one-after-another': [callTools(wrong(1)), callTools(wrong(2)), callTools(wrong(3)), say('Written without a search.')],
      'unreadable-words': [callTools({ ...page, args: '{"query":' }), callTools({ ...page, args: '[1]' }), callTools({ ...page, args: '' }), say('Written without a search.')],
      'wrong-then-right': [callTools(wrong(1)), callTools(wrong(2), page), say('Written from one search.')],
      'research-many-at-once': [callTools(...Array.from({ length: 5 }, (_, index) => wrong(index))), say('Never written.')],
      'research-one-after-another': [callTools(wrong(1)), callTools(page), callTools(wrong(3)), say('Never written.')],
      'research-wrong-then-right': [callTools(page), callTools({ name: 'research', args: { query: 'tides', mode: 'answer' } }, page), say('Written from the report.')],
    }
    for (const [name, reach] of Object.entries(plans)) {
      await chooseReach(s, c[name], reach)
      s.provider.clear()
      s.provider.chat(...scripts[name])
      s.provider.linkup('POST /search', json({ results: [{ type: 'text', name: 'One', url: 'https://example.com/one', content: 'One text' }] }))
      s.provider.linkup('POST /research', json({ id: 'wrong' }))
      s.provider.linkup('GET /research/wrong', json({ status: 'completed', output: { answer: 'The full report.', sources: [] } }))
      if (reach === 'Research') {
        await s.show(c[name])
        await s.box(c[name]).fill(`Try ${name}`)
        const send = s.card(c[name]).getByRole('button', { name: 'Send', exact: true })
        await send.click()
        const depth = s.card(c[name]).getByRole('radio', { name: 'M', exact: true })
        await until(async () => await depth.count() || s.provider.chats().length, 'the depth choice or the start')
        if (!s.provider.chats().length) await send.click()
        await s.provider.count(1)
      } else await s.ask(c[name], `Try ${name}`)
      await s.idle(c[name], 60_000)
      await world.settle()
      record(name, { seen: await s.seen(c[name]), job: s.saved().card[c[name]].payload.meta?.researchJob ?? null })
      s.provider.clear()
      await s.dismiss()
    }
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-chain-late-changes', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ note: { at: [0, 0], body: 'Fact: the tide turns at five.' }, slow: { at: [320, 0], kind: 'askAi', body: 'Step slow question' }, one: { at: [320, 560], kind: 'askAi', body: 'Step one question' }, two: { at: [700, 560], kind: 'askAi', body: 'Step two question' }, last: { at: [1080, 0], kind: 'askAi', body: 'Step last question' } })
    await s.wire([c.note, c.slow], [c.slow, c.last], [c.one, c.two], [c.two, c.last])
    const names = ['slow', 'one', 'two', 'last']
    const dialog = s.page.getByRole('dialog', { name: 'What will run' })
    const start = async () => {
      await s.show(c.last)
      await s.card(c.last).getByRole('button', { name: 'Chain' }).click()
      await dialog.waitFor()
      const plan = await s.linesOf(dialog)
      await dialog.getByRole('button', { name: /^Run \d/ }).click()
      await dialog.waitFor({ state: 'detached' })
      return plan
    }
    const scripts = (round, ...held) => { for (const name of names) s.provider.chatFor(about(`Step ${name} question`), held.includes(name) ? say(`${name} `, hold(`${name}-${round}`), `${round}.`) : say(`${name} ${round}.`)) }
    const again = async (name) => { await s.show(c[name]); await s.card(c[name]).getByRole('button', { name: 'Rerun' }).press('Enter') }
    const look = async (name, more = {}) => {
      for (const step of names) await s.idle(c[step])
      await world.settle()
      record(name, { ...more, sent: s.sent().map(({ body }) => JSON.stringify(body)).sort(), texts: await Promise.all(names.map((step) => s.text(c[step]))) })
      s.provider.clear()
      await s.dismiss()
    }
    const change = (hour) => s.edit([['card.update-content', { cardId: c.note, body: `Fact: the tide turns at ${hour}.` }]])
    scripts('first')
    await look('first', { plan: await start() })
    await change('six')
    scripts('late', 'slow', 'one')
    const late = await start()
    await s.provider.reached('slow-late')
    await again('one')
    await s.provider.reached('one-late')
    s.provider.release('slow-late')
    await s.idle(c.slow)
    s.provider.release('one-late')
    await look('an-earlier-step-runs-again', { plan: late })
    await change('seven')
    scripts('both', 'slow', 'one', 'two')
    const together = await start()
    await s.provider.reached('slow-both')
    await again('one')
    await again('two')
    await s.provider.reached('one-both')
    s.provider.release('slow-both')
    await s.idle(c.slow)
    scripts('next')
    s.provider.release('one-both')
    await s.idle(c.one)
    await world.settle()
    s.provider.release('two-both')
    await look('two-steps-run-again', { plan: together })
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}]
