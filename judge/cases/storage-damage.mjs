import { copyFileSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  lane, DAY, addNote, attempt, change, claimFile, content, copies, copiesOf, databaseOf, digestTree, fixture, head, labels, mainText, openAndDescribe, pick, quarantineOf, resetProfile, restoreButtons, sha256, CANCEL_OPEN,
  goTo, sidecar, sidecarOf, status, writeInPlace, writeInput, writeNote, zeroMiddle, chain, boardText,
} from '../lib/storage.mjs'
import { until } from '../lib/world.mjs'

const LATER = 4 * DAY
const noCopies = (root) => rmSync(copiesOf(root), { recursive: true, force: true })
const damage = (root) => zeroMiddle(databaseOf(root))
const AXES = ['profile_version', 'schema_version', 'record_version', 'asset_version', 'app_version', 'command_version', 'export_version']

async function openDamaged(world, prepare = damage) {
  await resetProfile(world, '0.3.0', prepare)
  const original = readFileSync(databaseOf(world.root))
  const found = await openAndDescribe(world)
  if (found.shown !== 'repair') throw new Error(`The app showed ${found.shown}`)
  return { ...found, original }
}

const boardComesBack = (page) => until(async () => await page.getByRole('button', { name: 'Search', exact: true }).count() > 0, 'the Board to come back', 30_000)

function describeRepaired(world, original) {
  return {
    originalKept: Object.values(digestTree(quarantineOf(world.root))).includes(`${original.length}:${sha256(original)}`),
    quarantine: Object.keys(digestTree(quarantineOf(world.root))), sidecar: sidecar(world.root), copies: copies(world.root), chain: chain(world), records: content(world),
  }
}

export default lane([
  {
    id: 'storage-unopenable-files', area: 'storage',
    async run(world, record) {
      world.advance(LATER)
      await attempt(world, record, 'random bytes', '0.3.0', (root) => writeInPlace(databaseOf(root), Buffer.alloc(40_000, 'not a database ')))
      await attempt(world, record, 'cut in half', '0.3.0', (root) => { const bytes = readFileSync(databaseOf(root)); writeInPlace(databaseOf(root), bytes.subarray(0, bytes.length / 2)) })
      await attempt(world, record, 'empty file', '0.3.0', (root) => writeInPlace(databaseOf(root), Buffer.alloc(0)))
      await attempt(world, record, 'folder in its place', '0.3.0', (root) => { rmSync(databaseOf(root)); mkdirSync(databaseOf(root)) })
      await attempt(world, record, 'missing table', '0.3.0', (root) => change(databaseOf(root), (database) => database.exec('DROP TABLE profile_records')))
      await attempt(world, record, 'broken revision chain', '0.3.0', (root) => change(databaseOf(root), (database) => database.exec('PRAGMA foreign_keys = OFF; DELETE FROM profile_revisions WHERE revision = 5')))
    },
  },
  {
    id: 'storage-file-authority', area: 'storage',
    async run(world, record) {
      world.advance(LATER)
      await attempt(world, record, 'no owner file', '0.3.0', (root) => rmSync(sidecarOf(root)))
      await attempt(world, record, 'no Profile file', '0.3.0', (root) => rmSync(databaseOf(root)))
      await attempt(world, record, 'copied Profile file', '0.3.0', (root) => { copyFileSync(databaseOf(root), `${databaseOf(root)}.new`); renameSync(databaseOf(root), `${databaseOf(root)}.old`); renameSync(`${databaseOf(root)}.new`, databaseOf(root)) })
      await attempt(world, record, 'other volume number', '0.3.0', (root) => change(sidecarOf(root), (database) => database.exec("UPDATE profile_owner_generation SET profile_device = '12345'")))
      await attempt(world, record, 'other Profile', '0.3.0', (root) => { writeInPlace(databaseOf(root), fixture('0.2.0-released')['profile.sqlite']); claimFile(root) })
      await attempt(world, record, 'hard link', '0.3.0', (root) => linkSync(databaseOf(root), `${databaseOf(root)}.second-name`))
    },
  },
  {
    id: 'storage-future-version', area: 'storage',
    async run(world, record) {
      world.advance(LATER)
      const raise = (axis) => (root) => change(databaseOf(root), (database) => database.exec(`UPDATE profile_meta SET ${axis} = ${axis} + 1`))
      for (const axis of AXES) await attempt(world, record, axis, '0.3.0', raise(axis), { window: ['profile_version', 'record_version'].includes(axis) })
      await resetProfile(world, '0.3.0', raise('schema_version'))
      record('through MCP', await world.mcp([
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'judge', version: '1' } } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'profile.status', arguments: {} } },
      ]).catch((error) => ({ failed: String(error.message).split('\n')[0] })))
      await attempt(world, record, 'copy from a later version', '0.3.0', (root) => {
        const newest = path.join(copiesOf(root), copies(root).at(-1).id, 'manifest.json')
        writeFileSync(newest, readFileSync(newest, 'utf8').replace('"schema":1', '"schema":2'))
        damage(root)
      }, { cli: false })
    },
  },
  {
    id: 'storage-recovery-restore-copy', area: 'storage',
    async run(world, record) {
      world.advance(LATER)
      const { page, text, original } = await openDamaged(world)
      record('screen', await world.screen())
      record('text', text)
      record('offered', await labels(restoreButtons(page)))
      await restoreButtons(page).nth(1).click()
      await boardComesBack(page)
      record('restored Board', await boardText(world, page))
      await writeNote(world, page, 'After the repair')
      await world.close()
      record('repaired', describeRepaired(world, original))
      record('status', await status(world))
      const again = await openAndDescribe(world)
      record('opens again', { shown: again.shown, revision: head(world) })
      await world.close()

      const bad = await openDamaged(world, (root) => {
        damage(root)
        const [first] = copies(root)
        change(path.join(copiesOf(root), first.id, 'profile.sqlite'), (database) => database.exec("UPDATE profile_meta SET active_idea_id = 'nowhere'"))
      })
      record('offered with one bad copy', await labels(restoreButtons(bad.page)))
      const chosen = copies(world.root).at(-1).id
      writeFileSync(path.join(copiesOf(world.root), chosen, 'complete.json'), '{}')
      await restoreButtons(bad.page).first().click()
      await bad.page.getByRole('alert').waitFor()
      record('copy went bad while open', await mainText(bad.page))
      record('bad copy screen', await world.screen())
      await world.closeNow()
      record('nothing restored', { sidecar: sidecar(world.root), same: readFileSync(databaseOf(world.root)).equals(bad.original) })
    },
  },
  {
    id: 'storage-recovery-backup-and-fresh', area: 'storage',
    async run(world, record) {
      world.advance(LATER)
      const good = writeInput(world, 'good.zip', fixture('0.3.0')['backup.zip'])
      const bad = writeInput(world, 'bad.zip', fixture('0.3.0')['backup.zip'].subarray(0, 900))
      const { page, text, original } = await openDamaged(world, (root) => { damage(root); noCopies(root) })
      record('text without copies', text)
      record('screen without copies', await world.screen())
      const restore = page.getByRole('button', { name: 'Restore from backup', exact: true })
      world.answerDialog(CANCEL_OPEN, pick(bad), pick(good))
      await restore.click()
      await restore.waitFor()
      record('after cancel', await mainText(page))
      await restore.click()
      await page.getByRole('alert').getByText(/Couldn't/).waitFor()
      await page.getByText('Restoring', { exact: true }).waitFor({ state: 'hidden' })
      record('after a bad file', await mainText(page))
      record('unchanged so far', readFileSync(databaseOf(world.root)).equals(original))
      await restore.click()
      await boardComesBack(page)
      record('Board from the backup', await boardText(world, page))
      await goTo(page, 'Main Idea')
      await writeNote(world, page, 'After the backup')
      await world.close()
      record('from the backup', describeRepaired(world, original))
      record('dialogs', world.desktop().filter(({ call }) => /Dialog/.test(call)))

      const second = await openDamaged(world)
      await second.page.getByRole('button', { name: 'Start fresh with new Ideas' }).click()
      await boardComesBack(second.page)
      record('fresh Board', await second.page.locator('body').innerText())
      await addNote(world, second.page, 'A new start')
      await world.settle()
      await world.close()
      record('fresh', describeRepaired(world, second.original))
      const after = await openAndDescribe(world)
      record('fresh opens again', { shown: after.shown, revision: head(world) })
      await world.close()
    },
  },
])
