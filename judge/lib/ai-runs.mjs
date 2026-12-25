import { DatabaseSync } from 'node:sqlite'
import { crc32, deflateSync } from 'node:zlib'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LINKUP_KEY, OPENROUTER_KEY, startProvider, throughServer } from './ai-runs-server.mjs'
import { keepConsolesHidden } from './ai-runs-local.mjs'
import { until } from './world.mjs'

export * from './ai-runs-server.mjs'
export { until }

const STEADY = ['--disable-gpu']
const BOARD_AGENT = ['--agent-session', 'judge-board-session']

export const seedKeys = (...names) => async (root) => {
  mkdirSync(path.join(root, 'credentials'), { recursive: true })
  const keys = { openrouter: OPENROUTER_KEY, linkup: LINKUP_KEY }
  for (const name of names) writeFileSync(path.join(root, 'credentials', `${name}-api-key.v1.json`), JSON.stringify({ version: 1, apiKey: keys[name] }))
}

const SAVES = /"eido-desktop-gui:\d+"/g

async function ended(pids) {
  const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
  await until(() => !pids.some(alive), 'every part of the app to end')
}

function endAppFirst(pid) {
  process.kill(pid)
  const pause = new Int32Array(new SharedArrayBuffer(4))
  for (let attempt = 0; attempt < 250; attempt++) {
    try { process.kill(pid, 0) } catch { return }
    Atomics.wait(pause, 0, 0, 20)
  }
  throw new Error('The app did not end')
}

function free(root) {
  if (existsSync(path.join(root, 'lockfile'))) return false
  let owner
  try {
    owner = new DatabaseSync(path.join(root, 'profiles', 'default', 'eido-profile.sqlite.owner.sqlite'), { readOnly: true })
    owner.prepare('SELECT count(*) FROM sqlite_schema').get()
    return true
  } catch (error) {
    if ([5, 14].includes(error.errcode & 255)) return false
    throw error
  } finally {
    owner?.close()
  }
}

export async function scene(world, options = {}) {
  const provider = await startProvider()
  provider.models({ status: 200, body: JSON.stringify({ data: [] }), headers: { 'content-type': 'application/json' } })
  let page
  let ideaId
  let batches = 0
  const reading = async (...args) => {
    const { code, stdout, stderr } = await world.cli([...args, ...BOARD_AGENT])
    if (code !== 0) throw new Error(`eido ${args.join(' ')} ended ${code}: ${stdout}${stderr}`)
    return JSON.parse(stdout).result
  }
  const s = {
    provider,
    get page() { return page },
    get ideaId() { return ideaId },
    reading,
    async open(more = {}) {
      page = await world.open({ width: 1500, height: 1500, ...options, ...more, args: [...provider.args, ...STEADY, ...(more.args ?? options.args ?? [])] })
      await keepConsolesHidden(world.electron)
      await throughServer(page)
      ideaId ??= (await reading('idea', 'list')).items[0].recordId
      return page
    },
    async stop(id) {
      const button = s.card(id).getByRole('button', { name: 'Stop', exact: true })
      await until(async () => {
        await button.press('Enter', { timeout: 2_000 }).catch(() => undefined)
        await button.waitFor({ state: 'detached', timeout: 2_000 }).catch(() => undefined)
        return await button.count() === 0
      }, 'the app to stop', 30_000)
    },
    async kill() {
      const pids = await world.electron.evaluate(({ app }) => [process.pid, ...app.getAppMetrics().map(({ pid }) => pid)])
      endAppFirst(pids[0])
      await world.kill()
      await ended(pids)
      await until(() => free(world.root), 'the app to let go of its folder')
    },
    async edit(commands) {
      batches++
      let { revision } = await reading('status')
      for (let attempt = 1; ; attempt++) {
        const { code, stdout, stderr } = await world.cli(['batch', ...BOARD_AGENT], { input: JSON.stringify({
          version: 1, requestId: `judge-request-${batches}`, operation: 'command.batch',
          params: { version: 1, schemaVersion: 1, expectedRevision: revision, idempotencyKey: `judge-edit-${batches}`, dryRun: false,
            commands: commands.map(([name, payload], index) => ({ id: `c${batches}-${index}`, name, version: 1, payload: { ideaId, ...payload } })) },
        }) })
        const reply = JSON.parse(stdout)
        if (code === 0 && reply.ok) return reply.result.commandResults
        if (reply.error?.code !== 'conflict' || attempt === 5) throw new Error(`batch failed ${code}: ${stdout}${stderr}`)
        revision = reply.error.currentRevision
      }
    },
    apply: (...args) => s.applyTo(ideaId, ...args),
    async applyTo(idea, ...args) {
      batches++
      const { revision } = await reading('status')
      return reading(...args, ...(idea ? ['--idea', idea] : []), '--expected-revision', String(revision), '--apply', '--idempotency-key', `judge-apply-${batches}`, '--command-id', `a${batches}`, '--request-id', `judge-apply-${batches}`)
    },
    async pasteFile(id, name, type, bytes) {
      await s.card(id).locator('.note-body').evaluate((node, [file, kind, data]) => {
        const transfer = new DataTransfer()
        transfer.items.add(new File([Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0))], file, { type: kind }))
        node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: transfer }))
      }, [name, type, bytes.toString('base64')])
      await world.settle()
    },
    async cards(definitions) {
      const names = Object.keys(definitions)
      const results = await s.edit(names.map((name) => {
        const { at: [x, y], kind = 'note', mod, ...content } = definitions[name]
        return mod ? ['mod-instance.create', { mod, position: { x, y } }] : ['card.create', { kind, position: { x, y }, ...content }]
      }))
      return Object.fromEntries(names.map((name, index) => [name, idOf(results[index])]))
    },
    async wire(...wires) {
      const results = await s.edit(wires.map(([from, to, meaning = {}]) => ['connection.create', { from: { cardId: from }, to: { cardId: to }, ...meaning }]))
      return results.map(idOf)
    },
    card: (id) => page.locator(`.react-flow__node[data-id="${id}"]`),
    async show(id) {
      const [near, view] = [await s.card(id).boundingBox({ timeout: 300 }).catch(() => null), page.viewportSize()]
      if (near && near.x > 10 && near.y > 50 && near.x + near.width < view.width - 10 && near.y + near.height < view.height - 80 && near.width > 200) return s.card(id)
      await page.evaluate(([idea, card]) => {
        history.pushState(null, '', `?idea=${encodeURIComponent(idea)}&card=${encodeURIComponent(card)}`)
        dispatchEvent(new PopStateEvent('popstate'))
      }, [ideaId, id])
      await s.card(id).waitFor()
      let last
      await until(async () => {
        const box = JSON.stringify(await s.card(id).boundingBox())
        const still = box === last
        last = box
        return still
      }, 'the Board to stop moving')
      return s.card(id)
    },
    async eido(...args) {
      const { code, stdout, stderr } = await world.cli(args)
      const reply = stdout.trim() ? JSON.parse(stdout.replace(SAVES, '"eido-desktop-gui:<save>"')) : ''
      return { code, stdout: reply.requestId ? { ...reply, requestId: '<request>' } : reply, stderr }
    },
    runs: () => Object.values(savedRecords(world.root).run ?? {}).map(({ payload }) => payload),
    async delegated(count) {
      await until(() => s.runs().length >= count && s.runs().every(({ status }) => status !== 'running'), `${count} finished runs`, 40_000)
      await world.settle()
    },
    async result(position = 0) {
      const found = Object.entries(savedRecords(world.root).card).filter(([, { payload }]) => payload.kind === 'result').map(([id]) => id)
      if (!found[position]) throw new Error('No Result Card was saved')
      return found[position]
    },
    async linesOf(locator) { return (await locator.innerText()).split('\n').map((line) => line.trim()).filter(Boolean) },
    box: (id) => s.card(id).getByRole('textbox', { name: 'Ask AI' }),
    async ask(id, text) {
      await s.show(id)
      if (text !== undefined) await s.box(id).fill(text)
      await s.box(id).press('Enter')
    },
    idle: (id) => until(async () => (await s.card(id).getByRole('button', { name: /^(Stop|Stopping)$/ }).count()) === 0 && (await s.card(id).getByRole('status', { name: 'Running' }).count()) === 0, 'the run to finish', 40_000),
    async asked(id, text) {
      const before = provider.chats().length
      await s.ask(id, text)
      await provider.count(before + 1)
      await s.idle(id)
    },
    async rerun(id) {
      await s.show(id)
      const before = provider.chats().length
      await s.card(id).getByRole('button', { name: 'Rerun' }).press('Enter')
      await provider.count(before + 1)
      await s.idle(id)
    },
    text: async (id) => (await s.card(id).innerText()).split('\n').map((line) => line.trim()).filter(Boolean),
    async seen(id) {
      const dialogs = page.getByRole('dialog')
      await until(async () => !(await dialogs.allInnerTexts()).some((text) => /Checking/.test(text)), 'the sign-in checks', 30_000)
      return {
        requests: s.sent(),
        text: await s.text(id),
        draft: await s.card(id).locator('textarea').last().inputValue(),
        dialogs: await dialogs.evaluateAll((list) => list.map((item) => [item.getAttribute('aria-label'), item.innerText.split('\n').map((line) => line.trim()).filter(Boolean)])),
      }
    },
    sent: () => provider.take().filter(({ url }) => !/\/api\/v1\/models(\?|$)/.test(url)),
    async dismiss() {
      if (!await page.getByRole('dialog').count()) return
      await page.keyboard.press('Escape')
      await until(async () => (await page.getByRole('dialog').count()) === 0, 'the dialog to close')
    },
    async openSettings(section) {
      await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
      const dialog = page.getByRole('dialog', { name: 'Settings' })
      await dialog.waitFor()
      if (section) await dialog.getByRole('navigation').getByRole('button', { name: section, exact: true }).click()
      if (section === 'Ask AI') await until(async () => !/Checking/.test(await dialog.innerText()), 'the sign-in checks', 30_000)
      return dialog
    },
    async closeSettings() {
      const dialog = page.getByRole('dialog', { name: 'Settings' })
      await dialog.getByRole('button', { name: 'Done', exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
    },
    saved: () => savedRecords(world.root),
    storage: () => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).sort())),
    async finish() {
      try { await world.close() } finally { await provider.stop() }
    },
  }
  return s
}

export function png(red, green, blue) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const [size, check] = [Buffer.alloc(4), Buffer.alloc(4)]
    size.writeUInt32BE(data.length)
    check.writeUInt32BE(crc32(body))
    return Buffer.concat([size, body, check])
  }
  const row = Buffer.from([0, ...Array.from({ length: 8 }, () => [red, green, blue]).flat()])
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 2, 0, 0, 0])),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: 8 }, () => row)))), chunk('IEND', Buffer.alloc(0))])
}

const idOf = (result) => {
  const found = result.cardId ?? result.connectionIds?.[0] ?? result.connectionId ?? result.recordId ?? result.id
  if (!found) throw new Error(`No id in ${JSON.stringify(result)}`)
  return found
}

export function savedRecords(root) {
  const file = path.join(root, 'profiles', 'default', 'eido-profile.sqlite')
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'eido-judge-read-'))
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        const copy = path.join(scratch, `${attempt}.sqlite`)
        for (const suffix of ['', '-wal']) if (existsSync(file + suffix)) writeFileSync(copy + suffix, readFileSync(file + suffix))
        return readRecords(copy)
      } catch (error) { if (attempt === 20) throw error }
    }
  } finally { rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }) }
}

function readRecords(file) {
  const database = new DatabaseSync(file)
  try {
    const kinds = {}
    for (const row of database.prepare('SELECT * FROM profile_records ORDER BY kind, record_id').all()) {
      const text = (typeof row.payload_json === 'string' ? row.payload_json : Buffer.from(row.payload_json).toString('utf8'))
        .replace(SAVES, '"eido-desktop-gui:<save>"')
        .replace(/("claimedTransitionEvidence":\{[^}]*?"sha256":")[0-9a-f]{64}/g, '$1<hash>')
      ;(kinds[row.kind] ??= {})[row.record_id] = { owner: row.owner_id, parent: row.parent_id, ordinal: row.ordinal, payload: JSON.parse(text) }
    }
    return kinds
  } finally { database.close() }
}
