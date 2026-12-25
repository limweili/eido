import { importHarbour, openApp, openTerminal } from '../lib/cli-mcp.mjs'
import { on, openBatches } from '../lib/commands-gaps.mjs'

const steps = (h) => {
  return (card, n) => ({
    text: ['card.update-content', { cardId: card, body: `Text ${n}` }],
    look: ['card.set-identity', { card: on(card), identity: { preset: n === 1 ? 'mint' : 'red', fill: 'soft' } }],
    move: ['cards.arrange', { frames: [{ card: on(card), position: { x: 100 * n, y: 7000 } }] }],
    layer: ['cards.reorder-layer', { cards: [on(card)], direction: n === 1 ? 'back' : 'front' }],
    model: ['ask.set-model', { card: on(card), model: n === 1 ? 'openai/gpt-5.6-luna' : 'openai/other' }],
    wire: ['connection.create', { from: on(n === 1 ? h.note : h.picture), to: on(card) }],
    delete: ['card.delete', { cardId: card }],
  })
}
const KNOWN_REFUSED = ['look delete', 'move look', 'move delete', 'model look', 'model delete', 'layer look', 'layer delete']

async function chained(world, record) {
  await openApp(world)
  const h = await importHarbour(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const { inside, cards } = openBatches(world, record, terminal, h.idea)
  const step = steps(h)
  const names = Object.keys(step('x', 1))
  const pairs = names.flatMap((first) => names.map((second) => `${first} ${second}`)).filter((pair) => !pair.startsWith('delete'))
  const fine = pairs.filter((pair) => !KNOWN_REFUSED.includes(pair))
  const asks = async (name, list, y) => cards(name, ...list.map((pair, index) => ['askAi', index * 400, y, { body: pair }]))
  const one = async (where, y) => {
    for (const [part, list] of [fine.slice(0, 12), fine.slice(12, 24), fine.slice(24)].entries()) {
      const ids = await asks(`${where}, cards ${part}`, list, y + part * 400)
      for (const [index, pair] of list.entries()) {
        const [first, second] = pair.split(' ')
        await inside(`${where}, ${pair}`, [step(ids[index], 1)[first], step(ids[index], 2)[second]])
      }
    }
  }
  await one('open', 20_000)
  const ids = await asks('open, cards for one batch', ['a', 'b', 'c', 'd', 'e', 'f'], 26_000)
  await inside('open, six cards, one batch', ids.flatMap((id, index) => [step(id, 1).text, step(id, 1).look, step(id, 2).text, ...(index % 2 ? [step(id, 1).wire] : [])]))
  await terminal.read('open, changes', ['changes', 'list', '--limit', '200'])
  await world.settle()
  record('board', await world.screen())
  await world.close()
  await terminal.status('closed')
  const refused = await asks('closed, cards for refused pairs', KNOWN_REFUSED, 30_000)
  for (const [index, pair] of KNOWN_REFUSED.entries()) {
    const [first, second] = pair.split(' ')
    const list = [step(refused[index], 1)[first], step(refused[index], 2)[second]]
    await inside(`closed, ${pair}, dry run`, list, { dryRun: true })
    await inside(`closed, ${pair}`, list)
  }
  const again = await asks('closed, cards', ['text text', 'look text', 'text delete', 'wire delete'], 34_000)
  await inside('closed, four pairs in one batch', [step(again[0], 1).text, step(again[0], 2).text, step(again[1], 1).look, step(again[1], 2).text, step(again[2], 1).text, step(again[2], 1).delete, step(again[3], 1).wire, step(again[3], 1).delete])
  await openApp(world)
  await terminal.status('open again')
  await inside('look delete while open', [step(refused[0], 1).look, step(refused[0], 1).delete])
  await terminal.status('after look delete')
  record('board after look delete', await world.screen())
  await world.close()
  record('profile', world.dump())
}

export default [{ id: 'commands-chained-batches', area: 'cli-mcp', run: chained }]
