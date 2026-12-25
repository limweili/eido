import { rmSync } from 'node:fs'
import path from 'node:path'
import {
  AGENT, DAY, chain, changes, content, copies, copiesOf, goTo, ideaId, lane, mainText, resetProfile, richBoard, startFrom, tryOpen, writeNote,
} from '../lib/storage.mjs'
import { agePastCommands, allowSurfaces, beforeAgentEvents, cliJson, importBoard, layout, pastCommands, reshape, rewriteTable, status, withoutChangeDigests, write } from '../lib/saving-gaps.mjs'

const LATER = 4 * DAY
const area = 'storage'

async function openOlder(world, record, name, prepare) {
  await resetProfile(world, '0.3.0', (root) => reshape(root, prepare))
  await followOlder(world, record, name)
}

async function followOlder(world, record, name) {
  const before = { rows: content(world), layout: layout(world), commands: pastCommands(world) }
  const seen = { asked: await status(world), layoutKeptByAsking: JSON.stringify(layout(world)) === JSON.stringify(before.layout) }
  const { shown, page } = await tryOpen(world)
  seen.shown = shown
  if (shown !== 'Board') {
    if (page) { seen.text = await mainText(page); await world.closeNow() }
    record(name, { ...seen, changed: changes(before.rows, content(world)) })
    return
  }
  const [{ request_json: request, idempotency_key: key } = {}] = Array.isArray(before.commands) ? before.commands : []
  if (request) {
    const { payload } = JSON.parse(request).request.commands[0]
    seen.sentAgain = await cliJson(world, ['card', 'create', '--idea', payload.ideaId, '--kind', payload.kind, '--x', String(payload.position.x), '--y', String(payload.position.y), '--body', payload.body ?? payload.text, '--expected-revision', '19', '--apply', ...AGENT])
    seen.key = key
  }
  seen.trail = await cliJson(world, ['changes', 'list', '--since', '0'])
  await goTo(page, 'Second session')
  await writeNote(world, page, 'Added later')
  await write(world, ['card', 'create', '--idea', ideaId(world, 'Second session'), '--kind', 'note', '--x', '600', '--y', '900', '--body', 'Added through the command'])
  await write(world, ['idea', 'create', 'Made by a command']).catch((error) => { seen.idea = error.message })
  await world.close()
  record(name, { ...seen, changed: changes(before.rows, content(world)), layout: layout(world), commands: pastCommands(world), chain: chain(world), again: await status(world) })
}

const change = (sql) => (database) => database.exec(sql)
const narrow = (from, to) => (database) => rewriteTable(database, 'profile_agent_command_events', (sql) => sql.replace(from, to))

async function openEach(world, record, layouts) {
  await world.advance(LATER)
  for (const [name, prepare] of layouts) await openOlder(world, record, name, prepare)
}

export default lane([
  {
    id: 'saving-older-layouts', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      record('today', { layout: layout(world), commands: pastCommands(world) })
      await openEach(world, record, [
        ['commands from surface 4', (database) => { agePastCommands(database, 4); allowSurfaces(database, 4) }],
        ['commands from surface 3', (database) => { agePastCommands(database, 3); allowSurfaces(database, 3) }],
        ['commands from surface 2', (database) => { agePastCommands(database, 2); allowSurfaces(database, 2) }],
      ])
    },
  },
  {
    id: 'saving-oldest-layouts', area, seedRoot: startFrom('0.3.0'),
    run: (world, record) => openEach(world, record, [
      ['before Agent events', (database) => beforeAgentEvents(database)],
      ['before Agent names', (database) => beforeAgentEvents(database, { signed: false })],
    ]),
  },
  {
    id: 'saving-layout-before-commands', area,
    async run(world, record) {
      const page = await world.open()
      await importBoard(world, page, 'Second session', richBoard())
      await writeNote(world, page, 'Written long ago')
      await world.close()
      for (const { id } of copies(world.root)) rmSync(path.join(copiesOf(world.root), id), { recursive: true })
      reshape(world.root, (database) => {
        database.exec('DROP TABLE profile_agent_command_record_changes; DROP TABLE profile_agent_command_events; ALTER TABLE profile_meta DROP COLUMN seed_profile_agent_event_manifest_json')
        withoutChangeDigests(database)
        rewriteTable(database, 'profile_records', (sql) => sql.replace(/'profile-agent-event',\s*/, ''))
      })
      await world.advance(LATER)
      await followOlder(world, record, 'before any command')
    },
  },
  {
    id: 'saving-broken-layouts', area, seedRoot: startFrom('0.3.0'),
    run: (world, record) => openEach(world, record, [
      ['no digests after a command', withoutChangeDigests],
      ['one digest column', change('ALTER TABLE profile_gui_projection_record_changes DROP COLUMN after_digest')],
      ['one Agent table', change('DROP TABLE profile_agent_command_record_changes')],
      ['no Agent tables', change('DROP TABLE profile_agent_command_record_changes; DROP TABLE profile_agent_command_events')],
      ['one Agent column', change('ALTER TABLE profile_agent_command_events DROP COLUMN profile_agent_event_ids_json')],
      ['no seed list', change('ALTER TABLE profile_meta DROP COLUMN seed_profile_agent_event_manifest_json')],
      ['surfaces of a later version', narrow('(1, 2, 3, 4, 5)', '(1, 2, 3, 4, 5, 6)')],
      ['a view in place of a table', change('ALTER TABLE profile_agent_command_record_changes RENAME TO kept; CREATE VIEW profile_agent_command_record_changes AS SELECT * FROM kept')],
    ]),
  },
])
