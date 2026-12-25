import { renameSync } from 'node:fs'
import { callTools, hold, json, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'
import { addAi, openAddMenu, roomSeen, select, speaks, waitText } from '../lib/ai-runs-rooms.mjs'
import { claude, localAis } from '../lib/ai-runs-local.mjs'
import { pickModel } from '../lib/ai-runs-settings.mjs'
import { setPayload } from '../lib/storage.mjs'
import { chooseReach } from '../lib/ai-runs-waits.mjs'
import { addFolder, resultOf, smallWindow, steadyIds } from '../lib/ai-gaps.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')
const both = seedKeys('openrouter', 'linkup')
const LUNA = 'gpt-5-6-luna'
const about = (words) => (body) => JSON.stringify(body?.messages?.at(-1) ?? '').includes(words)

const without = (name) => (value) => {
  const walk = (part) => {
    if (!part || typeof part !== 'object') return
    delete part[name]
    Object.values(part).forEach(walk)
  }
  walk(value)
  return value
}

const planOf = (s) => {
  const dialog = s.page.getByRole('dialog', { name: 'What will run' })
  return {
    async open(id) {
      await s.show(id)
      await s.card(id).getByRole('button', { name: 'Chain' }).click()
      await dialog.waitFor()
      return s.linesOf(dialog)
    },
    async run() {
      await dialog.getByRole('button', { name: /^Run \d/ }).click()
      await dialog.waitFor({ state: 'detached' })
    },
  }
}

export default [{
  id: 'ai-old-answer-freshness', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const kinds = ['same', 'more', 'less', 'changed', 'back', 'service', 'sources']
    const c = await s.cards(Object.fromEntries(kinds.flatMap((name, index) => [
      [`${name}-a`, { at: [0, 600 * index], body: `Fact A for ${name}.` }], [`${name}-b`, { at: [0, 600 * index + 250], body: `Fact B for ${name}.` }],
      [`${name}-ask`, { at: [320, 600 * index], kind: 'askAi', body: `Question ${name}` }], [`${name}-next`, { at: [720, 600 * index], kind: 'askAi', body: `Next ${name}` }],
    ])))
    await s.wire(...kinds.flatMap((name) => [[c[`${name}-a`], c[`${name}-ask`]], ...(name === 'more' ? [] : [[c[`${name}-b`], c[`${name}-ask`]]]), [c[`${name}-ask`], c[`${name}-next`]]]))
    for (const name of kinds) {
      s.provider.chat(say(`Answer ${name}.`))
      await s.show(c[`${name}-ask`])
      await s.card(c[`${name}-ask`]).getByRole('button', { name: 'Send', exact: true }).click()
      await waitText(s, c[`${name}-ask`], `Answer ${name}.`)
      await s.idle(c[`${name}-ask`])
    }
    await world.settle()
    await s.wire([c['more-b'], c['more-ask']])
    await s.edit([['card.delete', { cardId: c['less-b'] }]])
    const write = (name, body) => s.edit([['card.update-content', { cardId: c[name], body }]])
    await write('changed-b', 'Another fact.')
    await write('back-b', 'Another fact.')
    await write('back-b', 'Fact B for back.')
    const look = async (when) => {
      for (const name of kinds) {
        const plan = await planOf(s).open(c[`${name}-next`])
        await s.dismiss()
        record(`${when}-${name}`, { plan, ask: await s.text(c[`${name}-ask`]), next: await s.text(c[`${name}-next`]) })
      }
    }
    await look('now')
    record('saved', steadyIds(s.saved()))
    await world.close()
    for (const name of kinds) setPayload(world.root, c[`${name}-ask`], without(name === 'service' ? 'provider' : name === 'sources' ? 'sourceContext' : 'contextTopology'))
    await s.open()
    await look('from-an-older-version')
    await s.finish()
  },
}, {
  id: 'ai-local-folder-goes-later', area, seedRoot: key,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ fact: { at: [-400, 0], body: 'Fact zero.' }, one: { at: [0, 0], kind: 'askAi', body: 'Step one question' }, two: { at: [420, 0], kind: 'askAi', body: 'Step two question' }, room: { at: [900, 0], kind: 'askAi' } })
    await s.wire([c.fact, c.one], [c.one, c.two])
    await addFolder(world, s, 'work')
    await pickModel(s, c.two, 'Claude Code', 'Sonnet')
    const work = world.at('files', 'work')
    const away = world.at('files', 'moved')
    const look = async (name, id, from) => {
      await s.idle(id)
      await world.settle()
      record(name, { seen: await roomSeen(s, id), runs: local.runs(from), header: await s.linesOf(s.page.locator('header').first()) })
      s.provider.clear()
      await s.dismiss()
    }
    const chain = async (name, change) => {
      const from = local.runs().length
      await s.edit([['card.update-content', { cardId: c.fact, body: `Fact ${name}.` }]])
      record(`${name}-before`, { text: await s.text(c.two), draft: await s.box(c.two).inputValue() })
      s.provider.chat(say('One ', hold(name), `${name}.`))
      await planOf(s).open(c.two)
      await planOf(s).run()
      await s.provider.reached(name)
      change()
      s.provider.release(name)
      await waitText(s, c.one, `One ${name}.`)
      await s.idle(c.one)
      await look(name, c.two, from)
      record(`${name}-after`, { draft: await s.box(c.two).inputValue(), blocks: s.saved().card[c.two].payload.blocks ?? null })
    }
    await chain('gone', () => renameSync(work, away))
    renameSync(away, work)
    local.turn('claude', ...claude.says('Two on this computer.'))
    await chain('back', () => undefined)
    const menu = await openAddMenu(s, c.room)
    await menu.getByRole('menuitem', { name: 'More models' }).press('Enter')
    const tabs = s.page.getByRole('radiogroup', { name: 'Provider' })
    await tabs.getByRole('radio', { name: 'Claude Code' }).click()
    await s.page.getByRole('option', { name: 'Sonnet' }).first().click()
    await tabs.waitFor({ state: 'detached' })
    const talk = async (name, change) => {
      const from = local.runs().length
      s.provider.chatFor(speaks(LUNA), say('Luna ', hold(`room-${name}`), 'asks @Claude to check.'))
      await s.ask(c.room, `@${LUNA} Is it ${name}?`)
      await s.provider.reached(`room-${name}`)
      change()
      s.provider.release(`room-${name}`)
      await waitText(s, c.room, 'to check.')
      await look(`room-${name}`, c.room, from)
    }
    await talk('gone', () => renameSync(work, away))
    renameSync(away, work)
    local.turn('claude', ...claude.says('Claude checked it.'))
    await talk('back', () => undefined)
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-answers-copied', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ note: { at: [0, 0], body: 'Fact: the tide turns at five.' }, one: { at: [320, 0], kind: 'askAi', body: 'Step one question' }, group: { at: [0, 700], kind: 'group', groupTitle: 'Harbour' }, inside: { at: [40, 780], body: 'The harbour opens at dawn.' }, asked: { at: [40, 980], kind: 'askAi', body: 'Step group question' } })
    for (const id of [c.inside, c.asked]) if (s.saved().card[id].payload.groupId !== c.group) await s.edit([['group.membership.set', { card: { cardId: id }, group: { cardId: c.group } }]])
    await s.wire([c.note, c.one], [c.inside, c.asked])
    for (const [id, name] of [[c.one, 'one'], [c.asked, 'group']]) {
      s.provider.chat(say(`Answer ${name}.`))
      await s.show(id)
      await s.card(id).getByRole('button', { name: 'Send', exact: true }).click()
      await waitText(s, id, `Answer ${name}.`)
      await s.idle(id)
    }
    await world.settle()
    s.sent()
    const copy = async (name, id, button) => {
      const before = new Set(Object.keys(s.saved().card))
      await s.show(id)
      await select(s, id)
      await s.page.getByRole('button', { name: button, exact: true }).press('Enter')
      await until(() => Object.keys(s.saved().card).length > before.size, 'the copy to be saved')
      await world.settle()
      const made = Object.entries(s.saved().card).filter(([known]) => !before.has(known)).sort(([, left], [, right]) => left.payload.position.y - right.payload.position.y || left.payload.position.x - right.payload.position.x)
      const names = Object.fromEntries([...Object.entries(c), ...made.map(([made], index) => [`${name}-${index}`, made])])
      const asks = made.filter(([, { payload }]) => payload.kind === 'askAi').map(([made]) => made)
      const next = (await s.cards({ [name]: { at: [1400, 300 * before.size], kind: 'askAi', body: `Reader ${name}` } }))[name]
      if (asks[0]) await s.wire([asks[0], next])
      const plan = asks[0] ? await planOf(s).open(next) : []
      await s.dismiss()
      const meta = Object.fromEntries(made.map(([made, { payload }]) => [names[made] ?? made, payload.meta ?? null]))
      record(name, { plan, texts: await Promise.all(asks.map((ask) => s.text(ask))), meta: steadyIds(Object.values(meta), names), wires: Object.values(s.saved().connection ?? {}).length })
      return asks[0]
    }
    await copy('plain-copy', c.one, 'Duplicate')
    await copy('copy-with-wires', c.one, 'Duplicate + connections')
    const grouped = await copy('copy-of-a-group', c.group, 'Duplicate')
    if (grouped) {
      s.provider.chat(say('The copy answers.'))
      await s.ask(grouped, 'Go on in the copy')
      await waitText(s, grouped, 'The copy answers.')
      await s.idle(grouped)
      record('the-copy-goes-on', await s.seen(grouped))
    }
    await s.finish()
  },
}, {
  id: 'ai-group-of-unfinished', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ group: { at: [0, 0], kind: 'group', groupTitle: 'Unfinished' }, typed: { at: [40, 80], kind: 'askAi', body: 'Only typed for two' }, silent: { at: [460, 80], kind: 'askAi', body: '' }, heading: { at: [40, 600], kind: 'title', body: '' }, note: { at: [460, 600], body: 'One real Note.' }, reader: { at: [1400, 0], kind: 'askAi' } })
    for (const id of [c.typed, c.silent]) await addAi(s, id, 1)
    const lens = JSON.stringify({ version: 1, kind: 'switch', title: 'MOOD', identity: 'mint', treatment: null, state: { items: [{ label: 'ON', on: false, frame: 'Never sent.' }, { label: 'OFF', on: false, frame: 'Never sent.' }] } })
    const mod = (await s.apply('mod', 'create', '--x', '40', '--y', '800', '--spec', lens)).commandResults[0].cardId
    const refused = []
    for (const id of [c.typed, c.silent, c.heading, c.note, mod]) await s.edit([['group.membership.set', { card: { cardId: id }, group: { cardId: c.group } }]]).catch((error) => refused.push(error.message.split('\n')[0].slice(0, 300)))
    record('refused', refused)
    await s.wire([c.group, c.reader, { groupMode: 'compress' }])
    const read = async (name) => {
      s.provider.chat(say(`Short ${name}.`), say(`Answer ${name}.`))
      await s.ask(c.reader, `Read ${name}`)
      await waitText(s, c.reader, `Answer ${name}.`)
      await s.idle(c.reader)
      record(name, { seen: await s.seen(c.reader), group: await s.text(c.group) })
      s.provider.clear()
    }
    await read('at-first')
    s.provider.chatFor(({ model }) => model.startsWith('google/'), say(hold('second'), 'The second says no.'))
    s.provider.chatAlways(say('The first says yes.'))
    await s.ask(c.typed, '@all Now ask it')
    await s.provider.reached('second')
    await waitText(s, c.typed, 'The first says yes.')
    s.provider.release('second')
    await waitText(s, c.typed, 'The second says no.')
    await s.idle(c.typed)
    s.sent()
    s.provider.clear()
    await read('after-a-talk')
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-web-outgrown-thread', area, seedRoot: both,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    await smallWindow(s, 16_384)
    await world.close()
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await chooseReach(s, ask, 'Web on')
    const long = (name, count) => Array.from({ length: count }, (_, index) => `${name} sentence ${index} says that part ${index * 7} moves.`).join(' ')
    const shorten = (body) => !body.tools
    const turn = async (name) => {
      s.provider.chatFor(shorten, say(`Note about ${name}.`), true)
      s.provider.chat(callTools({ name: 'search_web', args: { query: `tides ${name}`, depth: 'fast' } }), say(`${name} done. ${long(name, 170)}`))
      s.provider.linkup('POST /search', json({ results: [{ type: 'text', name: 'One', url: `https://example.com/${name}`, content: 'One text' }] }))
      await s.ask(ask, `Look for ${name}. ${long('Ask', 380)}`)
      await s.idle(ask, 60_000)
      await world.settle()
      record(name, await s.seen(ask))
      s.provider.clear()
    }
    for (const name of ['first', 'second', 'third', 'fourth', 'fifth']) await turn(name)
    const { source } = await s.cards({ source: { at: [0, 900], kind: 'askAi', body: 'Plan the morning' } })
    await chooseReach(s, source, 'Web')
    s.provider.chat(say('The plan.'))
    await s.eido('run', source, '--idea', s.ideaId, '--agent-client', 'judge', '--agent-session', 'session-one')
    await s.delegated(1)
    await world.settle()
    s.sent()
    s.provider.clear()
    await chooseReach(s, source, 'Web on')
    const thread = resultOf(world, s, await s.result())
    s.provider.chat(callTools({ name: 'search_web', args: { query: 'tides', depth: 'fast' } }), say('A version from the web.'))
    s.provider.linkup('POST /search', json({ results: [{ type: 'text', name: 'One', url: 'https://example.com/start', content: 'One text' }] }))
    await thread.vary()
    await thread.idle(60_000)
    await world.settle()
    s.sent()
    s.provider.clear()
    for (const name of ['one', 'two', 'three', 'four', 'five']) {
      s.provider.chatFor(shorten, say(`Note about ${name}.`), true)
      s.provider.chat(callTools({ name: 'search_web', args: { query: `tides ${name}`, depth: 'fast' } }), say(`${name} done. ${long(name, 170)}`))
      s.provider.linkup('POST /search', json({ results: [{ type: 'text', name: 'One', url: `https://example.com/${name}`, content: 'One text' }] }))
      await thread.follow(`Look for ${name}. ${long('Ask', 380)}`)
      await thread.idle(60_000)
      await world.settle()
      record(`result-${name}`, await thread.seen())
      s.provider.clear()
    }
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}, {
  id: 'ai-delegated-conversations', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ ada: { at: [380, 0], kind: 'askAi', body: 'You are the harbour master.' }, ben: { at: [380, 420], kind: 'askAi', body: 'You run the fleet.' }, talk: { at: [780, 100], kind: 'conversation', topic: 'When should boats leave?', conversationStyle: 'debate', conversationTurns: 1 }, alone: { at: [780, 700], kind: 'conversation', topic: 'Nobody here', conversationStyle: 'debate', conversationTurns: 1 } })
    await s.wire([c.ada, c.talk], [c.ben, c.talk])
    const names = (body) => body.temperature === 0.3
    s.provider.chatFor(names, say('Harbour Master'))
    s.provider.chatFor(names, say('Fleet Owner'))
    const agent = ['--agent-client', 'judge', '--agent-session', 'session-one']
    const run = async (name, card, count, ...more) => {
      for (let index = 0; index < count; index++) s.provider.chat(say(`${name} words ${index}.`))
      const before = s.runs().length
      const reply = await s.eido('run', card, '--idea', s.ideaId, ...more, ...agent)
      const id = reply.stdout.result?.runId ?? reply.stdout.result?.receipt?.runId
      if (id) await until(async () => /done|failed|canceled/.test(JSON.stringify((await s.eido('run', 'status', id, ...agent)).stdout.result ?? {})), 'the delegated talk to end', 60_000).catch(() => undefined)
      await world.settle()
      record(name, { reply, status: id ? await s.eido('run', 'status', id, ...agent) : null, read: id ? await s.eido('run', 'read', id, ...agent) : null, sent: s.sent(), added: s.runs().length - before })
      s.provider.clear()
      await s.dismiss()
    }
    await run('once', c.talk, 2)
    await run('three-kinds', c.talk, 6, '--variations', '3')
    await run('without-speakers', c.alone, 0)
    await run('kinds-without-speakers', c.alone, 0, '--variations', '2')
    const results = Object.entries(s.saved().card).filter(([, { payload }]) => payload.kind === 'result').map(([id]) => id)
    const texts = []
    for (const id of results) { await s.show(id); await select(s, id); texts.push(await s.text(id)) }
    record('results', texts)
    await s.finish()
    record('saved', steadyIds(s.saved()))
  },
}]
