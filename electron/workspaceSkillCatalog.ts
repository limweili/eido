import { lstat, open, readdir, realpath } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { LocalHarnessId } from '../src/brain/aiProviderTypes'
import type { WorkspaceSkill } from './workspaceBridgeContract'

const MAX_METADATA_BYTES = 16 * 1024
const MAX_VISITS = 1000
const MAX_SKILLS = 200
type SkillRoot = { path: string; commands?: true }

export async function discoverWorkspaceSkills(
  provider: LocalHarnessId,
  workspace?: string,
  home = os.homedir(),
): Promise<readonly WorkspaceSkill[]> {
  const roots: SkillRoot[] = provider === 'claude-code'
    ? [
        { path: path.join(home, '.claude', 'skills') },
        ...(workspace ? [{ path: path.join(workspace, '.claude', 'skills') }] : []),
        { path: path.join(home, '.claude', 'commands'), commands: true },
        ...(workspace ? [{ path: path.join(workspace, '.claude', 'commands'), commands: true as const }] : []),
      ]
    : provider === 'codex'
      ? [
          ...(workspace ? [{ path: path.join(workspace, '.agents', 'skills') }] : []),
          { path: path.join(home, '.agents', 'skills') },
          { path: path.join(home, '.codex', 'skills') },
          ...(process.platform !== 'win32' && home === os.homedir() ? [{ path: '/etc/codex/skills' }] : []),
        ]
      : [
          ...(workspace ? [{ path: path.join(workspace, '.agents', 'skills') }, { path: path.join(workspace, '.agent', 'skills') }] : []),
          { path: path.join(home, '.gemini', 'config', 'skills') },
          { path: path.join(home, '.agents', 'skills') },
        ]
  const available = (await Promise.all(roots.map(async (root) => {
    try {
      const canonical = await realpath(root.path)
      if (workspace && within(workspace, root.path)
        && !within(await realpath(workspace), canonical)) return null
      return { ...root, canonical }
    }
    catch { return null }
  }))).filter((root): root is SkillRoot & { canonical: string } => root !== null)
  const allowed = [...available.map((root) => root.canonical), ...(workspace ? [workspace] : [])]
  const seenPaths = new Set<string>()
  const skills = new Map<string, WorkspaceSkill>()
  let visits = 0

  async function visit(directory: string, root: SkillRoot, depth: number, prefix = ''): Promise<void> {
    if (++visits > MAX_VISITS || skills.size >= MAX_SKILLS || depth > 4) return
    let canonical: string
    try { canonical = await realpath(directory) } catch { return }
    if (!allowed.some((scope) => within(scope, canonical)) || seenPaths.has(canonical)) return
    seenPaths.add(canonical)
    if (!root.commands && depth > 0) {
      const metadata = await readMetadata(path.join(canonical, 'SKILL.md'))
      if (metadata) {
        const name = metadata.name || path.basename(directory)
        if (validName(name) && metadata.description !== undefined && !skills.has(name)) {
          skills.set(name, { name, description: metadata.description })
        }
        return
      }
    }
    let entries
    try { entries = await readdir(canonical, { withFileTypes: true }) } catch { return }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)).slice(0, MAX_VISITS - visits)) {
      if (skills.size >= MAX_SKILLS || visits >= MAX_VISITS) break
      if (entry.name.startsWith('.') && entry.name !== '.system') continue
      const candidate = path.join(canonical, entry.name)
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        await visit(candidate, root, depth + 1, `${prefix}${entry.name}:`)
      } else if (root.commands && entry.isFile() && entry.name.endsWith('.md')) {
        visits += 1
        const name = `${prefix}${entry.name.slice(0, -3)}`
        if (!validName(name) || skills.has(name)) continue
        const metadata = await readMetadata(candidate)
        if (metadata) skills.set(name, { name, description: metadata.description ?? '' })
      }
    }
  }
  for (const root of available) await visit(root.canonical, root, 0)
  return [...skills.values()].sort((a, b) => a.name.localeCompare(b.name))
}

async function readMetadata(file: string): Promise<{ name?: string; description?: string } | null> {
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink()) return null
    const handle = await open(file, 'r')
    let text: string
    try {
      const buffer = Buffer.alloc(Math.min(MAX_METADATA_BYTES, info.size))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      text = buffer.subarray(0, bytesRead).toString('utf8')
    } finally { await handle.close() }
    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1]
    if (!frontmatter) return {}
    return { name: field(frontmatter, 'name'), description: field(frontmatter, 'description')?.slice(0, 1024) }
  } catch { return null }
}

function field(frontmatter: string, key: string): string | undefined {
  const lines = frontmatter.split(/\r?\n/)
  const index = lines.findIndex((line) => line.startsWith(`${key}:`))
  if (index < 0) return undefined
  let value = lines[index].slice(key.length + 1).trim()
  if (/^[>|][-+]?\s*$/.test(value)) {
    const continued: string[] = []
    for (let next = index + 1; next < lines.length && (/^\s/.test(lines[next]) || !lines[next]); next++) {
      continued.push(lines[next].trim())
    }
    value = continued.join(' ').trim()
  } else if (value.startsWith('"') && value.endsWith('"')) {
    try { value = JSON.parse(value) } catch { return undefined }
  } else if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1).replace(/''/g, "'")
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
}

function validName(value: string): boolean { return /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value) }
function within(root: string, file: string): boolean {
  const relative = path.relative(root, file)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}
