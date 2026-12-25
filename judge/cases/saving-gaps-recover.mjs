import { DatabaseSync } from 'node:sqlite'
import { cpSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  AGENT, DAY, askRestore, boardRows, boardText, change, changes, closeBoards, content, copies, copiesDialog, copiesOf, copyIds, databaseOf, editManifest, fixture, goTo, head, ideaId, labels, lane, mainText, names, quarantineOf, readJson, records, resetProfile, restoreButtons, saveBackup, savedTexts, sha256, sidecar, sidecarOf, startFrom, tryOpen, writeInput, writeNote, zeroMiddle,
} from '../lib/storage.mjs'
import { cliJson, fullBoard, historyEvents, importBoard, reshape, status, write } from '../lib/saving-gaps.mjs'

const area = 'storage'
const LATER = 4 * DAY

function toRecordVersion(version, more = () => undefined) {
  return (database) => {
    database.exec(`PRAGMA foreign_keys = OFF; BEGIN;
CREATE TABLE older AS SELECT * FROM profile_records;
DROP TABLE profile_records;
CREATE TABLE profile_records (profile_id TEXT NOT NULL, record_id TEXT NOT NULL, kind TEXT NOT NULL, owner_id TEXT NOT NULL, parent_id TEXT, ordinal INTEGER NOT NULL CHECK (ordinal >= 0), record_version INTEGER NOT NULL CHECK (record_version = ${version}), created_revision INTEGER NOT NULL CHECK (created_revision >= 0), updated_revision INTEGER NOT NULL CHECK (updated_revision >= created_revision), payload_json TEXT NOT NULL, PRIMARY KEY (profile_id, record_id));
INSERT INTO profile_records SELECT profile_id, record_id, kind, owner_id, parent_id, ordinal, ${version}, created_revision, updated_revision, payload_json FROM older;
DROP TABLE older;
CREATE INDEX profile_records_owner_order ON profile_records(profile_id, kind, owner_id, ordinal);
CREATE INDEX profile_records_revision ON profile_records(profile_id, updated_revision);
UPDATE profile_meta SET record_version = ${version};
COMMIT;`)
    more(database)
  }
}

const edit = (database, kind, wanted, work) => {
  for (const { record_id: id, payload_json: text } of database.prepare('SELECT record_id, payload_json FROM profile_records WHERE kind = ?').all(kind)) {
    const payload = JSON.parse(text)
    if (wanted(payload)) database.prepare('UPDATE profile_records SET payload_json = ? WHERE record_id = ?').run(JSON.stringify(work(payload)), id)
  }
}
const oldMods = (database) => {
  const mod = { id: 'old-mod', label: 'Retired controller', controls: [] }
  edit(database, 'card', ({ kind }) => kind === 'note', (payload) => ({ ...payload, mod }))
  edit(database, 'intent-event', ({ data }) => data?.card?.kind === 'note', (payload) => ({ ...payload, data: { ...payload.data, card: { ...payload.data.card, mod } } }))
}
async function untilTaken(world, name) {
  const replies = []
  while (replies.length < 3 && replies.at(-1)?.code !== 0) replies.push(await cliJson(world, ['idea', 'create', name, '--expected-revision', String(head(world)), '--apply', ...AGENT]))
  return replies
}
const withoutCopies = (root) => rmSync(copiesOf(root), { recursive: true, force: true })
const outcome = async (world, start) => ({ boards: boardRows(world), texts: savedTexts(world), changes: changes(start, content(world)), copies: copies(world.root).length, aside: names(quarantineOf(world.root)).length })

export default lane([
  {
    id: 'saving-first-record-version', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      for (const [name, prepare, keepCopies] of [
        ['records of version 1 with old Mods', toRecordVersion(1, oldMods)],
        ['records of version 1 and copies', toRecordVersion(1), true],
        ['records of version 1 beside version 2', toRecordVersion(1, (database) => database.exec('UPDATE profile_meta SET record_version = 2'))],
        ['records of version 3', toRecordVersion(3)],
        ['records of version 0', toRecordVersion(0)],
        ['records of version 1 from another app', toRecordVersion(1, (database) => { database.exec('PRAGMA ignore_check_constraints = ON'); database.exec("UPDATE profile_meta SET source = 'someone-else'") })],
      ]) {
        await resetProfile(world, '0.3.0', (root) => { reshape(root, prepare); if (!keepCopies) withoutCopies(root) })
        const start = content(world)
        const asked = await status(world)
        const { shown, page } = await tryOpen(world)
        const seen = { asked, shown }
        if (shown === 'Board') {
          seen.names = boardRows(world)
          await writeNote(world, page, 'Written after the change')
          await world.close()
        } else if (page) { seen.text = await mainText(page); seen.closed = (await world.closeNow()).code }
        record(name, { ...seen, after: await outcome(world, start), again: await status(world) })
      }
    },
  },
  {
    id: 'saving-agent-history-in-backup', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      const spec = JSON.stringify({ version: 1, kind: 'switch', title: 'EVIDENCE LENS', identity: 'mint', treatment: null, state: { items: [{ label: 'SKEPTICAL', on: true, frame: 'Challenge every claim.' }] } })
      const steps = {}
      steps.idea = await write(world, ['idea', 'create', 'Made by a command'])
      steps.template = await cliJson(world, ['mod', 'template', 'create', 'template-judge', '--spec', spec, '--expected-revision', String(head(world)), '--apply', ...AGENT])
      record('commands', steps)
      const page = await world.open()
      const run = { kind: 'agent', client: 'judge', sessionId: 'session-1' }
      const { runs } = fullBoard()
      await importBoard(world, page, 'Run by an agent', {
        ...fullBoard(), runs: runs.map((one, index) => (index === 0 ? { ...one, triggeredBy: run } : one)),
        intentLog: historyEvents().map((event) => (event.type === 'run.started' ? { ...event, data: { ...event.data, run: { ...event.data.run, triggeredBy: run } } } : event)),
      })
      record('events', records(world, ['profile-agent-event']))
      record('trail', await cliJson(world, ['changes', 'list', '--since', '0']))
      const made = await saveBackup(world, page, world.at('files', 'agent.zip'))
      record('backup', made)
      await closeBoards(page)
      await world.settle()
      const start = content(world)
      record('command after the backup', await untilTaken(world, 'Made after the backup'))
      record('restore', { said: await askRestore(world, page, world.at('files', 'agent.zip')), changes: changes(start, content(world)) })
      await closeBoards(page)
      record('trail after the restore', await cliJson(world, ['changes', 'list', '--since', '0']))
      await world.settle()
      record('command after the restore', await untilTaken(world, 'Made after the restore'))
      await goTo(page, 'Run by an agent')
      await writeNote(world, page, 'Still works')
      record('events after', records(world, ['profile-agent-event']))
      await world.close()
      record('status', await status(world))
      const again = await world.open()
      record('opened again', await boardText(world, again))
      await world.close()
    },
  },
  {
    id: 'saving-locked-profile', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Second session')
      await writeNote(world, page, 'Must stay')
      const start = content(world)
      const lock = () => {
        const database = new DatabaseSync(databaseOf(world.root), { readOnly: true })
        database.prepare('SELECT count(*) AS count FROM profile_records').get()
        return () => database.close()
      }
      const backup = writeInput(world, 'given.zip', fixture('0.3.0')['backup.zip'])
      let free = lock()
      record('restore a backup while locked', { said: await askRestore(world, page, backup), changes: changes(start, content(world)), aside: names(quarantineOf(world.root)).length })
      await closeBoards(page)
      const dialog = await copiesDialog(page)
      record('copies while locked', await labels(restoreButtons(dialog)))
      await restoreButtons(dialog).nth(0).click()
      await page.getByText(/Couldn't|couldn't/).first().waitFor()
      await world.settle()
      record('restore a copy while locked', { said: await page.getByText(/Couldn't|couldn't/).allInnerTexts(), changes: changes(start, content(world)) })
      free()
      await dialog.getByRole('button', { name: /Cancel|Close/ }).first().click()
      await dialog.waitFor({ state: 'hidden' })
      await closeBoards(page)
      await writeNote(world, page, 'Still works after both')
      record('afterwards', { revision: head(world), texts: savedTexts(world).filter((text) => /Must stay|Still works/.test(text)) })
      free = lock()
      record('command while locked', await cliJson(world, ['idea', 'create', 'While locked', '--expected-revision', String(head(world)), '--apply', ...AGENT]))
      free()
      record('restore when free', { said: await askRestore(world, page, backup), changes: changes(start, content(world)) })
      await closeBoards(page)
      await world.close()
      record('status', await status(world))
    },
  },
  {
    id: 'saving-damaged-and-in-use', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      const back = async (page) => { await page.getByRole('button', { name: 'Search', exact: true }).first().waitFor(); await world.settle() }
      for (const [name, finish] of [
        ['a copy', async (page) => restoreButtons(page).first().click()],
        ['a fresh start', async (page) => page.getByRole('button', { name: 'Start fresh with new Ideas' }).click()],
      ]) {
        await resetProfile(world, '0.3.0', (root) => zeroMiddle(databaseOf(root)))
        const { shown, page } = await tryOpen(world)
        const seen = { shown }
        const held = new DatabaseSync(databaseOf(world.root), { readOnly: true })
        const refused = async (work) => {
          await work()
          await page.getByRole('alert').waitFor()
          return { said: await page.getByRole('alert').innerText(), page: await mainText(page), aside: names(quarantineOf(world.root)) }
        }
        seen.first = await refused(() => finish(page))
        held.close()
        seen.offered = await labels(page.getByRole('button'))
        await finish(page)
        await back(page)
        seen.boards = boardRows(world)
        await world.close()
        record(name, { ...seen, sidecar: sidecar(world.root), aside: names(quarantineOf(world.root)), status: await status(world) })
      }
    },
  },
  {
    id: 'saving-cut-off-at-the-end', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      const kept = world.at('files', 'kept')
      const back = async (page) => { await page.getByRole('button', { name: 'Search', exact: true }).first().waitFor(); await world.settle() }
      const unfinished = (table, state) => () => change(sidecarOf(world.root), (database) => database.prepare(`UPDATE ${table} SET state = ?, completed_at = NULL`).run(state))
      for (const [name, table, states, finish] of [
        ['a copy', 'profile_recovery_operations', ['promoted', 'quarantined', 'reserved'], (page) => restoreButtons(page).first().click()],
        ['a fresh start', 'profile_start_fresh_operations', ['promoted', 'staged', 'quarantined'], (page) => page.getByRole('button', { name: 'Start fresh with new Ideas' }).click()],
      ]) {
        await resetProfile(world, '0.3.0', (root) => zeroMiddle(databaseOf(root)))
        const { page } = await tryOpen(world)
        await finish(page)
        await back(page)
        await world.close()
        rmSync(kept, { recursive: true, force: true })
        cpSync(path.dirname(path.dirname(databaseOf(world.root))), kept, { recursive: true })
        const ways = [...states.map((state) => [state, unfinished(table, state)]), ['no notes about it', () => rmSync(sidecarOf(world.root))]]
        for (const [state, spoil] of ways) {
          await resetProfile(world, '0.3.0', (root) => {
            rmSync(path.dirname(path.dirname(databaseOf(root))), { recursive: true, force: true })
            cpSync(kept, path.dirname(path.dirname(databaseOf(root))), { recursive: true })
            spoil()
          })
          const seen = { asked: await status(world) }
          const { shown, page: next } = await tryOpen(world)
          if (shown === 'Board') { await writeNote(world, next, 'Written afterwards'); await world.close() } else if (next) { seen.text = await mainText(next); await world.closeNow() }
          record(`${name}, ${state}`, { ...seen, shown, boards: boardRows(world), texts: savedTexts(world), sidecar: names(path.dirname(databaseOf(world.root))).includes(path.basename(sidecarOf(world.root))) ? sidecar(world.root) : 'none', aside: names(quarantineOf(world.root)) })
        }
      }
    },
  },
  {
    id: 'saving-copy-with-unreadable-parts', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Second session')
      await writeNote(world, page, 'Newer than the copy')
      const id = copyIds(world.root).at(-1)
      const file = path.join(copiesOf(world.root), id, 'profile.sqlite')
      const [note] = records(world, ['card'], file).filter(({ payload_json: made }) => made.kind === 'note')
      change(file, (database) => database.prepare('UPDATE profile_records SET payload_json = ? WHERE record_id = ?').run(JSON.stringify({ ...note.payload_json, kind: 'hologram' }), note.record_id))
      const database = { sha256: sha256(readFileSync(file)), size: statSync(file).size }
      editManifest(world.root, id, (manifest) => ({ ...manifest, database: { ...manifest.database, ...database } }))
      const seal = path.join(copiesOf(world.root), id, 'complete.json')
      writeFileSync(seal, JSON.stringify({ ...readJson(seal), databaseSha256: database.sha256 }))
      const start = content(world)
      const dialog = await copiesDialog(page)
      record('offered', await labels(restoreButtons(dialog)))
      record('dialog', await dialog.innerText())
      await restoreButtons(dialog).nth(0).click()
      await dialog.waitFor({ state: 'hidden' })
      await world.settle()
      record('restored', { changes: changes(start, content(world)), board: await boardText(world, page) })
      await world.close()
      record('status', await status(world))
    },
  },
])
