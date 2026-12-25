import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { decode } from '@jridgewell/sourcemap-codec'

export function createReach(target, out) {
  const bundles = new Map()
  for (const folder of ['dist/assets', 'dist-electron']) for (const name of readdirSync(path.join(target, folder))) {
    if (!existsSync(path.join(target, folder, `${name}.map`))) continue
    const file = path.join(target, folder, name)
    const code = readFileSync(file, 'utf8')
    bundles.set(name, { file, code, reached: new Uint8Array(code.length) })
  }
  const add = (name, ranges) => {
    const { reached } = bundles.get(name) ?? {}
    if (reached) for (const [from, to] of ranges) reached.fill(1, from, to)
  }
  return {
    collect(state) {
      for (const name of readdirSync(state).filter((entry) => entry.startsWith('reached-'))) {
        for (const line of readFileSync(path.join(state, name), 'utf8').split('\n')) {
          let entry
          try { entry = JSON.parse(line) } catch { continue }
          add(entry.name, entry.ranges)
        }
      }
    },
    write() {
      const sources = new Map()
      for (const { file, code, reached } of bundles.values()) {
        const map = JSON.parse(readFileSync(`${file}.map`, 'utf8'))
        const lines = code.split('\n')
        let start = 0
        for (const [row, segments] of decode(map.mappings).entries()) {
          for (const [column, source, line] of segments) {
            if (source === undefined) continue
            const name = path.relative(process.cwd(), path.resolve(path.dirname(file), map.sources[source])).replaceAll('\\', '/').replace(/^.*?(?=(?:src|electron|node_modules)\/)/, '')
            if (!/^(src|electron)\//.test(name)) continue
            if (!sources.has(name)) sources.set(name, new Map())
            const seen = sources.get(name)
            const now = seen.get(line + 1) ?? { hit: 0, all: 0 }
            seen.set(line + 1, { hit: now.hit + reached[start + column], all: now.all + 1 })
          }
          start += (lines[row]?.length ?? 0) + 1
        }
      }
      mkdirSync(out, { recursive: true })
      const report = [...sources].map(([file, lines]) => {
        const rows = [...lines].sort(([a], [b]) => a - b)
        return { file, lines: rows.length, never: rows.filter(([, { hit }]) => !hit).map(([line]) => line), partly: rows.filter(([, { hit, all }]) => hit && hit < all).map(([line]) => line) }
      }).sort((a, b) => b.never.length - a.never.length)
      writeFileSync(path.join(out, 'reach.json'), `${JSON.stringify(report)}\n`)
      const total = report.reduce((sum, { lines }) => sum + lines, 0)
      const never = report.reduce((sum, entry) => sum + entry.never.length, 0)
      console.log(`${total - never} of ${total} shipped lines were run`)
    },
  }
}
