import { expect, it } from 'vitest'
import { inspectErgonomicMod } from '../mods/ergonomic'
import { createSeedMod } from '../mods/seeds'

it('tells command line tools that a custom colour has no preset name instead of naming a wrong one', () => {
  const mod = createSeedMod('slider', { createId: (role, ordinal) => `${role}-${ordinal}` })
  expect(inspectErgonomicMod(mod).identity).not.toBeNull()

  const inspected = inspectErgonomicMod({ ...mod, accent: '#123456' })
  expect(inspected.identity).toBeNull()
  expect(JSON.stringify(inspected)).not.toContain('#123456')
})
