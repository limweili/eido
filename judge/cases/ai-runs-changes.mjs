import { DatabaseSync } from 'node:sqlite'
import { readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { png, say, scene, seedKeys } from '../lib/ai-runs.mjs'
import { claude, localAis, sent } from '../lib/ai-runs-local.mjs'
import { title } from '../lib/ai-runs-rooms.mjs'
import { openPicker, pickModel } from '../lib/ai-runs-settings.mjs'

const area = 'ai-runs'
const key = seedKeys('openrouter')

export default [{
  id: 'ai-chain-changes', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const c = await s.cards({
      note: { at: [0, 0], body: 'Fact: water boils at 100 C.' }, second: { at: [0, 260], body: 'Salt changes that.' },
      group: { at: [0, 560], kind: 'group', groupTitle: 'Kitchen' }, inside: { at: [40, 640], body: 'A pan is on.' },
      one: { at: [420, 0], kind: 'askAi', body: 'Step one question' }, two: { at: [840, 0], kind: 'askAi', body: 'Step two question' }, three: { at: [1260, 0], kind: 'askAi', body: 'Step three question' },
    })
    const spec = (value) => JSON.stringify({ version: 1, kind: 'switch', title: 'LENS', identity: 'mint', treatment: null, state: { items: [{ label: 'SKEPTICAL', on: value, frame: 'Challenge every claim.' }, { label: 'PLAYFUL', on: !value, frame: 'Make jokes.' }] } })
    const mod = (await s.apply('mod', 'create', '--x', '420', '--y', '900', '--spec', spec(true))).commandResults[0].cardId
    const wires = await s.wire([c.note, c.one], [c.second, c.one], [c.group, c.one, { groupMode: 'full' }], [mod, c.one], [c.one, c.two], [c.two, c.three])
    const plan = () => s.page.getByRole('dialog', { name: 'What will run' })
    const peek = async () => {
      await s.show(c.three)
      await s.card(c.three).getByRole('button', { name: 'Chain' }).press('Enter')
      await plan().waitFor()
      const seen = await s.linesOf(plan())
      await plan().getByRole('button', { name: 'Close' }).click()
      await plan().waitFor({ state: 'detached' })
      return seen
    }
    const runAll = async (name) => {
      s.provider.chat(...['One', 'Two', 'Three'].map((step) => say(`${step} after ${name}.`)))
      await s.show(c.three)
      await s.card(c.three).getByRole('button', { name: 'Chain' }).press('Enter')
      await plan().waitFor()
      await plan().getByRole('button', { name: /^Run( all)? 3$/ }).first().click()
      await s.provider.count(3)
      await s.idle(c.three)
      return s.sent()
    }
    record('first', { sent: await runAll('start'), plan: await peek() })
    const changes = {
      title: () => title(s, c.note, 'Boiling'),
      colour: () => s.edit([['card.set-identity', { card: { cardId: c.note }, identity: { preset: 'sky', fill: 'body' } }]]),
      mod: () => s.apply('mod', 'configure', mod, '--spec', spec(false)),
      member: () => s.edit([['card.update-content', { cardId: c.inside, body: 'Two pans are on.' }]]),
      wireRemoved: () => s.edit([['connection.delete', { connectionId: wires[1] }]]),
      cardRemoved: () => s.edit([['card.delete', { cardId: c.note }]]),
    }
    for (const [name, change] of Object.entries(changes)) {
      await change()
      await world.settle()
      record(`plan-after-${name}`, await peek())
      record(`run-after-${name}`, await runAll(name))
    }
    s.provider.chat(say('One in another version.'))
    await s.rerun(c.one)
    s.sent()
    record('plan-after-rerun-of-step-one', await peek())
    await s.show(c.one)
    await s.card(c.one).getByRole('group', { name: 'Versions' }).getByRole('button', { name: 'v1', exact: true }).click()
    await world.settle()
    record('plan-after-older-version', await peek())
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-left-out', area, seedRoot: key,
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { lost, kept, broken, ask } = await s.cards({ lost: { at: [0, 0], body: 'This picture gets lost.' }, kept: { at: [0, 300], body: 'This picture stays.' }, broken: { at: [0, 600], body: 'This Note gets damaged.' }, ask: { at: [420, 0], kind: 'askAi' } })
    await s.wire([lost, ask], [kept, ask], [broken, ask])
    await s.pasteFile(lost, 'lost.png', 'image/png', png(200, 30, 30))
    await s.pasteFile(kept, 'kept.png', 'image/png', png(20, 90, 200))
    s.provider.chatAlways(say('Seen.'))
    await s.asked(ask, 'Describe everything')
    record('whole', await s.seen(ask))
    await world.close()
    const asset = Object.values(s.saved()['logical-asset']).find(({ payload }) => payload.name === 'lost.png').payload
    const files = readdirSync(world.root, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.includes(asset.sha256)).map((entry) => path.join(entry.parentPath, entry.name))
    if (!files.length) throw new Error('No stored picture was found')
    for (const file of files) rmSync(file)
    const database = new DatabaseSync(path.join(world.root, 'profiles', 'default', 'eido-profile.sqlite'))
    database.prepare('UPDATE profile_records SET payload_json = ? WHERE record_id = ?').run(JSON.stringify({ id: broken, kind: 'hologram', position: 'nowhere' }), broken)
    database.close()
    await s.open()
    await s.show(ask)
    record('opened', { lost: await s.text(lost), kept: await s.text(kept), broken: await s.text(broken) })
    await s.rerun(ask)
    record('rerun', await s.seen(ask))
    await s.asked(ask, 'And a follow-up?')
    record('follow-up', await s.seen(ask))
    await s.finish()
    record('saved', s.saved())
  },
}, {
  id: 'ai-local-models-and-efforts', area,
  async run(world, record) {
    const local = localAis(world)
    const s = await scene(world)
    await s.open()
    const { ask } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' } })
    await s.show(ask)
    await s.card(ask).getByRole('button', { name: 'Choose AI' }).press('Enter')
    const dialog = s.page.getByRole('dialog', { name: 'Choose an AI' })
    await dialog.getByRole('button', { name: 'Use Claude Code' }).click()
    await dialog.waitFor({ state: 'detached' })
    for (const model of ['Opus', 'Sonnet']) {
      await pickModel(s, ask, 'Claude Code', model)
      local.turn('claude', ...claude.says(`${model} here.`))
      const before = local.runs().length
      await sent(s, local, ask, `Hello ${model}`)
      record(`model-${model}`, { seen: await s.seen(ask), runs: local.runs(before) })
    }
    const tabs = await openPicker(s, ask)
    const reasoning = s.page.getByRole('radiogroup', { name: 'Reasoning' })
    const efforts = (await reasoning.innerText()).split('\n').map((word) => word.trim()).filter(Boolean)
    record('efforts', efforts)
    await s.page.keyboard.press('Escape')
    await tabs.waitFor({ state: 'detached' })
    for (const effort of efforts) {
      const list = await openPicker(s, ask)
      await reasoning.getByRole('radio', { name: effort, exact: true }).click()
      if (await list.count()) await s.page.keyboard.press('Escape')
      await list.waitFor({ state: 'detached' })
      local.turn('claude', ...claude.says(`${effort} here.`))
      const before = local.runs().length
      await sent(s, local, ask, `Effort ${effort}`)
      record(`effort-${effort}`, local.runs(before)[0].log[0].args)
    }
    await s.finish()
    record('saved', s.saved())
  },
}]
