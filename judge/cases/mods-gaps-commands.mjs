import { MODS, created, openApp, openTerminal, pool, view } from '../lib/cli-mcp.mjs'

const clone = (value) => JSON.parse(JSON.stringify(value))
const but = (kind, change) => {
  const spec = clone(MODS[kind])
  return change(spec.state, spec) ?? spec
}
const bad = {
  'spec is a list': [],
  'spec is a word': 'word',
  'version two': but('dial', (state, spec) => { spec.version = 2 }),
  'unknown identity': but('dial', (state, spec) => { spec.identity = 'teal-ish' }),
  'blank title': but('dial', (state, spec) => { spec.title = '  ' }),
  'guide is a number': but('dial', (state, spec) => { spec.treatment = 4 }),
  'extra key': but('dial', (state, spec) => { spec.accent = '#fff' }),
  'missing state': but('dial', (state, spec) => { delete spec.state }),
  'state is a list': but('dial', (state, spec) => { spec.state = [] }),
  'no parts': but('slider', (state) => { state.items = [] }),
  'too many parts': but('switch', (state) => { state.items = Array.from({ length: 13 }, (_, index) => ({ label: `S${index}`, on: true, frame: '' })) }),
  'parts are not a list': but('switch', (state) => { state.items = { 0: 'x' } }),
  'part is a word': but('switch', (state) => { state.items = ['x', 'y'] }),
  'part with an id at creation': but('switch', (state) => { state.items[0].id = 'mine' }),
  'blank label': but('switch', (state) => { state.items[0].label = ' ' }),
  'label is a number': but('switch', (state) => { state.items[0].label = 7 }),
  'one stop': but('slider', (state) => { state.steps = 1; state.stops = ['a', 'b'] }),
  'eleven stops': but('slider', (state) => { state.steps = 11 }),
  'half a stop': but('slider', (state) => { state.steps = 2.5 }),
  'stops without steps': but('slider', (state) => { state.stops = ['a'] }),
  'value is text': but('slider', (state) => { state.items[0].v = '50' }),
  'count mode': but('count', (state) => { state.mode = 'share' }),
  'count off scale': but('count', (state) => { state.steps = 0 }),
  'count part of one': but('count', (state) => { state.items[0].n = 1.5 }),
  'pad without y': but('pad', (state) => { delete state.axes.y }),
  'pad own axis steps': but('pad', (state) => { state.axes.x.steps = 4 }),
  'select picks half': but('select', (state) => { state.picked = 0.5 }),
  'order short ranking': but('order', (state) => { state.perm = [0, 1] }),
  'order rank outside': but('order', (state) => { state.perm = [0, 1, 3] }),
  'filter mode': but('filter', (state) => { state.lanes[0].mode = 'around' }),
  'filter turned round': but('filter', (state) => { state.lanes[0].lo = 100; state.lanes[0].hi = 0 }),
  'filter low end': but('filter', (state) => { state.lanes[1].lo = 50 }),
  'filter between too narrow': but('filter', (state) => { state.lanes[0].lo = 50; state.lanes[0].hi = 75 }),
  'filter smooth too narrow': but('filter', (state) => { state.steps = 0; state.stops = []; state.lanes[0].lo = 50; state.lanes[0].hi = 54 }),
  'mixer over': but('mixer', (state) => { state.items[0].v = 61 }),
  'radar prompt is a number': but('radar', (state) => { state.axes[0].frame = 3 }),
  'matrix six levels': but('matrix', (state) => { state.steps = 6 }),
  'matrix too few names': but('matrix', (state) => { state.stepNames = ['no', 'yes'] }),
  'matrix too few rows': but('matrix', (state) => { state.cells = [[0, 1]] }),
  'matrix short row': but('matrix', (state) => { state.cells = [[0], [1, 2]] }),
  'matrix half cell': but('matrix', (state) => { state.cells[0][0] = 0.5 }),
}
const partsOf = ({ kind, state }) => ({
  select: () => state.options, filter: () => state.lanes, radar: () => state.axes, pad: () => [state.axes.x, state.axes.y], matrix: () => [...state.rows, ...state.cols],
}[kind] ?? (() => state.items))()

const grow = {
  slider: (state) => { state.items.reverse(); state.items.unshift({ label: 'NEW', v: 12.5, frame: 'New is {value}' }) },
  dial: (state) => { state.steps = 0; state.stops = []; state.items.push({ label: 'NEW', v: 33.3, frame: '' }) },
  count: (state) => { state.mode = 'percent'; state.steps = 10; state.items[0].n = 7; state.items.unshift({ label: 'NEW', n: 10, frame: '' }) },
  switch: (state) => { state.items = [{ label: 'NEW', on: false, frame: '' }, state.items[1]] },
  pad: (state) => { state.steps = 5; state.v = { x: 100, y: 0 }; delete state.axes.x.id; delete state.axes.y.id; state.axes.x.label = 'NEW' },
  select: (state) => { state.options = [state.options[1], { label: 'NEW', frame: 'Pick new.' }, state.options[0]]; state.picked = 1 },
  order: (state) => { state.items.push({ label: 'NEW', frame: 'New one;' }); state.perm = [3, 1, 0, 2]; state.frame = 'First {value}!' },
  filter: (state) => { state.lanes.unshift({ label: 'NEW', mode: 'at-least', lo: 50, hi: 100, frame: '' }) },
  mixer: (state) => { state.items = [{ label: 'NEW', v: 15, frame: '' }, { ...state.items[1], v: 25 }, { ...state.items[0], v: 60 }]; state.frame = '' },
  radar: (state) => { state.steps = 4; state.axes = [state.axes[2], { label: 'NEW', v: 75, frame: 'new {value}' }, state.axes[0]] },
  matrix: (state) => { state.cols.push({ label: 'NEW' }); state.rows.reverse(); state.cells = [[2, 0, 1], [0, 1, 2]]; state.stepNames = ['', '', ''] },
}

export default [{
  id: 'mods-command-specs', area: 'board',
  async run(world, record) {
    await openApp(world)
    const idea = JSON.parse((await world.cli(['idea', 'list'])).stdout).result.items[0].recordId
    const terminal = openTerminal(world, record)
    await terminal.status('start')
    const scope = ['--idea', idea]
    const refuse = async (kind, tries) => {
      const seen = {}
      const { revision } = terminal
      await pool(Object.entries(tries), 6, async ([name, [args, spec]]) => {
        const { stdoutDigest, ...reply } = view(world, await world.cli([...args, ...scope, '--spec', '-', '--expected-revision', String(revision), '--dry-run'], { input: JSON.stringify(spec) }))
        delete reply.json?.requestId
        seen[name] = reply
      })
      for (const name of Object.keys(tries)) record(`${kind}: ${name}`, seen[name])
    }
    const place = ['mod', 'create', '--x', '0', '--y', '0']
    await refuse('refused', Object.fromEntries(Object.entries(bad).map(([name, spec]) => [name, [place, spec]])))
    for (const [kind, spec] of Object.entries(MODS)) {
      const id = created((await terminal.change(`create ${kind}`, [...place, ...scope, '--spec', '-'], { input: JSON.stringify(spec) })).result)
      const inspected = async (name) => clone((await terminal.read(`${name} ${kind}`, ['mod', 'inspect', id, ...scope])).result.spec)
      const now = await inspected('made')
      const other = (change) => { const next = clone(now); change(partsOf(next)); return [['mod', 'configure', id], next] }
      await refuse(kind, {
        'foreign id': other((parts) => { parts[0].id = 'part-of-another-mod' }),
        'blank id': other((parts) => { parts[0].id = ' ' }),
        ...(partsOf(now).length < 2 ? {} : {
          'same id twice': other((parts) => { parts[1].id = parts[0].id }),
          'ids swapped': other((parts) => { [parts[0].id, parts.at(-1).id] = [parts.at(-1).id, parts[0].id] }),
        }),
      })
      const grown = clone(now)
      grow[kind](grown.state)
      await terminal.change(`grown ${kind}`, ['mod', 'configure', id, ...scope, '--spec', '-'], { input: JSON.stringify(grown) })
      await inspected('after')
    }
    await terminal.read('records', ['graph', 'query', ...scope, '--kind', 'mod-instance', '--limit', '100'])
  },
}]
