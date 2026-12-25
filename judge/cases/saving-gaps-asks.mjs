import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  AGENT, DAY, IMPORT_FAILED, addNote, askRestore, boardAction, boardRows, change, changes, closeBoards, content, databaseOf, fixture, goTo, head, ideaId, lane, moreAction, names, records, resetProfile, saveTo, savedTexts, startFrom, tryOpen, writeInput, writeNote,
} from '../lib/storage.mjs'
import { until } from '../lib/world.mjs'
import { cliJson, fullBoard, heavier, importBoard, importOne, settleSlowly, status } from '../lib/saving-gaps.mjs'

const area = 'storage'
const LATER = 4 * DAY
const SPEC = { version: 1, kind: 'switch', title: 'EVIDENCE LENS', identity: 'mint', treatment: null, state: { items: [{ label: 'SKEPTICAL', on: true, frame: 'Challenge every claim.' }] } }
const seal = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64url')
const open = (token) => JSON.parse(Buffer.from(token, 'base64url').toString())
const answerOf = ({ code, stderr, json }) => ({ code, stderr, ok: json?.ok, error: json?.error, items: json?.result?.items?.length ?? json?.result?.versions?.length, next: Boolean(json?.result?.nextCursor) })

const CURSORS = {
  'a cursor from a newer app': (cursor) => ({ ...cursor, gatewayVersion: 9 }),
  'a cursor of version zero': (cursor) => ({ ...cursor, gatewayVersion: 0 }),
  'a place below zero': (cursor) => ({ ...cursor, position: -1 }),
  'another Profile': (cursor) => ({ ...cursor, profileId: 'profile:other' }),
  'an extra field': (cursor) => ({ ...cursor, extra: true }),
  'broken text': () => '{"gatewayVersion":',
}
const TOKENS = { 'odd letters': 'a+b/=', 'a length that cannot be': 'abcde', 'loose ends': 'eyJ9' }
const QUERIES = {
  'an unknown filter': (query) => ({ ...query, colour: 'red' }),
  'a filter that is not a list': (query) => ({ ...query, recordKinds: 'card' }),
  'an unknown record kind': (query) => ({ ...query, recordKinds: ['planet'] }),
  'no filters': () => ({}),
}

const newerSettings = (more) => (database) => {
  for (const { record_id: id, payload_json: text } of database.prepare("SELECT record_id, payload_json FROM profile_records WHERE kind = 'board-settings'").all()) {
    database.prepare('UPDATE profile_records SET payload_json = ? WHERE record_id = ?').run(JSON.stringify({ ...JSON.parse(text), ...more }), id)
  }
}
const SETTINGS = {
  'answers this app cannot read': { reasoningEffort: 'boundless', provider: 'tomorrow', compactionMode: 'dream', chainConfirmThreshold: -4, systemPrompt: ['a', 'b'] },
  'a model that is empty': { model: '  ', models: 'synthetic/model' },
  'models that are not words': { models: [1, { id: 'x' }] },
  'models of a tool that is not here': { providerModels: { tomorrow: { model: 'x', models: ['x'] } } },
  'models of tools as a list': { providerModels: ['x'] },
  'settings nobody knows': { shade: { deep: [1, 2, { three: true }] }, none: null },
}

export default lane([
  {
    id: 'saving-places-in-lists', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      const page = await world.open()
      await importBoard(world, page, 'Listed', fullBoard())
      await world.settle()
      const idea = ideaId(world, 'Listed')
      const place = `board:${idea}`
      const counts = Object.groupBy(records(world, ['output-version']).filter(({ owner_id: owner }) => owner === place), ({ parent_id: parent }) => parent)
      const output = records(world, ['output']).find(({ record_id: id }) => counts[id]?.length > 1)
      record('an output with versions', { output, versions: counts[output.record_id].length })
      const ways = { cards: ['graph', 'query', '--idea', idea, '--limit', '1'], versions: ['result', 'inspect', output.payload_json.resultCardId, '--idea', idea, '--limit', '1'] }
      for (const [name, args] of Object.entries(ways)) {
        const token = (await cliJson(world, args)).json.result.nextCursor
        const asked = { 'the real cursor': token, 'the real cursor again': token, ...TOKENS }
        for (const [what, work] of Object.entries(CURSORS)) asked[what] = seal(work(open(token)))
        if (name === 'versions') Object.assign(asked, { 'another Result': seal({ ...open(token), resultCardId: 'someone' }), 'another Board': seal({ ...open(token), ideaId: 'elsewhere' }) })
        else for (const [what, work] of Object.entries(QUERIES)) asked[what] = seal({ ...open(token), query: work(open(token).query) })
        const answers = {}
        const waiting = Object.entries(asked)
        while (waiting.length) for (const [what, reply] of await Promise.all(waiting.splice(0, 4).map(async ([what, value]) => [what, answerOf(await cliJson(world, [...args, '--cursor', value]))]))) answers[what] = reply
        record(name, answers)
      }
      const old = (await cliJson(world, ways.versions)).json.result.nextCursor
      await cliJson(world, ['idea', 'create', 'Made between two pages', '--expected-revision', String(head(world)), '--apply', ...AGENT])
      record('versions, after a change', answerOf(await cliJson(world, [...ways.versions, '--cursor', old])))
      await world.close()
    },
  },
  {
    id: 'saving-settings-of-a-newer-app', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      const settings = () => Object.fromEntries(records(world, ['board-settings']).map(({ record_id: id, payload_json: saved }) => [id, saved]))
      for (const [name, more] of Object.entries(SETTINGS)) {
        await resetProfile(world, '0.3.0', (root) => change(databaseOf(root), newerSettings(more)))
        const start = content(world)
        const before = settings()
        const { shown, page } = await tryOpen(world)
        const seen = { shown, before }
        if (shown === 'Board') {
          await goTo(page, 'Harbour')
          await writeNote(world, page, 'Written by this app')
          seen.after = settings()
          await page.getByRole('button', { name: 'Settings', exact: true }).first().click()
          await page.getByRole('dialog').getByRole('button', { name: 'Ask AI', exact: true }).click()
          const again = page.getByRole('dialog').getByRole('button', { name: 'Check again', exact: true })
          await until(async () => await again.isEnabled() && !await page.getByRole('button', { name: 'Checking…' }).count(), 'the tools to be looked for', 60_000)
          seen.panel = await page.getByRole('dialog').first().ariaSnapshot()
          await page.keyboard.press('Escape')
          await world.close()
        } else if (page) await world.closeNow()
        record(name, { ...seen, changes: changes(start, content(world)), boards: boardRows(world), status: await status(world) })
      }
    },
  },
  {
    id: 'saving-mod-template-limits', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      const ask = async (args) => cliJson(world, [...args, '--expected-revision', String(head(world)), '--apply', ...AGENT])
      const list = await cliJson(world, ['mod', 'template', 'list'])
      record('templates', list)
      const builtIn = records(world, ['mod-template']).find(({ payload_json: made }) => made.provenance.kind === 'built-in' && made.mod.kind === 'switch')
      record('one that came with the app', { configured: await ask(['mod', 'template', 'configure', builtIn.record_id, '--template-version', String(builtIn.payload_json.templateVersion), '--spec', JSON.stringify(SPEC)]), deleted: await ask(['mod', 'template', 'delete', builtIn.record_id, '--template-version', String(builtIn.payload_json.templateVersion)]) })
      const own = await ask(['mod', 'template', 'create', 'template-judge', '--spec', JSON.stringify(SPEC)])
      record('made', own)
      const place = ['--idea', ideaId(world, 'Second session'), '--x', '0', '--y', '1200']
      const configure = (version) => ask(['mod', 'template', 'configure', 'template-judge', '--template-version', String(version), '--spec', JSON.stringify({ ...SPEC, title: `LENS ${version}` })])
      record('changed at the same moment', await configure(1))
      await world.advance()
      const changed = [await configure(1)]
      await world.advance()
      record('changed twice, then from an old version', [...changed, await configure(2), await configure(1)])
      record('placed from the newest and from an older version', [await ask(['mod', 'stamp', 'template-judge', '--template-version', '3', ...place]), await ask(['mod', 'stamp', 'template-judge', '--template-version', '1', ...place])])
      record('deleted from an older version', await ask(['mod', 'template', 'delete', 'template-judge', '--template-version', '1']))
      const edit = (work) => change(databaseOf(world.root), (database) => {
        const { payload_json: text } = database.prepare("SELECT payload_json FROM profile_records WHERE record_id = 'template-judge'").get()
        database.prepare("UPDATE profile_records SET payload_json = ? WHERE record_id = 'template-judge'").run(JSON.stringify(work(JSON.parse(text))))
      })
      edit((payload) => ({ ...payload, templateVersion: 0 }))
      record('a version that cannot be', { status: await status(world), list: await cliJson(world, ['mod', 'template', 'list']) })
      const { shown, page } = await tryOpen(world)
      if (shown === 'Board') { await goTo(page, 'Second session'); await addNote(world, page, 'After the odd template'); await world.close() } else if (page) await world.closeNow()
      record('opened', { shown, texts: savedTexts(world), templates: records(world, ['mod-template']).filter(({ payload_json: made }) => made.provenance.kind !== 'built-in') })
    },
  },
  {
    id: 'saving-files-in-use', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      const folder = world.at('files', 'out')
      mkdirSync(folder)
      const page = await world.open()
      await goTo(page, 'Second session')
      await world.settle()
      const start = content(world)
      for (const [name, action] of [['backup', () => moreAction(page, 'Back up all boards')], ['Board', () => boardAction(page, 'Second session', 'Export board')]]) {
        const old = path.join(folder, `${name}.zip`)
        writeFileSync(old, 'an older file')
        mkdirSync(path.join(folder, `${name} folder.zip`))
        for (const [where, file] of [['a file another program holds', old], ['a folder', path.join(folder, `${name} folder.zip`)], ['a folder that is gone', path.join(folder, 'gone', `${name}.zip`)], ['inside a file', path.join(old, 'more.zip')]]) {
          const held = file === old ? new DatabaseSync(old, { readOnly: true }) : undefined
          world.answerDialog(saveTo(file))
          await action()
          const refused = page.getByText(/Couldn't/).first()
          await refused.waitFor()
          await world.settle()
          record(`${name} into ${where}`, { said: await refused.innerText(), kept: readFileSync(old, 'utf8'), files: names(folder) })
          held?.close()
          await closeBoards(page)
          await page.getByRole('button', { name: 'Retry', exact: true }).click()
          await refused.waitFor({ state: 'hidden' })
        }
      }
      record('left in temp', names(world.at('tmp', 'profile-portable-operations')))
      await writeNote(world, page, 'Still saves')
      await world.close()
      record('Profile', { changes: changes(start, content(world)), status: await status(world) })
    },
  },
  {
    id: 'saving-heavy-pictures', area, seedRoot: startFrom('0.3.0'),
    async run(world, record) {
      await world.advance(LATER)
      const page = await world.open()
      const { 'board.zip': board, 'backup.zip': backup } = fixture('0.3.0')
      const million = 1024 * 1024
      const attempt = async (name, bytes) => {
        const start = content(world)
        const said = await importOne(world, page, name, bytes, IMPORT_FAILED)
        record(name, { said, changes: changes(start, content(world)), boards: boardRows(world) })
      }
      await attempt('pictures of 5 million bytes', heavier(board, 5 * million))
      await attempt('pictures of 10 million bytes, used twice', heavier(board, 10 * million))
      await attempt('pictures of 17 million bytes', heavier(board, 17 * million))
      record('a backup with pictures of 10 million bytes', { said: await askRestore(world, page, writeInput(world, 'heavy.zip', heavier(backup, 10 * million))), boards: boardRows(world) })
      const file = world.at('files', 'heavy-board.zip')
      const refused = page.getByText(/Couldn't/).first()
      const afterRefusal = async () => {
        await settleSlowly(world)
        const said = await refused.innerText()
        await closeBoards(page)
        await page.getByRole('button', { name: 'Retry', exact: true }).click()
        await refused.waitFor({ state: 'hidden' })
        return said
      }
      await closeBoards(page)
      world.answerDialog(saveTo(file))
      await boardAction(page, 'Harbour', 'Export board')
      await refused.waitFor()
      record('exported', { said: await afterRefusal(), file: existsSync(file), boards: boardRows(world), texts: savedTexts(world) })
      await goTo(page, 'Second session')
      await writeNote(world, page, 'Still saves')
      record('texts', savedTexts(world).filter((text) => /Still saves/.test(text)))
      const copied = []
      while (copied.length < 6 && !/Couldn't/.test(copied.at(-1))) {
        const known = head(world)
        await boardAction(page, 'Harbour', 'Duplicate')
        await until(async () => await refused.isVisible() || head(world) !== known, 'the copy of the Board', 60_000)
        await settleSlowly(world)
        copied.push(await refused.isVisible() ? await afterRefusal() : 'made')
      }
      record('duplicated until refused', { copied, boards: boardRows(world) })
      await world.closeNow()
      const { code, stderr, reply } = await status(world)
      const { revision, ...result } = reply.result
      record('status', { code, stderr, result, saved: revision > 30 })
    },
  },
])
