import { MODS, created, openApp, openTerminal } from '../lib/cli-mcp.mjs'
import { made as byCommand, modDocument, on, openBatches } from '../lib/commands-gaps.mjs'

const LISTS = { filter: 'lanes', select: 'options', radar: 'axes', matrix: 'rows' }
const listOf = (kind) => LISTS[kind] ?? 'items'
const calmer = (kind, state) => {
  const next = structuredClone(state)
  if (kind === 'pad') next.v = { x: 10, y: 20 }
  else if (kind === 'select') next.picked = 0
  else if (kind === 'order') next.perm = [0, 1, 2]
  else if (kind === 'matrix') next.cells = [[2, 2], [0, 1]]
  else if (kind === 'mixer') [next.items[0].v, next.items[1].v] = [30, 70]
  else if (kind === 'filter') Object.assign(next.lanes[0], { mode: 'between', lo: 50, hi: 100 })
  else if (kind === 'count') next.items[0].n = 1
  else if (kind === 'switch') next.items[0].on = false
  else next[listOf(kind)][0].v = 0
  return next
}
const wider = (kind, state) => {
  const next = structuredClone(state)
  if (kind === 'pad') { next.axes.x.label = 'NEWNESS'; return next }
  const list = next[listOf(kind)]
  const { id, ...last } = list.at(-1)
  list.push({ ...last, label: 'EXTRA', ...(kind === 'mixer' ? { v: 0 } : {}) })
  if (kind === 'matrix') next.cells.push([1, 1])
  if (kind === 'order') next.perm.push(3)
  return next
}
const narrower = (kind, state) => {
  const next = structuredClone(state)
  if (kind === 'pad') { [next.axes.x, next.axes.y] = [next.axes.y, next.axes.x]; return next }
  if (kind === 'matrix') next.cells.shift()
  if (kind === 'order') next.perm = next.perm.filter((place) => place).map((place) => place - 1)
  if (kind === 'mixer') next.items[1].v += next.items[0].v
  if (kind === 'select') next.picked = 0
  next[listOf(kind)].shift()
  return next
}
const withoutIds = (state) => JSON.parse(JSON.stringify(state, (key, value) => (key === 'id' ? undefined : value)))

async function everyKind(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  await terminal.status('status')
  const scope = ['--idea', idea]
  const ask = created(await terminal.must('ask', ['card', 'create', ...scope, '--kind', 'askAi', '--x', '0', '--y', '-900', '--body', 'Ask']))
  const talk = created(await terminal.must('talk', ['card', 'create', ...scope, '--kind', 'conversation', '--x', '600', '--y', '-900', '--topic', 'Talk']))
  const kinds = Object.entries(MODS)
  const drive = async (where, list, row) => {
    for (const [index, [kind, spec]] of list.entries()) {
      const name = `${where}, ${kind}`
      const template = `${where}-${kind}`
      const templateSpec = ['mod', 'template']
      await terminal.change(`${name}, template`, [...templateSpec, 'create', template, '--spec', JSON.stringify(spec)])
      const stamped = created(await terminal.must(`${name}, stamp`, ['mod', 'stamp', template, '--template-version', '1', ...scope, '--x', String(index * 500), '--y', String(row)]))
      const inspect = async (step) => (await terminal.read(`${name}, ${step}`, ['mod', 'inspect', stamped, ...scope]))?.result?.spec
      const first = await inspect('stamped')
      const configure = (step, next, options) => terminal.change(`${name}, ${step}`, ['mod', 'configure', stamped, ...scope, '--spec', '-'], { input: JSON.stringify(next), ...options })
      await configure('values changed', { ...first, title: `${kind} calmer`, state: calmer(kind, first.state) })
      const second = await inspect('after values changed')
      const base = terminal.revision
      const more = { ...second, treatment: 'Follow it.', state: wider(kind, second.state) }
      await configure('one part more', more)
      const last = terminal.revision
      await configure('one part more, sent again', more, { revision: base })
      terminal.revision = last
      const third = await inspect('after one part more')
      await configure('parts without ids', { ...third, title: `${kind} unnamed`, state: withoutIds(third.state) })
      await configure('one part less or swapped', { ...third, title: `${kind} smaller`, state: narrower(kind, third.state) })
      await configure('a wrong kind', { ...MODS[kind === 'switch' ? 'dial' : 'switch'] })
      await terminal.change(`${name}, identity`, ['card', 'identity', stamped, ...scope, '--identity', 'charcoal', '--fill', 'body'])
      await terminal.change(`${name}, identity again`, ['card', 'identity', stamped, ...scope, '--identity', 'charcoal', '--fill', 'body'])
      const wired = await terminal.change(`${name}, connect`, ['mod', 'connect', stamped, index % 2 ? ask : talk, ...scope, '--strength', 'weak'])
      if (index === 0 && wired.ok) {
        const wire = wired.result.commandResults[0].connectionIds[0]
        const meaning = (step, ...args) => terminal.change(`${name}, wire ${step}`, ['connection', 'update-meaning', wire, ...scope, ...args])
        await meaning('stronger', '--strength', 'strong')
        await meaning('with a reason', '--reason', 'No')
        await meaning('cleared', '--clear-reason')
        await meaning('against', '--polarity', 'pushesAgainst')
        await meaning('helps', '--polarity', 'helps')
        await meaning('group mode', '--group-mode', 'full')
        for (const [step, args] of Object.entries({ 'mod to ask with a reason': [stamped, ask, '--reason', 'Because'], 'mod to ask against': [stamped, ask, '--polarity', 'pushesAgainst'], 'ask to mod': [ask, stamped], 'mod to ask': [stamped, ask] })) {
          await terminal.change(`${name}, ${step}`, ['connection', 'create', ...args, ...scope])
        }
      }
      await inspect('at the end')
      await world.advance()
      await terminal.change(`${name}, template changed`, [...templateSpec, 'configure', template, '--template-version', '1', '--spec', JSON.stringify({ ...spec, title: `${kind} two`, state: wider(kind, spec.state) })])
      await terminal.read(`${name}, template after the change`, [...templateSpec, 'inspect', template])
      await terminal.change(`${name}, stamp the change`, ['mod', 'stamp', template, '--template-version', '2', ...scope, '--x', String(index * 500), '--y', String(row + 500), '--connect-to', ask])
      const now = await inspect('after its template changed')
      await configure('changed after its template', { ...now, title: `${kind} last` })
    }
  }
  await drive('open', kinds, 0)
  await world.settle()
  record('board', await world.screen())
  await world.close()
  await terminal.status('closed')
  await drive('closed', kinds.filter(([kind]) => kind === 'pad'), 1500)
  await terminal.change('last template deleted', ['mod', 'template', 'delete', 'closed-pad', '--template-version', '2'])
  record('profile', world.dump())
  await openApp(world)
  record('board after opening again', await world.screen())
}

async function inBatches(world, record) {
  await openApp(world)
  const terminal = openTerminal(world, record)
  const idea = (await terminal.read('ideas', ['idea', 'list'])).result.items[0].recordId
  await terminal.status('status')
  const { send, inside, cards } = openBatches(world, record, terminal, idea)
  const [ask, note] = await cards('cards', ['askAi', 0, -900, { body: 'Ask' }], ['note', 600, -900, { body: 'Note' }])
  await send('two templates', [['mod-template.create', { templateId: 'one', mod: modDocument('switch', 'one') }], ['mod-template.create', { templateId: 'two', mod: modDocument('dial', 'two') }]])
  await send('template taken twice', [['mod-template.create', { templateId: 'one', mod: modDocument('switch', 'other') }]])
  await world.advance()
  await send('template changed twice', [
    ['mod-template.update', { templateId: 'two', expectedTemplateVersion: 1, mod: modDocument('dial', 'two', { title: 'TWO' }) }],
    ['mod-template.update', { templateId: 'two', expectedTemplateVersion: 2, mod: modDocument('dial', 'two', { title: 'THREE' }) }],
  ])
  await send('template made and changed', [
    ['mod-template.create', { templateId: 'three', mod: modDocument('pad', 'three') }],
    ['mod-template.update', { templateId: 'three', expectedTemplateVersion: 1, mod: modDocument('pad', 'three', { title: 'CHANGED' }) }],
  ])
  await world.advance()
  await send('template changed and deleted', [
    ['mod-template.update', { templateId: 'three', expectedTemplateVersion: 2, mod: modDocument('pad', 'three', { title: 'GONE' }) }],
    ['mod-template.delete', { templateId: 'three', expectedTemplateVersion: 3 }],
  ])
  await send('template made and deleted', [
    ['mod-template.create', { templateId: 'four', mod: modDocument('order', 'four') }],
    ['mod-template.delete', { templateId: 'four', expectedTemplateVersion: 1 }],
  ])
  await terminal.read('templates', ['mod', 'template', 'list'])
  const position = (x) => ({ x, y: 0 })
  const made = await inside('mods made, stamped, wired', [
    ['mod-instance.create', { mod: modDocument('radar', 'direct'), position: position(0) }],
    ['mod-instance.stamp', { templateId: 'two', expectedTemplateVersion: 3, position: position(500) }],
    ['connection.create', { from: byCommand(0), to: on(ask), polarity: 'helps' }],
    ['connection.create', { from: byCommand(1), to: on(ask), strength: 'weak' }],
    ['card.set-identity', { card: byCommand(1), identity: { preset: 'mint', fill: 'soft' } }],
  ])
  const direct = (await inside('a mod', [['mod-instance.create', { mod: modDocument('radar', 'plain'), position: position(1000) }]])).result.commandResults[0].cardId
  const stamped = (await inside('a stamp', [['mod-instance.stamp', { templateId: 'two', expectedTemplateVersion: 3, position: position(1500) }]])).result.commandResults[0]
  const radar = (more) => ({ cardId: direct, mod: modDocument('radar', 'plain', more) })
  await inside('configured twice', [['mod-instance.configure', radar({ title: 'FIRST' })], ['mod-instance.configure', radar({ title: 'SECOND' })]])
  await inside('configured and moved', [['mod-instance.configure', radar({ title: 'MOVED' })], ['cards.arrange', { frames: [{ card: on(direct), position: position(1100) }] }]])
  await inside('restyled then configured', [['card.set-identity', { card: on(direct), identity: { preset: 'red', fill: 'soft' } }], ['mod-instance.configure', radar({ title: 'STYLED' })]])
  await inside('body on a mod', [['card.update-content', { cardId: direct, body: 'x' }]])
  await inside('two unlike ids', [['mod-instance.configure', { cardId: direct, mod: modDocument('radar', 'unlike') }]])
  await inside('part ids of another mod', [['mod-instance.configure', { cardId: direct, mod: modDocument('radar', 'direct') }]])
  await inside('part ids already used', [['mod-instance.create', { mod: modDocument('radar', 'plain'), position: position(3000) }]])
  await inside('stamp configured with template ids', [['mod-instance.configure', { cardId: stamped.cardId, mod: modDocument('dial', 'two') }]])
  await inside('a note configured', [['mod-instance.configure', { cardId: note, mod: modDocument('dial', 'n') }]])
  await inside('a note deleted as a mod', [['mod-instance.delete', { cardId: note }]])
  await inside('configured then deleted', [['mod-instance.configure', radar({ title: 'LAST' })], ['mod-instance.delete', { cardId: direct }]])
  await inside('stamp deleted as a card', [['card.delete', { cardId: stamped.cardId }]])
  record('made', made.ok)
  await terminal.read('changes', ['changes', 'list', '--limit', '200'])
  await world.settle()
  record('board', await world.screen())
  await world.close()
  await terminal.status('closed')
  await inside('closed, stamp and wire', [['mod-instance.stamp', { templateId: 'one', expectedTemplateVersion: 1, position: position(2000) }], ['connection.create', { from: byCommand(0), to: on(ask) }]])
  const mint = ['card.set-identity', { card: byCommand(0), identity: { preset: 'mint', fill: 'soft' } }]
  const stampAt = (x) => ['mod-instance.stamp', { templateId: 'one', expectedTemplateVersion: 1, position: position(x) }]
  const modAt = (x) => ['mod-instance.create', { mod: modDocument('dial', `at-${x}`), position: position(x) }]
  const move = (x) => ['cards.arrange', { frames: [{ card: byCommand(0), position: position(x) }] }]
  const front = ['cards.reorder-layer', { cards: [byCommand(0)], direction: 'back' }]
  for (const [name, commands] of Object.entries({
    'stamp and colour': [stampAt(2500), mint], 'mod and colour': [modAt(3000), mint], 'stamp and move': [stampAt(3500), move(3600)], 'mod and move': [modAt(4000), move(4100)], 'stamp and send back': [stampAt(4500), front],
    'two mods': [modAt(5000), modAt(5500)], 'mod wired twice': [modAt(6000), ['connection.create', { from: byCommand(0), to: on(ask) }], ['connection.create', { from: byCommand(0), to: on(ask), strength: 'weak' }]],
  })) await inside(`closed, ${name}`, commands)
  record('profile', world.dump())
}

export default [
  { id: 'commands-stamped-mods', area: 'cli-mcp', run: everyKind },
  { id: 'commands-mod-batches', area: 'cli-mcp', run: inBatches },
]
