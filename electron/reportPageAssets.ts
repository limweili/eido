import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const MAX_READ_BYTES = 64 * 1024 * 1024
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_PARALLEL_READS = 8
const MAX_SERVED_BYTES = 64 * 1024 * 1024
const MAX_FILES = 2_000
const LOCAL_ASSET = /^report:\/\/page-[0-9a-f]{32}(?=\/)/i

export type ReportAsset = Readonly<{ mime: string; bytes: Buffer }>

export type ReportPageSource = Readonly<{
  path: string
  read(file: string, limit: number): Promise<ReportAsset | null>
}>

export function reportPageAddress(origin: string, file: string): string {
  const { host, pathname } = pathToFileURL(file)
  return origin + (host && '//' + host) + pathname
}

export function reportPageFile(url: string): string | undefined {
  if (!LOCAL_ASSET.test(url)) return undefined
  try {
    const { pathname } = new URL(url)
    return path.resolve(fileURLToPath((pathname.startsWith('//') ? 'file:' : 'file://') + pathname))
  } catch { return undefined }
}

export function createReportPageAssets(source: ReportPageSource | undefined) {
  const reads = new Map<string, Promise<ReportAsset | null>>()
  const waiting: (() => void)[] = []
  let active = 0
  let unread = MAX_READ_BYTES
  let unserved = MAX_SERVED_BYTES
  let closed = false

  const startReads = () => {
    while (waiting.length && (!active || (active < MAX_PARALLEL_READS && unread >= MAX_FILE_BYTES))) waiting.shift()!()
  }

  const readFile = (from: ReportPageSource, file: string) => new Promise<ReportAsset | null>(resolve => {
    waiting.push(() => {
      const reserved = closed ? 0 : Math.min(unread, MAX_FILE_BYTES)
      active += 1
      unread -= reserved
      const reading = reserved ? from.read(file, reserved).catch(() => null) : Promise.resolve(null)
      void reading.then(found => {
        const asset = found && found.bytes.length <= reserved ? found : null
        active -= 1
        unread += reserved - (asset?.bytes.length ?? 0)
        resolve(asset)
        startReads()
      })
    })
    startReads()
  })

  const read = (url: string): Promise<ReportAsset | null> => {
    const file = source && !closed ? reportPageFile(url) : undefined
    if (!source || !file) return Promise.resolve(null)
    const known = reads.get(file)
    if (known) return known
    if (reads.size >= MAX_FILES) return Promise.resolve(null)
    const asset = readFile(source, file)
    reads.set(file, asset)
    return asset
  }

  const serve = async (url: string): Promise<ReportAsset | null> => {
    const asset = await read(url)
    if (closed || !asset || asset.bytes.length > unserved) return null
    unserved -= asset.bytes.length
    return asset
  }

  return { serve, close: () => { closed = true } }
}
