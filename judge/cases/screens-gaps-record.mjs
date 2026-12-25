import { callTools, fail, json, say, scene, seedKeys, until } from '../lib/ai-runs.mjs'

const area = 'screens'
const steady = (text) => text.replace(/\b\d+ ms\b/g, '<n> ms')

export default [{
  id: 'screens-request-record', area, seedRoot: seedKeys('openrouter', 'linkup'),
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { ask, plain } = await s.cards({ ask: { at: [0, 0], kind: 'askAi' }, plain: { at: [420, 0], kind: 'askAi' } })
    const console = () => s.page.evaluate(() => window.__EIDO_WIRE_RECORD__.entries())
    const steadyRows = (value) => JSON.parse(JSON.stringify(value).replace(/"ms":\d+(\.\d+)?/g, '"ms":"<n>"'))
    const inside = async (section, act) => {
      const dialog = await s.openSettings(section)
      await act(dialog)
      await s.closeSettings()
    }
    const rows = async (dialog) => steady(await dialog.locator('.wire-record').innerText()).split('\n').filter(Boolean)
    const toggle = (dialog) => dialog.getByRole('switch', { name: 'Record run requests' })
    s.provider.chat(say('Before the record.'))
    await s.asked(plain, 'Nothing is kept yet')
    await inside('Diagnostics', async (dialog) => {
      record('off', { checked: await toggle(dialog).getAttribute('aria-checked'), kept: await console() })
      await toggle(dialog).click()
      record('on-and-empty', await rows(dialog))
    })
    s.provider.chat(say('A plain answer.'))
    await s.asked(plain, 'Without the web')
    const web = () => s.card(ask).getByRole('button', { name: /^(Web|Web on|Research)$/ })
    await s.show(ask)
    for (let turn = 0; turn < 3 && await web().getAttribute('aria-label') !== 'Web on'; turn++) await web().click()
    await until(async () => {
      if (!s.provider.waiting()) s.provider.linkup('POST /search', json({}))
      return s.page.evaluate(() => fetch('https://api.linkup.so/v1/search', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then((reply) => reply.ok, () => false))
    }, 'the search service to be reached')
    s.provider.chat(callTools({ name: 'search_web', args: { query: 'tides', depth: 'fast' } }), callTools({ name: 'fetch_page', args: { url: 'https://example.com/tides?day=1#top' } }), callTools({ name: 'no_such_tool', args: {} }, { name: 'search_web', args: `{"query": ${'broken '.repeat(400)}` }), callTools({ name: 'search_web', args: { query: 'again', depth: 'fast' } }), say('Found it.'))
    s.provider.linkup('POST /search', json({ results: [{ type: 'text', name: 'One', url: 'https://example.com/one', content: 'One text' }] }), json({ error: { code: 'UNAUTHORIZED' } }, 401))
    s.provider.linkup('POST /fetch', json({ markdown: 'High at noon.' }))
    await s.ask(ask, 'When is high tide?')
    await s.provider.count(7)
    await s.idle(ask)
    s.provider.chat(fail(500, 'no'), fail(401, 'no'))
    await s.asked(plain, 'Refused')
    await s.dismiss()
    await s.asked(plain, 'Refused again')
    await s.page.getByRole('dialog').waitFor()
    await s.dismiss()
    await inside('Diagnostics', async (dialog) => {
      await until(async () => (await rows(dialog)).length > 10, 'the requests to show')
      record('after-runs', await rows(dialog))
      record('console-after-runs', steadyRows(await console()))
      record('list-roles', steady(await dialog.locator('.wire-record').ariaSnapshot()).split('\n'))
      await dialog.locator('.wire-record').getByRole('button', { name: 'Clear' }).click()
      record('cleared', { rows: await rows(dialog), kept: await console() })
    })
    s.provider.chat(say('After the clear.'))
    await s.asked(plain, 'One more')
    await inside('Diagnostics', async (dialog) => {
      await until(async () => (await rows(dialog)).length > 1, 'the new request to show')
      record('after-clear', await rows(dialog))
      await toggle(dialog).click()
      record('turned-off', { shown: await dialog.locator('.wire-record').count(), kept: await console() })
      await toggle(dialog).click()
      record('turned-on-again', await rows(dialog))
    })
    record('kept-settings', (await s.storage())['eido-v3-settings'])
    await world.close()
    await s.open()
    s.provider.chat(say('After a restart.'))
    await s.asked(plain, 'Once more')
    await inside('Diagnostics', async (dialog) => {
      await until(async () => (await rows(dialog)).length > 1, 'the request after the restart')
      record('after-restart', await rows(dialog))
    })
    await s.finish()
    record('saved', Object.keys(s.saved()))
  },
}]
