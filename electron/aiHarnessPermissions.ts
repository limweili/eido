import { randomUUID } from 'node:crypto'
import { AI_HARNESS_PERMISSION_DETAIL_MAX, type AiHarnessPermission } from './aiHarnessBridgeContract'

export type HarnessPermissionQuestion = Readonly<{ title: string; detail?: string }>
export type AskHarnessPermission = (question: HarnessPermissionQuestion, withdrawn?: AbortSignal) => Promise<boolean>

export function createHarnessPermissions(show: (permissions: readonly AiHarnessPermission[]) => boolean) {
  const waiting = new Map<string, Readonly<{ permission: AiHarnessPermission; settle(allowed: boolean): void }>>()
  let closed = false

  const publish = () => show([...waiting.values()].map(({ permission }) => permission))

  const ask: AskHarnessPermission = (question, withdrawn) => new Promise<boolean>((resolve) => {
    if (closed || withdrawn?.aborted) return resolve(false)
    const id = randomUUID()
    const detail = permissionDetail(question.detail)
    if (isTooLongToShow(question)) return resolve(false)
    const settle = (allowed: boolean) => {
      if (!waiting.delete(id)) return
      withdrawn?.removeEventListener('abort', withdraw)
      publish()
      resolve(allowed)
    }
    const withdraw = () => settle(false)
    waiting.set(id, { permission: { id, title: permissionDetail(question.title)!.slice(0, 120), ...(detail ? { detail } : {}) }, settle })
    withdrawn?.addEventListener('abort', withdraw, { once: true })
    if (!publish()) settle(false)
  })

  return {
    ask,
    answer(id: string, allowed: boolean) { waiting.get(id)?.settle(allowed) },
    close() {
      closed = true
      for (const { settle } of [...waiting.values()]) settle(false)
    },
  }
}

export function isTooLongToShow({ detail }: HarnessPermissionQuestion): boolean {
  return Buffer.byteLength(permissionDetail(detail) ?? '') > AI_HARNESS_PERMISSION_DETAIL_MAX
}

const UNREMARKABLE_INPUT = /^(description|timeout|waitmsbeforeasync|toolsummary|toolaction|safetoautorun)$/i
const SANDBOX_OFF = /^(bypasssandbox|dangerouslydisablesandbox)$/i

export function permissionForTool(name: unknown, input: unknown): HarnessPermissionQuestion {
  const tool = typeof name === 'string' && name ? name : 'Unknown tool'
  const params = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
  const kind = tool.toLowerCase().replace(/[^a-z0-9]/g, '')
  const about = (title: string, ...keys: string[]): HarnessPermissionQuestion | undefined => {
    const key = keys.find(candidate => typeof params[candidate] === 'string' && (params[candidate] as string).trim() !== '')
    if (!key) return undefined
    const rest = Object.entries(params).filter(([other, value]) => other !== key && value !== false && !UNREMARKABLE_INPUT.test(other) && !(SANDBOX_OFF.test(other) && value === true))
    return { title, detail: [markIfSeveralLines(params[key] as string), rest.length ? json(Object.fromEntries(rest)) : ''].filter(Boolean).join('\n\n') }
  }
  const files = ['file_path', 'notebook_path', 'path', 'Path', 'AbsolutePath', 'TargetFile', 'DirectoryPath', 'SearchPath']
  const unsandboxed = Object.entries(params).some(([name, value]) => SANDBOX_OFF.test(name) && Boolean(value))
  return (/^(bash|powershell|monitor|runcommand|executecommand)$/.test(kind)
    ? about(unsandboxed ? 'Run a command outside the sandbox' : 'Run a command', 'command', 'CommandLine', 'cmd')
    : /^(edit|multiedit|write|notebookedit|writetofile|writefile|replacefilecontent|multireplacefilecontent)$/.test(kind) ? about('Edit a file', ...files)
      : /^(read|glob|grep|viewfile|readfile|listdir|grepsearch|findbyname)$/.test(kind) ? about('Read files', ...files)
        : /^(webfetch|readurl|readurlcontent)$/.test(kind) ? about('Use the internet', 'url', 'Url')
          : undefined)
    ?? { title: 'Use a tool', detail: [onOneLine(tool), Object.keys(params).length ? json(params) : ''].filter(Boolean).join('\n') }
}

const LINE_BREAK = /\r\n?|\n/

export const markLines = (text: string) => text.split(LINE_BREAK).map(line => line.trim() ? `| ${line}` : '').join('\n')
export const markIfSeveralLines = (text: string) => LINE_BREAK.test(text) ? markLines(text) : text
export const onOneLine = (text: string) => text.replace(/[\r\n]/g, '\ufffd')

const json = (value: unknown) => JSON.stringify(value, null, 1)

function permissionDetail(value: string | undefined): string | undefined {
  const text = value?.replace(/\r\n?/g, '\n').replace(/\t/g, '  ')
    .replace(/(?!\n)(?!(?<=\p{Extended_Pictographic})\ufe0f)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u{16fe4}\u{1d159}\u{13441}]/gu, '\ufffd')
    .replace(/\p{Zs}{40,}/gu, run => ` [${run.length} spaces] `)
    .replace(/\n(?:\p{Zs}*\n){2,}/gu, run => `\n[${run.split('\n').length - 2} blank lines]\n`).trim()
  return text || undefined
}
