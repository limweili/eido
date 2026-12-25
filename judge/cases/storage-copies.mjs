import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  lane, AGENT, DAY, addNote, claimFile, databaseOf, fixture, openAndDescribe, writeInPlace, change, changes, content, copies, copiesDialog, copiesOf, copyIds, editManifest, goTo, head, ideaId, labels, readJson, records, resetProfile, restoreButtons, sha256, sidecar, sidecarOf, startFrom, status, untilSaved, write, writeNote,
} from '../lib/storage.mjs'
import { until } from '../lib/world.mjs'

const LATER = 4 * DAY

function newest(world) {
  const { id } = copies(world.root).at(-1)
  const folder = path.join(copiesOf(world.root), id)
  const file = path.join(folder, 'profile.sqlite')
  return {
    id, manifest: readJson(path.join(folder, 'manifest.json')), complete: readJson(path.join(folder, 'complete.json')),
    sameRecords: JSON.stringify(records(world, undefined, file)) === JSON.stringify(records(world)), digest: sha256(readFileSync(file)),
  }
}

function cloneCopy(root, name, createdAt) {
  const from = readJson(path.join(copiesOf(root), copyIds(root).find((id) => id.startsWith('revision-30-')), 'manifest.json')).candidateId
  const id = `revision-30-${name}`
  cpSync(path.join(copiesOf(root), from), path.join(copiesOf(root), id), { recursive: true })
  const file = path.join(copiesOf(root), id, 'complete.json')
  writeFileSync(file, JSON.stringify({ ...readJson(file), candidateId: id, completedAt: createdAt }))
  editManifest(root, id, (manifest) => ({ ...manifest, candidateId: id, createdAt }))
}

export default lane([
  {
    id: 'storage-copy-on-close', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const known = () => copyIds(world.root)
      let before = known()
      const step = (name, extra) => { const now = known(); record(name, { added: now.filter((id) => !before.includes(id)), gone: before.filter((id) => !now.includes(id)), revision: head(world), ...extra }); before = now }
      const page = await world.open()
      await goTo(page, 'Second session')
      await writeNote(world, page, 'A reason to copy')
      await world.close()
      step('an edit', newest(world))
      await world.open()
      await world.close()
      step('nothing changed', newest(world))
      await status(world)
      step('a CLI read')
      world.advance(DAY)
      await write(world, ['card', 'create', '--idea', ideaId(world, 'Second session'), '--kind', 'note', '--x', '900', '--y', '0', '--body', 'By CLI'])
      step('a CLI write', newest(world))
      world.advance(DAY)
      const { stdout } = await world.mcp([
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'judge', version: '1' } } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'command.batch', arguments: { version: 1, schemaVersion: 1, expectedRevision: head(world), idempotencyKey: 'from-mcp', dryRun: false, commands: [{ version: 1, id: 'papaya', name: 'idea.create', payload: { name: 'By MCP' } }] } } },
      ])
      step('an MCP write', { failed: Boolean(stdout.at(-1).result?.isError), ...newest(world) })
      rmSync(path.join(copiesOf(world.root), before.at(-1), 'complete.json'))
      await world.open()
      await world.close()
      step('the last copy was incomplete')
    },
  },
  {
    id: 'storage-idle-copy', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      world.shortenTimer(300_000, 4000)
      const page = await world.open()
      await goTo(page, 'Second session')
      const start = copyIds(world.root)
      const fresh = () => { try { return copies(world.root).filter(({ id, whole }) => whole && !start.includes(id)) } catch (error) { if (error.code !== 'ENOENT') throw error; return [] } }
      const copied = async (text) => {
        let found = []
        await until(() => { found = fresh(); return found.some(({ revision }) => revision === head(world)) && content(world).some(({ payload_json: block }) => String(block.text ?? '').includes(text)) }, `a copy with ${text}`, 30_000)
        return found
      }
      await addNote(world, page, 'papaya')
      await untilSaved(world, 'papaya')
      const early = await copied('papaya')
      record('after a pause', early.some(({ revision }) => revision === head(world)))
      for (const word of ['kumquat', 'lychee', 'mangosteen']) {
        await page.keyboard.insertText(` ${word}`)
        await copied(word)
      }
      await page.keyboard.insertText(' durian')
      await untilSaved(world, 'durian')
      await world.close()
      record('after closing', { stay: fresh().length, current: fresh().at(-1).revision === head(world), earlierDaysKept: start.every((id) => copyIds(world.root).includes(id)) })
    },
  },
  {
    id: 'storage-copy-retention', area: 'storage',
    async run(world, record) {
      world.advance(LATER)
      for (const zone of ['UTC', 'Pacific/Auckland']) {
        world.environment.TZ = zone
        await resetProfile(world, '0.3.0', (root) => {
          for (let day = 0; day < 10; day++) for (const hour of ['01', '11', '23']) cloneCopy(root, `day${day}-${hour}`, new Date(Date.parse(`2026-01-09T${hour}:30:00.000Z`) - (day + 1) * 86_400_000).toISOString())
          for (const name of ['day0-11', 'day1-23', 'day4-23']) { const file = path.join(copiesOf(root), `revision-30-${name}`, 'profile.sqlite'); writeFileSync(file, readFileSync(file).subarray(0, 9000)) }
          rmSync(path.join(copiesOf(root), 'revision-30-day2-23', 'complete.json'))
          mkdirSync(path.join(copiesOf(root), 'not a copy'))
          change(sidecarOf(root), (database) => {
            database.exec('CREATE TABLE IF NOT EXISTS profile_recovery_kept_copies (candidate_id TEXT PRIMARY KEY, kept_at TEXT NOT NULL) STRICT')
            const keep = database.prepare('INSERT INTO profile_recovery_kept_copies VALUES (?, ?)')
            keep.run('revision-30-day9-01', '2026-01-08T09:00:00.000Z')
            keep.run('revision-30-day8-01', '2026-01-01T09:00:00.000Z')
          })
        })
        const page = await world.open()
        await goTo(page, 'Second session')
        const dialog = await copiesDialog(page)
        record(`${zone}, offered before`, await labels(restoreButtons(dialog)))
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'hidden' })
        await writeNote(world, page, 'Time to tidy')
        await world.close()
        record(`${zone}, kept`, copyIds(world.root))
        record(`${zone}, kept rows`, sidecar(world.root).kept)
      }
    },
  },
  {
    id: 'storage-bad-copies', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const file = (id, name) => path.join(copiesOf(world.root), id, name)
      const bend = {
        'one byte changed': (id) => { const bytes = readFileSync(file(id, 'profile.sqlite')); bytes[30_000] ^= 1; writeFileSync(file(id, 'profile.sqlite'), bytes) },
        'manifest changed': (id) => writeFileSync(file(id, 'manifest.json'), readFileSync(file(id, 'manifest.json'), 'utf8').replace('"version":1', '"version":2')),
        'not complete': (id) => rmSync(file(id, 'complete.json')),
        'another Profile': (id) => editManifest(world.root, id, (manifest) => ({ ...manifest, profileId: 'profile:00000000-0000-4000-8000-000000000000' })),
        'later than now': (id) => editManifest(world.root, id, (manifest) => ({ ...manifest, sourceRevision: 999 })),
        gone: (id) => rmSync(path.join(copiesOf(world.root), id), { recursive: true }),
      }
      const page = await world.open()
      await goTo(page, 'Second session')
      await writeNote(world, page, 'Must stay')
      const start = content(world)
      const keep = path.join(world.at('files'), 'kept-copies')
      cpSync(copiesOf(world.root), keep, { recursive: true })
      for (const [name, damage] of Object.entries(bend)) {
        const dialog = await copiesDialog(page)
        const chosen = copyIds(world.root).filter((id) => existsSync(path.join(keep, id))).at(-1)
        damage(chosen)
        await restoreButtons(dialog).first().click()
        await dialog.getByRole('alert').waitFor()
        record(name, { message: await dialog.getByRole('alert').innerText(), offered: await labels(restoreButtons(dialog)), changes: changes(start, content(world)) })
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'hidden' })
        const later = await copiesDialog(page)
        record(`${name}, opened again`, await labels(restoreButtons(later)))
        await page.keyboard.press('Escape')
        await later.waitFor({ state: 'hidden' })
        for (const id of copyIds(world.root).filter((item) => existsSync(path.join(keep, item)))) rmSync(path.join(copiesOf(world.root), id), { recursive: true })
        cpSync(keep, copiesOf(world.root), { recursive: true })
      }
      await writeNote(world, page, 'Still saves')
      await world.close()
      record('restores left', sidecar(world.root).restores)
      record('at the end', changes(start, content(world)))

      await resetProfile(world, '0.3.0', (root) => {
        const [, earlier] = copies(root)
        writeInPlace(databaseOf(root), readFileSync(path.join(copiesOf(root), earlier.id, 'profile.sqlite')))
        change(sidecarOf(root), (database) => database.prepare('UPDATE profile_recovery_state SET revision_high_water = ?').run(earlier.revision))
        for (const [name, bytes] of Object.entries(fixture('0.2.0-released'))) {
          if (!name.includes('.recovery/generations/')) continue
          const to = path.join(copiesOf(root), name.split('/generations/')[1])
          mkdirSync(path.dirname(to), { recursive: true })
          writeFileSync(to, bytes)
        }
        claimFile(root)
      })
      const older = await openAndDescribe(world)
      const seen = { shown: older.shown, text: older.text, revision: head(world), present: copyIds(world.root) }
      if (older.shown === 'Board') {
        await goTo(older.page, 'Main Idea')
        seen.offered = await labels(restoreButtons(await copiesDialog(older.page)))
        await world.close()
      } else await world.closeNow()
      record('copies made by later work and by another Profile', { ...seen, after: copyIds(world.root) })
    },
  },
])
