import path from 'node:path'
import { AI_HARNESS_DETAIL_MAX, type AiHarnessActivity } from './aiHarnessBridgeContract'

export function relativeHarnessPath(candidate: unknown, cwd: string): string | undefined {
  if (typeof candidate !== 'string' || !candidate || candidate.length > 4096
    || /^[a-z][a-z0-9+.-]*:/i.test(candidate) && !/^[a-z]:[\\/]/i.test(candidate)
    || /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(candidate)) return undefined
  const paths = process.platform === 'win32' ? path.win32 : path.posix
  const relative = paths.relative(cwd, paths.resolve(cwd, candidate)).split(paths.sep).join('/')
  if (!relative || Buffer.byteLength(relative, 'utf8') > 512 || relative === '..' || relative.startsWith('../') || paths.isAbsolute(relative)
    || relative.split('/').some((part) => !part || part === '.' || part === '..')) return undefined
  return relative
}

export function harnessFileReference(candidate: unknown, roots: readonly string[]): Pick<AiHarnessActivity, 'path' | 'rootIndex'> | undefined {
  if (typeof candidate !== 'string' || !roots.length) return undefined
  const paths = process.platform === 'win32' ? path.win32 : path.posix
  const candidates = paths.isAbsolute(candidate) ? roots : roots.slice(0, 1)
  for (let rootIndex = 0; rootIndex < candidates.length; rootIndex++) {
    const relative = relativeHarnessPath(candidate, candidates[rootIndex]!)
    if (relative) return { path: relative, ...(rootIndex > 0 ? { rootIndex } : {}) }
  }
  return undefined
}

const SECRET_NAME = '[\\w-]{0,64}(?:api[-_]?key|access[-_]?key|token|secret|passw(?:or)?d|authorization|credential)[\\w-]{0,64}'
const SECRETS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:sk|pk|rk|gh[opsur]|github_pat|xox[abeprs]|glpat|npm|hf)[-_][\w-]{8,}|\b(?:AKIA|ASIA|AIza|ya29\.|eyJ)[\w./+=-]{12,}/g, '•••'],
  [/\b(bearer|basic)\s+[\w./+=~-]{6,}/gi, '$1 •••'],
  [new RegExp('((?<![\\w-])' + SECRET_NAME + '["\']?\\s*[=:]\\s*)(?!(?:bearer|basic) )("[^"]*"|\'[^\']*\'|[^\\s"\'&;]+)', 'gi'), '$1•••'],
  [new RegExp('((?<![\\w-])--?' + SECRET_NAME + '\\s+)("[^"]*"|\'[^\']*\'|[^\\s"\'&;]+)', 'gi'), '$1•••'],
  [/(:\/\/)[^\s/@]+@/g, '$1•••@'],
]

export function activityDetail(value: unknown, keepEnd = false): string | undefined {
  if (typeof value !== 'string') return undefined
  const max = keepEnd ? AI_HARNESS_DETAIL_MAX : 500
  const near = value.length <= 2 * max ? value : keepEnd ? value.slice(-2 * max) : value.slice(0, 2 * max)
  let text = near.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
  for (const [pattern, replacement] of SECRETS) text = text.replace(pattern, replacement)
  text = text.trim()
  if (!text) return undefined
  if (!keepEnd) return text.length <= max && near === value ? text : text.slice(0, max - 1) + '…'
  const bytes = Buffer.from(text)
  if (bytes.length <= max && near === value) return text
  let start = Math.max(0, bytes.length - max + Buffer.byteLength('…'))
  while ((bytes[start]! & 0xc0) === 0x80) start++
  return '…' + bytes.toString('utf8', start)
}

export function progressActivity(text: string): AiHarnessActivity | undefined {
  const detail = activityDetail(text, true)
  return detail ? { kind: 'progress', label: 'Working', detail } : undefined
}

export function pageDetail(value: unknown): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined
  const url = new URL(value)
  return /^https?:$/.test(url.protocol) ? activityDetail(url.host + url.pathname.replace(/\/$/, '')) : undefined
}

export function commandDetail(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const [first, ...rest] = value.trim().split('\n')
  return activityDetail(rest.length ? first + ' …' : first)
}

function toolName(name: unknown) {
  return typeof name === 'string' ? name.replace(/^mcp__/, '').replace(/__/g, ' · ').replace(/_/g, ' ') : undefined
}

export function activityForTool(name: unknown, input: unknown, workspace?: string | readonly string[]): AiHarnessActivity {
  const tool = typeof name === 'string' ? name.toLowerCase().replace(/[^a-z0-9]/g, '') : ''
  const params = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : undefined
  let activity: AiHarnessActivity
  if (/^(bash|powershell|runcommand|executecommand|terminal|commandexecution)$/.test(tool)) activity = { kind: 'command', label: 'Running a command' }
  else if (/^(edit|multiedit|replacefilecontent|multireplacefilecontent|applypatch|filechange)$/.test(tool)) activity = { kind: 'edit', label: 'Editing a file' }
  else if (/^(write|writetofile|writefile|createfile)$/.test(tool)) activity = { kind: 'file', label: 'Writing a file' }
  else if (/^(read|readfile|viewfile|viewfileoutline|readnotebook|viewcodeitem)$/.test(tool)) activity = { kind: 'file', label: 'Reading a file' }
  else if (/^(websearch|searchweb|googlesearch)$/.test(tool)) activity = { kind: 'search', label: 'Searching the web' }
  else if (/^(webfetch|readurlcontent|fetchurl|fetchpage)$/.test(tool)) activity = { kind: 'search', label: 'Reading a web page' }
  else if (/^(grep|glob|grepsearch|findbyname|listdir|searchfiles)$/.test(tool)) activity = { kind: 'search', label: 'Searching files' }
  else if (/^(compact|compaction)$/.test(tool)) activity = { kind: 'compaction', label: 'Compacting conversation' }
  else if (/^(task|agent|spawnagent)$/.test(tool)) activity = { kind: 'tool', label: 'Delegating a task' }
  else if (tool === 'skill') activity = { kind: 'tool', label: 'Running a skill' }
  else activity = { kind: 'tool', label: 'Using a tool' }
  const detail = activity.label === 'Reading a web page' ? pageDetail(params?.url ?? params?.Url)
    : activity.kind === 'command' ? commandDetail(params?.command ?? params?.CommandLine ?? params?.cmd)
    : activityDetail(activity.kind === 'search' ? params?.query ?? params?.pattern ?? params?.Query ?? params?.Pattern ?? params?.SearchPattern
      : tool === 'skill' ? params?.skill ?? params?.name
      : activity.label === 'Delegating a task' ? params?.description
      : activity.kind === 'tool' ? toolName(name) : undefined)
  if (detail) activity = { ...activity, detail }
  if (workspace && params && (activity.kind === 'file' || activity.kind === 'edit')) {
    const file = harnessFileReference(params.file_path ?? params.filePath ?? params.absolute_path ?? params.path ?? params.Path ?? params.AbsolutePath ?? params.TargetFile ?? params.target_file, typeof workspace === 'string' ? [workspace] : workspace)
    if (file) return { ...activity, ...file }
  }
  return activity
}
