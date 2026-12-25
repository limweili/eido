import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { png, scene, until } from '../lib/ai-runs.mjs'
import { agy, chooseAi, claude, codex, localAis } from '../lib/ai-runs-local.mjs'
import { pickModel } from '../lib/ai-runs-settings.mjs'

const area = 'ai-runs'
const write = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text) }
const skill = (folder, head, body = 'Do the work.') => write(path.join(folder, 'SKILL.md'), `---\n${head}\n---\n${body}\n`)
const list = (s) => s.page.getByRole('listbox', { name: 'Installed skills' })
const type = async (s, id, text) => { await s.show(id); await s.box(id).fill(''); await s.box(id).pressSequentially(text) }
const steady = async (s) => {
  await list(s).getByRole('option').first().waitFor()
  let last
  await until(async () => { const now = await list(s).innerText(); const same = now === last; last = now; await s.page.waitForTimeout(150); return same }, 'the skill list to stay the same')
  return s.linesOf(list(s))
}
async function addWork(world, s) {
  world.answerDialog({ canceled: false, filePaths: [world.at('files', 'work')] })
  await s.page.getByRole('button', { name: 'Add folder' }).click()
  await until(async () => /work/.test(await s.page.locator('header').innerText()), 'the folder')
}

export default [{
  id: 'ai-local-skill-sources', area,
  async run(world, record) {
    const local = localAis(world)
    const home = (...parts) => world.at('user', ...parts)
    const work = (...parts) => world.at('files', 'work', ...parts)
    const skills = home('.claude', 'skills')
    skill(path.join(skills, 'plain'), 'name: plain\ndescription: Plain words')
    skill(path.join(skills, 'double-quoted'), 'name: "double-quoted"\ndescription: "Says \\"hello\\" twice"')
    skill(path.join(skills, 'single-quoted'), "name: single-quoted\ndescription: 'It''s here'")
    skill(path.join(skills, 'folded'), 'name: folded\ndescription: >-\n  Two lines\n  become one')
    skill(path.join(skills, 'folder-name'), 'description: Named by its folder')
    skill(path.join(skills, 'other-folder'), 'name: own-name\ndescription: Named in the file')
    skill(path.join(skills, 'no-description'), 'name: no-description')
    skill(path.join(skills, 'bad-name'), 'name: bad name!\ndescription: Never listed')
    skill(path.join(skills, 'big-body'), 'name: big-body\ndescription: A long text follows', 'x'.repeat(40_000))
    skill(path.join(skills, 'big-head'), `name: big-head\nnotes: ${'y'.repeat(20_000)}\ndescription: Too far down`)
    skill(path.join(skills, 'long-description'), `name: long-description\ndescription: ${'word '.repeat(400)}`)
    skill(path.join(skills, 'group', 'inner'), 'name: inner\ndescription: One level down')
    skill(path.join(skills, 'a', 'b', 'c', 'd', 'e'), 'name: too-deep\ndescription: Never listed')
    skill(path.join(skills, '.hidden'), 'name: hidden\ndescription: Never listed')
    skill(path.join(skills, '.system', 'own'), 'name: from-system\ndescription: Listed')
    write(home('.claude', 'commands', 'plain.md'), '---\ndescription: The command loses to the skill\n---\nHi')
    write(home('.claude', 'commands', 'team', 'ship.md'), 'Ship it')
    write(home('.claude', 'commands', 'notes.txt'), 'Not a command')
    skill(work('.claude', 'skills', 'in-the-folder'), 'name: in-the-folder\ndescription: Only for this folder')
    skill(work('.claude', 'skills', 'plain'), 'name: plain\ndescription: The folder has one too')
    skill(world.at('files', 'elsewhere', 'outside'), 'name: outside\ndescription: Never listed')
    symlinkSync(world.at('files', 'elsewhere'), work('.claude', 'skills', 'linked'), 'junction')
    skill(home('.agents', 'skills', 'shared'), 'name: shared\ndescription: For Codex and Antigravity')
    skill(home('.gemini', 'config', 'skills', 'gem'), 'name: gem\ndescription: For Antigravity')
    skill(work('.agents', 'skills', 'agents-work'), 'name: agents-work\ndescription: From the folder')
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ claude: { at: [0, 0], kind: 'askAi' }, agy: { at: [420, 0], kind: 'askAi' } })
    await chooseAi(s, c.claude, 'Claude Code')
    await chooseAi(s, c.agy, 'Antigravity')
    await type(s, c.claude, '/')
    record('claude', await steady(s))
    await type(s, c.agy, '/')
    record('antigravity', await steady(s))
    await s.page.keyboard.press('Escape')
    await addWork(world, s)
    await type(s, c.claude, '/')
    record('claude-with-a-folder', await steady(s))
    await type(s, c.agy, '/')
    record('antigravity-with-a-folder', await steady(s))
    await type(s, c.claude, '/tmp is full')
    await world.settle()
    record('typed-a-path', { shown: await list(s).count() })
    local.turn('claude', ...claude.says('Empty it.'))
    await s.box(c.claude).press('Enter')
    await local.count(1)
    await s.idle(c.claude)
    record('a-path-is-plain-text', { seen: await s.seen(c.claude), runs: local.runs() })
    for (let index = 0; index < 205; index++) skill(path.join(skills, `many-${String(index).padStart(3, '0')}`), `name: many-${String(index).padStart(3, '0')}\ndescription: One of many`)
    await world.close()
    await s.open()
    await type(s, c.claude, '/')
    const names = (await steady(s)).filter((line) => line.startsWith('/'))
    record('two-hundred', { count: names.length, others: names.filter((name) => !name.startsWith('/many-')), last: names.filter((name) => name.startsWith('/many-')).at(-1) })
    await s.finish()
  },
}, {
  id: 'ai-local-skill-with-everything', area,
  async run(world, record) {
    const local = localAis(world)
    for (const folder of [['.claude', 'skills'], ['.agents', 'skills']]) skill(world.at('user', ...folder, 'tidy'), 'name: tidy\ndescription: Tidy the text')
    mkdirSync(world.at('files', 'work'))
    const s = await scene(world)
    await s.open()
    const c = await s.cards({ claude: { at: [0, 0], kind: 'askAi' }, codex: { at: [420, 0], kind: 'askAi' }, agy: { at: [840, 0], kind: 'askAi' } })
    for (const [name, label] of [['claude', 'Claude Code'], ['codex', 'Codex'], ['agy', 'Antigravity']]) await chooseAi(s, c[name], label)
    await pickModel(s, c.claude, 'Claude Code', 'Sonnet')
    await pickModel(s, c.codex, 'Codex', 'GPT Fast')
    const answers = { claude: claude.says, codex: codex.says, agy: agy.says }
    const ask = async (name, id, text, picture) => {
      const from = local.runs().length
      if (picture) {
        await s.show(c[id])
        await s.card(c[id]).locator('input[type=file]').first().setInputFiles([{ name: 'dot.png', mimeType: 'image/png', buffer: png(20, 90, 200) }])
        await s.card(c[id]).getByRole('button', { name: /^Remove .*dot\.png/ }).waitFor()
      }
      if (text.startsWith('/tidy')) {
        await type(s, c[id], '/tidy')
        await list(s).getByRole('option').first().waitFor()
        await s.box(c[id]).press('Enter')
        await list(s).waitFor({ state: 'detached' })
        await s.box(c[id]).pressSequentially(text.slice(5))
      } else await s.box(c[id]).fill(text)
      local.turn(id, ...(id === 'agy' && text.startsWith('/tidy') ? agy.once(`${name}.`) : answers[id](`${name}.`)))
      await s.box(c[id]).press('Enter')
      await local.count(from + 1)
      await s.idle(c[id])
      record(`${name}-${id}`, { seen: await s.seen(c[id]), runs: local.runs(from) })
      await s.dismiss()
    }
    for (const id of ['claude', 'codex', 'agy']) await ask('skill-and-picture', id, '/tidy this', true)
    await addWork(world, s)
    for (const id of ['claude', 'codex', 'agy']) {
      await ask('folder-skill-and-picture', id, '/tidy that', true)
      await ask('folder-follow-up', id, 'And now?')
    }
    record('left-behind', await local.leftovers())
    record('folders', await local.sessionFolders())
    await s.finish()
    record('saved', s.saved())
  },
}]
