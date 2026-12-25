import { existsSync, mkdirSync, readdirSync, symlinkSync } from 'node:fs'
import { AGENT, MODS, envelope, importHarbour, link, openApp, openTerminal, plainCli, pool, profileFiles, view, withoutRoute, writeInput } from '../lib/cli-mcp.mjs'

const COMMANDS = ['agent capabilities', 'describe', 'status', 'idea list', 'idea create', 'idea activate', 'graph query', 'graph neighbors', 'graph bounds', 'record get', 'result inspect', 'result choose', 'result accept', 'result unaccept', 'changes list', 'run', 'run status', 'run read', 'card create', 'card update', 'card delete', 'card identity', 'card arrange', 'card layer', 'ask model', 'connection create', 'connection update-meaning', 'connection delete', 'map', 'group add', 'group remove', 'mod inspect', 'mod create', 'mod configure', 'mod delete', 'mod connect', 'mod stamp', 'mod template list', 'mod template inspect', 'mod template create', 'mod template configure', 'mod template delete', 'mcp', 'batch']
const GROUPS = ['discovery', 'read', 'idea', 'card', 'connection', 'organize', 'result', 'run', 'mod', 'raw']
const OPERATIONS = ['profile.status', 'profile.capabilities', 'idea.list', 'graph.query', 'record.get', 'mod-template.list', 'command.batch', 'agent.capabilities', 'graph.neighbors', 'graph.bounds', 'changes.list', 'result.inspect', 'run.submit', 'run.status', 'run.read', 'card.create', 'card.update-content', 'card.delete', 'connection.create', 'connection.update-meaning', 'connection.delete', 'ask.set-model', 'card.set-identity', 'cards.arrange', 'cards.reorder-layer', 'group.membership.set', 'output.choose-version', 'output.set-accepted', 'idea.create', 'idea.activate', 'mod-template.create', 'mod-instance.create']
const words = (text) => text.split(' ')
const safe = ['--expected-revision', '0', '--dry-run']
const place = ['--x', '0', '--y', '0']
const note = ['card', 'create', '--idea', 'i', '--kind', 'note']
const text = (size) => 'x'.repeat(size)

const USAGE = {
  'unknown command': ['frobnicate'], 'near miss command': ['card', 'creat'], 'unknown option': ['status', '--nope'], 'unknown option with equals': ['idea', 'list', '--limit=3'],
  'option without value': ['idea', 'list', '--limit'], 'option twice': ['idea', 'list', '--limit', '1', '--limit', '2'], 'pretty twice': ['status', '--pretty', '--pretty'], 'only pretty': ['--pretty'],
  'limit word': ['idea', 'list', '--limit', 'many'], 'limit zero': ['idea', 'list', '--limit', '0'], 'limit negative': ['idea', 'list', '--limit', '-1'], 'projection twice': ['idea', 'list', '--projection', 'name', '--projection', 'name'],
  'missing positional': ['record', 'get'], 'extra positional': ['record', 'get', 'a', 'b'], 'extra after status': ['status', 'now'], 'batch pretty': ['batch', '--pretty'],
  'describe two': ['describe', 'a', 'b'], 'describe unknown': ['describe', 'nope'], 'describe near miss': ['describe', 'graph.quer'], 'describe option': ['describe', '--all'],
  'query without filter': ['graph', 'query'], 'query bad creator': ['graph', 'query', '--creator', 'robot'], 'query bad kind': ['graph', 'query', '--kind', 'spaceship'], 'bounds without Idea': ['graph', 'bounds'], 'neighbors without Idea': ['graph', 'neighbors', 'c'],
  'record limit': ['record', 'get', 'x', '--limit', '1'], 'record cursor': ['record', 'get', 'x', '--cursor', 'c'], 'changes since word': ['changes', 'list', '--since', 'yesterday'],
  'x without y': [...note, '--x', '5', ...safe], 'place and near': [...note, ...place, '--near', 'c', ...safe], 'no place': [...note, ...safe], 'x too large': [...note, '--x', '1000001', '--y', '0', ...safe], 'x negative zero': [...note, '--x', '-0', '--y', '0', ...safe], 'x word': [...note, '--x', 'left', '--y', '0', ...safe],
  'no kind': ['card', 'create', '--idea', 'i', ...place, ...safe], 'bad kind': ['card', 'create', '--idea', 'i', '--kind', 'poster', ...place, ...safe], 'no Idea': ['card', 'create', '--kind', 'note', ...place, ...safe], 'body and text': [...note, ...place, '--body', 'a', '--text', 'b', ...safe],
  'note with topic': [...note, ...place, '--topic', 't', ...safe], 'meaning without feed': [...note, ...place, '--strength', 'strong', ...safe], 'turns 21': ['card', 'create', '--idea', 'i', '--kind', 'conversation', ...place, '--topic', 't', '--conversation-style', 'debate', '--conversation-turns', '21', ...safe], 'turns 0': ['card', 'create', '--idea', 'i', '--kind', 'conversation', ...place, '--topic', 't', '--conversation-style', 'debate', '--conversation-turns', '0', ...safe], 'style unknown': ['card', 'create', '--idea', 'i', '--kind', 'conversation', ...place, '--topic', 't', '--conversation-style', 'shout', '--conversation-turns', '2', ...safe],
  'no revision': [...note, ...place, '--apply'], 'bad revision': [...note, ...place, '--expected-revision', '-1', '--apply'], 'no mode': [...note, ...place, '--expected-revision', '0'], 'both modes': [...note, ...place, '--expected-revision', '0', '--apply', '--dry-run'],
  'empty key': [...note, ...place, '--idempotency-key', '', ...safe], 'long key': [...note, ...place, '--idempotency-key', text(257), ...safe], 'long command id': [...note, ...place, '--command-id', text(513), ...safe], 'long request id': [...note, ...place, '--request-id', text(257), ...safe],
  'layer middle': ['card', 'layer', 'middle', 'c', '--idea', 'i', ...safe], 'layer nothing': ['card', 'layer', 'front', '--idea', 'i', ...safe], 'identity unknown': ['card', 'identity', 'c', '--idea', 'i', '--identity', 'pink', '--fill', 'soft', ...safe], 'fill unknown': ['card', 'identity', 'c', '--idea', 'i', '--identity', 'mint', '--fill', 'x', ...safe], 'identity and clear': ['card', 'identity', 'c', '--idea', 'i', '--clear', '--identity', 'mint', ...safe], 'identity without fill': ['card', 'identity', 'c', '--idea', 'i', '--identity', 'mint', ...safe],
  'frames object': ['card', 'arrange', '--idea', 'i', '--frames', '{}', ...safe], 'frames empty': ['card', 'arrange', '--idea', 'i', '--frames', '[]', ...safe], 'frames broken': ['card', 'arrange', '--idea', 'i', '--frames', '[{', ...safe],
  'two update families': ['card', 'update', 'c', '--idea', 'i', '--body', 'a', '--topic', 'b', ...safe], 'update nothing': ['card', 'update', 'c', '--idea', 'i', ...safe], 'model missing': ['ask', 'model', 'c', '--idea', 'i', ...safe], 'meaning nothing': ['connection', 'update-meaning', 'c', '--idea', 'i', ...safe], 'meaning reason twice': ['connection', 'update-meaning', 'c', '--idea', 'i', '--reason', 'a', '--clear-reason', ...safe],
  'connect one': ['connection', 'create', 'a', '--idea', 'i', ...safe], 'group add nobody': ['group', 'add', 'g', '--idea', 'i', ...safe], 'choose without version': ['result', 'choose', 'o', '--idea', 'i', ...safe], 'reason too long': ['connection', 'create', 'a', 'b', '--idea', 'i', '--reason', text(8193), ...safe],
  'mod broken spec': ['mod', 'create', '--idea', 'i', ...place, '--spec', '{bad', ...safe], 'mod short spec': ['mod', 'create', '--idea', 'i', ...place, '--spec', '{"kind":"slider"}', ...safe], 'mod unknown kind': ['mod', 'create', '--idea', 'i', ...place, '--spec', JSON.stringify({ ...MODS.slider, kind: 'lever' }), ...safe], 'mod extra key': ['mod', 'create', '--idea', 'i', ...place, '--spec', JSON.stringify({ ...MODS.slider, extra: 1 }), ...safe], 'mod bad identity': ['mod', 'create', '--idea', 'i', ...place, '--spec', JSON.stringify({ ...MODS.slider, identity: 'pink' }), ...safe], 'stamp version zero': ['mod', 'stamp', 't', '--template-version', '0', '--idea', 'i', ...place, ...safe], 'template without spec': ['mod', 'template', 'create', 't', ...safe],
  'map without source': ['map', ...safe], 'map plain name': ['map', 'm.json', ...safe], 'map two targets': ['map', '@m.json', '--idea', 'a', '--new-idea', 'b', ...safe], 'map json and pretty': ['map', '@m.json', '--json', '--pretty', ...safe],
  'client twice': [...note, ...place, ...safe, '--agent-client', 'a', '--agent-client', 'b'], 'client empty': [...note, ...place, ...safe, '--agent-client', ''], 'client long': [...note, ...place, ...safe, '--agent-client', text(129)], 'session with newline': [...note, ...place, ...safe, '--agent-session', 'a\nb'],
  'run variations 0': ['run', 'c', '--idea', 'i', '--variations', '0'], 'run variations 9': ['run', 'c', '--idea', 'i', '--variations', '9'],
}

const starts = (world) => readdirSync(world.at('state')).filter((name) => name.startsWith('starts-')).sort()

async function help(world, record) {
  await world.cli(['--version'])
  const pages = {
    version: ['--version'], bare: [], '--help': ['--help'], '-h': ['-h'], help: ['help'], 'help card create': ['help', 'card', 'create'], 'help first': ['--help', 'card', 'create'], 'help middle': ['card', '--help', 'create'], 'help with bad options': ['card', 'create', '--nope', '-h'], 'help unknown': ['frobnicate', '--help'],
    'alias capabilities': ['capabilities', '--help'], 'alias changes': ['changes', '--help'], 'alias arrange': ['cards', 'arrange', '--help'], 'alias layer': ['cards', 'layer', '--help'],
    ...Object.fromEntries(GROUPS.map((name) => [`group ${name}`, [name, '--help']])), ...Object.fromEntries(COMMANDS.map((name) => [`command ${name}`, [...words(name), '--help']])),
    'mcp -h': ['mcp', '-h'],
  }
  const seen = {}
  await pool(Object.entries(pages), 6, async ([name, args]) => { seen[name] = view(world, await plainCli(world, args)) })
  seen.version.stdout = seen.version.stdout.replace(/^eido (\d+\.\d+\.\d+|version-unknown)$/m, 'eido <version>')
  for (const name of Object.keys(pages)) record(`help: ${name}`, seen[name])
  const root = `--eido-profile-proof-root=${world.root}`
  const mcp = { 'unknown option': [root, '--nope'], stray: [root, 'now'], 'root twice': [root, root], 'root empty': ['--eido-profile-proof-root='], 'root relative': ['--eido-profile-proof-root=here'], 'root elsewhere': [`--eido-profile-proof-root=${world.home}`], 'client without value': [root, '--agent-client'], 'client twice': [root, '--agent-client', 'a', '--agent-client', 'b'], 'client long': [root, '--agent-client', text(129)], 'help with root': [root, '--help'] }
  for (const [name, args] of Object.entries(mcp)) record(`mcp: ${name}`, view(world, await plainCli(world, ['mcp', ...args])))
  for (const [name, args] of Object.entries({ relative: ['--eido-profile-proof-root=here'], empty: ['--eido-profile-proof-root='], twice: [root, root] })) record(`proof root: ${name}`, view(world, await plainCli(world, ['status', ...args])))
  record('started programs', starts(world))
  for (const [name, args] of Object.entries(USAGE)) record(`usage: ${name}`, view(world, await world.cli(args)))
  record('started programs after usage errors', starts(world))
  record('files after usage errors', existsSync(world.at('tmp', 'eido-profile-proof-judge', 'profiles')))
}

async function describe(world, record) {
  const pages = { describe: ['describe'], 'describe pretty': ['describe', '--pretty'], 'describe full': ['describe', '--full'], ...Object.fromEntries(OPERATIONS.flatMap((name) => [[`describe ${name}`, ['describe', name]], [`describe ${name} full`, ['describe', name, '--full']]])), 'describe pretty operation': ['describe', 'graph.query', '--pretty'] }
  const seen = {}
  await pool(Object.entries(pages), 6, async ([name, args]) => { seen[name] = view(world, await world.cli(args)) })
  for (const name of Object.keys(pages)) record(name, seen[name])
}

async function pages(terminal, name, args, limit) {
  const found = []
  for (let cursor, turn = 0; turn < 60; turn++) {
    const reply = await terminal.read(`${name}, page ${turn}`, [...args, '--limit', String(limit), ...(cursor ? ['--cursor', cursor] : [])])
    if (!reply.ok) return found
    found.push(...reply.result.items)
    cursor = reply.result.nextCursor
    if (!cursor) return found
  }
  throw new Error('The pages never ended')
}

function readings(h) {
  const scope = ['--idea', h.idea]
  return {
    status: ['status'], 'status pretty': ['status', '--pretty'], capabilities: ['agent', 'capabilities'], 'capabilities alias': ['capabilities', '--pretty'],
    ideas: ['idea', 'list'], 'ideas projected': ['idea', 'list', '--projection', 'name'], 'by Idea': ['graph', 'query', ...scope], 'by kind': ['graph', 'query', '--kind', 'card', '--kind', 'connection', ...scope],
    'by user': ['graph', 'query', '--creator', 'user', ...scope], 'by agent': ['graph', 'query', '--creator', 'agent', ...scope], 'by record': ['graph', 'query', '--record', h.ask, '--card', link(h.idea, h.note)], 'by parent': ['graph', 'query', '--parent', h.picture], 'by owner': ['graph', 'query', '--owner', `board:${h.idea}`, '--limit', '3'],
    projected: ['graph', 'query', ...scope, '--kind', 'card', '--projection', 'kind', '--projection', 'position'], 'tiny bytes': ['graph', 'query', ...scope, '--byte-limit', '2'], 'few bytes': ['graph', 'query', ...scope, '--byte-limit', '900'], 'most bytes': ['graph', 'query', ...scope, '--byte-limit', '262144'], 'too many bytes': ['graph', 'query', ...scope, '--byte-limit', '262145'],
    'limit 201': ['graph', 'query', ...scope, '--limit', '201'], 'bad cursor': ['graph', 'query', ...scope, '--cursor', 'nonsense'], '17 records': ['graph', 'query', ...Array.from({ length: 17 }, (_, index) => ['--record', `r${index}`]).flat()], '17 projections': ['graph', 'query', ...scope, ...Array.from({ length: 17 }, (_, index) => ['--projection', `p${index}`]).flat()], 'no match': ['graph', 'query', '--record', 'nobody'],
    record: ['record', 'get', h.note], 'record by link': ['record', 'get', link(h.idea, h.note)], 'record projected': ['record', 'get', h.ask, '--projection', 'model'], 'record small': ['record', 'get', h.note, '--byte-limit', '20'], 'record unknown': ['record', 'get', 'nobody'], 'record picture': ['record', 'get', h.picture],
    'bounds board': ['graph', 'bounds', ...scope], 'bounds cards': ['graph', 'bounds', h.note, h.ask, h.mod, h.title, ...scope], 'bounds links': ['graph', 'bounds', link(h.idea, h.note)], 'bounds unknown card': ['graph', 'bounds', 'nobody', ...scope], 'bounds unknown Idea': ['graph', 'bounds', '--idea', 'nobody'],
    neighbors: ['graph', 'neighbors', h.ask, ...scope], 'neighbors one': ['graph', 'neighbors', h.ask, ...scope, '--limit', '1'], 'neighbors small': ['graph', 'neighbors', h.ask, ...scope, '--byte-limit', '300'], 'neighbors unknown': ['graph', 'neighbors', 'nobody', ...scope],
    result: ['result', 'inspect', h.result, ...scope], 'result small': ['result', 'inspect', h.result, ...scope, '--byte-limit', '400'], 'result empty': ['result', 'inspect', h.empty, ...scope], 'result of a note': ['result', 'inspect', h.note, ...scope], 'result unknown': ['result', 'inspect', 'nobody', ...scope], 'result by link': ['result', 'inspect', link(h.idea, h.result), '--limit', '1'],
    'mod inspect': ['mod', 'inspect', h.mod, ...scope], templates: ['mod', 'template', 'list'],
  }
}

async function reads(world, record) {
  await openApp(world)
  const h = await importHarbour(world)
  const { records, ...names } = h
  record('imported', names)
  const terminal = openTerminal(world, record)
  const list = readings(h)
  const live = {}
  for (const [name, args] of Object.entries(list)) await terminal.read(name, args)
  record('capabilities through batch', view(world, await world.cli(['batch'], { input: JSON.stringify(envelope('profile.capabilities')) })))
  const single = await pages(terminal, 'one by one', ['graph', 'query', '--idea', h.idea], 5)
  record('pages join to the whole', JSON.stringify(single) === JSON.stringify(records))
  await pages(terminal, 'ideas one by one', ['idea', 'list'], 1)
  const inspected = await terminal.read('result, first page', ['result', 'inspect', h.result, '--idea', h.idea, '--limit', '1'])
  if (inspected.result.nextCursor) await terminal.read('result, second page', ['result', 'inspect', h.result, '--idea', h.idea, '--limit', '1', '--cursor', inspected.result.nextCursor])
  const cursor = (await terminal.read('cursor', ['graph', 'query', '--idea', h.idea, '--limit', '1'])).result.nextCursor
  await terminal.read('cursor with other filter', ['graph', 'query', '--idea', h.idea, '--kind', 'card', '--limit', '1', '--cursor', cursor])
  for (const name of ['by Idea', 'result', 'neighbors', 'bounds board', 'record unknown', 'ideas', 'capabilities']) live[name] = await withoutRoute(world, list[name])

  await terminal.status('status before changes')
  const since = terminal.revision
  await terminal.must('change by one agent', ['card', 'update', h.note, '--idea', h.idea, '--body', 'Changed by the CLI'])
  await terminal.must('change by another agent', ['card', 'create', '--idea', h.idea, '--kind', 'note', '--x', '0', '--y', '1200', '--body', 'By another'], { agent: ['--agent-client', 'other', '--agent-session', 'session-2'] })
  await terminal.must('two changes', ['card', 'layer', 'front', h.note, h.ask, '--idea', h.idea])
  await terminal.read('cursor after a write', ['graph', 'query', '--idea', h.idea, '--limit', '1', '--cursor', cursor])
  await terminal.read('by agent after changes', ['graph', 'query', '--creator', 'agent', '--idea', h.idea])
  await terminal.read('changes from zero', ['changes', 'list', '--since', '0'])
  await terminal.read('changes since', ['changes', 'list', '--since', String(since)])
  await terminal.read('changes since last', ['changes', '--since', String(terminal.revision - 1)])
  await terminal.read('changes above head', ['changes', 'list', '--since', '999'])
  const trail = ['changes', 'list', '--since', String(since), '--limit', '1']
  const next = (await terminal.read('changes cursor', trail)).result.nextCursor
  if (!next) throw new Error('The change list had no second page')
  await terminal.read('changes cursor with other since', ['changes', 'list', '--limit', '1', '--cursor', next])
  await terminal.read('changes cursor with other limit', ['changes', 'list', '--since', String(since), '--limit', '2', '--cursor', next])
  await terminal.must('a later change', ['card', 'layer', 'back', h.note, '--idea', h.idea])
  await terminal.read('changes cursor after a write', [...trail, '--cursor', next])
  await terminal.read('changes bad cursor', ['changes', 'list', '--cursor', 'nonsense'])
  await terminal.read('changes small', ['changes', 'list', '--byte-limit', '500'])
  await pages(terminal, 'changes one by one', ['changes', 'list'], 1)

  const identity = (name, args, environment) => plainCli(world, ['card', 'create', '--idea', h.idea, '--kind', 'title', ...place, '--body', name, '--expected-revision', String(terminal.revision), '--apply', `--eido-profile-proof-root=${world.root}`, ...args], { environment }).then((result) => {
    record(`identity ${name}`, view(world, result))
    terminal.revision = JSON.parse(result.stdout).result.revision
  })
  const before = terminal.revision
  await identity('none', [])
  await identity('flags', AGENT)
  await identity('environment', [], { EIDO_AGENT_CLIENT: 'from-env', EIDO_AGENT_SESSION_ID: 'env-session' })
  await identity('flag over environment', ['--agent-client', 'from-flag'], { EIDO_AGENT_CLIENT: 'from-env', EIDO_AGENT_SESSION_ID: 'env-session' })
  await terminal.read('identities in changes', ['changes', 'list', '--since', String(before)])
  for (const name of ['by Idea', 'changes']) live[`${name} at the end`] = await withoutRoute(world, name === 'changes' ? ['changes', 'list'] : list[name])
  await world.close()

  const files = profileFiles(world)
  const closed = {}
  await terminal.status('status closed')
  for (const name of ['by Idea at the end', 'changes at the end', 'result', 'neighbors', 'bounds board', 'capabilities']) closed[name] = await withoutRoute(world, name === 'changes at the end' ? ['changes', 'list'] : list[name.replace(' at the end', '')])
  for (const name of ['tiny bytes', 'limit 201', 'bad cursor', 'record unknown', 'ideas', 'by agent', 'result of a note', 'bounds unknown Idea', 'templates', 'mod inspect']) await terminal.read(`closed, ${name}`, list[name])
  for (const [name, reply] of Object.entries(closed)) {
    record(`closed: ${name}`, reply)
    if (live[name] && name.endsWith('at the end') || name === 'capabilities') record(`open equals closed: ${name}`, JSON.stringify({ ...reply.result, revision: 0 }) === JSON.stringify({ ...live[name].result, revision: 0 }))
  }
  record('reading changed the database', JSON.stringify(Object.keys(files)) !== JSON.stringify(Object.keys(profileFiles(world))) || files['eido-profile.sqlite'] !== profileFiles(world)['eido-profile.sqlite'])
  record('profile', world.dump())
}

async function results(world, record) {
  await openApp(world)
  const h = await importHarbour(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const [one, two, three] = h.versions
  const scope = ['--idea', h.idea]
  const act = (name, verb, output, version) => terminal.tryThenApply(name, ['result', verb, output, '--version', version, ...scope])
  await act('choose first', 'choose', h.output, one)
  await act('choose first again', 'choose', h.output, one)
  await act('choose unknown', 'choose', h.output, 'nobody')
  await act('choose on unknown output', 'choose', 'nobody', one)
  await act('accept third', 'accept', h.output, three)
  await act('accept third again', 'accept', h.output, three)
  await act('unaccept second', 'unaccept', h.output, two)
  await act('unaccept second again', 'unaccept', h.output, two)
  await act('unaccept unknown', 'unaccept', h.output, 'nobody')
  await terminal.read('inspect', ['result', 'inspect', h.result, ...scope])
  await terminal.change('connect ask to its Result', ['connection', 'create', h.ask, h.empty, ...scope])
  await terminal.change('connect Result to conversation', ['connection', 'create', h.ask, h.talk, ...scope])
  await terminal.change('connect ask to ask', ['card', 'create', '--idea', h.idea, '--kind', 'askAi', '--near', h.ask, '--body', 'Next', '--connect-from', h.ask])
  await terminal.change('connect Mod to note', ['connection', 'create', h.mod, h.note, ...scope])
  await terminal.change('update a Result', ['card', 'update', h.result, ...scope, '--body', 'x'])
  await terminal.change('update a card with a picture', ['card', 'update', h.picture, ...scope, '--body', 'Still with a picture'])
  await terminal.change('identity on a Result', ['card', 'identity', h.result, ...scope, '--identity', 'sky', '--fill', 'body'])
  record('board', await world.screen())
  await world.close()
  await terminal.status('status closed')
  await terminal.change('closed, choose third', ['result', 'choose', h.output, '--version', three, ...scope])
  await terminal.change('closed, unaccept third', ['result', 'unaccept', h.output, '--version', three, ...scope])
  await terminal.tryThenApply('closed, delete ask that has a Result', ['card', 'delete', h.ask, ...scope])
  await terminal.tryThenApply('closed, delete a Result', ['card', 'delete', h.result, ...scope])
  await terminal.change('closed, delete a card with a picture', ['card', 'delete', h.picture, ...scope])
  record('profile', world.dump())
}

async function values(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  await terminal.status('status')
  const scope = ['--idea', idea]
  const body = (name, value, input) => terminal.change(name, ['card', 'create', ...scope, '--kind', 'note', ...place, '--body', value], { input })
  const file = (name, content) => `@${writeInput(world, name, content)}`
  await body('stdin', '-', 'From stdin\n')
  await body('stdin two newlines', '-', 'Two\n\n')
  await body('stdin windows newline', '-', 'Windows\r\n')
  await body('stdin empty', '-', '')
  await body('file LF', file('lf.md', 'One\nTwo\n'))
  await body('file CRLF', file('crlf.md', 'One\r\nTwo\r\n'))
  await body('file without newline', file('bare.md', 'Bare'))
  await body('file unicode', file('unicode.md', 'Café 計画 \u{1F98A}\tend\n'))
  await body('file with a mark', file('mark.md', '\uFEFFMarked\n'))
  await body('file invalid UTF-8', file('invalid.md', Buffer.from([0x61, 0xff, 0xfe, 0x62, 0x0a])))
  await body('file empty', file('empty.md', ''))
  await body('literal dash', '--')
  await body('literal at', '@@home')
  await body('at without path', '@')
  await body('missing file', `@${world.at('files', 'missing.md')}`)
  await body('folder', `@${world.at('files')}`)
  await body('largest file', file('largest.md', 'y'.repeat(128 * 1024)))
  await body('file too large', file('large.md', 'y'.repeat(128 * 1024 + 1)))
  await body('stdin too large', '-', 'y'.repeat(128 * 1024 + 1))
  await terminal.change('two flags from stdin', ['card', 'create', ...scope, '--kind', 'group', ...place, '--group-title', '-', '--compression-prompt', '-'], { input: 'x' })
  const cards = (await terminal.read('cards', ['graph', 'query', ...scope, '--kind', 'card'])).result.items.map(({ recordId }) => recordId)
  await terminal.change('reason from file', ['connection', 'create', cards[0], cards[1], ...scope, '--reason', file('reason.md', 'It follows\n')])
  await terminal.change('reason too large', ['connection', 'create', cards[1], cards[2], ...scope, '--reason', file('reason-large.md', 'r'.repeat(8 * 1024 + 1))])
  await terminal.change('frames from stdin', ['card', 'arrange', ...scope, '--frames', '-'], { input: JSON.stringify(cards.map((card, index) => ({ card, x: index * 300, y: 0 }))) })
  await terminal.change('frames too large', ['card', 'arrange', ...scope, '--frames', '-'], { input: ' '.repeat(256 * 1024 + 1) })
  await terminal.change('spec from file', ['mod', 'create', ...scope, '--x', '0', '--y', '900', '--spec', file('spec.json', JSON.stringify(MODS.pad, null, 2))])
  await terminal.change('spec too large', ['mod', 'create', ...scope, ...place, '--spec', file('spec-large.json', ' '.repeat(256 * 1024 + 1))])
  const map = (name, source, input) => terminal.change(name, ['map', source, ...scope], { mode: '--dry-run', input })
  await map('map missing file', `@${world.at('files', 'missing.json')}`)
  await map('map folder', `@${world.at('files')}`)
  await map('map too large', '-', ' '.repeat(256 * 1024 + 1))
  await map('map file too large', file('map-large.json', ' '.repeat(256 * 1024 + 1)))
  await map('map invalid UTF-8', file('map-invalid.json', Buffer.from([0x7b, 0xff, 0x7d])))
  mkdirSync(world.at('files', 'folder'))
  symlinkSync(world.at('files', 'folder'), world.at('files', 'junction'), 'junction')
  await map('map through a linked folder', `@${world.at('files', 'junction')}`)
  await terminal.read('texts', ['graph', 'query', ...scope, '--kind', 'block', '--byte-limit', '262144'])
  await world.close()
  record('profile', world.dump())
}

export default [
  { id: 'cli-help-and-usage', area: 'cli-mcp', run: help },
  { id: 'cli-describe', area: 'cli-mcp', run: describe },
  { id: 'cli-reads', area: 'cli-mcp', run: reads },
  { id: 'cli-results', area: 'cli-mcp', run: results },
  { id: 'cli-values', area: 'cli-mcp', run: values },
]
