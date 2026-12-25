import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { shippedPackages } from './third-party-notices.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const OUTPUT_PATH = path.join(ROOT, 'release', 'packaged', 'THIRD_PARTY_NOTICES.txt')
const FONTS_DIR = path.join(ROOT, 'src', 'assets', 'fonts')
const LICENSE_FILE_PATTERN = /^(licen[cs]e|copying|notice)(\.|$)/i
const COPIED_CODE_FILE_PATTERN = /^third[-_]?party[-_]?(licen[cs]es?|notices?)(\.|$)/i
const MISSING_LICENSE_FILES = new Map([
  ['format@0.2.2', path.join(ROOT, 'scripts/release/licenses/format-0.2.2.txt')],
])

function licenseText(packageDir, packageKey, license) {
  const files = readdirSync(packageDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()
  const licenseFile = files.find((name) => LICENSE_FILE_PATTERN.test(name))
  const licensePath = licenseFile
    ? path.join(packageDir, licenseFile)
    : MISSING_LICENSE_FILES.get(packageKey)
  const copiedCode = files
    .filter((name) => COPIED_CODE_FILE_PATTERN.test(name))
    .map((name) => readFileSync(path.join(packageDir, name), 'utf8').trim().replaceAll('\u2014', '-'))
  const ownText = licensePath
    ? readFileSync(licensePath, 'utf8').trim()
    : `License: ${license} (license text not distributed with the package)`
  return [ownText, ...copiedCode].join('\n\n')
}

function collectPackages() {
  const packages = new Map()
  const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'))
  for (const folder of shippedPackages(lock).values()) {
    const packageDir = path.join(ROOT, folder)
    const manifest = JSON.parse(
      readFileSync(path.join(packageDir, 'package.json'), 'utf8'),
    )
    const key = `${manifest.name}@${manifest.version}`
    if (packages.has(key)) continue
    const license = typeof manifest.license === 'string'
      ? manifest.license
      : manifest.licenses?.map((entry) => entry.type).join(' OR ') || 'see license text'
    packages.set(key, {
      name: manifest.name,
      version: manifest.version,
      license,
      text: licenseText(packageDir, key, license),
    })
  }
  return [...packages.values()].sort(
    (left, right) => left.name.localeCompare(right.name) || left.version.localeCompare(right.version),
  )
}

function fontNotices() {
  return readdirSync(FONTS_DIR)
    .filter((name) => /^OFL-.*\.txt$/.test(name))
    .sort()
    .map((name) => ({
      name: name.replace(/^OFL-/, '').replace(/\.txt$/, ''),
      text: readFileSync(path.join(FONTS_DIR, name), 'utf8').trim(),
    }))
}

const divider = '='.repeat(72)
const sections = []
sections.push([
  'Eido - Third-Party Software Notices',
  '',
  'Eido bundles the open-source packages and fonts listed below. Each is the',
  'property of its respective authors and is provided under its own license,',
  'reproduced here as those licenses require. These notices apply only to the',
  'listed third-party components, not to Eido itself.',
].join('\n'))

for (const pkg of collectPackages()) {
  sections.push([
    divider,
    `${pkg.name} ${pkg.version} - ${pkg.license}`,
    divider,
    pkg.text,
  ].join('\n'))
}

for (const font of fontNotices()) {
  sections.push([
    divider,
    `${font.name} (font) - SIL Open Font License 1.1`,
    divider,
    font.text,
  ].join('\n'))
}

const output = `${sections.join('\n\n')}\n`
  .replace(/\r\n?/g, '\n')
  .replace(/[\t ]+$/gm, '')
writeFileSync(OUTPUT_PATH, output)
console.log(`Wrote ${path.relative(ROOT, OUTPUT_PATH)} (${sections.length - 1} notices)`)
