import { expect, it } from 'vitest'
import { bundleCliPageCleaner } from './cliPageCleanerPlugin'

it('ships the page cleaner as one classic script', async () => {
  const code = await bundleCliPageCleaner()
  expect(() => new Function(code)).not.toThrow()
  expect(code).toContain("default-src 'none'")
  expect(code).not.toMatch(/\bimport\b/)
})
