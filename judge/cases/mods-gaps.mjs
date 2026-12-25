import { say, scene, seedKeys } from '../lib/ai-runs.mjs'
import { faceValues, mixer, spokenMods } from '../lib/mods-gaps.mjs'

const area = 'board'

export default [{
  id: 'mods-sent-text', area, seedRoot: seedKeys('openrouter'),
  async run(world, record) {
    const s = await scene(world)
    await s.open()
    const { note, ask, lone } = await s.cards({ note: { at: [0, 0], body: 'Write about tides.' }, ask: { at: [420, 0], kind: 'askAi' }, lone: { at: [900, 0], kind: 'askAi' } })
    const names = Object.keys(spokenMods)
    const mods = await s.cards(Object.fromEntries(names.map((name, index) => [name, { at: [(index % 6) * 320, 460 + Math.floor(index / 6) * 420], mod: spokenMods[name] }])))
    await s.wire([note, ask], ...names.map((name) => [mods[name], ask]), [mods.mixerRising, lone])
    s.provider.chatAlways(say('Done.'))
    await s.asked(ask, 'Go')
    record('every-state', await s.seen(ask))
    await s.asked(lone, 'Only the Mixer')
    record('one-mixer', await s.seen(lone))
    const press = async (name, locate, ...keys) => {
      const card = await s.show(mods[name])
      const at = locate(card)
      if (await at.getAttribute('aria-disabled') === 'true' || await at.isDisabled()) {
        const { x, y, width } = await card.boundingBox()
        await s.page.mouse.click(x + width * 0.66, y + 5)
      }
      await at.focus()
      for (const key of keys) await at.press(key)
      await world.settle()
      record(`face-${name}-${keys.join(' ')}`, await faceValues(s.card(mods[name])))
    }
    await press('mixerRising', (at) => at.getByRole('slider').first(), 'ArrowDown', 'Shift+ArrowDown')
    await press('sliderStops', (at) => at.getByRole('slider').first(), 'ArrowRight')
    await press('dial', (at) => at.getByRole('slider').first(), 'End')
    await press('countRatio', (at) => at.getByRole('button', { name: /^Increase/ }).last(), 'Enter')
    await press('switches', (at) => at.getByRole('switch').first(), 'Space')
    await press('filterThree', (at) => at.getByRole('slider').first(), 'ArrowRight')
    await press('padNamed', (at) => at.getByRole('slider').first(), 'ArrowRight')
    await press('padNamed', (at) => at.getByRole('slider').last(), 'ArrowUp')
    await press('selectOwn', (at) => at.getByRole('radio').nth(1), 'ArrowRight')
    await press('orderTurned', (at) => at.getByRole('listitem').first(), 'ArrowDown')
    await press('radarStops', (at) => at.getByRole('slider').first(), 'ArrowUp')
    await press('matrixEmpty', (at) => at.getByRole('button', { name: 'CARE on TWO: off' }), 'Enter')
    await s.rerun(ask)
    record('after-changes', await s.seen(ask))
    await s.edit([['mod-instance.configure', { cardId: mods.mixerRising, mod: mixer('MIXER', [['CLARITY', 5], ['DEPTH', 15], ['BREVITY', 80]]) }]])
    await world.settle()
    await s.rerun(lone)
    record('mixer-after-command', await s.seen(lone))
    await s.finish()
    record('saved', s.saved())
  },
}]
