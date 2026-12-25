export type WireRecordEntry = Readonly<{
  at: string
  kind: 'request' | 'call' | 'result' | 'failure'
  host?: string
  path?: string
  toolNames?: readonly string[]
  briefIncluded?: boolean
  tool?: string
  args?: string
  ms?: number
  size?: number
  outcome?: string
  status?: number
}>

export const WIRE_RECORD_MAX_ENTRIES = 200

export const WIRE_RECORD_MAX_STRING = 2_000

let entries: WireRecordEntry[] | null = null

export function isWireRecording(): boolean {
  return entries !== null
}

export function setWireRecording(on: boolean): void {
  entries = on ? entries ?? [] : null
}

export function clearWireRecord(): void {
  if (entries) entries.length = 0
}

export function readWireRecord(): readonly WireRecordEntry[] {
  return entries ? [...entries] : []
}

function push(entry: WireRecordEntry): void {
  if (!entries) return
  entries.push(entry)
  if (entries.length > WIRE_RECORD_MAX_ENTRIES) {
    entries.splice(0, entries.length - WIRE_RECORD_MAX_ENTRIES)
  }
}

function capString(value: string): string {
  return value.length > WIRE_RECORD_MAX_STRING ? value.slice(0, WIRE_RECORD_MAX_STRING) : value
}

function hostAndPath(url: string): { host: string; path: string } {
  try {
    const parsed = new URL(url)
    return { host: parsed.host, path: parsed.pathname }
  } catch {
    return { host: '', path: '' }
  }
}

function declaredToolNames(tools: unknown): string[] {
  if (!Array.isArray(tools)) return []
  const names: string[] = []
  for (const raw of tools) {
    const tool = raw as { type?: unknown; function?: { name?: unknown } } | null
    const name =
      typeof tool?.function?.name === 'string' && tool.function.name
        ? tool.function.name
        : typeof tool?.type === 'string'
          ? tool.type
          : ''
    if (name) names.push(name)
  }
  return names
}

export function wireRecordProviderRequest(url: string, tools: unknown, briefIncluded: boolean): void {
  if (!entries) return
  push({
    at: new Date().toISOString(),
    kind: 'request',
    ...hostAndPath(url),
    toolNames: declaredToolNames(tools),
    briefIncluded,
  })
}

export function wireRecordRequest(url: string): void {
  if (!entries) return
  push({ at: new Date().toISOString(), kind: 'request', ...hostAndPath(url) })
}

export function wireRecordToolCall(tool: string, args: string): void {
  if (!entries) return
  push({ at: new Date().toISOString(), kind: 'call', tool: capString(tool), args: capString(args) })
}

export function wireRecordToolResult(tool: string, ms: number, size: number, outcome: string): void {
  if (!entries) return
  push({ at: new Date().toISOString(), kind: 'result', tool: capString(tool), ms, size, outcome })
}

export function wireRecordWebResult(url: string, ms: number, size: number): void {
  if (!entries) return
  push({ at: new Date().toISOString(), kind: 'result', ...hostAndPath(url), ms, size, outcome: 'ok' })
}

export function wireRecordFailure(url: string, status: number, outcome: string): void {
  if (!entries) return
  push({ at: new Date().toISOString(), kind: 'failure', ...hostAndPath(url), status, outcome })
}

export type WireRecordRuntime = Readonly<{
  entries: () => readonly WireRecordEntry[]
  clear: () => void
}>

declare global {
  interface Window {
    __EIDO_WIRE_RECORD__?: WireRecordRuntime
  }
}

export function installWireRecordRuntime(recordingOn: boolean): void {
  setWireRecording(recordingOn)
  window.__EIDO_WIRE_RECORD__ = { entries: readWireRecord, clear: clearWireRecord }
}
