import { describe, expect, it } from 'vitest'
import {
  MOD_KIND_ORDER,
  createSeedMod,
  readModContext,
  type Mod,
  type ModKind,
} from '../mods'
import { renderModBlockEntry, renderModsBlock } from './modBlock'

const mod = (kind: ModKind, edit: (mod: Mod) => void = () => {}) => {
  const seeded: Mod = createSeedMod(kind)
  edit(seeded)
  return readModContext(seeded)
}

describe('brain MODS block formatter', () => {
  it('puts the title, guide and spoken lines of every Mod under one heading', () => {
    for (const kind of MOD_KIND_ORDER) {
      const context = mod(kind)
      expect(renderModsBlock([context])).toBe([
        `## MODS\n\n### ${context.title}`,
        `How to read it: ${context.treatment}`,
        ...context.sentences.filter(({ mute }) => !mute).map(({ text }) => `- ${text}`),
      ].join('\n'))
    }
  })

  it('leaves out lines and whole Mods that say nothing', () => {
    const switches = mod('switch')
    expect(renderModBlockEntry(switches)).not.toContain('ALLOW JARGON')
    const off = mod('switch', (seeded) => {
      if (seeded.kind === 'switch') seeded.state.items.forEach((item) => { item.on = false })
    })
    expect(renderModBlockEntry(off)).toBe('')
    expect(renderModsBlock([off])).toBeUndefined()
    expect(renderModsBlock([off, switches])).toBe(renderModsBlock([switches]))
    expect(renderModsBlock([])).toBeUndefined()
  })

  it('names an untitled Mod and the Card a Mod is limited to', () => {
    const untitled = { ...mod('select', (seeded) => { seeded.title = '  ' }), scope: '"Facts"' }
    expect(renderModBlockEntry(untitled).split('\n')[0]).toBe('### Mod (only for how you use "Facts")')
  })
})
