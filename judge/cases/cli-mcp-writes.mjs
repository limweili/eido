import { AGENT, BAD_MODS, MODS, created, importHarbour, link, openApp, openTerminal, view, watchEnd, writeInput } from '../lib/cli-mcp.mjs'

const at = (x, y) => ['--x', String(x), '--y', String(y)]

async function cards(world, record, terminal, idea) {
  const scope = ['--idea', idea]
  const make = async (name, args) => created((await terminal.tryThenApply(name, ['card', 'create', ...scope, ...args])).result)
  const note = await make('create note', ['--kind', 'note', ...at(0, 0), '--body', 'First note'])
  const ask = await make('create ask', ['--kind', 'askAi', ...at(400, 0), '--body', 'What breaks first?', '--connect-from', note, '--strength', 'strong', '--polarity', 'pushesAgainst', '--reason', 'It is evidence'])
  const title = await make('create title', ['--kind', 'title', ...at(0, -200), '--body', 'Heading'])
  const group = await make('create group', ['--kind', 'group', ...at(0, 900), '--group-title', 'Group one', '--compression-prompt', 'Keep the numbers'])
  const talk = await make('create conversation', ['--kind', 'conversation', ...at(900, 0), '--topic', 'Tabs or spaces', '--conversation-style', 'debate', '--conversation-turns', '20'])
  const near = await make('create near two cards', ['--kind', 'note', '--near', note, '--near', ask, '--body', 'Close by'])
  const old = await make('create with deprecated text', ['--kind', 'note', ...at(-600, 0), '--text', 'Old flag'])
  const fromGroup = await make('create fed by group', ['--kind', 'askAi', ...at(900, 900), '--body', 'Sum up', '--connect-from', group, '--group-mode', 'compress'])
  await terminal.change('create near unknown card', ['card', 'create', ...scope, '--kind', 'note', '--near', 'card-unknown', '--body', 'x'])
  await terminal.change('create on unknown Idea', ['card', 'create', '--idea', 'idea-unknown', '--kind', 'note', ...at(0, 0), '--body', 'x'])
  await terminal.change('create title fed by a card', ['card', 'create', ...scope, '--kind', 'title', ...at(5, 5), '--body', 'x', '--connect-from', note])

  const block = (await terminal.read('blocks', ['graph', 'query', ...scope, '--kind', 'block', '--parent', old])).result.items[0].recordId
  await terminal.tryThenApply('update note', ['card', 'update', note, ...scope, '--body', 'First note, edited'])
  await terminal.change('update ask', ['card', 'update', ask, ...scope, '--body', 'What breaks second?'])
  await terminal.change('update title', ['card', 'update', title, ...scope, '--body', 'New heading'])
  await terminal.change('update legacy block', ['card', 'update', old, ...scope, '--block', block, '--text', 'Through the block'])
  await terminal.change('update group', ['card', 'update', group, ...scope, '--group-title', 'Group renamed', '--compression-prompt', 'Short'])
  await terminal.change('update conversation', ['card', 'update', talk, ...scope, '--topic', 'Vim or Emacs', '--conversation-style', 'interview', '--conversation-turns', '1'])
  await terminal.change('update with the same text', ['card', 'update', title, ...scope, '--body', 'New heading'])
  await terminal.change('update note as group', ['card', 'update', note, ...scope, '--group-title', 'x'])
  await terminal.change('update unknown card', ['card', 'update', 'card-unknown', ...scope, '--body', 'x'])

  await terminal.change('update by link', ['card', 'update', link(idea, near), '--body', 'By link'])
  await terminal.change('update by link and Idea', ['card', 'update', link(idea, near), ...scope, '--body', 'By link and Idea'])
  await terminal.change('update by link, other Idea', ['card', 'update', link(idea, near), '--idea', 'idea-other', '--body', 'x'])
  await terminal.change('update by link without card', ['card', 'update', `eido://app/?idea=${idea}`, '--body', 'x'])
  await terminal.change('update by bare id', ['card', 'update', near, '--body', 'x'])
  await terminal.change('identity by link', ['card', 'identity', link(idea, near), '--identity', 'sky', '--fill', 'soft'])
  const linked = await terminal.change('connect by links', ['connection', 'create', link(idea, near), link(idea, talk)])
  await terminal.read('record by link', ['record', 'get', link(idea, near)])
  return { note, ask, title, group, talk, near, old, fromGroup, linked: linked.result?.commandResults[0].connectionIds[0] }
}

async function connections(world, record, terminal, idea, { note, ask, title, group, talk, old, near }) {
  const scope = ['--idea', idea]
  const connect = (name, from, to, ...meaning) => terminal.change(name, ['connection', 'create', from, to, ...scope, ...meaning])
  const first = await terminal.tryThenApply('connect weak helps', ['connection', 'create', old, ask, ...scope, '--strength', 'weak', '--polarity', 'helps', '--reason', 'Because'])
  await connect('connect plain', old, talk)
  await connect('connect ask to ask output', ask, near)
  await connect('connect group compressed', group, talk, '--group-mode', 'compress')
  await connect('connect group mode from a note', note, talk, '--group-mode', 'full')
  await connect('connect to itself', note, note)
  await connect('connect twice', old, ask)
  await connect('connect title', title, ask)
  await connect('connect unknown', note, 'card-unknown')
  const [id] = first.result.commandResults[0].connectionIds
  const meaning = (name, ...args) => terminal.change(name, ['connection', 'update-meaning', id, ...scope, ...args])
  await terminal.tryThenApply('meaning strength', ['connection', 'update-meaning', id, ...scope, '--strength', 'strong'])
  await meaning('meaning polarity', '--polarity', 'pushesAgainst')
  await meaning('meaning reason', '--reason', 'A better reason')
  await meaning('meaning unchanged', '--reason', 'A better reason')
  await meaning('meaning cleared', '--clear-reason')
  await meaning('meaning group mode on a note', '--group-mode', 'full')
  await terminal.change('meaning unknown', ['connection', 'update-meaning', 'connection-unknown', ...scope, '--strength', 'weak'])
  await terminal.tryThenApply('delete connection', ['connection', 'delete', id, ...scope])
  await terminal.change('delete connection again', ['connection', 'delete', id, ...scope])
}

const PRESETS = ['coral', 'red', 'amber', 'orange', 'mint', 'green', 'sky', 'blue', 'orchid', 'purple', 'slate', 'charcoal']
async function organise(world, record, terminal, idea, { note, ask, title, group, talk, near, old }) {
  const scope = ['--idea', idea]
  const targets = [note, ask, group, talk]
  for (const [index, preset] of PRESETS.entries()) {
    await terminal.change(`identity ${preset}`, ['card', 'identity', targets[index % 4], ...scope, '--identity', preset, '--fill', ['soft', 'body', 'pattern'][index % 3]])
  }
  await terminal.tryThenApply('identity clear', ['card', 'identity', note, ...scope, '--clear'])
  await terminal.change('identity clear again', ['card', 'identity', note, ...scope, '--clear'])
  await terminal.change('identity on title', ['card', 'identity', title, ...scope, '--identity', 'mint', '--fill', 'soft'])
  const model = (name, card, id) => terminal.change(name, ['ask', 'model', card, ...scope, '--model', id])
  await terminal.tryThenApply('model allowed', ['ask', 'model', ask, ...scope, '--model', 'openai/gpt-5.6-luna'])
  await model('model again', ask, 'openai/gpt-5.6-luna')
  await model('model unknown', ask, 'nobody/no-model')
  await model('model on note', note, 'openai/gpt-5.6-luna')
  const arrange = (name, frames, options) => terminal.change(name, ['card', 'arrange', ...scope, '--frames', JSON.stringify(frames)], options)
  await terminal.tryThenApply('arrange', ['card', 'arrange', ...scope, '--frames', JSON.stringify([{ card: note, x: 40, y: 40, width: 300, height: 220 }, { card: link(idea, ask), x: 440.5, y: 40 }])])
  await arrange('arrange unchanged', [{ card: note, x: 40, y: 40, width: 300, height: 220 }])
  await arrange('arrange twice in one call', [{ card: note, x: 1, y: 1 }, { card: note, x: 2, y: 2 }])
  await arrange('arrange 101 frames', Array.from({ length: 101 }, (_, x) => ({ card: `card-${x}`, x, y: 0 })))
  await arrange('arrange unknown card', [{ card: 'card-unknown', x: 1, y: 1 }])
  await arrange('arrange tiny size', [{ card: note, x: 1, y: 1, width: 1, height: 1 }])
  await terminal.tryThenApply('layer front', ['card', 'layer', 'front', note, title, ...scope])
  await terminal.change('layer back', ['card', 'layer', 'back', ask, ...scope])
  await terminal.change('layer front again', ['cards', 'layer', 'front', note, title, ...scope])
  await terminal.change('layer unknown', ['card', 'layer', 'back', 'card-unknown', ...scope])
  await terminal.tryThenApply('group add', ['group', 'add', group, note, old, ...scope])
  await terminal.change('group add again', ['group', 'add', group, note, ...scope])
  await terminal.change('group add title', ['group', 'add', group, title, ...scope])
  const second = created((await terminal.change('second group', ['card', 'create', ...scope, '--kind', 'group', '--x', '2400', '--y', '900', '--group-title', 'Group two', '--compression-prompt', ''])).result)
  await terminal.change('group move member', ['group', 'add', second, note, ...scope])
  await terminal.change('group inside group', ['group', 'add', second, group, ...scope])
  await terminal.change('group into itself', ['group', 'add', second, second, ...scope])
  await terminal.change('group add 65', ['group', 'add', second, ...Array.from({ length: 65 }, (_, index) => `card-${index}`), ...scope])
  await terminal.change('group add to a note', ['group', 'add', near, ask, ...scope])
  await terminal.tryThenApply('group remove', ['group', 'remove', note, ...scope])
  await terminal.change('group remove again', ['group', 'remove', note, ...scope])
}

async function mods(world, record, terminal, idea, { ask, note, talk }) {
  const scope = ['--idea', idea]
  const kinds = Object.entries(MODS)
  const mods = {}
  for (const [index, [kind, spec]] of kinds.entries()) {
    const feed = index % 2 ? ['--connect-to', index % 4 === 1 ? ask : talk, '--strength', index % 3 ? 'strong' : 'weak'] : []
    const reply = await terminal.change(`mod create ${kind}`, ['mod', 'create', ...scope, ...at(index * 500, 2400), '--spec', index % 2 ? JSON.stringify(spec) : `@${writeInput(world, `${kind}.json`, JSON.stringify(spec))}`, ...feed])
    mods[kind] = created(reply.result)
    await terminal.read(`mod inspect ${kind}`, ['mod', 'inspect', mods[kind], ...scope])
    await terminal.change(`mod bad ${kind}`, ['mod', 'create', ...scope, ...at(0, 0), '--spec', JSON.stringify(BAD_MODS[kind])])
  }
  await terminal.tryThenApply('mod create preview then apply', ['mod', 'create', ...scope, ...at(-900, 2400), '--spec', JSON.stringify(MODS.switch), '--connect-to', ask])
  await terminal.change('mod connect to a note', ['mod', 'create', ...scope, ...at(0, 0), '--spec', JSON.stringify(MODS.switch), '--connect-to', note])
  await terminal.change('mod connect to unknown', ['mod', 'create', ...scope, ...at(0, 0), '--spec', JSON.stringify(MODS.switch), '--connect-to', 'card-unknown'])
  const grown = { ...MODS.switch, title: 'GROWN', identity: 'charcoal', treatment: 'Follow these switches.', state: { items: [...MODS.switch.state.items, { label: 'BRIEF', on: true, frame: '' }] } }
  const configure = ['mod', 'configure', mods.switch, ...scope, '--spec', JSON.stringify(grown)]
  const base = terminal.revision
  await terminal.tryThenApply('mod configure', configure)
  await terminal.change('mod configure replay', configure, { revision: base })
  const inspected = await terminal.read('mod inspect configured', ['mod', 'inspect', link(idea, mods.switch)])
  await terminal.change('mod configure with an edited copy of its spec', ['mod', 'configure', mods.switch, ...scope, '--spec', '-'], { input: JSON.stringify({ ...inspected.result.spec, title: 'ROUND TRIP' }) })
  await terminal.change('mod configure other kind', ['mod', 'configure', mods.dial, ...scope, '--spec', JSON.stringify(MODS.slider)])
  await terminal.tryThenApply('mod connect', ['mod', 'connect', mods.mixer, ask, ...scope, '--strength', 'strong'])
  await terminal.change('mod connect again', ['mod', 'connect', mods.mixer, ask, ...scope])
  await terminal.change('mod identity', ['card', 'identity', mods.radar, ...scope, '--identity', 'red', '--fill', 'pattern'])
  await terminal.change('mod identity clear', ['card', 'identity', mods.radar, ...scope, '--clear'])
  await terminal.read('mod inspect note', ['mod', 'inspect', note, ...scope])
  await terminal.read('mod inspect unknown', ['mod', 'inspect', 'card-unknown', ...scope])
  await terminal.change('card update mod', ['card', 'update', mods.pad, ...scope, '--body', 'x'])
  await terminal.change('card delete mod', ['card', 'delete', mods.pad, ...scope])
  await terminal.tryThenApply('mod delete', ['mod', 'delete', mods.count, ...scope])
  await terminal.change('mod delete again', ['mod', 'delete', mods.count, ...scope])
  await terminal.change('mod delete note', ['mod', 'delete', note, ...scope])

  const template = ['mod', 'template']
  await terminal.change('template create other', [...template, 'create', 'template-2', '--spec', JSON.stringify(MODS.matrix)])
  await terminal.tryThenApply('template create', [...template, 'create', 'template-1', '--spec', JSON.stringify(MODS.dial)])
  await terminal.change('template create twice', [...template, 'create', 'template-1', '--spec', JSON.stringify(MODS.pad)])
  await terminal.read('template list', [...template, 'list'])
  await terminal.read('template list, one', [...template, 'list', '--limit', '1', '--projection', 'mod'])
  await terminal.read('template inspect', [...template, 'inspect', 'template-1'])
  await terminal.read('template inspect unknown', [...template, 'inspect', 'template-unknown'])
  const stamp = (name, id, version, ...rest) => terminal.change(name, ['mod', 'stamp', id, '--template-version', String(version), ...scope, ...at(-1400, 2400), ...rest])
  const stamped = await terminal.tryThenApply('stamp', ['mod', 'stamp', 'template-1', '--template-version', '1', ...scope, ...at(-1400, 3000)])
  await stamp('stamp connected', 'template-1', 1, '--connect-to', talk, '--strength', 'weak')
  await world.advance()
  await terminal.tryThenApply('template configure', [...template, 'configure', 'template-1', '--template-version', '1', '--spec', JSON.stringify({ ...MODS.dial, title: 'DIAL TWO' })])
  await terminal.change('template configure stale', [...template, 'configure', 'template-1', '--template-version', '1', '--spec', JSON.stringify(MODS.dial)])
  await terminal.read('template inspect changed', [...template, 'inspect', 'template-1'])
  await terminal.read('stamped unchanged', ['mod', 'inspect', created(stamped.result), ...scope])
  await stamp('stamp stale', 'template-1', 1)
  await world.advance()
  await terminal.change('template delete stale', [...template, 'delete', 'template-1', '--template-version', '1'])
  await terminal.tryThenApply('template delete', [...template, 'delete', 'template-1', '--template-version', '2'])
  await stamp('stamp deleted', 'template-1', 2)
  await terminal.read('stamped after delete', ['mod', 'inspect', created(stamped.result), ...scope])
}

async function ideas(world, record, terminal, idea) {
  const create = (name, title) => terminal.change(name, ['idea', 'create', title])
  const other = await terminal.tryThenApply('idea create', ['idea', 'create', 'Research plan'])
  await create('idea create unicode', 'Café 計画 \u{1F98A}')
  await create('idea create long', 'L'.repeat(600))
  await create('idea create empty', '')
  await create('idea create spaces', '   ')
  const id = other.result.commandResults[0].ideaId
  await terminal.change('idea activate current', ['idea', 'activate', idea])
  await terminal.change('idea activate unknown', ['idea', 'activate', 'idea-unknown'])
  const both = { version: 1, requestId: 'mixed', operation: 'command.batch', params: { version: 1, schemaVersion: 1, expectedRevision: terminal.revision, idempotencyKey: 'mixed', dryRun: false, commands: [{ version: 1, id: 'one', name: 'idea.activate', payload: { ideaId: id } }, { version: 1, id: 'two', name: 'idea.create', payload: { name: 'No' } }] } }
  await terminal.read('idea activate mixed', ['batch'], { input: JSON.stringify(both) })
  await terminal.status('status before activate')
  await terminal.tryThenApply('idea activate', ['idea', 'activate', id])
  await terminal.change('card on the new Idea', ['card', 'create', '--idea', id, '--kind', 'note', ...at(0, 0), '--body', 'On the new Board'])
  await terminal.read('idea list', ['idea', 'list'])
  return id
}

async function retries(world, record, terminal, idea, note) {
  const scope = ['--idea', idea]
  const base = terminal.revision
  const command = ['card', 'create', ...scope, '--kind', 'note', ...at(3000, 0), '--body', 'Only once']
  await terminal.change('retry first', command)
  const after = terminal.revision
  await terminal.change('retry exact', command, { revision: base })
  await terminal.change('retry reordered', ['card', 'create', '--body', 'Only once', '--kind', 'note', ...scope, ...at(3000, 0)], { revision: base })
  await terminal.change('retry pretty with request id', [...command, '--pretty', '--request-id', 'again'], { revision: base })
  terminal.revision = after
  const keyed = (name, body, revision, options) => terminal.change(name, ['card', 'update', note, ...scope, '--body', body, '--idempotency-key', 'my-key', '--command-id', 'my-command'], { revision, ...options })
  await keyed('key first', 'Keyed text', after)
  const last = terminal.revision
  await keyed('key replay', 'Keyed text', after)
  await keyed('key with other text', 'Other text', last)
  await keyed('key from another agent', 'Keyed text', after, { agent: ['--agent-client', 'other', '--agent-session', 'session-2'] })
  terminal.revision = last
  const request = { expectedRevision: after, version: 1, schemaVersion: 1, idempotencyKey: 'my-key', dryRun: false, commands: [{ version: 1, id: 'my-command', name: 'card.update-content', payload: { ideaId: idea, cardId: note, body: 'Keyed text' } }] }
  record('key from mcp', view(world, await world.cli(['mcp', ...AGENT], { input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'command.batch', arguments: request } })}\n` })))
  for (const [label, revision] of [['low', last - 1], ['high', last + 1]]) {
    for (const mode of ['--dry-run', '--apply']) {
      const stale = (name, args) => terminal.change(`${name}, revision too ${label}, ${mode}`, args, { revision, mode })
      await stale('card create', ['card', 'create', ...scope, '--kind', 'note', ...at(1, 1), '--body', 'stale'])
      await stale('card delete', ['card', 'delete', note, ...scope])
      await stale('identity', ['card', 'identity', note, ...scope, '--identity', 'red', '--fill', 'soft'])
      await stale('idea create', ['idea', 'create', 'stale'])
      await stale('template create', ['mod', 'template', 'create', 'template-stale', '--spec', JSON.stringify(MODS.pad)])
    }
  }
  await terminal.status('status after stale writes')
}

async function deletions(world, record, terminal, idea, { note, ask, title, group, talk, near }) {
  const scope = ['--idea', idea]
  const remove = (name, card) => terminal.change(name, ['card', 'delete', card, ...scope])
  await terminal.tryThenApply('delete ask with connections', ['card', 'delete', ask, ...scope])
  await remove('delete title', title)
  await remove('delete group with members', group)
  await remove('delete conversation', talk)
  await terminal.change('delete by link', ['card', 'delete', link(idea, near)])
  await remove('delete again', near)
  await remove('delete unknown', 'card-unknown')
  await terminal.read('note is still here', ['record', 'get', note])
}

async function whileOpen(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status first')
  const idea = (await terminal.read('ideas first', ['idea', 'list'])).result.items[0].recordId
  const made = await cards(world, record, terminal, idea)
  await connections(world, record, terminal, idea, made)
  await organise(world, record, terminal, idea, made)
  await mods(world, record, terminal, idea, made)
  await retries(world, record, terminal, idea, made.note)
  record('board with everything', await world.screen())
  await deletions(world, record, terminal, idea, made)
  await terminal.read('changes', ['changes', 'list', '--limit', '200'])
  await ideas(world, record, terminal, idea)
  record('other board', await world.screen())
  await world.close()
  record('profile', world.dump())
  record('network', world.network)
}

async function whileClosed(world, record) {
  await openApp(world)
  await world.close()
  const terminal = openTerminal(world, record)
  await terminal.status('status first')
  const idea = (await terminal.read('ideas first', ['idea', 'list'])).result.items[0].recordId
  const scope = ['--idea', idea]
  const base = terminal.revision
  const noteCommand = ['card', 'create', ...scope, '--kind', 'note', ...at(0, 0), '--body', 'First note']
  const rows = JSON.stringify(world.dump())
  await terminal.change('create note, dry run', noteCommand, { mode: '--dry-run' })
  await terminal.change('create note, dry run again', noteCommand, { mode: '--dry-run' })
  record('dry run changed no user rows', recordsIn(JSON.parse(rows)) === recordsIn(world.dump()))
  const note = created((await terminal.change('create note', noteCommand)).result)
  const after = terminal.revision
  await terminal.change('create note, exact retry', noteCommand, { revision: base })
  await terminal.change('stale revision', ['card', 'delete', note, ...scope], { revision: base })
  await terminal.change('future revision', ['card', 'delete', note, ...scope], { revision: after + 1 })
  terminal.revision = after
  const make = async (name, ...args) => created((await terminal.change(name, ['card', 'create', ...scope, ...args])).result)
  const ask = await make('create ask', '--kind', 'askAi', '--near', note, '--body', 'What first?', '--connect-from', note, '--strength', 'weak', '--reason', 'Evidence')
  const group = await make('create group', '--kind', 'group', ...at(0, 900), '--group-title', 'Group', '--compression-prompt', 'Numbers')
  const talk = await make('create conversation', '--kind', 'conversation', ...at(900, 0), '--topic', 'Tabs', '--conversation-style', 'collaborate', '--conversation-turns', '3')
  const title = await make('create title', '--kind', 'title', ...at(0, -300), '--body', 'Heading')
  const change = (name, ...args) => terminal.change(name, [...args, ...scope])
  await change('update note', 'card', 'update', note, '--body', 'Edited while closed')
  const wire = (await change('connect', 'connection', 'create', group, talk, '--group-mode', 'full')).result.commandResults[0].connectionIds[0]
  await change('connect twice', 'connection', 'create', group, talk)
  await change('meaning', 'connection', 'update-meaning', wire, '--polarity', 'pushesAgainst', '--group-mode', 'compress')
  await change('disconnect', 'connection', 'delete', wire)
  await change('identity', 'card', 'identity', note, '--identity', 'orchid', '--fill', 'pattern')
  await change('model', 'ask', 'model', ask, '--model', 'openai/gpt-5.6-luna')
  await change('arrange', 'card', 'arrange', '--frames', JSON.stringify([{ card: note, x: 50, y: 50, width: 320, height: 200 }, { card: ask, x: 500, y: 50 }]))
  await change('layer', 'card', 'layer', 'front', title)
  await change('group add', 'group', 'add', group, note)
  await change('group remove', 'group', 'remove', note)
  const mod = created((await change('mod create', 'mod', 'create', ...at(0, 2000), '--spec', JSON.stringify(MODS.matrix), '--connect-to', ask)).result)
  await change('mod configure', 'mod', 'configure', mod, '--spec', JSON.stringify({ ...MODS.matrix, title: 'CHANGED' }))
  await change('mod connect', 'mod', 'connect', mod, talk)
  await terminal.read('mod inspect', ['mod', 'inspect', mod, ...scope])
  await terminal.change('template create', ['mod', 'template', 'create', 'template-1', '--spec', JSON.stringify(MODS.filter)])
  await world.advance()
  await terminal.change('template configure', ['mod', 'template', 'configure', 'template-1', '--template-version', '1', '--spec', JSON.stringify({ ...MODS.filter, title: 'CHANGED' })])
  await change('stamp', 'mod', 'stamp', 'template-1', '--template-version', '2', ...at(600, 2000))
  await world.advance()
  await terminal.change('template delete', ['mod', 'template', 'delete', 'template-1', '--template-version', '2'])
  await change('mod delete', 'mod', 'delete', mod)
  await change('delete ask', 'card', 'delete', ask)
  await change('delete group', 'card', 'delete', group)
  await change('delete unknown', 'card', 'delete', 'nobody')
  const other = (await terminal.change('idea create', ['idea', 'create', 'While closed'])).result.commandResults[0].ideaId
  await terminal.change('idea activate', ['idea', 'activate', other])
  await terminal.read('changes', ['changes', 'list', '--limit', '200'])
  record('profile', world.dump())
  await world.advance()
  await openApp(world)
  record('active board', await world.screen())
  await terminal.change('exact retry after opening the app', noteCommand, { revision: base })
  await terminal.status('status open')
  await world.close()
}

const recordsIn = (dump) => JSON.stringify(Object.entries(dump.databases).map(([name, { tables }]) => [name, tables.profile_records, tables.profile_revisions]))

export default [{ id: 'cli-writes-open', area: 'cli-mcp', run: whileOpen }, { id: 'cli-writes-closed', area: 'cli-mcp', run: whileClosed }, {
  id: 'cli-commands-that-stop-the-app', area: 'cli-mcp',
  async run(world, record) {
    await openApp(world)
    const terminal = openTerminal(world, record)
    const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
    const scope = ['--idea', idea]
    await terminal.status('status')
    const mod = created((await terminal.change('create', ['mod', 'create', ...scope, ...at(0, 0), '--spec', JSON.stringify(MODS.switch)])).result)
    const { spec } = (await terminal.read('inspect', ['mod', 'inspect', mod, ...scope])).result
    const stopsApp = async (name, args) => {
      await world.settle()
      const appEnd = watchEnd(world)
      await terminal.change(`${name}, app open`, args)
      record(`${name}, app stopped`, await appEnd())
      await terminal.status(`${name}, status, app gone`)
      await terminal.change(`${name}, app closed`, args)
      await terminal.status(`${name}, status after both`)
      await openApp(world)
      record(`${name}, board after restart`, await world.screen())
    }
    await stopsApp('same Mod spec', ['mod', 'configure', mod, ...scope, '--spec', JSON.stringify(spec)])
    const template = (action, id, ...rest) => ['mod', 'template', action, id, ...rest]
    for (const id of ['earlier', 'later']) {
      await terminal.change(`template ${id}`, template('create', id, '--spec', JSON.stringify(MODS.dial)))
      await world.advance()
    }
    await stopsApp('delete earlier template', template('delete', 'earlier', '--template-version', '1'))
    const h = await importHarbour(world)
    await terminal.status('status with an AI voice')
    const voice = h.records.find(({ kind, payload }) => kind === 'connection' && payload.meta?.aiParticipant).recordId
    await stopsApp('AI voice pushes against', ['connection', 'update-meaning', voice, '--idea', h.idea, '--polarity', 'pushesAgainst'])
    await world.close()
    record('profile', world.dump())
  },
}]
