// @vitest-environment node

import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { isOfficialInstalledApp } from './officialInstalledApp'

const { name: official, version: developerVersion } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
)

it('lets only the installed official app update itself', () => {
  expect(isOfficialInstalledApp({ packaged: true, name: official, version: '1.0.0' })).toBe(true)
  expect(isOfficialInstalledApp({ packaged: true, name: 'eido-unofficial', version: '1.0.0' })).toBe(false)
  expect(isOfficialInstalledApp({ packaged: true, name: 'Eido Unofficial', version: '1.0.0' })).toBe(false)
  expect(isOfficialInstalledApp({ packaged: false, name: official, version: '1.0.0' })).toBe(false)
  expect(isOfficialInstalledApp({ packaged: true, name: official, version: developerVersion })).toBe(false)
})
