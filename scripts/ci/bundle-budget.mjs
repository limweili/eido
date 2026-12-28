import { readdir, readFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import path from 'node:path'

const assetsDirectory = path.resolve('dist/assets')
const maximumSingleJavaScriptBytes = 1_100 * 1024
const maximumTotalGzipJavaScriptBytes = 800 * 1024

let assetNames
try {
  assetNames = await readdir(assetsDirectory)
} catch {
  console.error('Bundle budget cannot run: dist/assets is missing. Run npm run build first.')
  process.exit(1)
}

const javaScriptNames = assetNames.filter((name) => name.endsWith('.js')).sort()
if (javaScriptNames.length === 0) {
  console.error('Bundle budget cannot run: dist/assets contains no JavaScript bundles.')
  process.exit(1)
}

if (!javaScriptNames.includes('cli-page-cleaner.js')) {
  console.error('dist/assets/cli-page-cleaner.js is missing, so the side preview cannot show pages.')
  process.exit(1)
}

const bundles = await Promise.all(
  javaScriptNames.map(async (name) => {
    const contents = await readFile(path.join(assetsDirectory, name))
    return { name, rawBytes: contents.byteLength, gzipBytes: gzipSync(contents).byteLength }
  }),
)

const totalGzipBytes = bundles.reduce((sum, bundle) => sum + bundle.gzipBytes, 0)
const oversizedBundles = bundles.filter((bundle) => bundle.rawBytes > maximumSingleJavaScriptBytes)

for (const bundle of bundles) {
  console.log(
    `${bundle.name}: ${(bundle.rawBytes / 1024).toFixed(1)} KiB raw, ${(bundle.gzipBytes / 1024).toFixed(1)} KiB gzip`,
  )
}
console.log(
  `JavaScript total: ${(totalGzipBytes / 1024).toFixed(1)} KiB gzip / ${maximumTotalGzipJavaScriptBytes / 1024} KiB budget`,
)

if (oversizedBundles.length > 0 || totalGzipBytes > maximumTotalGzipJavaScriptBytes) {
  for (const bundle of oversizedBundles) {
    console.error(
      `${bundle.name} exceeds the ${(maximumSingleJavaScriptBytes / 1024).toFixed(0)} KiB single-bundle budget.`,
    )
  }
  if (totalGzipBytes > maximumTotalGzipJavaScriptBytes) {
    console.error('The total gzipped JavaScript bundle exceeds its budget.')
  }
  console.error(
    'These limits are set to catch an accidental heavy dependency or collapsed code splitting, not normal growth. Find what was added. Raising the number is the wrong fix.',
  )
  process.exit(1)
}
