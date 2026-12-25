import { created, harbour, importHarbour, openApp, openTerminal } from '../lib/cli-mcp.mjs'
import { made, on, openBatches } from '../lib/commands-gaps.mjs'

async function routes(world, record) {
  await openApp(world)
  const h = await importHarbour(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const scope = ['--idea', h.idea]
  const { inside, cards } = openBatches(world, record, terminal, h.idea)
  const drive = async (where, y) => {
    const [a, b, c, d, talk, note] = await cards(`${where}, cards`, ['askAi', 3000, y, { body: 'A' }], ['askAi', 3600, y, { body: 'B' }], ['askAi', 4200, y, { body: 'C' }], ['askAi', 4800, y, { body: 'D' }], ['conversation', 5400, y, { topic: 'Talk' }], ['note', 6000, y, { body: 'Note' }])
    const connect = (name, from, to, ...meaning) => terminal.tryThenApply(`${where}, ${name}`, ['connection', 'create', from, to, ...scope, ...meaning])
    if (where === 'open') await connect('a question with an answer to a new one', h.ask, a)
    const first = terminal.revision
    const made1 = await connect('a new question to another', a, b, '--strength', 'weak', '--polarity', 'pushesAgainst', '--reason', ' It holds up the plan ')
    const after = terminal.revision
    await terminal.change(`${where}, the same command again`, ['connection', 'create', a, b, ...scope, '--strength', 'weak', '--polarity', 'pushesAgainst', '--reason', ' It holds up the plan '], { revision: first })
    terminal.revision = after
    await connect('the same pair again', a, b)
    await connect('its empty answer to a third', a, c)
    await connect('a talk to a question', talk, d)
    await connect('a question to a talk', d, talk)
    await connect('a note first, then a note as target', b, note)
    const answer = made1.result.commandResults[0].resultCardId
    await terminal.change(`${where}, look at the new answer`, ['card', 'layer', 'front', answer, ...scope])
    await terminal.read(`${where}, neighbors of the new answer`, ['graph', 'neighbors', answer, ...scope])
    await terminal.read(`${where}, inspect the new answer`, ['result', 'inspect', answer, ...scope])
    await terminal.change(`${where}, words of the routed line`, ['connection', 'update-meaning', made1.result.commandResults[0].connectionIds.at(-1), ...scope, '--clear-reason'])
    await inside(`${where}, a chain made in one go`, [
      ['card.create', { kind: 'askAi', body: 'One', position: { x: 3000, y: y + 1200 } }],
      ['card.create', { kind: 'askAi', body: 'Two', position: { x: 3600, y: y + 1200 } }],
      ['card.create', { kind: 'askAi', body: 'Three', position: { x: 4200, y: y + 1200 } }],
      ['connection.create', { from: made(0), to: made(1), reason: 'Next' }],
      ['connection.create', { from: made(1), to: made(2), strength: 'weak', polarity: 'pushesAgainst' }],
      ['connection.create', { from: made(0), to: made(2) }],
    ])
    await inside(`${where}, two routes of old questions`, [['connection.create', { from: on(b), to: on(c), reason: 'x' }], ['connection.create', { from: on(c), to: on(d) }]])
    await inside(`${where}, a route and its question gone`, [['connection.create', { from: on(d), to: on(a) }], ['card.delete', { cardId: b }]])
    await terminal.change(`${where}, the made answer gone`, ['card', 'delete', answer, ...scope])
    await terminal.change(`${where}, connect again after that`, ['connection', 'create', a, c, ...scope])
  }
  await drive('open', 0)
  await world.settle()
  record('board', await world.screen())
  await terminal.read('changes', ['changes', 'list', '--limit', '200'])
  await world.close()
  await terminal.status('closed')
  await drive('closed', 4000)
  record('profile', world.dump())
  await openApp(world)
  record('board after opening again', await world.screen())
}

const said = (id, speakerKind, speakerName, text, more = {}) => ({ id, speakerKind, speakerName, text, ...more })
const rich = (document) => {
  const { board } = structuredClone(document)
  const stamp = board.updatedAt
  const place = (id, x) => ({ id, kind: 'result', blocks: [], position: { x, y: 600 }, size: { width: 300, height: 200 } })
  board.cards.push(place('talk-result', 800), place('third-result', 1200))
  board.connections.push({ id: 'wire-talk', from: { cardId: 'talk' }, to: { cardId: 'talk-result' }, strength: 'strong', polarity: 'helps', role: 'feeds' })
  board.outputs.push(
    { id: 'talk-output', resultCardId: 'talk-result', chosenVersionId: 'talk-2', versions: [
      { id: 'talk-1', number: 1, text: '', createdAt: stamp, fromRunId: 'run-1', transcript: [said('t1', 'participant', 'Crane', 'Crane first.', { participantCardId: 'ask', turnNumber: 1 }), said('t2', 'user', 'You', 'Why?')] },
      { id: 'talk-2', number: 2, text: '', createdAt: stamp, fromRunId: 'run-2', transcript: [], followUpThread: { collapsed: true, messages: [{ id: 'talk-follow', role: 'user', text: 'More', createdAt: stamp, status: 'complete' }] } },
    ] },
    { id: 'third-output', resultCardId: 'third-result', chosenVersionId: 'third-1', versions: [{ id: 'third-1', number: 1, text: 'Third.', createdAt: stamp, fromRunId: 'run-3' }] },
  )
  board.highlights.push({ id: 'mark-third', cardId: 'picture', tagId: 'tag', text: 'With', occurrence: 0, createdAt: stamp })
  return { ...document, board }
}

async function answers(world, record) {
  await openApp(world)
  const h = await importHarbour(world, rich(harbour))
  const card = (id) => h.records.find(({ kind, recordId }) => kind === 'card' && recordId.endsWith(id))?.recordId
  const outputs = h.records.filter(({ kind }) => kind === 'output')
  record('outputs', outputs.map(({ recordId, ordinal, payload }) => ({ recordId, ordinal, payload })))
  const versions = h.records.filter(({ kind }) => kind === 'output-version')
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const { inside } = openBatches(world, record, terminal, h.idea)
  const output = (text) => outputs.find(({ recordId }) => versions.some((version) => version.parentId === recordId && test(version, text)))
  const test = ({ payload }, text) => (text === 'talk' ? payload.transcript?.present : payload.text === text)
  const talk = output('talk')
  const plan = output('Build the berths first.')
  const third = output('Third.')
  record('found', { talk: talk?.recordId, plan: plan?.recordId, third: third?.recordId, card: card('talk-result') })
  const of = (parent) => versions.filter(({ parentId }) => parentId === parent.recordId).sort((a, b) => a.payload.number - b.payload.number).map(({ recordId }) => recordId)
  const choose = (parent, place) => ['output.choose-version', { outputId: parent.recordId, versionId: of(parent)[place] }]
  const accept = (parent, place, accepted) => ['output.set-accepted', { outputId: parent.recordId, versionId: of(parent)[place], accepted }]
  await inside('chosen twice', [choose(plan, 0), choose(plan, 2)])
  await inside('chosen there and back', [choose(plan, 0), choose(plan, 2)])
  await inside('accepted and taken back', [accept(plan, 0, true), accept(plan, 0, false)])
  await inside('accepted on two answers', [accept(plan, 0, true), accept(talk, 0, true), choose(talk, 0)])
  await inside('accept a version of another answer', [['output.set-accepted', { outputId: plan.recordId, versionId: of(talk)[0], accepted: true }]])
  await inside('inspected then chosen and deleted', [choose(plan, 1), ['card.delete', { cardId: plan.payload.resultCardId }]])
  await terminal.read('talk answer', ['result', 'inspect', talk.payload.resultCardId, '--idea', h.idea])
  await inside('talk answer deleted', [['card.delete', { cardId: talk.payload.resultCardId }]])
  await inside('marked card deleted', [['card.delete', { cardId: h.picture }]])
  await inside('group with a member deleted', [['card.delete', { cardId: h.group }]])
  await terminal.status('before the records')
  await terminal.read('records left', ['graph', 'query', '--idea', h.idea, '--limit', '200'])
  await world.settle()
  record('board', await world.screen())
  await world.close()
  await terminal.status('closed')
  await inside('closed, first answer deleted', [['card.delete', { cardId: plan.payload.resultCardId }]])
  await inside('closed, last answer deleted', [['card.delete', { cardId: third.payload.resultCardId }]])
  record('profile', world.dump())
}

async function groups(world, record) {
  await openApp(world)
  const h = await importHarbour(world)
  const terminal = openTerminal(world, record)
  await terminal.status('status')
  const { inside, cards } = openBatches(world, record, terminal, h.idea)
  const scope = ['--idea', h.idea]
  const drive = async (where, y) => {
    const [far, between, near, loose] = await cards(`${where}, cards`, ['note', 0, y + 3000, { body: 'Far' }], ['note', 40, y + 1200, { body: 'Between' }], ['note', 40, y + 80, { body: 'Under the group' }], ['note', 4000, y, { body: 'Loose' }])
    await inside(`${where}, a group over a note`, [['card.create', { kind: 'group', groupTitle: 'Over', position: { x: 0, y } }]])
    const group = created((await inside(`${where}, a group on its own`, [['card.create', { kind: 'group', groupTitle: 'Alone', position: { x: 0, y: y + 800 } }]])).result)
    await terminal.change(`${where}, add two, the first takes in the second`, ['group', 'add', group, far, between, ...scope])
    await terminal.read(`${where}, members`, ['graph', 'query', ...scope, '--kind', 'card', '--limit', '200', '--projection', 'groupId', '--projection', 'position', '--projection', 'size'])
    await terminal.change(`${where}, remove both`, ['group', 'remove', far, between, ...scope])
    await inside(`${where}, made, filled and coloured in one go`, [
      ['card.create', { kind: 'group', groupTitle: 'New', position: { x: 3000, y: y + 5000 } }],
      ['card.create', { kind: 'note', body: 'In it', position: { x: 5000, y: y + 5000 } }],
      ['group.membership.set', { card: made(1), group: made(0) }],
      ['card.set-identity', { card: made(0), identity: { preset: 'sky', fill: 'body' } }],
      ['cards.reorder-layer', { cards: [made(1)], direction: 'back' }],
      ['cards.arrange', { frames: [{ card: made(0), position: { x: 3000, y: y + 5100 } }] }],
    ])
    await inside(`${where}, a group over a note that is then deleted`, [
      ['card.create', { kind: 'note', body: 'Short life', position: { x: 7040, y: y + 80 } }],
      ['card.create', { kind: 'group', groupTitle: 'Over it', position: { x: 7000, y } }],
      ['card.delete', { cardId: loose }],
    ])
    await inside(`${where}, a group made over a note, the note deleted`, [
      ['card.create', { kind: 'group', groupTitle: 'Late', position: { x: 0, y: y + 2900 } }],
      ['card.delete', { cardId: far }],
    ])
    await inside(`${where}, edits and a delete that move the order`, [
      ['card.update-content', { cardId: between, body: 'Between, edited' }],
      ['card.create', { kind: 'title', position: { x: 9000, y } }],
      ['card.delete', { cardId: near }],
      ['connection.create', { from: on(between), to: on(h.ask) }],
    ])
    const [wireless] = await cards(`${where}, one more`, ['askAi', 9600, y, { body: 'Ask' }])
    const line = (await inside(`${where}, a line`, [['connection.create', { from: on(between), to: on(wireless) }]])).result.commandResults[0].connectionIds[0]
    await inside(`${where}, line changed twice`, [['connection.update-meaning', { connectionId: line, strength: 'weak' }], ['connection.update-meaning', { connectionId: line, reason: 'Second', polarity: 'pushesAgainst' }]])
    await inside(`${where}, line changed and changed back`, [['connection.update-meaning', { connectionId: line, reason: 'Third' }], ['connection.update-meaning', { connectionId: line, reason: 'Second' }]])
    await inside(`${where}, line changed and deleted`, [['connection.update-meaning', { connectionId: line, reason: null }], ['connection.delete', { connectionId: line }]])
  }
  await drive('open', 10_000)
  await world.settle()
  record('board', await world.screen())
  await world.close()
  await terminal.status('closed')
  await drive('closed', 30_000)
  const group = (y) => ['card.create', { kind: 'group', groupTitle: 'G', position: { x: 0, y } }]
  const note = (y) => ['card.create', { kind: 'note', body: 'N', position: { x: 5000, y } }]
  const steps = {
    join: ['group.membership.set', { card: made(1), group: made(0) }], 'colour group': ['card.set-identity', { card: made(0), identity: { preset: 'sky', fill: 'body' } }], 'colour note': ['card.set-identity', { card: made(1), identity: { preset: 'mint', fill: 'soft' } }],
    layer: ['cards.reorder-layer', { cards: [made(1)], direction: 'back' }], 'move group': ['cards.arrange', { frames: [{ card: made(0), position: { x: 0, y: 40_000 } }] }], 'move note': ['cards.arrange', { frames: [{ card: made(1), position: { x: 6000, y: 40_000 } }] }],
  }
  let y = 50_000
  for (const list of [[], ['join'], ['colour group'], ['colour note'], ['layer'], ['move group'], ['move note'], ['join', 'colour note'], ['join', 'colour group'], ['join', 'layer'], ['join', 'move group'], ['colour note', 'move note'], ['colour note', 'layer'], ['move note', 'colour note'], ['colour note', 'join']]) {
    y += 1000
    await inside(`closed, new group and note, ${list.join(' then ') || 'nothing more'}`, [group(y), note(y), ...list.map((step) => steps[step])])
  }
  for (const step of ['colour group', 'move group']) await inside(`closed, new note alone, ${step}`, [note(80_000), steps[step]])
  record('profile', world.dump())
}

export default [
  { id: 'commands-routed-lines', area: 'cli-mcp', run: routes },
  { id: 'commands-answers', area: 'cli-mcp', run: answers },
  { id: 'commands-groups-in-batches', area: 'cli-mcp', run: groups },
]
