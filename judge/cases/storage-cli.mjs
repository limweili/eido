import { chmodSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  lane, mainText, AGENT, DAY, addNote, attempt, blobsOf, cardAt, chain, changes, cliJson, content, copiesOf, databaseOf, digestTree, editNote, goTo, head, ideaId, kinds, leaveCard, look, onBoard, openAndDescribe, pictureOn, records, resetProfile, 
  savedTexts, sidecar, sidecarOf, startFrom, status, write, writeNote, BLUE, deleteCard, boardText,
} from '../lib/storage.mjs'
import { until } from '../lib/world.mjs'

const LATER = 4 * DAY
const events = (world) => look(databaseOf(world.root), (database) => Object.fromEntries(database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'profile_%' ORDER BY name").all().map(({ name }) => [name, database.prepare(`SELECT count(*) AS rows FROM ${name}`).get().rows])))
const note = (world, board, body, revision, ...more) => ['card', 'create', '--idea', ideaId(world, board), '--kind', 'note', '--x', '900', '--y', '0', '--body', body, '--expected-revision', String(revision), ...more, ...AGENT]
const answer = ({ code, json, stderr }) => ({ code, stderr, json })
const batch = (revision, key, commands) => JSON.stringify({ version: 1, requestId: key, operation: 'command.batch', params: { version: 1, schemaVersion: 1, expectedRevision: revision, idempotencyKey: key, dryRun: false, commands: commands.map((name, index) => ({ version: 1, id: `${key}-${index}`, name: 'idea.create', payload: { name } })) } })
const list = (count, name) => Array.from({ length: count }, (_, index) => `${name} ${index}`)
const START = [{ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'judge', version: '1' } } }, { jsonrpc: '2.0', method: 'notifications/initialized' }]
const call = (id, name, args) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })

export default lane([
  {
    id: 'storage-cli-writes', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      let known = content(world)
      const step = async (name, args, options) => {
        const revision = head(world)
        const seen = await cliJson(world, args, options)
        record(name, { ...answer(seen), revisions: head(world) - revision, changes: changes(known, content(world)) })
        known = content(world)
      }
      const start = head(world)
      await step('tried only', note(world, 'Second session', 'Dry', start, '--dry-run'))
      await step('written', note(world, 'Second session', 'Once', start, '--apply', '--idempotency-key', 'key-1'))
      await step('sent again', note(world, 'Second session', 'Once', start, '--apply', '--idempotency-key', 'key-1'))
      await step('same key, other text', note(world, 'Second session', 'Twice', start, '--apply', '--idempotency-key', 'key-1'))
      await step('old revision', note(world, 'Second session', 'Late', start, '--apply', '--idempotency-key', 'key-2'))
      await step('changes', ['changes', '--since', String(start), '--limit', '200'])
      await step('64 commands', ['batch'], { input: batch(head(world), 'many', list(64, 'Made')) })
      await step('65 commands', ['batch'], { input: batch(head(world), 'too-many', list(65, 'Never')) })
      record('one bad command', answer(await cliJson(world, ['batch'], { input: batch(head(world), 'half', ['Fine', '']) })))
      record('nothing half done', changes(known, content(world)))
      record('events', events(world))
      record('sidecar', sidecar(world.root))
    },
  },
  {
    id: 'storage-history-kept', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const before = { rows: events(world), revision: head(world) }
      const calls = Array.from({ length: 5 }, (_, index) => call(index + 1, 'command.batch', { version: 1, schemaVersion: 1, expectedRevision: before.revision + index, idempotencyKey: `step-${index}`, dryRun: false, commands: [{ version: 1, id: `step-${index}`, name: 'idea.create', payload: { name: `Name ${index}` } }] }))
      const { stdout } = await world.mcp([...START, ...calls], { timeout: 240_000 })
      record('refused', stdout.filter(({ result, error }) => error || result?.isError).length)
      record('last', stdout.at(-1))
      const grown = events(world)
      record('rows', { before: before.rows, after: grown })
      const pages = []
      for (const limit of ['1', '50', '200', '201', '0']) pages.push([limit, answer(await cliJson(world, ['changes', '--since', String(before.revision), '--limit', limit]))])
      record('pages', pages)
      for (let turn = 0; turn < 2; turn++) { await world.open(); await world.close() }
      const after = events(world)
      record('after two starts', { smaller: Object.keys(grown).filter((name) => after[name] < grown[name]), chain: chain(world), after })
    },
  },
  {
    id: 'storage-cli-beside-window', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Second session')
      await writeNote(world, page, 'Shared')
      const id = records(world, ['block']).find(({ payload_json: block }) => block.text === 'Shared').parent_id
      const start = content(world)
      await editNote(page, 'Shared')
      await page.keyboard.press('End')
      await page.keyboard.insertText(' and typed')
      const made = await cliJson(world, note(world, 'Second session', 'From the CLI', head(world), '--apply'))
      const again = made.code === 0 ? made : await cliJson(world, note(world, 'Second session', 'From the CLI', head(world), '--apply'))
      record('written beside unsaved text', { code: again.code, served: again.json.cli?.servedBy })
      await cardAt(page, 'From the CLI').waitFor()
      await world.settle()
      await leaveCard(page)
      await world.settle()
      record('both are there', { texts: savedTexts(world).filter((text) => /Shared|From the CLI/.test(text)), changes: Object.fromEntries(Object.entries(changes(start, content(world))).map(([name, items]) => [name, Array.isArray(items) ? items.map((item) => item.split(' ')[0]) : Object.keys(items).map((item) => item.split(' ')[0])])) })
      const other = await cliJson(world, note(world, 'Main Idea', 'On a closed Board', head(world), '--apply'))
      record('on a closed Board', { code: other.code, served: other.json.cli?.servedBy })
      const same = await cliJson(world, ['card', 'update', id, '--idea', ideaId(world, 'Second session'), '--body', 'Changed by the CLI', '--expected-revision', String(head(world)), '--apply', ...AGENT])
      record('the same Card', { code: same.code, error: same.json.error })
      await world.settle()
      const late = async (name) => {
        const reply = await cliJson(world, ['card', 'update', id, '--idea', ideaId(world, 'Second session'), '--body', 'Written over newer text', '--expected-revision', String(head(world) - 1), '--apply', ...AGENT])
        record(name, { code: reply.code, error: reply.json.error, texts: savedTexts(world).filter((text) => /Changed by the CLI|Written over/.test(text)) })
      }
      await late('the same Card from an old revision')
      record('Board', await boardText(world, page))
      const active = await cliJson(world, ['idea', 'activate', ideaId(world, 'Main Idea'), '--expected-revision', String(head(world)), '--apply', ...AGENT])
      record('another Board made active', { code: active.code })
      await onBoard(page, 'Main Idea').catch(() => undefined)
      record('window shows', await boardText(world, page))
      await world.close()
      const later = await cliJson(world, note(world, 'Second session', 'After closing', head(world), '--apply'))
      record('after closing', { code: later.code, served: later.json.cli?.servedBy })
      await late('from an old revision after closing')
      record('history', chain(world))
      record('texts', savedTexts(world).sort())
    },
  },
  {
    id: 'storage-two-at-once', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Second session')
      await world.settle()
      const revision = head(world)
      const second = await world.start([`--eido-profile-proof-root=${world.root}`, '--eido-profile-synthetic-proof'])
      record('second window', { code: second.code, said: second.stderr.split(/\r?\n/).filter((line) => line.includes('EIDO_')), revisions: head(world) - revision })
      const locator = path.join(path.dirname(databaseOf(world.root)), 'agent-gateway.json')
      renameSync(locator, `${locator}.away`)
      record('CLI without the way in', { status: await status(world), write: answer(await cliJson(world, note(world, 'Second session', 'Refused', revision, '--apply'))), revisions: head(world) - revision })
      renameSync(`${locator}.away`, locator)
      record('CLI again', (await status(world)).reply.cli)
      await writeNote(world, page, 'The first window still works')
      await world.close()

      const held = new DatabaseSync(sidecarOf(world.root))
      held.exec('BEGIN EXCLUSIVE')
      try {
        record('locked from outside, CLI', await status(world))
        const ended = await world.start([`--eido-profile-proof-root=${world.root}`, '--eido-profile-synthetic-proof'])
        record('locked from outside, window', { code: ended.code, said: ended.stderr.split(/\r?\n/).filter((line) => line.includes('EIDO_')).map((line) => line.replace(/(EIDO_SHELL_FATAL: )\S+ \[/, '$1[')) })
      } finally { held.exec('ROLLBACK'); held.close() }
      record('free again', { shown: (await openAndDescribe(world)).shown, kept: savedTexts(world).includes('The first window still works') })
      await world.close()
    },
  },
  {
    id: 'storage-blocked-folders', area: 'storage',
    async run(world, record) {
      world.advance(LATER)
      const ready = async (prepare) => { await resetProfile(world, '0.3.0', prepare); const page = await world.open(); await goTo(page, 'Second session'); await world.settle(); return page }
      const finish = async (name, extra = {}) => { const { code } = await world.closeNow(); record(name, { code, records: kinds(world), chain: chain(world), ...extra }) }

      let page = await ready()
      rmSync(copiesOf(world.root), { recursive: true })
      writeFileSync(copiesOf(world.root), 'a file in the way')
      await writeNote(world, page, 'No copy can be made')
      await finish('copies folder blocked', { kept: savedTexts(world).includes('No copy can be made') })
      record('opens after that', (await openAndDescribe(world)).shown)
      await world.closeNow()

      page = await ready()
      renameSync(blobsOf(world.root), `${blobsOf(world.root)}.away`)
      writeFileSync(blobsOf(world.root), 'a file in the way')
      await addNote(world, page, 'With a picture')
      await pictureOn(page, BLUE, 'blue.png')
      await page.getByText("Eido couldn't open your Ideas.").or(page.getByRole('button', { name: 'blue.png' })).first().waitFor()
      record('picture folder blocked', await mainText(page))
      await finish('after the picture', { pictures: records(world, ['logical-asset']).length })

      page = await ready()
      const target = world.at('files', 'folder-in-the-way.zip')
      mkdirSync(target)
      world.answerDialog({ canceled: false, filePath: target })
      const panel = page.getByRole('dialog', { name: 'Boards', exact: true })
      await page.getByTitle(/Ctrl\+K/).click()
      await panel.getByRole('button', { name: 'More board actions' }).click()
      await page.getByRole('menuitem', { name: 'Back up all boards', exact: true }).click()
      await page.getByText(/Couldn't/).first().waitFor()
      record('backup over a folder', { said: await page.getByText(/Couldn't/).allInnerTexts(), stillFolder: statSync(target).isDirectory(), files: Object.keys(digestTree(world.at('files'))) })
      await finish('after the backup')

      await attempt(world, record, 'copies folder gone', '0.3.0', (root) => rmSync(path.dirname(copiesOf(root)), { recursive: true }))
      record('read-only file', await readOnly(world))
    },
  },
  {
    id: 'storage-pictures-stay', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const files = () => Object.keys(digestTree(blobsOf(world.root)))
      const page = await world.open()
      await goTo(page, 'Main Idea')
      await addNote(world, page, 'Blue')
      await pictureOn(page, BLUE, 'fresh.png')
      await cardAt(page, 'Blue').getByRole('button', { name: 'fresh.png' }).waitFor()
      await world.settle()
      await leaveCard(page)
      await world.settle()
      record('added', files())
      await deleteCard(page, 'Blue')
      await world.settle()
      record('Card deleted', { files: files(), assets: records(world, ['logical-asset']).length })
      await page.getByRole('button', { name: 'Undo', exact: true }).click()
      await world.settle()
      record('Card back', { files: files(), shown: await cardAt(page, 'Blue').locator('img').evaluateAll((images) => images.map((image) => image.naturalWidth)) })
      await world.close()
      await world.open()
      await world.close()
      await write(world, ['idea', 'create', 'Another'])
      record('after two starts and a CLI write', files())
    },
  },
])

async function readOnly(world) {
  await resetProfile(world, '0.3.0')
  chmodSync(databaseOf(world.root), 0o444)
  try {
    const found = await openAndDescribe(world)
    const seen = { shown: found.shown, text: found.text, status: undefined }
    if (found.page) seen.code = (await world.closeNow()).code
    seen.status = await status(world)
    return seen
  } finally { chmodSync(databaseOf(world.root), 0o666) }
}
