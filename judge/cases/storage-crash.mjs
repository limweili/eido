import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import {
  lane, startAndEnd, killed, AGENT, DAY, addNote, chain, databaseOf, digestTree, goTo, head, ideaId, openAndDescribe, resetProfile, savedTexts, sidecar, startFrom, status, untilSaved, writeInPlace, quarantineOf, cliJson,
} from '../lib/storage.mjs'
import { until } from '../lib/world.mjs'

const LATER = 4 * DAY
const wal = (world) => `${databaseOf(world.root)}-wal`

async function whenFree(work) {
  for (let attempt = 1; ; attempt++) {
    try { return work() } catch (error) {
      if (attempt === 60) throw error
      await new Promise((done) => setTimeout(done, 100))
    }
  }
}

async function killAfterSaving(world, text) {
  const page = await world.open()
  await goTo(page, 'Second session')
  await addNote(world, page, text)
  await untilSaved(world, text)
  await killed(world)
}

export default lane([
  {
    id: 'storage-crash-journal', area: 'storage',
    async run(world, record) {
      world.advance(LATER)
      const variants = {
        whole: () => undefined,
        'index file gone': () => rmSync(`${databaseOf(world.root)}-shm`, { force: true }),
        'journal gone': () => rmSync(wal(world)),
        'journal cut': () => writeInPlace(wal(world), readFileSync(wal(world)).subarray(0, statSync(wal(world)).size >> 1)),
        'journal scrambled': () => { const bytes = readFileSync(wal(world)); bytes.fill(7, 0, 64); writeInPlace(wal(world), bytes) },
      }
      for (const [name, damage] of Object.entries(variants)) {
        await resetProfile(world, '0.3.0')
        await killAfterSaving(world, 'Saved, then the power went')
        const waiting = existsSync(wal(world)) && statSync(wal(world)).size > 0
        await whenFree(damage)
        const { shown, page, text } = await openAndDescribe(world)
        const seen = { waiting, shown, text }
        if (shown === 'Board') { seen.notice = await page.getByText(/copy|restored|recover/i).allInnerTexts(); await goTo(page, 'Second session'); await world.close(); Object.assign(seen, { kept: savedTexts(world).includes('Saved, then the power went'), chain: chain(world) }) } else if (page) await world.closeNow()
        record(name, { ...seen, quarantine: Object.keys(digestTree(quarantineOf(world.root))).map((file) => file.replace(/[0-9a-f-]{36}/, 'id')), generation: sidecar(world.root).generation })
      }
    },
  },
  {
    id: 'storage-crash-moments', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const lost = []
      const opened = []
      const promised = []
      for (const [index, delay] of [0, 400, 750, 900, 1300].entries()) {
        const page = await world.open()
        await goTo(page, 'Second session')
        await addNote(world, page, `Safe ${index}.`)
        await untilSaved(world, `Safe ${index}.`)
        promised.push(`Safe ${index}.`)
        await page.keyboard.type(` Maybe ${index}.`)
        await new Promise((done) => setTimeout(done, delay))
        await killed(world)
        const again = await openAndDescribe(world)
        if (again.shown !== 'Board') throw new Error(`Not opened after ${delay}: ${JSON.stringify(await startAndEnd(world))}`)
        opened.push(again.shown)
        await killed(world)
        const texts = await whenFree(() => savedTexts(world))
        for (const text of promised) if (!texts.some((saved) => saved.includes(text))) lost.push(text)
        for (const saved of texts.filter((text) => text.startsWith(`Safe ${index}.`))) if (!` Maybe ${index}.`.startsWith(saved.slice(`Safe ${index}.`.length))) lost.push(`a broken text: ${saved}`)
        const { unbroken, headIsLast, integrity } = await whenFree(() => chain(world))
        if (!unbroken || !headIsLast || integrity !== 'ok') lost.push(`history after ${delay}`)
      }
      record('opened each time', opened)
      record('lost', lost)
      const page = await world.open()
      await goTo(page, 'Second session')
      record('shown at the end', await Promise.all(promised.map((text) => page.getByText(text).count())))
      await world.close()
    },
  },
  {
    id: 'storage-crash-service', area: 'storage', seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      world.advance(LATER)
      const page = await world.open()
      await goTo(page, 'Second session')
      await addNote(world, page, 'Before the service stopped')
      await untilSaved(world, 'Before the service stopped')
      const child = world.electron.process()
      let errors = ''
      child.stderr.on('data', (text) => { errors += text })
      const gone = new Promise((done) => child.once('exit', done))
      const pid = await world.electron.evaluate(({ app }) => app.getAppMetrics().find(({ name, serviceName }) => /Eido Profile Service/.test(`${name} ${serviceName}`))?.pid)
      if (!pid) throw new Error('No Profile service was found')
      process.kill(pid)
      const code = await Promise.race([gone, new Promise((done) => setTimeout(done, 20_000, 'still open').unref())])
      record('service stopped', { code, said: errors.split(/\r?\n/).filter((line) => /EIDO_/.test(line)).map((line) => line.replace(/(EIDO_SHELL_FATAL: )\S+ \[/, '$1[')) })
      await world.closeNow().catch(() => undefined)
      const again = await openAndDescribe(world)
      record('afterwards', { shown: again.shown, kept: savedTexts(world).includes('Before the service stopped') })
      await world.close()

      const before = head(world)
      for (const timeout of [150, 500, 900, 1300]) await world.cli(['card', 'create', '--idea', ideaId(world, 'Second session'), '--kind', 'note', '--x', '0', '--y', String(timeout), '--body', `Cut ${timeout}`, '--expected-revision', String(head(world)), '--apply', ...AGENT], { timeout }).catch(() => undefined)
      await until(async () => (await status(world)).code === 0, 'the CLI to answer again', 40_000)
      const after = chain(world)
      record('CLI stopped half way', { unbroken: after.unbroken, headIsLast: after.headIsLast, integrity: after.integrity, notBackwards: head(world) >= before })
      const next = await cliJson(world, ['card', 'create', '--idea', ideaId(world, 'Second session'), '--kind', 'note', '--x', '0', '--y', '0', '--body', 'Works again', '--expected-revision', String(head(world)), '--apply', ...AGENT])
      record('CLI writes again', { code: next.code, kept: savedTexts(world).includes('Works again') })
      record('window opens again', (await openAndDescribe(world)).shown)
      await world.close()
    },
  },
])
