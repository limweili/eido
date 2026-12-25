import { DatabaseSync } from 'node:sqlite'
import { BLUE, RED, asset, boardFile, card, closeBoards, databaseOf, head, look, moreAction, onBoard, pick, readZip, richBoard, sha256, status as askStatus, writeInput, writeZip, AGENT, cliJson as askCli } from './storage.mjs'
import { until } from './world.mjs'

const AT = '2026-01-04T08:00:00.000Z'
const LATER = '2026-01-04T08:01:00.000Z'
export const WORKSPACE = '11111111-2222-4333-8444-555555555555'

export const wire = (id, from, to, more = {}) => ({ id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds', ...more })
const reply = (id, role, text, more = {}) => ({ id, role, text, createdAt: LATER, status: 'complete', ...more })
const source = (cardId, label, kind = 'note', more = {}) => ({ cardId, kind, label, hash: 'synthetic-hash', ...more })
const picture = (name) => ({ kind: 'image', name, mimeType: 'image/png', dataUrl: `data:image/png;base64,${RED.toString('base64')}` })

const topology = (cardId, more = {}) => ({ cardId, relation: 'feeds-strong', hop: 1, ...more })
const seen = { version: 1, sources: [source('note', 'Ferry'), source('lost-card', 'Gone')] }
const receipt = (parts) => ({ version: 2, seat: 'note', parts: parts.map((cardId) => ({ cardId, fingerprint: `print-${cardId}` })), sourceIds: parts })

const askRoom = {
  versions: [
    { id: 'inline-1', number: 1, createdAt: LATER, model: 'synthetic/model', sourceContext: seen, contextTopology: [topology('note'), topology('group', { relation: 'feeds-weak', hop: 2, groupMode: 'full' }), topology('lost-card')], messages: [
      { id: 'said-1', role: 'user', text: 'Which berth?', createdAt: AT },
      { id: 'said-2', role: 'speaker', text: 'The north berth.', model: 'synthetic/model', createdAt: LATER, participantId: 'wire:wire-note', noteId: 'note', noteTitle: 'Ferry', delivery: { checkpoint: 'one', historyHash: 'synthetic', seenThrough: 'said-1', receipt: receipt(['note', 'lost-card']) } },
      { id: 'said-3', role: 'speaker', text: 'Neither.', model: 'synthetic/second', createdAt: LATER, participantId: 'wire:lost-wire', noteId: 'lost-card', noteTitle: 'Gone', replyTo: { id: 'said-2', range: [4, 9] }, delivery: { checkpoint: 'two', historyHash: 'synthetic', receipt: { version: 1, text: 'An older receipt' } } },
      { id: 'said-4', role: 'speaker', text: 'Both.', model: 'synthetic/third', createdAt: LATER, participantId: 'own-1' },
    ] },
    { id: 'inline-2', number: 2, createdAt: LATER, model: 'synthetic/model', accepted: true, messages: [{ id: 'said-5', role: 'user', text: 'And then?', createdAt: AT }, { id: 'said-6', role: 'assistant', text: 'Then the crane.', model: 'synthetic/model', createdAt: LATER }] },
  ],
  activeVersionId: 'inline-1',
  standaloneParticipants: [{ id: 'own-1', model: 'synthetic/third' }],
  names: [{ card: true, owner: 'note', name: 'Captain' }, { card: true, owner: 'lost-card', name: 'Gone' }, { owner: 'own-1', name: 'Mate' }],
}

const oldRoom = {
  mode: 'debate',
  debateParticipants: [{ id: 'seat-1', noteId: 'second', model: 'synthetic/model' }, { id: 'seat-2', noteId: 'lost-card', model: 'synthetic/second' }, { id: 'seat-3', model: 'synthetic/third' }],
  answerVersions: [{ id: 'old-1', number: 1, text: 'An older answer.', prompt: 'An older question', model: 'synthetic/model', createdAt: LATER, sourceContext: seen, contextTopology: [topology('second')] }, { id: 'old-2', number: 2, text: 'No sources here.', model: 'synthetic/model', createdAt: LATER }],
  chosenAnswerVersionId: 'old-2',
  chatMessages: [{ id: 'chat-1', role: 'user', text: 'Hello', createdAt: AT }, { id: 'chat-2', role: 'assistant', text: 'Good day.', model: 'synthetic/model', createdAt: AT }],
  debateMessages: [{ id: 'talk-1', role: 'user', text: 'Argue.', createdAt: AT }, { id: 'talk-2', role: 'speaker', text: 'The quay wall wins.', noteId: 'second', noteTitle: 'Second', model: 'synthetic/model', createdAt: AT }],
}

export const NEW_MOD_USE = { modCardId: 'mod-switch', modVersion: 2, controlValues: { schema: 'mod-v2', kind: 'switch', state: { items: [{ id: 'switch-0', label: 'CITE SOURCES', on: true, frame: '' }] } }, appliedInstructions: ['Cite sources.'] }

const digestRun = {
  id: 'run-digest', startedAt: AT, finishedAt: LATER, askAiCardId: 'group', model: 'synthetic/model', kind: 'groupDigest', usedCardIds: ['note', 'second'], usedConnectionIds: [],
  modIds: [], appliedMods: [], compiledInstruction: 'Keep the dates.', producedVersionId: 'version-digest', status: 'done',
}

const chainRun = {
  id: 'run-chain', startedAt: AT, finishedAt: LATER, askAiCardId: 'ask', model: 'synthetic/model', provider: 'openrouter', kind: 'ask', usedCardIds: ['note', 'lost-card'], usedConnectionIds: ['wire-note', 'lost-wire'],
  usedGroupDigests: [{ groupCardId: 'group', versionId: 'version-digest', connectionId: 'wire-group' }],
  modIds: ['mod-slider', 'mod-switch'],
  appliedMods: [
    { modCardId: 'mod-slider', participantCardId: 'ask', controlValues: { 'slider-0': 5 }, appliedInstructions: ['Warmth: 5/10'] },
    { modCardId: 'mod-switch', controlValues: {}, appliedInstructions: [] },
  ],
  compiledInstruction: 'A chain with a digest.', producedVersionId: 'version-3', status: 'done', agentic: true,
  triggeredBy: { kind: 'agent', client: 'judge', sessionId: 'session-7' },
  aiAccessPhases: [{ routeClass: 'byok', policyRevision: null }, { routeClass: 'managed', policyRevision: 'policy-1' }, { routeClass: 'hosted-free', policyRevision: null }, { routeClass: 'hosted-paid', policyRevision: 'policy.2' }],
  contextBudget: { budgetTokens: 1000, estimatedTokens: 1400, finalTokens: 900, compactedCardIds: ['note'], droppedCardIds: ['second', 'lost-card'], mode: 'when-needed' },
  plan: { version: 1, rootCardId: 'ask', steps: [
    { id: 'step-1', kind: 'groupDigest', cardId: 'group', dependsOn: [], connectionId: 'wire-group' },
    { id: 'step-2', kind: 'ask', cardId: 'ask', dependsOn: ['step-1'], contextPolicy: { name: 'connected', version: 1 } },
  ] },
  toolSteps: [{ kind: 'search', detail: 'harbour opening' }, { kind: 'page', detail: 'https://example.com/harbour', title: 'Harbour' }],
}

const talkRun = {
  id: 'run-talk', startedAt: AT, finishedAt: LATER, askAiCardId: 'conversation', model: 'synthetic/model', kind: 'conversation', usedCardIds: ['ask'], usedConnectionIds: ['wire-speaker'],
  modIds: ['mod-dial'], appliedMods: [], compiledInstruction: 'Talk.', producedVersionId: 'version-talk', status: 'failed', errorMessage: 'The model stopped.',
  conversation: {
    settings: { topic: 'Berths or crane first', style: 'debate', turnsPerParticipant: 1 },
    participants: [{ cardId: 'ask', name: 'Planner', model: 'synthetic/model', role: 'Answer briefly.', participantMods: [{ cardId: 'mod-dial', label: 'DIAL', instructions: ['Detail: 4/10'] }] }, { cardId: 'lost-card', name: 'Gone', model: 'synthetic/second', role: '' }],
    sharedContext: [{ cardId: 'lost-card', label: 'Gone', text: 'Nothing left.' }], topLevelMods: [{ cardId: 'mod-pad', label: 'PAD', instructions: ['Warm.'] }],
    turns: [{ speakerName: 'Gone', participantCardId: 'lost-card', currentTurn: 1, totalTurns: 1, instruction: 'Speak.' }],
  },
}

export function historyEvents() {
  const lost = card('lost-card', 'note', 90, 1700, 'A Card that was deleted.', { title: 'Lost', assets: [asset('asset-lost', 'lost.png', BLUE, 32, 48)], meta: { cliWorkspaceId: WORKSPACE, planner: 'kept' } })
  const lostWire = wire('lost-wire', 'lost-card', 'ask', { from: { cardId: 'lost-card', blockId: 'block-lost-card' }, reason: 'It mattered' })
  const position = { x: 90, y: 1700 }
  const events = [
    ['card.created', { cardId: 'lost-card' }, { card: lost, sourceCardId: 'note' }],
    ['card.created', { cardId: 'note' }, { card: card('note', 'note', 0, 0, '') }],
    ['group.created', { cardId: 'group' }, { card: card('group', 'group', 0, 0, 'Harbour plan', { size: { width: 400, height: 300 } }), memberChanges: { note: { to: 'group' }, 'lost-card': { from: 'lost-group', to: 'group' }, second: {} } }],
    ['card.moved', { cardId: 'note' }, { moves: [{ cardId: 'note', from: { x: 0, y: 0 }, to: { x: 0, y: 60 }, nextGroupId: 'group' }, { cardId: 'lost-card', from: { x: 0, y: 0 }, to: position, previousGroupId: 'group' }] }],
    ['card.resized', { cardId: 'group' }, { from: { width: 400, height: 300 }, to: { width: 720, height: 620 } }],
    ['card.resized', { cardId: 'note' }, { to: { width: 300, height: 200 } }],
    ['cards.arranged', { cardId: 'note' }, { changes: [
      { cardId: 'note', before: { position: { x: 0, y: 60 }, size: { width: 300, height: 200 }, groupId: 'group' }, after: { position: { x: 0, y: 60 } } },
      { cardId: 'lost-card', before: { position }, after: { position: { x: 95, y: 1700 }, size: { width: 300, height: 200 }, groupId: 'lost-group' } },
    ] }],
    ['card.layer.changed', { cardId: 'note' }, { direction: 'front', changes: [{ cardId: 'note', to: 3 }, { cardId: 'lost-card', from: 1, to: 2 }] }],
    ['card.layer.changed', { cardId: 'second' }, { direction: 'back', changes: [{ cardId: 'second', from: 3, to: -1 }] }],
    ['card.content.edited', { cardId: 'note' }, { field: 'body', textLength: 52, contentSha256: 'a'.repeat(64) }],
    ['card.content.edited', { cardId: 'note' }, { field: 'title' }],
    ['card.content.edited', { cardId: 'group' }, { field: 'groupPrompt', textLength: 15 }],
    ['card.content.edited', { cardId: 'mod-slider' }, { field: 'modControl' }],
    ['card.content.edited', { cardId: 'conversation' }, { field: 'conversationSettings' }],
    ['card.content.edited', { cardId: 'ask' }, { field: 'model' }],
    ['card.content.edited', { cardId: 'ask' }, { field: 'identity' }],
    ['card.content.edited', { cardId: 'note' }, { field: 'assets', action: 'add', assetId: 'asset-red' }],
    ['card.content.edited', { cardId: 'lost-card' }, { field: 'assets', action: 'remove', assetId: 'asset-gone' }],
    ['group.members.changed', { cardId: 'group' }, { memberChanges: { second: { to: 'group' }, 'lost-card': { from: 'group' } } }],
    ['connection.created', { connectionId: 'lost-wire' }, { connection: lostWire }],
    ['connection.changed', { connectionId: 'wire-second' }, { before: wire('wire-second', 'second', 'ask'), after: wire('wire-second', 'second', 'ask', { strength: 'weak', polarity: 'pushesAgainst' }) }],
    ['connection.deleted', { connectionId: 'lost-wire' }, { connection: lostWire }],
    ['run.started', { runId: 'run-chain' }, { run: { ...chainRun, status: 'running', finishedAt: undefined } }],
    ['run.completed', { runId: 'run-chain' }, { run: chainRun }],
    ['run.started', { runId: 'run-talk' }, { run: { ...talkRun, status: 'running' }, message: 'Started.' }],
    ['run.failed', { runId: 'run-talk' }, { run: talkRun, message: 'The model stopped.' }],
    ['run.continued', { runId: 'run-talk' }, { run: { ...talkRun, status: 'running' } }],
    ['run.canceled', { runId: 'run-talk' }, { run: { ...talkRun, status: 'canceled' } }],
    ['group.compression.started', { cardId: 'group', runId: 'run-digest', versionId: 'version-digest' }, { run: { ...digestRun, status: 'running' } }],
    ['group.compression.failed', { cardId: 'group', runId: 'run-digest' }, { run: { ...digestRun, status: 'failed' }, message: 'No answer.' }],
    ['group.compression.canceled', { cardId: 'group', runId: 'run-digest', versionId: 'version-digest' }, { run: { ...digestRun, status: 'canceled' } }],
    ['group.compression.completed', { cardId: 'group', runId: 'run-digest', versionId: 'version-digest' }, { run: digestRun }],
    ['version.chosen', { versionId: 'version-3' }, { outputId: 'output', previousVersionId: 'version-2', nextVersionId: 'version-3' }],
    ['version.chosen', { versionId: 'version-1' }, { outputId: 'output', nextVersionId: 'version-1' }],
    ['version.acceptance.changed', { versionId: 'version-3' }, { outputId: 'output', from: false, to: true }],
    ['version.note.created', { versionId: 'version-3', cardId: 'note' }, { noteCardId: 'note', outputId: 'output', resultCardId: 'result', source: 'followup', sourceMessageId: 'follow-3', textLength: 9 }],
    ['version.note.created', { versionId: 'version-talk', cardId: 'lost-card' }, { noteCardId: 'lost-card', source: 'conversation', textLength: 0 }],
    ['followup.message.added', { versionId: 'version-3' }, { outputId: 'output', resultCardId: 'result', message: reply('follow-3', 'user', 'What of the note?', { inputs: [{ sourceId: 'note', title: 'Ferry', text: 'Harbour opens in spring.', fingerprint: 'synthetic', replaces: 'an-older-one', assets: [picture('red.png')] }] }) }],
    ['followup.message.finished', { versionId: 'version-3' }, { message: reply('follow-4', 'assistant', 'It says spring.', { provider: 'openrouter', model: 'synthetic/model' }) }],
    ['followup.thread.cleared', { versionId: 'version-1' }, { outputId: 'output', resultCardId: 'result', previousMessages: [reply('follow-old', 'user', 'An older question'), reply('follow-older', 'assistant', '', { status: 'failed' })] }],
    ['card.deleted', { cardId: 'lost-card' }, { card: lost, connections: [lostWire], memberIds: ['note', 'lost-card'], outputs: [{ id: 'lost-output', resultCardId: 'lost-card', chosenVersionId: 'lost-version', versions: [{ id: 'lost-version', number: 1, text: 'Gone too.', createdAt: LATER, fromRunId: 'lost-run', sourceContext: { version: 1, sources: [source('note', 'Ferry')] } }] }] }],
  ]
  return events.map(([type, ids, data], index) => ({
    id: `event-${index}`, at: new Date(Date.parse(AT) + index * 1000).toISOString(), type, ...ids, data: JSON.parse(JSON.stringify(data)),
    ...(index % 3 ? { actorId: 'person', seq: index } : { commitId: `commit-${index}`, clientTxnId: `txn-${index}` }),
  }))
}

export function fullBoard() {
  const board = richBoard()
  const by = Object.fromEntries(board.cards.map((item) => [item.id, item]))
  by.ask.meta = { askV3: askRoom, cliWorkspaceId: WORKSPACE }
  by.note.source = { url: 'https://example.com/harbour', title: 'Harbour', retrievedAt: AT }
  board.cards.push(card('old-ask', 'askAi', 760, 340, 'An older room', { model: 'synthetic/model', meta: { askV3: oldRoom } }))
  board.connections = [
    ...board.connections,
    wire('wire-block', 'note', 'ask', { from: { cardId: 'note', blockId: 'block-note' }, to: { cardId: 'ask', blockId: 'block-ask' } }),
    wire('wire-old', 'second', 'old-ask'),
    wire('wire-digest', 'group', 'ask', { meta: { groupMode: 'compress' } }),
  ]
  const [output, spoken] = board.outputs
  output.versions.push({
    id: 'version-3', number: 3, text: 'Follow the digest.', createdAt: LATER, fromRunId: 'run-chain', accepted: false,
    followUpThread: { collapsed: true, messages: [
      reply('follow-3', 'user', 'What of the note?', { inputs: [{ sourceId: 'note', title: 'Ferry', text: 'Harbour opens in spring.', fingerprint: 'synthetic', assets: [picture('red.png')] }, { sourceId: 'lost-card', title: 'Gone', text: '', fingerprint: 'other', replaces: 'an-older-one', assets: [] }] }),
      reply('follow-4', 'assistant', 'It says spring.', { provider: 'openrouter', model: 'synthetic/model', toolSteps: [{ kind: 'search', detail: 'spring' }] }),
      reply('follow-5', 'assistant', '', { status: 'stopped' }),
    ] },
    sourceContext: { version: 1, sources: [source('note', 'Ferry'), source('group', 'Harbour plan', 'group', { groupMode: 'compress' }), source('mod-slider', 'SLIDER', 'mod'), source('lost-card', 'Gone')] },
  })
  spoken.versions.push({ id: 'version-talk', number: 2, text: 'Gone: Nothing.', createdAt: LATER, fromRunId: 'run-talk', provisional: true, provisionalReason: 'failed', provisionalMessage: 'The model stopped.', transcript: [
    { id: 'line-3', speakerKind: 'participant', speakerName: 'Gone', participantCardId: 'lost-card', text: 'Nothing.', turnNumber: 1 },
    { id: 'line-4', speakerKind: 'user', speakerName: 'You', text: 'Carry on.', turnNumber: 1 },
  ] })
  board.outputs.push({ id: 'output-digest', resultCardId: 'group', chosenVersionId: 'version-digest', versions: [{ id: 'version-digest', number: 1, text: 'Spring, two berths.', createdAt: LATER, fromRunId: 'run-digest', digestKey: 'synthetic-digest' }] })
  board.runs.push(digestRun, chainRun, talkRun)
  board.compactionSummaries.push({ cardId: 'lost-card', fingerprint: 'synthetic', summary: 'Gone.', model: 'synthetic/model', createdAt: AT })
  board.settings = { density: 'close', later: { kept: [1, null] } }
  board.intentLog = historyEvents()
  return board
}

export async function importBoard(world, page, name, board, file = `${name}.json`) {
  world.answerDialog(pick(writeInput(world, file, boardFile(name, board))))
  await moreAction(page, 'Import board')
  await onBoard(page, name)
  await world.settle()
  await closeBoards(page)
}

export const notices = (page) => page.getByRole('button', { name: 'Source changed' })

export async function dismissNotice(world, page, which) {
  await notices(page).nth(which).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Source changed' })
  await dialog.waitFor()
  const text = await dialog.innerText()
  await dialog.getByRole('button', { name: 'Dismiss', exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await world.settle()
  return text
}

const canonical = (value) => JSON.stringify(sorted(value))
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
}

export function reshape(root, work) {
  const database = new DatabaseSync(databaseOf(root), { defensive: false })
  try { return work(database) } finally { database.close() }
}

export function rewriteTable(database, table, edit) {
  const { sql } = database.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table)
  const next = edit(sql)
  if (next === sql) throw new Error(`${table} did not change`)
  const { schema_version: version } = database.prepare('PRAGMA schema_version').get()
  database.exec('PRAGMA writable_schema = ON')
  database.prepare("UPDATE sqlite_schema SET sql = ? WHERE type = 'table' AND name = ?").run(next, table)
  database.exec(`PRAGMA schema_version = ${version + 1}; PRAGMA writable_schema = OFF`)
}

const PROOF = '80eaa347299a7fc40a063a98309ee52c36dfdeae11550648f9c79766b4782a69'
const OLDER_PROOFS = { 4: 'da62c338ff4a13af43fa505e6ff93c2b67d8fd73ba534b78063d184a65b0ae83', 3: '9a587d0ad0f6b9477535a5ad779c2e00df40b5d42bbd5e4dfb7f9b405e8be393', 2: '2897fa8118b1ab1d6fe97adfcb8e04bd290af4fb00fd7a9f627e552c8f4d93a0', 1: 'fa777f3fbcb11e78f54c43a707067e84ec71cd2995fd457675a51b0b0c06e367', unsigned: 'b8a0ea487d1c3157dda9d97a8a36963f1d55313b45cb4039c7c2dde25380b5e9' }

const OLDER_IDS = [['agent-card-abdcd6d9aefaa926f058daccb55827277caba666', 'agent-card-975d3d2c5f05dac884016cfc07c1ca6bdb2a0915'], ['agent-block-b25e7a0d674433576baf6209684153d39c90d5bf', 'agent-block-a0b7e3542046e6537a117235b4324d7a9c6e94b6']]

function renameRecords(database, pairs) {
  for (const [table, columns] of Object.entries({ profile_records: ['record_id', 'parent_id', 'payload_json'], profile_agent_command_events: ['receipt_json'], profile_agent_command_record_changes: ['record_id', 'after_json'] })) {
    for (const column of columns) for (const [from, to] of pairs) database.prepare(`UPDATE ${table} SET ${column} = replace(${column}, ?, ?) WHERE instr(${column}, ?) > 0`).run(from, to, from)
  }
}

export function agePastCommands(database, surface, { signed = true, proof = OLDER_PROOFS[signed ? surface : 'unsigned'] } = {}) {
  if (surface < 3) renameRecords(database, OLDER_IDS)
  const [row] = database.prepare('SELECT * FROM profile_agent_command_events').all()
  const request = JSON.parse(row.request_json)
  if (!signed) { delete request.context.actor.client; delete request.context.actor.sessionId }
  if (surface < 3) for (const { payload } of request.request.commands) { payload.text = payload.body; delete payload.body }
  const { profileAgentEventIds, effects: { profileAgentEvents, ...effects }, commandResults, ...rest } = JSON.parse(row.receipt_json)
  const receipt = {
    ...rest, version: surface, effects: { ...effects, ...(surface === 1 ? {} : { profileAgentEvents }) }, ...(surface === 1 ? {} : { profileAgentEventIds }),
    commandResults: commandResults.map(({ position, ...result }) => (surface < 3 ? result : { ...result, position })),
  }
  const older = (text) => {
    if (text === null) return null
    const value = JSON.parse(text.replaceAll(PROOF, proof))
    if (!signed) for (const card of [value, value.payload, value.data?.card, value.payload?.data?.card]) { delete card?.createdBy; delete card?.lastModifiedBy }
    return canonical(value)
  }
  const changes = database.prepare('SELECT * FROM profile_agent_command_record_changes ORDER BY record_id').all().map((change) => ({ ...change, before_json: older(change.before_json), after_json: older(change.after_json) }))
  for (const { record_id: id, before_json: before, after_json: after } of changes) {
    database.prepare('UPDATE profile_agent_command_record_changes SET before_json = ?, after_json = ? WHERE record_id = ?').run(before, after, id)
    if (id.startsWith('event-') || id.startsWith('agent-card-')) database.prepare('UPDATE profile_records SET payload_json = ? WHERE record_id = ?').run(canonical(JSON.parse(after).payload), id)
  }
  const bindings = JSON.parse(row.command_bindings_json.replaceAll(PROOF, proof))
  if (surface === 1) for (const { events } of bindings) for (const event of events) delete event.eventKind
  const [requestText, receiptText] = [canonical(request), canonical(receipt)]
  const changesText = canonical(changes.map(({ record_id: recordId, change_kind: changeKind, before_json: before, after_json: after }) => ({ recordId, changeKind, before: JSON.parse(before), after: JSON.parse(after) })))
  database.prepare('UPDATE profile_agent_command_events SET installed_surface_version = ?, request_json = ?, request_digest = ?, receipt_json = ?, receipt_digest = ?, changes_digest = ?, command_bindings_json = ? WHERE revision = ?')
    .run(surface, requestText, sha256(requestText), receiptText, sha256(receiptText), sha256(changesText), canonical(bindings), row.revision)
}

export function allowSurfaces(database, last) {
  rewriteTable(database, 'profile_agent_command_events', (sql) => sql.replace(/installed_surface_version IN \([\d, ]+\)/, `installed_surface_version IN (${Array.from({ length: last }, (_, index) => index + 1).join(', ')})`))
}

export function beforeAgentEvents(database, options) {
  agePastCommands(database, 1, options)
  database.exec('ALTER TABLE profile_agent_command_events DROP COLUMN profile_agent_event_ids_json')
  rewriteTable(database, 'profile_agent_command_events', (sql) => sql.replace(/\s*installed_surface_version INTEGER NOT NULL DEFAULT 1\s+CHECK \(installed_surface_version IN \([\d, ]+\)\),/, '\n  installed_surface_version INTEGER NOT NULL DEFAULT 1,'))
  database.exec('ALTER TABLE profile_agent_command_events DROP COLUMN installed_surface_version')
  database.exec('ALTER TABLE profile_meta DROP COLUMN seed_profile_agent_event_manifest_json')
  rewriteTable(database, 'profile_records', (sql) => sql.replace(/'profile-agent-event',\s*/, ''))
}


export const withoutChangeDigests = (database) => database.exec('ALTER TABLE profile_gui_projection_record_changes DROP COLUMN before_digest; ALTER TABLE profile_gui_projection_record_changes DROP COLUMN after_digest')

export const layout = (world) => look(databaseOf(world.root), (database) => database.prepare('SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY type, name').all()).map(({ type, name, sql }) => [type, name, sql.replace(/\s+/g, ' ')])
export const pastCommands = (world) => look(databaseOf(world.root), (database) => {
  const has = database.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'profile_agent_command_events'").get()
  return has ? database.prepare('SELECT * FROM profile_agent_command_events ORDER BY revision').all().map((row) => ({ ...row })) : 'no table'
})

const frame = (value) => `data: ${typeof value === 'string' ? value : JSON.stringify(value)}\n\n`
export function answerLate(world, text, delay = 3000) {
  world.reply(({ url }) => /openrouter\.ai\/.*chat\/completions/.test(url), {
    delay, headers: { 'content-type': 'text/event-stream' },
    body: [frame({ choices: [{ delta: { content: text } }] }), frame({ choices: [{ delta: {} }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), frame('[DONE]')].join(''),
  })
}

const parsed = (bytes) => JSON.parse(bytes.toString('utf8'))
const entriesOf = (archive) => readZip(archive).map(({ name, data }) => ({ name, data: Buffer.from(data) }))
const written = (value) => (Buffer.isBuffer(value) ? value : Buffer.from(typeof value === 'string' ? value : canonical(value)))

export function rootOf(manifest) {
  const { integrity, ...core } = manifest
  return { ...core, integrity: { ...integrity, root: sha256(Buffer.from(canonical(core))) } }
}

export function signedBackup(archive, { profile = (value) => value, manifest = (value) => value, sealed = (value) => value, entries = (value) => value } = {}) {
  const list = entriesOf(archive)
  const document = written(profile(parsed(list.find(({ name }) => name === 'profile.json').data)))
  const list2 = list.map((entry) => (entry.name === 'profile.json' ? { ...entry, data: document } : entry))
  const described = parsed(list[0].data)
  const own = described.entries.map((entry) => (entry.path === 'profile.json' ? { ...entry, sha256: sha256(document), size: document.length } : entry))
  const signed = written(sealed(rootOf(manifest({ ...described, entries: own }))))
  return writeZip(entries(list2.map((entry) => (entry.name === 'manifest.json' ? { ...entry, data: signed } : entry))))
}

export function signedBoard(archive, { closure = (value) => value, manifest = (value) => value, entries = (value) => value } = {}) {
  const list = entriesOf(archive)
  const document = written(closure(parsed(list.find(({ name }) => name === 'idea-closure.json').data)))
  const signed = written(manifest({ ...parsed(list[0].data), closureSha256: sha256(document) }))
  return writeZip(entries(list.map((entry) => ({ ...entry, data: entry.name === 'manifest.json' ? signed : entry.name === 'idea-closure.json' ? document : entry.data }))))
}

export const editRecord = (wanted, edit) => (document) => ({ ...document, records: document.records.map((record) => (wanted(record) ? { ...record, ...edit(record) } : record)) })

export function patched(archive, work) {
  const bytes = Buffer.from(archive)
  const end = bytes.length - 22
  return work(bytes, { end, list: bytes.readUInt32LE(end + 16) }) ?? bytes
}

export function insert(archive, place, more, { inList = false } = {}) {
  return patched(archive, (bytes, { end, list }) => {
    const at = { start: 0, list, end }[place]
    const next = Buffer.concat([bytes.subarray(0, at), more, bytes.subarray(at)])
    const moved = end + more.length
    if (inList) next.writeUInt32LE(next.readUInt32LE(moved + 12) + more.length, moved + 12)
    else if (place !== 'end') next.writeUInt32LE(list + more.length, moved + 16)
    return next
  })
}

export async function importOne(world, page, name, bytes, refused) {
  const known = head(world)
  world.answerDialog(pick(typeof bytes === 'string' && bytes.startsWith('path:') ? bytes.slice(5) : writeInput(world, 'given.file', bytes)))
  await moreAction(page, 'Import board')
  const message = page.getByText(refused).first()
  await until(async () => await message.isVisible() || head(world) !== known, `an answer for ${name}`, 60_000)
  await world.settle()
  const accepted = head(world) !== known
  await closeBoards(page)
  return accepted ? 'accepted' : refused
}

export function refuseWrites(world, table, when = 'INSERT') {
  const run = (sql) => {
    const database = new DatabaseSync(databaseOf(world.root))
    try { database.exec(`PRAGMA busy_timeout = 5000; ${sql}`) } finally { database.close() }
  }
  run(`CREATE TRIGGER judge_refusal BEFORE ${when} ON ${table} BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  return () => run('DROP TRIGGER judge_refusal')
}

const HURRIED = /Headless Eido timed out/
async function patient(ask) {
  for (let attempt = 1; ; attempt++) {
    const reply = await ask()
    if (attempt === 6 || !HURRIED.test(reply.stderr)) return reply
  }
}

export const status = (world) => patient(() => askStatus(world))
export const cliJson = (world, args, options) => patient(() => askCli(world, args, { timeout: 120_000, ...options }))

export async function write(world, args) {
  const { json } = await cliJson(world, ['status'])
  const done = await cliJson(world, [...args, '--expected-revision', String(json.result.revision), '--apply', ...AGENT])
  if (done.code !== 0) throw new Error(`${args.join(' ')} failed: ${done.stdout}${done.stderr}`)
  return done.json
}

export function heavier(archive, size) {
  const old = sha256(RED)
  const bytes = Buffer.alloc(size)
  RED.copy(bytes)
  for (let fill = 1; sha256(bytes) < '52' || sha256(bytes) > 'd7'; fill++) bytes[size - 1] = fill
  const digest = sha256(bytes)
  const swap = (value) => JSON.parse(JSON.stringify(value).replaceAll(`"sha256":"${old}","size":${RED.length}`, `"sha256":"${digest}","size":${size}`).replaceAll(old, digest))
  const entries = (list) => list.map((entry) => (entry.name.endsWith(old) ? { name: entry.name.replace(old, digest), data: bytes } : entry))
  return readZip(archive).some(({ name }) => name === 'profile.json') ? signedBackup(archive, { profile: swap, manifest: swap, entries }) : signedBoard(archive, { closure: swap, entries })
}

export async function settleSlowly(world) {
  for (let attempt = 1; ; attempt++) {
    try { return await world.settle() } catch (error) { if (attempt === 5) throw error }
  }
}
