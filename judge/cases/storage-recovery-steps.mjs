import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  lane, DAY, change, chain, content, copies, copiesOf, databaseOf, digestTree, head, look, openAndDescribe, quarantineOf, resetProfile, restoreButtons, sha256, sidecar, sidecarOf, zeroMiddle,
} from '../lib/storage.mjs'
import { until } from '../lib/world.mjs'

const back = (page) => until(async () => await page.getByRole('button', { name: 'Search', exact: true }).count() > 0, 'the Board to come back', 30_000)
const notes = (world) => content(world).filter(({ kind }) => kind === 'block').map(({ payload_json: block }) => block.text).filter((text) => /session note/.test(text)).sort()

async function finish(world, record, name, unfinishedFresh = false) {
  const { shown, page, text } = await openAndDescribe(world)
  if (shown === 'repair') {
    record(name, { shown, text })
    if (unfinishedFresh) {
      await restoreButtons(page).last().click()
      await page.getByRole('alert').waitFor()
      record(`${name}, a copy chosen`, await page.getByRole('alert').innerText())
      await page.getByRole('button', { name: 'Start fresh with new Ideas' }).click()
    } else await restoreButtons(page).last().click()
    await back(page)
  }
  if (page && shown !== 'failed') await world.close()
  record(`${name}, afterwards`, { shown, ...(existsSync(databaseOf(world.root)) ? { revision: head(world), chain: chain(world), notes: notes(world) } : {}), sidecar: sidecar(world.root), quarantine: digestTree(quarantineOf(world.root)), stages: Object.keys(digestTree(path.dirname(databaseOf(world.root)))).filter((file) => file.includes('.stage')) })
}

function addRestore(root, state) {
  const [, , chosen] = copies(root)
  const revision = look(sidecarOf(root), (database) => database.prepare('SELECT revision_high_water AS value FROM profile_recovery_state').get().value)
  change(sidecarOf(root), (database) => database.prepare('UPDATE profile_recovery_state SET revision_high_water = ?').run(revision + 1))
  change(sidecarOf(root), (database) => database.prepare(`INSERT INTO profile_recovery_operations VALUES ('halfway', ?, ?, ?, ?, 'operation-halfway', ?, '2026-01-09T08:00:00.000Z', NULL)`)
    .run(chosen.id, chosen.revision, revision, revision + 1, state))
}

function setAside(root, folder) {
  mkdirSync(path.join(quarantineOf(root), folder), { recursive: true })
  renameSync(databaseOf(root), path.join(quarantineOf(root), folder, 'eido-profile.sqlite'))
}

function addFresh(root, state, evidence) {
  const known = look(sidecarOf(root), (database) => database.prepare('SELECT profile_id AS id, revision_high_water AS revision FROM profile_recovery_state').get())
  change(sidecarOf(root), (database) => database.prepare(`INSERT INTO profile_start_fresh_operations VALUES ('halfway', 'start-fresh-halfway', ?, ?, ?, ?, ?, ?, ?, '2026-01-09T08:00:00.000Z', NULL)`)
    .run(known.id, known.revision, evidence?.id ?? null, evidence?.revision ?? null, evidence?.sha256 ?? null, evidence?.size ?? null, state))
}

export default lane([
  {
    id: 'storage-halfway-restore', area: 'storage',
    async run(world, record) {
      world.advance(4 * DAY)
      await resetProfile(world, '0.3.0', (root) => { zeroMiddle(databaseOf(root)); addRestore(root, 'reserved') })
      await finish(world, record, 'reserved, damaged')
      await resetProfile(world, '0.3.0', (root) => addRestore(root, 'reserved'))
      await finish(world, record, 'reserved, healthy')
      await resetProfile(world, '0.3.0', (root) => { addRestore(root, 'quarantined'); setAside(root, 'operation-halfway') })
      await finish(world, record, 'quarantined')
    },
  },
  {
    id: 'storage-halfway-start-fresh', area: 'storage',
    async run(world, record) {
      world.advance(4 * DAY)
      await resetProfile(world, '0.3.0', (root) => zeroMiddle(databaseOf(root)))
      const { page } = await openAndDescribe(world)
      await page.getByRole('button', { name: 'Start fresh with new Ideas' }).click()
      await back(page)
      await world.close()
      const made = readFileSync(databaseOf(world.root))
      const evidence = { ...look(databaseOf(world.root), (database) => ({ ...database.prepare('SELECT profile_id AS id, current_revision AS revision FROM profile_meta').get() })), sha256: sha256(made), size: made.length }
      await resetProfile(world, '0.3.0', (root) => { zeroMiddle(databaseOf(root)); addFresh(root, 'reserved') })
      await finish(world, record, 'reserved', true)
      await resetProfile(world, '0.3.0', (root) => { zeroMiddle(databaseOf(root)); addFresh(root, 'quarantined'); setAside(root, 'start-fresh-halfway') })
      await finish(world, record, 'quarantined', true)
      await resetProfile(world, '0.3.0', (root) => {
        zeroMiddle(databaseOf(root)); addFresh(root, 'staged', evidence); setAside(root, 'start-fresh-halfway')
        writeFileSync(`${databaseOf(root)}.start-fresh-halfway.stage`, made.subarray(0, 5000))
      })
      await finish(world, record, 'staged, its file cut short', true)
    },
  },
])
