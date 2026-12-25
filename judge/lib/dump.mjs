import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function listFiles(root, base = root) {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(root, entry.name)
    return entry.isDirectory() ? listFiles(full, base) : [path.relative(base, full).replaceAll('\\', '/')]
  }).sort()
}

export function dumpDatabase(file) {
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'eido-judge-dump-'))
  try {
    const copy = path.join(scratch, 'copy.sqlite')
    for (const suffix of ['', '-wal']) if (existsSync(file + suffix)) copyFileSync(file + suffix, copy + suffix)
    const database = new DatabaseSync(copy)
    try {
      const schema = database.prepare("SELECT type, name, tbl_name AS 'table', sql FROM sqlite_master ORDER BY type, name").all().map((row) => ({ ...row }))
      const pragmas = Object.fromEntries(['user_version', 'application_id'].map((name) => [name, Object.values(database.prepare(`PRAGMA ${name}`).get())[0]]))
      const tables = {}
      for (const { name } of schema.filter((row) => row.type === 'table' && !row.name.startsWith('sqlite_'))) {
        const statement = database.prepare(`SELECT * FROM "${name}"`)
        statement.setReadBigInts(true)
        tables[name] = statement.all().map(readRow).sort((a, b) => compare(JSON.stringify(a), JSON.stringify(b)))
      }
      return { pragmas, schema, tables }
    } finally { database.close() }
  } finally { rmSync(scratch, { recursive: true, force: true, maxRetries: 5 }) }
}

const MACHINE_COLUMNS = new Set(['profile_device', 'profile_inode', 'profile_birthtime'])

function readRow(row) {
  return Object.fromEntries(Object.entries(row).map(([name, value]) => [name, MACHINE_COLUMNS.has(name) && value !== null ? '<machine>' : readValue(value)]))
}

function readValue(value) {
  if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : `${value}n`
  if (value instanceof Uint8Array) {
    const bytes = Buffer.from(value)
    const text = bytes.toString('utf8')
    if (bytes.length < 200_000 && Buffer.from(text, 'utf8').equals(bytes)) return { text: readValue(text) }
    return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  }
  if (typeof value === 'string' && /^[[{]/.test(value)) { try { return { json: JSON.parse(value), length: value.length } } catch { return value } }
  return value
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

const KEPT = /^(profiles|credentials|local-previews|ai-sessions|ai-files|cli-workspaces)\//

function readFileContent(root, name) {
  if (name.startsWith('credentials/')) return { keys: Object.keys(JSON.parse(readFileSync(path.join(root, name), 'utf8'))) }
  const bytes = readFileSync(path.join(root, name))
  if (name.endsWith('.json')) { try { return { json: JSON.parse(bytes.toString('utf8')) } } catch { return { text: bytes.toString('utf8') } } }
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
}

export function dumpProfile(root) {
  const files = listFiles(root).filter((name) => KEPT.test(name) && !/-(wal|shm|journal)$/.test(name))
  const databases = {}
  const contents = {}
  for (const name of files) {
    if (name.endsWith('.sqlite')) databases[name] = dumpDatabase(path.join(root, name))
    else if (!name.endsWith('agent-gateway.json')) contents[name] = readFileContent(root, name)
  }
  return { files, contents, databases }
}
