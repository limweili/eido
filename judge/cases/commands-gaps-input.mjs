import { AGENT, MODS, batchOf, envelope, harbour, importHarbour, link, openApp, openTerminal, plainCli, pool, view } from '../lib/cli-mcp.mjs'
import { made, many, modDocument, on } from '../lib/commands-gaps.mjs'

const safe = ['--expected-revision', '0', '--dry-run']
const spec = JSON.stringify(MODS.dial)
const FORMS = {
  'idea list': [['idea', 'list'], { '--limit': '2', '--byte-limit': '900', '--cursor': 'abc', '--projection': 'name' }],
  'idea create': [['idea', 'create', 'Plan'], {}, true], 'idea activate': [['idea', 'activate', 'i'], {}, true],
  'graph query': [['graph', 'query'], { '--idea': 'i', '--kind': 'card', '--creator': 'user', '--parent': 'p', '--owner': 'o', '--record': 'r', '--card': 'c', '--limit': '2', '--byte-limit': '900', '--cursor': 'abc', '--projection': 'name' }],
  'graph neighbors': [['graph', 'neighbors', 'c'], { '--idea': 'i', '--limit': '2', '--byte-limit': '900' }], 'graph bounds': [['graph', 'bounds', 'c'], { '--idea': 'i' }],
  'record get': [['record', 'get', 'r'], { '--byte-limit': '900', '--projection': 'name' }], 'result inspect': [['result', 'inspect', 'r'], { '--idea': 'i', '--limit': '2', '--byte-limit': '900', '--cursor': 'abc' }],
  'changes list': [['changes', 'list'], { '--since': '0', '--limit': '2', '--byte-limit': '900', '--cursor': 'abc' }], describe: [['describe'], { '--full': true }],
  'card create': [['card', 'create'], { '--idea': 'i', '--kind': 'note', '--x': '1', '--y': '1', '--body': 'x', '--connect-from': 'c', '--strength': 'weak', '--polarity': 'helps', '--reason': 'r' }, true],
  'card update': [['card', 'update', 'c'], { '--idea': 'i', '--body': 'x' }, true], 'card delete': [['card', 'delete', 'c'], { '--idea': 'i' }, true], 'card identity': [['card', 'identity', 'c'], { '--idea': 'i', '--identity': 'mint', '--fill': 'soft' }, true],
  'card arrange': [['card', 'arrange'], { '--idea': 'i', '--frames': '[{"card":"c","x":1,"y":1}]' }, true], 'card layer': [['card', 'layer', 'front', 'c'], { '--idea': 'i' }, true], 'ask model': [['ask', 'model', 'c'], { '--idea': 'i', '--model': 'm' }, true],
  'connection create': [['connection', 'create', 'a', 'b'], { '--idea': 'i', '--strength': 'weak', '--polarity': 'helps', '--reason': 'r', '--group-mode': 'full' }, true], 'connection update-meaning': [['connection', 'update-meaning', 'c'], { '--idea': 'i', '--strength': 'weak', '--polarity': 'helps', '--reason': 'r', '--group-mode': 'full' }, true], 'connection delete': [['connection', 'delete', 'c'], { '--idea': 'i' }, true],
  'group add': [['group', 'add', 'g', 'c'], { '--idea': 'i' }, true], 'group remove': [['group', 'remove', 'c'], { '--idea': 'i' }, true], 'result choose': [['result', 'choose', 'o', 'v'], { '--idea': 'i' }, true], 'result accept': [['result', 'accept', 'o', 'v'], { '--idea': 'i' }, true], 'result unaccept': [['result', 'unaccept', 'o', 'v'], { '--idea': 'i' }, true],
  'mod create': [['mod', 'create'], { '--idea': 'i', '--x': '1', '--y': '1', '--spec': spec, '--connect-to': 'c', '--strength': 'weak' }, true], 'mod configure': [['mod', 'configure', 'c'], { '--idea': 'i', '--spec': spec }, true], 'mod inspect': [['mod', 'inspect', 'c'], { '--idea': 'i' }], 'mod delete': [['mod', 'delete', 'c'], { '--idea': 'i' }, true], 'mod connect': [['mod', 'connect', 'a', 'b'], { '--idea': 'i', '--strength': 'weak' }, true], 'mod stamp': [['mod', 'stamp', 't'], { '--template-version': '1', '--idea': 'i', '--x': '1', '--y': '1' }, true],
  'mod template list': [['mod', 'template', 'list'], { '--limit': '2', '--byte-limit': '900', '--cursor': 'abc', '--projection': 'mod' }], 'mod template inspect': [['mod', 'template', 'inspect', 't'], {}], 'mod template create': [['mod', 'template', 'create', 't'], { '--spec': spec }, true], 'mod template configure': [['mod', 'template', 'configure', 't'], { '--template-version': '1', '--spec': spec }, true], 'mod template delete': [['mod', 'template', 'delete', 't'], { '--template-version': '1' }, true],
  map: [['map', '@missing.json'], { '--new-idea': 'Map' }, true], run: [['run', 'c'], { '--idea': 'i', '--variations': '2', '--model': 'm' }], 'run status': [['run', 'status', 'r'], {}], 'run read': [['run', 'read', 'r'], { '--variation': '1' }],
}
const EXTRA = {
  'map with a blank title': ['map', '@missing.json', '--new-idea', '   ', ...safe], 'map with a bare id that is a link to a Card': ['map', '@missing.json', '--idea', 'other://x', ...safe],
  'template unknown verb': ['mod', 'template', 'rename', 't', ...safe], 'template inspect two': ['mod', 'template', 'inspect', 't', 'u'], 'template inspect none': ['mod', 'template', 'inspect'], 'template delete version zero': ['mod', 'template', 'delete', 't', '--template-version', '0', ...safe],
  'neighbors of a link in another Idea': ['graph', 'neighbors', link('a', 'c'), '--idea', 'b'], 'bounds of two Ideas': ['graph', 'bounds', link('a', 'c'), link('b', 'd')], 'query with a broken link': ['graph', 'query', '--card', 'eido://app/?idea='],
  'arrange frames in two Ideas': ['card', 'arrange', '--frames', JSON.stringify([{ card: link('a', 'c'), x: 1, y: 1 }, { card: link('b', 'd'), x: 1, y: 1 }]), ...safe], 'arrange width alone': ['card', 'arrange', '--idea', 'i', '--frames', '[{"card":"c","x":1,"y":1,"width":200}]', ...safe], 'arrange twice': ['card', 'arrange', '--idea', 'i', '--frames', '[{"card":"c","x":1,"y":1},{"card":"c","x":2,"y":1}]', ...safe], 'arrange a word': ['card', 'arrange', '--idea', 'i', '--frames', '[1]', ...safe],
  'identity options without values': ['card', 'identity', 'c', '--idea', 'i', '--identity', '--fill', ...safe], 'an empty option': ['card', 'identity', 'c', '', ...safe], 'an empty option on a list': ['idea', 'list', ''], 'an empty option on a query': ['graph', 'query', ''], 'an empty option on create': ['card', 'create', '', ...safe],
}

function usagePages() {
  const pages = { ...EXTRA }
  for (const [name, [args, options, changes]] of Object.entries(FORMS)) {
    const all = { ...options, ...(changes ? { '--expected-revision': '0', '--idempotency-key': 'k', '--command-id': 'm', '--request-id': 'q' } : {}) }
    const flat = (skip) => Object.entries(all).filter(([option]) => option !== skip).flatMap(([option, value]) => (value === true ? [option] : [option, value]))
    const end = changes ? ['--dry-run'] : []
    for (const [option, value] of Object.entries(all)) {
      pages[`${name}, ${option} twice`] = [...args, ...flat(), option, ...(value === true ? [] : [value]), ...end]
      if (value !== true) {
        pages[`${name}, ${option} without a value`] = [...args, ...flat(option), ...end, option]
        pages[`${name}, ${option} with an empty value`] = [...args, ...flat(option), option, '', ...end]
      }
    }
    pages[`${name}, unknown option`] = [...args, ...flat(), '--colour', 'red', ...end]
    pages[`${name}, one word more`] = [...args, 'more', ...flat(), ...end]
    if (args.length > 2 || (args.length === 2 && ['map', 'run'].includes(args[0]))) pages[`${name}, one word less`] = [...args.slice(0, -1), ...flat(), ...end]
    if (changes) {
      pages[`${name}, dry run twice`] = [...args, ...flat(), '--dry-run', '--dry-run']
      pages[`${name}, no mode`] = [...args, ...flat()]
    }
  }
  return pages
}

async function usage(world, record) {
  await openApp(world)
  await world.cli(['--version'])
  const seen = {}
  const pages = usagePages()
  const reached = []
  await pool(Object.entries(pages), 6, async ([name, args]) => {
    const { code, stdout, stderr } = await plainCli(world, [...args, `--eido-profile-proof-root=${world.root}`])
    seen[name] = view(world, { code, stdout, stderr })
    if (!/"code":"cli.usage"/.test(stdout)) reached.push(name)
  })
  for (const name of Object.keys(pages)) {
    if (seen[name].json) delete seen[name].json.requestId
    delete seen[name].stdoutDigest
    record(name, seen[name])
  }
  record('not refused as usage', reached.sort())
}

const PLACE = { x: 0, y: 0 }
function badPayloads(h, wire) {
  const { idea: ideaId, note, ask, group, talk, mod, output } = h
  const [version] = h.versions
  const scoped = (list) => list.map((payload) => ({ ideaId, ...payload }))
  const document = modDocument('dial', 'bad')
  return {
    'card.create': [{}, ...scoped([{ kind: 'note' }, { kind: 'poster', position: PLACE }, { kind: 'note', position: { x: 0 } }, { kind: 'note', position: { x: '0', y: 0 } }, { kind: 'note', position: PLACE, body: 1 }, { kind: 'note', position: PLACE, text: 1 }, { kind: 'title', position: PLACE, text: 'x' }, { kind: 'note', position: PLACE, near: [on(note)] }, { kind: 'note', near: [] }, { kind: 'note', near: ['nobody'] }, { kind: 'note', near: [note, note] }, { kind: 'group', position: PLACE, groupTitle: 1 }, { kind: 'group', position: PLACE, body: 'x' }, { kind: 'conversation', position: PLACE, conversationTurns: 0 }, { kind: 'conversation', position: PLACE, conversationStyle: 'shout' }, { kind: 'conversation', position: PLACE, topic: 1 }, { kind: 'note', position: PLACE, colour: 'red' }])],
    'card.update-content': [{ ideaId }, { cardId: note, body: 'x' }, ...scoped([{ cardId: '', body: 'x' }, { cardId: note }, { cardId: note, body: 1 }, { cardId: note, body: 'x', topic: 'y' }, { cardId: note, blockId: '', text: 'x' }, { cardId: note, blockId: 'nobody', text: 'x' }, { cardId: group, groupTitle: 1 }, { cardId: group, body: 'x' }, { cardId: group, topic: 'x' }, { cardId: talk, conversationTurns: 21 }, { cardId: talk, conversationStyle: 'x' }, { cardId: talk, topic: 1 }, { cardId: talk, body: 'x' }, { cardId: h.result, body: 'x' }, { cardId: mod, blockId: 'x', text: 'x' }, { cardId: note, colour: 'red' }])],
    'card.delete': [{}, { ideaId }, ...scoped([{ cardId: '' }, { cardId: 1 }, { cardId: note, force: true }, { cardId: mod }])],
    'connection.create': [{}, ...scoped([{ from: on(note) }, { from: note, to: ask }, { from: on(''), to: on(ask) }, { from: made('nobody'), to: on(ask) }, { from: on(note), to: { cardId: ask, createdByCommandId: 'x' } }, { from: on(note), to: on(talk), strength: 'huge' }, { from: on(note), to: on(talk), polarity: 'x' }, { from: on(note), to: on(talk), groupMode: 'x' }, { from: on(note), to: on(talk), reason: 1 }, { from: on(note), to: on(talk), colour: 'red' }])],
    'connection.update-meaning': [{}, ...scoped([{ connectionId: wire }, { connectionId: '', strength: 'weak' }, { connectionId: wire, strength: 'huge' }, { connectionId: wire, polarity: 'x' }, { connectionId: wire, groupMode: 'x' }, { connectionId: wire, reason: 1 }, { connectionId: wire, colour: 'red' }])],
    'connection.delete': [{}, ...scoped([{}, { connectionId: '' }, { connectionId: wire, force: true }])],
    'ask.set-model': [{}, ...scoped([{ card: on(ask) }, { card: ask, model: 'openai/other' }, { card: on(ask), model: ' ' }, { card: on(ask), model: 1 }, { card: on(ask), model: 'no slash' }, { card: made('nobody'), model: 'openai/other' }])],
    'card.set-identity': [{}, ...scoped([{ card: on(note) }, { card: note, identity: null }, { card: on(note), identity: 'mint' }, { card: on(note), identity: { preset: 'mint' } }, { card: on(note), identity: { preset: 'pink', fill: 'soft' } }, { card: on(note), identity: { preset: 'mint', fill: 'x' } }, { card: made('nobody'), identity: null }, { card: on('nobody'), identity: null }])],
    'cards.arrange': [{}, ...scoped([{ frames: [] }, { frames: 'all' }, { frames: [{}] }, { frames: [{ card: on(note), position: { x: 1e9, y: 0 } }] }, { frames: [{ card: on(note), position: PLACE, size: { width: 0, height: 0 } }] }, { frames: [{ card: on(note), position: PLACE, size: { width: 300 } }] }, { frames: [{ card: on(note), position: PLACE }, { card: on(note), position: PLACE }] }, { frames: [{ card: made('nobody'), position: PLACE }] }, { frames: many(101, () => ({ card: on(note), position: PLACE })) }])],
    'cards.reorder-layer': [{}, ...scoped([{ cards: [], direction: 'front' }, { cards: [on(note)], direction: 'up' }, { cards: [note], direction: 'front' }, { cards: [on(note), on(note)], direction: 'front' }, { cards: [made('nobody')], direction: 'front' }])],
    'group.membership.set': [{}, ...scoped([{ card: on(note) }, { card: note, group: null }, { card: on(note), group }, { card: made('nobody'), group: null }, { card: on(note), group: made('nobody') }, { card: on(note), group: on('nobody') }])],
    'output.choose-version': [{}, ...scoped([{ outputId: output }, { outputId: output, versionId: '' }, { outputId: output, versionId: 'nobody' }, { outputId: 'nobody', versionId: version }, { outputId: output, versionId: version, accepted: true }])],
    'output.set-accepted': [{}, ...scoped([{ outputId: output, versionId: version }, { outputId: output, versionId: version, accepted: 'yes' }, { outputId: output, versionId: version, accepted: false }])],
    'idea.create': [{}, { name: '' }, { name: '  ' }, { name: 1 }, { name: 'A', ideaId }], 'idea.activate': [{}, { ideaId: '' }, { ideaId: 'nobody' }, { ideaId, force: true }],
    'mod-template.create': [{}, { templateId: 't' }, { templateId: '', mod: document }, { templateId: 't', mod: {} }, { templateId: 't', mod: 'dial' }, { templateId: 't', mod: { ...document, kind: 'lever' } }, { templateId: 't', mod: { ...document, version: 99 } }, { templateId: 't', mod: { ...document, accent: 'red' } }, { templateId: note, mod: document }, { templateId: 'built-in:x', mod: document }],
    'mod-template.update': [{}, { templateId: 't', expectedTemplateVersion: 0, mod: document }, { templateId: 't', expectedTemplateVersion: 1, mod: {} }, { templateId: 'nobody', expectedTemplateVersion: 1, mod: document }],
    'mod-template.delete': [{}, { templateId: 't' }, { templateId: 't', expectedTemplateVersion: '1' }, { templateId: 'nobody', expectedTemplateVersion: 1 }],
    'mod-instance.stamp': [{}, ...scoped([{ templateId: 't', expectedTemplateVersion: 1 }, { templateId: 't', expectedTemplateVersion: 0, position: PLACE }, { templateId: 't', expectedTemplateVersion: 1, position: { x: 'a', y: 0 } }, { templateId: 'nobody', expectedTemplateVersion: 1, position: PLACE }])],
    'mod-instance.create': [{}, ...scoped([{ mod: document }, { mod: {}, position: PLACE }, { mod: document, position: {} }, { mod: { ...document, state: { ...document.state, items: [] } }, position: PLACE }])],
    'mod-instance.configure': [{}, ...scoped([{ cardId: mod }, { cardId: mod, mod: {} }, { cardId: '', mod: document }, { cardId: 'nobody', mod: document }])],
    'mod-instance.delete': [{}, ...scoped([{}, { cardId: '' }, { cardId: 'nobody' }])],
  }
}

async function payloads(world, record) {
  await openApp(world)
  const h = await importHarbour(world)
  const terminal = openTerminal(world, record)
  const other = (await terminal.read('ideas', ['idea', 'list'])).result.items.find(({ recordId }) => recordId !== h.idea).recordId
  await terminal.status('status')
  const wire = h.records.find(({ kind }) => kind === 'connection').recordId
  const { idea: ideaId } = h
  const send = async (body, operation = 'command.batch', more) => {
    const result = await plainCli(world, ['batch', `--eido-profile-proof-root=${world.root}`, ...AGENT], { input: typeof body === 'string' ? body : JSON.stringify(envelope(operation, body, more)) })
    return view(world, result)
  }
  const bad = Object.entries(badPayloads(h, wire)).flatMap(([name, list]) => list.map((payload, index) => [`${name} ${index}: ${JSON.stringify(payload).slice(0, 160)}`, name, payload]))
  const replies = {}
  await pool(bad.entries(), 5, async ([place, [title, name, payload]]) => { replies[title] = await send(batchOf(terminal.revision, `bad-${place}`, [[name, payload]], { dryRun: true })) })
  for (const [title] of bad) record(title, replies[title])
  const note = ['card.create', { ideaId, kind: 'note', body: 'x', position: PLACE }]
  const good = (more, commands = [note]) => batchOf(terminal.revision, 'shape', commands, { dryRun: true, ...more })
  const command = (more) => good({ commands: [{ version: 1, id: 'one', name: note[0], payload: note[1], ...more }] })
  const deep = (depth) => (depth ? { a: deep(depth - 1) } : 1)
  const shapes = {
    'batch version 2': good({ version: 2 }), 'batch version 0': good({ version: 0 }), 'schema 2': good({ schemaVersion: 2 }), 'schema 0': good({ schemaVersion: 0 }), 'revision word': good({ expectedRevision: '1' }), 'revision below zero': good({ expectedRevision: -1 }), 'dry run word': good({ dryRun: 'yes' }), 'no key': good({ idempotencyKey: '' }), 'long key': good({ idempotencyKey: 'k'.repeat(257) }),
    'no commands': good({ commands: [] }), 'commands object': good({ commands: {} }), '65 commands': good({}, many(65, () => note)), 'extra field': good({ colour: 'red' }),
    'command version 2': command({ version: 2 }), 'command version word': command({ version: '1' }), 'command without id': command({ id: '' }), 'command name number': command({ name: 1 }), 'command unknown': command({ name: 'card.fly' }), 'command payload list': command({ payload: [] }), 'command extra field': command({ colour: 'red' }), 'command is a word': good({ commands: ['card.create'] }), 'long command id': command({ id: 'i'.repeat(513) }),
    'same id twice': good({ commands: [{ version: 1, id: 'one', name: note[0], payload: note[1] }, { version: 1, id: 'one', name: note[0], payload: note[1] }] }),
    'two Ideas': good({}, [note, ['card.create', { ...note[1], ideaId: other }]]), 'Idea and Profile': good({}, [note, ['idea.create', { name: 'x' }]]), 'two activations': good({}, [['idea.activate', { ideaId: other }], ['idea.activate', { ideaId }]]), 'two new Ideas': good({}, [['idea.create', { name: 'One' }], ['idea.create', { name: 'Two' }]]),
    'unknown Idea': good({}, [['card.create', { ...note[1], ideaId: 'nobody' }]]), 'very deep': command({ payload: { ...note[1], extra: deep(60) } }), 'very wide': command({ payload: { ...note[1], extra: many(9000, () => 1) } }), 'not a record': [], 'nothing': null, 'a word': 'batch',
  }
  for (const [name, body] of Object.entries(shapes)) record(`batch, ${name}`, await send(name === 'a word' ? '"batch"' : body))
  const reads = {
    'neighbors by link': ['graph.neighbors', { ideaId, card: link(ideaId, h.ask) }], 'neighbors by a link of another Idea': ['graph.neighbors', { ideaId, card: link(other, h.ask) }], 'neighbors by a foreign link': ['graph.neighbors', { ideaId, card: 'https://example.com/x' }], 'neighbors by a long link': ['graph.neighbors', { ideaId, card: link(ideaId, 'c'.repeat(600)) }],
    'bounds by links': ['graph.bounds', { ideaId, cards: [link(ideaId, h.ask), h.note, h.ask] }], 'bounds by a link of another Idea': ['graph.bounds', { ideaId, cards: [link(other, h.ask), h.note] }], 'bounds by a foreign link': ['graph.bounds', { ideaId, cards: ['https://example.com/x'] }], 'bounds of a link as Idea': ['graph.bounds', { ideaId: link(ideaId, h.ask) }], 'bounds of nothing': ['graph.bounds', { ideaId: '  ' }], 'bounds of an unknown Idea': ['graph.bounds', { ideaId: 'nobody', cards: [h.note] }],
    'changes with a wrong cursor': ['changes.list', { cursor: 'abcd' }], 'changes with a broken cursor': ['changes.list', { cursor: '$' }], 'changes with a future cursor': ['changes.list', { cursor: Buffer.from(JSON.stringify({ gatewayVersion: 9, position: 1, profileId: 'p', revision: 1, since: 0 })).toString('base64url') }], 'changes with an empty cursor': ['changes.list', { cursor: '' }], 'changes with few bytes': ['changes.list', { byteLimit: 1 }], 'changes with an extra field': ['changes.list', { colour: 'red' }], 'changes as a list': ['changes.list', []],
    'query by nothing': ['graph.query', {}], 'query by a wrong kind': ['graph.query', { recordKinds: ['card', 'spaceship'] }], 'status with a field': ['profile.status', { a: 1 }], 'result of a link': ['result.inspect', { ideaId, resultCardId: link(ideaId, h.result) }], 'an unknown operation': ['card.fly', {}],
  }
  for (const [name, [operation, params]] of Object.entries(reads)) record(`read, ${name}`, await send(params, operation))
  record('read, future envelope', await send({}, 'profile.status', { version: 2 }))
  record('read, extra envelope field', await send({}, 'profile.status', { colour: 'red' }))
  record('read, empty request id', await send({}, 'profile.status', { requestId: '' }))

  const blockId = h.records.find(({ kind, parentId }) => kind === 'block' && parentId === h.note).recordId
  const secondBlock = h.records.find(({ kind, parentId }) => kind === 'block' && parentId === h.talk).recordId
  const fine = {
    'everything left out': [['card.create', { ideaId, kind: 'note', position: { x: 0, y: 2000 } }], ['card.create', { ideaId, kind: 'title', position: { x: 400, y: 2000 } }], ['card.create', { ideaId, kind: 'askAi', position: { x: 800, y: 2000 } }], ['card.create', { ideaId, kind: 'conversation', position: { x: 1200, y: 2000 } }], ['card.create', { ideaId, kind: 'group', position: { x: 3000, y: 2000 } }]],
    'old words': [['card.create', { ideaId, kind: 'note', text: 'Old field', position: { x: 0, y: 2600 } }], ['card.update-content', { ideaId, cardId: h.note, blockId, text: 'Old field on an old card' }]],
    'near a card made just now': [['card.create', { ideaId, kind: 'note', body: 'Near', near: [h.note, h.ask] }], ['card.create', { ideaId, kind: 'group', near: [h.note] }], ['card.create', { ideaId, kind: 'conversation', near: [h.talk] }]],
    'empty and spaced words': [['card.update-content', { ideaId, cardId: h.note, body: '' }], ['card.update-content', { ideaId, cardId: h.group, groupTitle: '', compressionPrompt: '' }], ['card.update-content', { ideaId, cardId: h.talk, topic: '  ' }], ['connection.create', { ideaId, from: on(h.note), to: on(h.talk), reason: '   ' }]],
    'only the turns': [['card.update-content', { ideaId, cardId: h.talk, conversationTurns: 7 }]], 'only the style': [['card.update-content', { ideaId, cardId: h.talk, conversationStyle: 'debate' }]],
    'only the prompt': [['card.update-content', { ideaId, cardId: h.group, compressionPrompt: 'Only this' }]], 'old words on a conversation': [['card.update-content', { ideaId, cardId: h.talk, blockId: secondBlock, text: 'x' }]],
    'two new Ideas': [['idea.create', { name: ' One ' }], ['idea.create', { name: 'Two' }]],
    'names of commands with spaces': [['card.create', { ideaId, kind: 'note', body: 'Line one\r\nLine two\ttab', position: { x: 0, y: 3200 } }]],
  }
  let turn = 0
  for (const [name, commands] of Object.entries(fine)) {
    const reply = await send(batchOf(terminal.revision, `fine-${turn++}`, commands))
    record(`saved, ${name}`, reply)
    if (reply.json.ok) terminal.revision = reply.json.result.revision
  }
  await terminal.read('changes', ['changes', 'list', '--limit', '200'])
  await world.settle()
  record('board', await world.screen())
  await world.close()
  record('profile', world.dump())
}

const localBoard = { ...harbour, board: { ...harbour.board, aiSettings: { provider: 'codex', model: 'gpt-local', models: ['gpt-local', 'gpt-other'], reasoningEffort: 'low' } } }
async function localModels(world, record) {
  await openApp(world)
  const h = await importHarbour(world, localBoard)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const drive = async (where) => {
    for (const model of ['gpt-other', 'gpt-local', 'openai/gpt-5.6-luna', 'gpt-unknown']) await terminal.change(`${where}, ${model}`, ['ask', 'model', h.ask, '--idea', h.idea, '--model', model])
    await terminal.read(`${where}, settings`, ['graph', 'query', '--idea', h.idea, '--kind', 'board-settings'])
  }
  await drive('open')
  await world.close()
  await terminal.status('closed')
  await drive('closed')
  record('profile', world.dump())
}

export default [
  { id: 'commands-usage-table', area: 'cli-mcp', run: usage },
  { id: 'commands-batch-payloads', area: 'cli-mcp', run: payloads },
  { id: 'commands-local-models', area: 'cli-mcp', run: localModels },
]
