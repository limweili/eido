import { createHash } from 'node:crypto'
import { closeSync, copyFileSync, existsSync, ftruncateSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { deflateSync, gunzipSync } from 'node:zlib'
import { listFiles } from './dump.mjs'
import { until } from './world.mjs'

export const DAY = 24 * 60
const AT = '2026-01-04T08:00:00.000Z'
const LATER = '2026-01-04T08:01:00.000Z'
const FIXTURES = path.join(import.meta.dirname, '..', 'fixtures')
const RELEASED_020 = path.join(import.meta.dirname, '..', '..', 'electron', 'fixtures', 'profile-0.2.0.json.gz')

export const databaseOf = (root) => path.join(root, 'profiles', 'default', 'eido-profile.sqlite')
export const sidecarOf = (root) => `${databaseOf(root)}.owner.sqlite`
export const copiesOf = (root) => path.join(`${databaseOf(root)}.recovery`, 'generations')
export const quarantineOf = (root) => path.join(`${databaseOf(root)}.recovery`, 'quarantine')
export const blobsOf = (root) => `${databaseOf(root)}.blobs`
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
export const names = (folder) => (existsSync(folder) ? readdirSync(folder).sort() : [])

export function fixture(version) {
  const file = version === '0.2.0-released' ? RELEASED_020 : path.join(FIXTURES, `profile-${version}.json.gz`)
  const packed = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'))
  return Object.fromEntries(Object.entries(packed).map(([name, content]) => [name, Buffer.from(content, 'base64')]))
}

export function claimFile(root) {
  const profile = lstatSync(databaseOf(root), { bigint: true })
  change(sidecarOf(root), (owner) => owner.prepare('UPDATE profile_owner_generation SET profile_device = ?, profile_inode = ?, profile_birthtime = ?')
    .run(String(profile.dev), String(profile.ino), String(profile.birthtimeNs)))
}

export function placeProfile(root, version) {
  for (const [name, bytes] of Object.entries(fixture(version))) {
    if (!name.startsWith('profile.sqlite')) continue
    const to = path.join(root, 'profiles', 'default', `eido-${name}`)
    mkdirSync(path.dirname(to), { recursive: true })
    writeFileSync(to, bytes)
  }
  claimFile(root)
}

export const startFrom = (version, prepare) => async (root) => {
  placeProfile(root, version)
  await prepare?.(root)
}

export function change(file, work) {
  const database = new DatabaseSync(file)
  try { return work(database) } finally { database.close() }
}

export function look(file, work) {
  const inUse = existsSync(`${file}-wal`)
  const scratch = inUse ? undefined : mkdtempSync(path.join(os.tmpdir(), 'eido-judge-look-'))
  try {
    const place = inUse ? file : path.join(scratch, 'copy.sqlite')
    if (!inUse) writeFileSync(place, readFileSync(file))
    const database = new DatabaseSync(place, { readOnly: inUse })
    try { return work(database) } finally { database.close() }
  } finally { if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }) }
}

export function setPayload(root, recordId, edit) {
  change(databaseOf(root), (database) => {
    const { payload_json: text } = database.prepare('SELECT payload_json FROM profile_records WHERE record_id = ?').get(recordId)
    const next = edit(JSON.parse(text))
    database.prepare('UPDATE profile_records SET payload_json = ? WHERE record_id = ?').run(typeof next === 'string' ? next : JSON.stringify(next), recordId)
  })
}

export function records(world, kinds, file = databaseOf(world.root)) {
  return look(file, (database) => database.prepare('SELECT record_id, kind, owner_id, parent_id, ordinal, updated_revision, payload_json FROM profile_records ORDER BY kind, owner_id, ordinal, record_id').all())
    .filter(({ kind }) => !kinds || kinds.includes(kind))
    .map((row) => ({ ...row, payload_json: parse(row.payload_json) }))
}

export const content = (world, file) => records(world, undefined, file).map(({ updated_revision: _, ...row }) => row)
export const ideaId = (world, name) => records(world, ['idea']).find(({ payload_json: idea }) => idea.name === name)?.record_id
export const head = (world) => look(databaseOf(world.root), (database) => database.prepare('SELECT current_revision AS revision FROM profile_meta').get().revision)

export function revisions(world, since = -1) {
  return look(databaseOf(world.root), (database) => database.prepare('SELECT revision, previous_revision, actor_id, actor_kind, actor_transport FROM profile_revisions WHERE revision > ? ORDER BY revision').all(since)).map((row) => ({ ...row }))
}

export function chain(world) {
  const rows = revisions(world)
  return {
    from: rows[0].revision,
    unbroken: rows.every((row, index) => index === 0 || row.previous_revision === rows[index - 1].revision),
    headIsLast: rows.at(-1).revision === head(world),
    integrity: look(databaseOf(world.root), (database) => Object.values(database.prepare('PRAGMA integrity_check').get())[0]),
  }
}

function parse(text) { try { return JSON.parse(text) } catch { return text } }

export function copies(root) {
  return names(copiesOf(root)).filter((id) => ['profile.sqlite', 'manifest.json'].every((file) => existsSync(path.join(copiesOf(root), id, file)))).map((id) => {
    const folder = path.join(copiesOf(root), id)
    const bytes = readFileSync(path.join(folder, 'profile.sqlite'))
    const manifestBytes = readFileSync(path.join(folder, 'manifest.json'))
    const manifest = JSON.parse(manifestBytes)
    const complete = existsSync(path.join(folder, 'complete.json')) ? readJson(path.join(folder, 'complete.json')) : undefined
    return {
      id, revision: manifest.sourceRevision, createdAt: manifest.createdAt, blobs: manifest.blobs.length,
      whole: manifest.database.sha256 === sha256(bytes) && manifest.database.size === bytes.length
        && complete?.manifestSha256 === sha256(manifestBytes) && complete?.databaseSha256 === manifest.database.sha256,
    }
  }).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.revision - b.revision)
}

export function sidecar(root) {
  return look(sidecarOf(root), (database) => {
    const all = (table) => (database.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(table) ? database.prepare(`SELECT * FROM ${table}`).all().map((row) => ({ ...row })) : 'no table')
    return {
      state: all('profile_recovery_state'), restores: all('profile_recovery_operations'), fresh: all('profile_start_fresh_operations'),
      kept: all('profile_recovery_kept_copies'), imports: all('profile_portable_import_operations'),
      generation: database.prepare('SELECT generation FROM profile_owner_generation').get()?.generation,
    }
  })
}

export function digestTree(folder, base = folder) {
  if (!existsSync(folder)) return {}
  return Object.fromEntries(readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((entry) => {
    const full = path.join(folder, entry.name)
    if (entry.isDirectory()) return Object.entries(digestTree(full, base))
    const bytes = readFileSync(full)
    return [[path.relative(base, full).replaceAll('\\', '/'), `${bytes.length}:${sha256(bytes)}`]]
  }))
}

const CHROMIUM = new Set(['GPUPersistentCache', 'GrShaderCache', 'GraphiteDawnCache', 'ShaderCache', 'Local State'])
export const ownFiles = (root) => names(root).filter((name) => !CHROMIUM.has(name)).flatMap((name) => (statSync(path.join(root, name)).isDirectory() ? listFiles(path.join(root, name), root) : name))

export function readZip(bytes) {
  const end = bytes.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  const entries = []
  let at = bytes.readUInt32LE(end + 16)
  for (let index = 0; index < bytes.readUInt16LE(end + 10); index++) {
    const [method, size, full, nameLength, extra, comment, offset] = [bytes.readUInt16LE(at + 10), bytes.readUInt32LE(at + 20), bytes.readUInt32LE(at + 24), bytes.readUInt16LE(at + 28), bytes.readUInt16LE(at + 30), bytes.readUInt16LE(at + 32), bytes.readUInt32LE(at + 42)]
    const name = bytes.toString('utf8', at + 46, at + 46 + nameLength)
    const start = offset + 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28)
    entries.push({ name, method, size, full, offset, data: bytes.subarray(start, start + size) })
    at += 46 + nameLength + extra + comment
  }
  return entries
}

export function describeArchive(file) {
  const bytes = readFileSync(file)
  return {
    sha256: sha256(bytes),
    entries: readZip(bytes).map(({ name, method, full, data }) => ({ name, method, full, data: name.endsWith('.json') ? JSON.parse(data) : sha256(data) })),
  }
}

export function writeZip(entries) {
  const locals = []
  const directory = []
  let offset = 0
  for (const { name, data, crc = crc32(data), size = data.length, attributes = 0x81800000, flags = 0x800 } of entries) {
    const title = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(0x21, 12)
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(title.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(0x314, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(flags, 8); central.writeUInt16LE(0x21, 14)
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(size, 24); central.writeUInt16LE(title.length, 28)
    central.writeUInt32LE(attributes, 38); central.writeUInt32LE(offset, 42)
    locals.push(local, title, data)
    directory.push(central, title)
    offset += local.length + title.length + data.length
  }
  const list = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, list, end])
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let value = n
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})
export const crc32 = (bytes) => {
  let value = 0xffffffff
  for (const byte of bytes) value = CRC[(value ^ byte) & 255] ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

export function png(width, height, [red, green, blue]) {
  const part = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4)
    return out
  }
  const top = Buffer.alloc(13)
  top.writeUInt32BE(width, 0); top.writeUInt32BE(height, 4); top.set([8, 2, 0, 0, 0], 8)
  const row = Buffer.concat([Buffer.from([0]), ...Array.from({ length: width }, () => Buffer.from([red, green, blue]))])
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), part('IHDR', top), part('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), part('IEND', Buffer.alloc(0))])
}

export const RED = png(48, 32, [200, 40, 40])
export const BLUE = png(32, 48, [40, 80, 200])

export const asset = (id, name, bytes, width, height) => ({ id, kind: 'image', name, mimeType: 'image/png', dataUrl: `data:image/png;base64,${bytes.toString('base64')}`, size: bytes.length, createdAt: AT, width, height })
export const card = (id, kind, x, y, text, more = {}) => ({ id, kind, position: { x, y }, blocks: text === undefined ? [] : [{ id: `block-${id}`, text }], ...more })
const wire = (id, from, to, more = {}) => ({ id, from: { cardId: from }, to: { cardId: to }, strength: 'strong', polarity: 'helps', role: 'feeds', ...more })
const item = (id, label, v) => ({ id, label, v, frame: '' })

const MODS = {
  mixer: { frame: '', items: [item('mixer-0', 'CLARITY', 50), item('mixer-1', 'DEPTH', 32), item('mixer-2', 'BREVITY', 18)] },
  filter: { steps: 4, stops: ['a sentence', 'a paragraph', 'a section', 'a page', 'an essay'], lanes: [{ id: 'filter-0', label: 'LENGTH', mode: 'no-more-than', lo: 0, hi: 50, frame: '' }] },
  slider: { steps: 0, stops: [], items: [item('slider-0', 'WARMTH', 62), item('slider-1', 'FORMALITY', 35)] },
  dial: { steps: 0, stops: [], items: [item('dial-0', 'DETAIL', 40), item('dial-1', 'HUMOR', 20)] },
  count: { mode: 'number', steps: 4, items: [{ id: 'count-0', label: 'WORKED EXAMPLES', n: 2, frame: '' }] },
  switch: { items: [{ id: 'switch-0', label: 'CITE SOURCES', on: true, frame: '' }, { id: 'switch-1', label: 'ALLOW JARGON', on: false, frame: '' }] },
  pad: { axes: { x: { id: 'pad-0', label: 'WARMTH', lo: 'COOL', hi: 'WARM', steps: 0, frame: '' }, y: { id: 'pad-1', label: 'DEPTH', lo: 'BRIEF', hi: 'THOROUGH', steps: 0, frame: '' } }, v: { x: 62, y: 38 } },
  select: { picked: 1, options: [{ id: 'select-0', label: 'FOUNDER', frame: '' }, { id: 'select-1', label: 'TEAMMATE', frame: '' }] },
  order: { items: [{ id: 'order-0', label: 'CLARITY', frame: '' }, { id: 'order-1', label: 'DEPTH', frame: '' }], perm: [1, 0], frame: '' },
  radar: { steps: 0, axes: [{ id: 'radar-0', label: 'WARMTH', v: 70 }, { id: 'radar-1', label: 'DETAIL', v: 50 }, { id: 'radar-2', label: 'PACE', v: 40 }] },
  matrix: { steps: 3, stepNames: ['none', 'lightly', 'strongly'], rows: [{ id: 'matrix-0', label: 'WARMTH' }, { id: 'matrix-1', label: 'DETAIL' }], cols: [{ id: 'matrix-2', label: 'INTRO' }, { id: 'matrix-3', label: 'CLOSE' }], cells: [[2, 0], [0, 1]] },
}
export const MOD_KINDS = Object.keys(MODS)

export function boardFile(name, board = {}) {
  const id = name.toLowerCase().replaceAll(' ', '-')
  return {
    version: 1, exportedAt: AT, idea: { id: `idea-${id}`, name, createdAt: AT, updatedAt: AT, lastOpenedAt: AT },
    board: { version: 1, cards: [], connections: [], outputs: [], runs: [], updatedAt: AT, ...board },
  }
}

export function richBoard() {
  const red = asset('asset-red', 'red.png', RED, 48, 32)
  const cards = [
    card('group', 'group', -60, -40, 'Harbour plan', { size: { width: 720, height: 620 }, compressionPrompt: 'Keep the dates.' }),
    card('note', 'note', 0, 60, 'Harbour opens in spring.\n\nThe ferry needs two berths.', { groupId: 'group', title: 'Ferry', assets: [red], headerColor: '#1b7550', meta: { planner: { keep: [1, 'two', null] } } }),
    card('second', 'note', 340, 60, '- quay wall\n- crane\n- **lights**', { groupId: 'group', assets: [{ ...asset('asset-red-again', 'red copy.png', RED, 48, 32) }, asset('asset-blue', 'blue.png', BLUE, 32, 48)] }),
    card('ask', 'askAi', 760, 60, 'What should we build first?', { model: 'synthetic/model' }),
    card('result', 'result', 1140, 60),
    card('conversation', 'conversation', 760, 560, 'Berths or crane first', { conversationStyle: 'critique', conversationTurns: 2 }),
    card('spoken', 'result', 1140, 560),
    card('title', 'title', 0, -180, 'Harbour'),
    ...MOD_KINDS.map((kind, index) => card(`mod-${kind}`, 'mod', (index % 4) * 330, 1000 + Math.floor(index / 4) * 330, undefined, { modV2: { kind, title: kind.toUpperCase(), accent: '#3568c6', state: MODS[kind], treatOverride: null } })),
  ]
  const run = (id, produced, more = {}) => ({
    id, startedAt: AT, finishedAt: LATER, askAiCardId: 'ask', model: 'synthetic/model', usedCardIds: ['note', 'second'], usedConnectionIds: ['wire-note', 'wire-second'],
    modIds: ['mod-slider'], appliedMods: [{ modCardId: 'mod-slider', controlValues: { 'slider-0': 5 }, appliedInstructions: ['Warmth: 5/10'] }],
    compiledInstruction: 'Use the harbour notes.\n\nWhat should we build first?', producedVersionId: produced, status: 'done', kind: 'ask', ...more,
  })
  return {
    cards,
    connections: [
      wire('wire-note', 'note', 'ask', { reason: 'The dates matter', meta: { contextOrder: 1, planner: 'kept' } }),
      wire('wire-second', 'second', 'ask', { strength: 'weak', polarity: 'pushesAgainst' }),
      wire('wire-group', 'group', 'conversation', { meta: { groupMode: 'full' } }),
      wire('wire-mod', 'mod-slider', 'ask', { role: 'modifies' }),
      wire('wire-result', 'ask', 'result'),
      wire('wire-speaker', 'ask', 'conversation'),
      wire('wire-spoken', 'conversation', 'spoken'),
    ],
    outputs: [
      { id: 'output', resultCardId: 'result', chosenVersionId: 'version-2', versions: [
        { id: 'version-1', number: 1, text: 'Build the **berths** first.', createdAt: LATER, fromRunId: 'run-1' },
        { id: 'version-2', number: 2, text: 'Build the quay wall, then the berths.', createdAt: LATER, fromRunId: 'run-2', accepted: true, followUpThread: { messages: [
          { id: 'follow-1', role: 'user', text: 'Why the wall?', createdAt: LATER, status: 'complete' },
          { id: 'follow-2', role: 'assistant', text: 'The berths stand on it.', createdAt: LATER, status: 'complete' },
        ] }, sourceContext: { version: 1, sources: [{ cardId: 'note', kind: 'note', label: 'Ferry', hash: 'synthetic-hash' }] } },
      ] },
      { id: 'output-spoken', resultCardId: 'spoken', chosenVersionId: 'version-spoken', versions: [
        { id: 'version-spoken', number: 1, text: 'Planner: The crane can wait.', createdAt: LATER, fromRunId: 'run-spoken', transcript: [
          { id: 'line-1', speakerKind: 'participant', speakerName: 'Planner', participantCardId: 'ask', text: 'The crane can wait.', turnNumber: 1, streaming: false },
          { id: 'line-2', speakerKind: 'participant', speakerName: 'Planner', participantCardId: 'ask', text: 'The ferry cannot.', turnNumber: 2, streaming: false },
        ] },
      ] },
    ],
    runs: [run('run-1', 'version-1'), run('run-2', 'version-2'), run('run-spoken', 'version-spoken', {
      askAiCardId: 'conversation', kind: 'conversation', usedCardIds: ['ask', 'note'], usedConnectionIds: ['wire-speaker', 'wire-group'], modIds: [], appliedMods: [],
      conversation: {
        settings: { topic: 'Berths or crane first', style: 'critique', turnsPerParticipant: 2 },
        participants: [{ cardId: 'ask', name: 'Planner', model: 'synthetic/model', role: 'Answer briefly.' }],
        sharedContext: [{ cardId: 'note', label: 'Ferry', text: 'Harbour opens in spring.' }], topLevelMods: [],
        turns: [1, 2].map((turn) => ({ speakerName: 'Planner', participantCardId: 'ask', currentTurn: turn, totalTurns: 2, instruction: `Speak, turn ${turn}.` })),
      },
    })],
    highlightTags: [{ id: 'tag', name: 'Dates', color: 'yellow', createdAt: AT }],
    highlights: [{ id: 'mark', cardId: 'note', tagId: 'tag', text: 'spring', occurrence: 0, createdAt: AT }],
    compactionSummaries: [{ cardId: 'note', fingerprint: 'synthetic', summary: 'Spring opening.', model: 'synthetic/model', createdAt: AT }],
    aiSettings: { model: 'synthetic/model', models: ['synthetic/model'], reasoningEffort: 'low' },
  }
}

export function writeInput(world, name, value) {
  const file = world.at('files', name)
  writeFileSync(file, Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value))
  return file
}

export const pick = (...files) => ({ canceled: false, filePaths: files })
export const saveTo = (file) => ({ canceled: false, filePath: file })
export const CANCEL_OPEN = { canceled: true, filePaths: [] }
export const CANCEL_SAVE = { canceled: true, filePath: '' }

export const boardsButton = (page) => page.getByTitle(/Ctrl\+K/)
export const boardsPanel = (page) => page.getByRole('dialog', { name: 'Boards', exact: true })
export const saveState = (page) => page.locator('header').getByRole('status').first()

export async function openBoards(page) {
  for (let attempt = 0; attempt < 3 && !(await boardsPanel(page).isVisible()); attempt++) {
    await boardsButton(page).click()
    await boardsPanel(page).waitFor({ timeout: 8000 }).catch(() => undefined)
  }
  await boardsPanel(page).waitFor()
  return boardsPanel(page)
}

export async function closeBoards(page) {
  if (await boardsPanel(page).isVisible()) await boardsButton(page).click()
  await boardsPanel(page).waitFor({ state: 'hidden' })
}

export async function moreAction(page, name) {
  const panel = await openBoards(page)
  await panel.getByRole('button', { name: 'More board actions' }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}

export async function boardAction(page, board, name) {
  const panel = await openBoards(page)
  await panel.getByRole('button', { name: `Board actions "${board}"`, exact: true }).click()
  await page.getByRole('menuitem', { name, exact: true }).click()
}

export const boardName = (page) => boardsButton(page).innerText()
export const onBoard = (page, name) => until(async () => (await boardName(page)).trim() === name, `the Board ${name}`)

export async function goTo(page, name) {
  if ((await boardName(page)).trim() === name) return worlds.get(page)?.settle()
  const panel = await openBoards(page)
  await panel.getByRole('button', { name: `Open "${name}"`, exact: true }).click()
  await onBoard(page, name)
  await boardsPanel(page).waitFor({ state: 'hidden' })
  await worlds.get(page)?.settle()
}

export async function rename(page, name) {
  const field = boardsPanel(page).getByRole('textbox', { name: 'Board name', exact: true })
  await field.waitFor()
  await field.fill(name)
  await field.press('Enter')
}

export async function newBoard(page, name) {
  const panel = await openBoards(page)
  const field = panel.getByRole('textbox', { name: 'Find a board' })
  await field.fill(name)
  await field.press('Enter')
  await onBoard(page, name)
  await closeBoards(page)
}

export async function importFile(world, page, file, name) {
  world.answerDialog(pick(file))
  await moreAction(page, 'Import board')
  await onBoard(page, name)
  await closeBoards(page)
}

export async function editNote(page, title) {
  const body = cardAt(page, title).getByRole('textbox', { name: 'Note body' })
  await still(cardAt(page, title))
  await body.click()
  const editor = cardAt(page, title).locator('[contenteditable="true"]').first()
  await editor.waitFor()
  await until(() => editor.evaluate((element) => element.contains(document.activeElement) && element.closest('[data-editor-ready]')?.dataset.editorReady !== 'false'), 'the Note to take the keys')
}

export async function addNote(world, page, text) {
  await page.getByRole('button', { name: 'Add note' }).last().click()
  await world.settle()
  await editNote(page, 'Untitled note')
  await page.keyboard.insertText(text)
}

export async function leaveCard(page) {
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
}

export async function writeNote(world, page, text) {
  await addNote(world, page, text)
  await world.settle()
  await leaveCard(page)
  await world.advance()
}

export async function pasteOnBoard(page, text) {
  await page.mouse.move(400, 330)
  await page.evaluate((value) => {
    const transfer = new DataTransfer()
    transfer.setData('text/plain', value)
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  }, text)
}

export async function pictureOn(page, bytes, name) {
  await page.evaluate(({ data, name: file }) => {
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))], file, { type: 'image/png' }))
    ;(document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }))
  }, { data: bytes.toString('base64'), name })
}

const exact = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export const cardAt = (page, title) => page.getByRole('group', { name: new RegExp(`: ${exact(title)}(,|$)`) }).first()

async function still(locator) {
  await locator.waitFor()
  let last
  await until(async () => {
    const next = await locator.boundingBox()
    const same = last && next && ['x', 'y', 'width', 'height'].every((key) => last[key] === next[key])
    last = next
    if (!same) await new Promise((done) => setTimeout(done, 80))
    return same
  }, 'a Card to stop moving')
  return last
}

async function grip(page, title) {
  const { x, y, width } = await still(cardAt(page, title))
  return { x: x + width * 0.66, y: y + 5 }
}

export async function pickCard(page, title) {
  const at = await grip(page, title)
  await page.mouse.click(at.x, at.y)
}

export async function dragCard(page, title, dx, dy) {
  const from = await grip(page, title)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 8 })
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
  await page.mouse.up()
}

export async function deleteCard(page, title) {
  await pickCard(page, title)
  await page.getByRole('toolbar', { name: 'Selected card actions' }).getByRole('button', { name: 'Delete', exact: true }).click()
}

export async function cliJson(world, args, options) {
  const result = await world.cli(args, options)
  return { ...result, json: parse(result.stdout) }
}

export const AGENT = ['--agent-client', 'judge', '--agent-session', 'session-1']
export async function write(world, args) {
  const { json } = await cliJson(world, ['status'])
  const done = await cliJson(world, [...args, '--expected-revision', String(json.result.revision), '--apply', ...AGENT])
  if (done.code !== 0) throw new Error(`${args.join(' ')} failed: ${done.stdout}${done.stderr}`)
  return done.json
}

export function swapFile(from, to) { copyFileSync(from, to) }

export function changes(before, after) {
  const key = ({ kind, record_id: id }) => `${kind} ${id}`
  const old = new Map(before.map((row) => [key(row), row]))
  const now = new Map(after.map((row) => [key(row), row]))
  const fields = (left, right) => [...new Set([...Object.keys(left), ...Object.keys(right)])].filter((name) => JSON.stringify(left[name]) !== JSON.stringify(right[name])).sort()
  const whole = (value) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : { value })
  return {
    gone: [...old.keys()].filter((id) => !now.has(id)).sort(),
    added: [...now.keys()].filter((id) => !old.has(id)).sort(),
    edited: Object.fromEntries([...now].filter(([id, row]) => old.has(id) && JSON.stringify(old.get(id)) !== JSON.stringify(row)).sort()
      .map(([id, row]) => [id, [...fields({ ...old.get(id), payload_json: 0 }, { ...row, payload_json: 0 }), ...fields(whole(old.get(id).payload_json), whole(row.payload_json)).map((name) => `payload.${name}`)]])),
  }
}

export function missingFiles(before, after) {
  return Object.keys(before).filter((name) => after[name] !== before[name])
}

const FAILED = "Eido couldn't open your Ideas."
const DAMAGED = 'Your Ideas need repair.'

export async function tryOpen(world, options = {}) {
  let page
  try { page = await world.open({ ...options, waitFor: null }) } catch (error) {
    if (!/closed|exited|crash|ECONNRESET|WebSocket error|failed to launch/i.test(String(error))) throw error
    return { shown: 'closed' }
  }
  const text = page.getByText('SEARCH', { exact: true }).or(page.getByRole('button', { name: 'Search', exact: true })).or(page.getByText(FAILED)).or(page.getByText(DAMAGED)).first()
  try { await text.waitFor({ timeout: 30_000 }) } catch (error) {
    if (!/closed|crash/i.test(String(error))) throw error
    await world.kill().catch(() => undefined)
    return { shown: 'closed' }
  }
  const shown = await page.getByText(DAMAGED).isVisible() ? 'repair' : await page.getByText(FAILED).isVisible() ? 'failed' : 'Board'
  if (shown === 'Board') await until(() => existsSync(path.join(path.dirname(databaseOf(world.root)), 'agent-gateway.json')), 'the live gateway to start')
  return { shown, page }
}

export const mainText = (page) => page.getByRole('main').innerText()

export async function copiesDialog(page) {
  await moreAction(page, 'Restore an earlier copy')
  const dialog = page.getByRole('dialog', { name: 'Restore an earlier copy' })
  await dialog.waitFor()
  await dialog.getByText('Checking copies').waitFor({ state: 'hidden' })
  return dialog
}

export const restoreButtons = (place) => place.getByRole('button', { name: /^Restore \w{3} \d/ })
export const labels = (locator) => locator.evaluateAll((items) => items.map((item) => item.getAttribute('aria-label') ?? item.textContent))

export async function restoreCopy(world, page, which) {
  const dialog = await copiesDialog(page)
  await restoreButtons(dialog).nth(which).click()
  await dialog.waitFor({ state: 'hidden' })
  await world.settle()
}

export async function status(world) {
  const { code, stdout, stderr } = await world.cli(['status'])
  const reply = parse(stdout)
  return { code, stderr, reply: reply?.result ? { ...reply, requestId: undefined } : reply }
}

export async function saveBackup(world, page, file) {
  world.answerDialog(saveTo(file))
  await moreAction(page, 'Back up all boards')
  await until(() => existsSync(file), 'the backup file')
  await world.settle()
  await closeBoards(page)
  return describeArchive(file)
}

export async function boardText(world, page) {
  await world.settle()
  return page.getByRole('region', { name: 'Board', exact: true }).ariaSnapshot()
}

const profileFolder = (root) => path.join(root, 'profiles', 'default')

export async function resetProfile(world, version, prepare) {
  for (let attempt = 1; ; attempt++) {
    try { rmSync(path.join(world.root, 'profiles'), { recursive: true, force: true }); break } catch (error) {
      if (attempt === 60) throw error
      await new Promise((done) => setTimeout(done, 100))
    }
  }
  placeProfile(world.root, version)
  await prepare?.(world.root)
}

export const profileFiles = (root) => Object.fromEntries(Object.entries(digestTree(profileFolder(root))).filter(([name]) => !/^agent-gateway\.json$|\.owner\.sqlite|-shm$/.test(name)))

export async function openAndDescribe(world, options) {
  const { shown, page } = await tryOpen(world, options)
  if (!page) return { shown }
  return { shown, page, text: shown === 'Board' ? 'a Board' : await mainText(page) }
}

export async function attempt(world, record, name, version, prepare, { cli = true, window = true } = {}) {
  await resetProfile(world, version, prepare)
  const before = profileFiles(world.root)
  const seen = {}
  if (cli) seen.command = await status(world)
  if (cli) seen.changedByCommand = missingFiles(before, profileFiles(world.root))
  if (window) {
    const { shown, page, text } = await openAndDescribe(world)
    seen.window = { shown, text }
    if (page && shown === 'Board') await world.close()
    else if (page) seen.closed = (await world.closeNow()).code
    else seen.ended = await startAndEnd(world)
    const after = profileFiles(world.root)
    seen.changedByWindow = missingFiles(before, after)
    const kept = new Set(Object.values(after))
    seen.bytesKeptSomewhere = Object.entries(before).filter(([file]) => /^eido-profile\.sqlite(-wal)?$/.test(file)).map(([file, bytes]) => [file, kept.has(bytes)])
    seen.files = Object.keys(after)
    seen.sidecar = existsSync(sidecarOf(world.root)) ? sidecar(world.root) : 'none'
  }
  record(name, seen)
  return seen
}

export function zeroMiddle(file) {
  const bytes = readFileSync(file)
  bytes.fill(0, 8192, bytes.length - 4096)
  writeInPlace(file, bytes)
}

export function writeInPlace(file, bytes) {
  const handle = openSync(file, 'r+')
  try { ftruncateSync(handle, 0); writeSync(handle, bytes, 0, bytes.length, 0) } finally { closeSync(handle) }
}

export async function startAndEnd(world) {
  const { code, stderr } = await world.start([`--eido-profile-proof-root=${world.root}`, '--eido-profile-synthetic-proof'])
  return { code, eido: stderr.split(/\r?\n/).filter((line) => line.includes('EIDO_')).map((line) => line.replace(/(EIDO_SHELL_FATAL: )\S+ \[/, '$1[')) }
}

export const IMPORT_FAILED = "Couldn't import that Board. Try another file."
export const RESTORE_FAILED = "Couldn't restore that backup. Try another file."

function watchSaving(page) {
  return page.evaluate(() => {
    const state = window.__judgeSaving = { began: false, now: false }
    const read = () => { state.now = /Saving/.test(document.querySelector('header')?.textContent ?? ''); state.began ||= state.now }
    window.__judgeSavingWatch?.disconnect()
    window.__judgeSavingWatch = new MutationObserver(read)
    window.__judgeSavingWatch.observe(document.body, { subtree: true, childList: true, characterData: true })
    read()
  })
}

const savingEnded = (page) => page.evaluate(() => window.__judgeSaving.began && !window.__judgeSaving.now)

export async function askRestore(world, page, file) {
  const aside = names(quarantineOf(world.root)).length
  const refused = page.getByText(/Couldn't/).first()
  const choose = page.getByRole('button', { name: 'Choose backup', exact: true })
  world.answerDialog(pick(file))
  await moreAction(page, 'Restore from backup')
  await choose.waitFor()
  await watchSaving(page)
  await choose.click()
  await until(async () => await savingEnded(page) && (await refused.isVisible() || names(quarantineOf(world.root)).length > aside), 'the window to answer the restore', 60_000)
  await world.settle()
  return await refused.isVisible() ? refused.innerText() : 'accepted'
}

export async function restoreBackup(world, page, file) {
  const said = await askRestore(world, page, file)
  if (said !== 'accepted') throw new Error(`The backup was not restored: ${said}`)
  await closeBoards(page)
}

export async function exportBoard(world, page, board, file) {
  world.answerDialog(saveTo(file))
  await boardAction(page, board, 'Export board')
  await until(() => existsSync(file), 'the Board file')
  await world.settle()
}

export function holdWrites(world) {
  const database = new DatabaseSync(databaseOf(world.root))
  database.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE')
  return () => { database.exec('ROLLBACK'); database.close() }
}

export const savedTexts = (world) => records(world, ['block']).map(({ payload_json: block }) => block.text)

export async function untilSaved(world, text) {
  await until(() => savedTexts(world).some((saved) => String(saved).includes(text)), `"${text}" to be saved`)
}

export const boardRows = (world) => ({
  boards: records(world, ['idea']).map(({ record_id: id, payload_json: idea }) => ({ id, name: idea.name })),
  active: look(databaseOf(world.root), (database) => database.prepare('SELECT active_idea_id AS id FROM profile_meta').get().id),
})

export const kinds = (world) => records(world).reduce((counts, { kind }) => ({ ...counts, [kind]: (counts[kind] ?? 0) + 1 }), {})

export function editManifest(root, id, edit) {
  const folder = path.join(copiesOf(root), id)
  const manifest = JSON.stringify(edit(readJson(path.join(folder, 'manifest.json'))))
  writeFileSync(path.join(folder, 'manifest.json'), manifest)
  const complete = readJson(path.join(folder, 'complete.json'))
  writeFileSync(path.join(folder, 'complete.json'), JSON.stringify({ ...complete, manifestSha256: sha256(Buffer.from(manifest)) }))
}

export const copyIds = (root) => names(copiesOf(root))

const worlds = new WeakMap()

export const blobFile = (root, bytes) => { const name = sha256(bytes); return path.join(blobsOf(root), 'sha256', name.slice(0, 2), name) }

export function journalMode(root) {
  const bytes = readFileSync(databaseOf(root)).subarray(18, 20)
  return bytes[0] === 2 && bytes[1] === 2 ? 'wal' : [...bytes].join(',')
}

export async function holdAutosave(page) {
  await worlds.get(page).settle()
  await page.evaluate(() => {
    const real = window.setTimeout.bind(window)
    window.setTimeout = (work, wait, ...args) => real(work, wait === 750 || wait === 4000 ? 600_000 : wait, ...args)
  })
}

export const lane = (cases) => cases.map((item) => ({
  ...item,
  run(world, record) {
    world.shortenTimer(5000, 60_000)
    const [open, start, closeNow] = [world.open, world.start, world.closeNow].map((work) => work.bind(world))
    world.start = (args) => start(args, { timeout: 120_000 })
    world.closeNow = (how, limit = 120_000) => closeNow(how, limit)
    world.open = async (options) => { const page = await open(options); worlds.set(page, world); return page }
    return item.run(world, record)
  },
}))

export async function killed(world) {
  const place = await world.electron.evaluate(({ app }) => app.getPath('userData'))
  await world.kill()
  const gone = () => { try { statSync(path.join(place, 'lockfile')); return false } catch (error) { return error.code === 'ENOENT' } }
  const unused = (file) => { try { renameSync(file, `${file}.check`); renameSync(`${file}.check`, file); return true } catch { return false } }
  await until(() => gone() && unused(databaseOf(world.root)) && unused(sidecarOf(world.root)) && unused(path.join(world.root, 'local-previews', 'local-html-sources.sqlite')), 'the stopped app to let go', 40_000)
}
