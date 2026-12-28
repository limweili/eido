import { resolve4, resolve6 } from 'node:dns/promises'
import { request as requestHttp, type IncomingMessage, type RequestOptions } from 'node:http'
import { request as requestHttps } from 'node:https'
import { isIP } from 'node:net'
import { Clock, Data, Effect } from 'effect'
import {
  LINK_PREVIEW_LIMITS,
  LINK_PREVIEW_MAX_CONCURRENT,
  linkPreviewFallback,
  type LoadedLinkPreview,
} from '../src/shared/linkPreview'
import { webUrlFromClipboardText } from './linkPreviewUrlClassifier'
import { createTaskGate } from './taskGate'

const HTML_BYTE_LIMIT = 1_000_000
const IMAGE_BYTE_LIMIT = 512_000
const FAVICON_BYTE_LIMIT = 96_000
const REQUEST_TIMEOUT_MS = 8_000
const MAX_REDIRECTS = 4
const MAX_QUEUED_PREVIEWS = 16
const MAX_IMAGE_WIDTH = 2_400
const MAX_IMAGE_HEIGHT = 1_600
const MAX_IMAGE_PIXELS = MAX_IMAGE_WIDTH * MAX_IMAGE_HEIGHT
const ICON_MIME_TYPES = new Set([
  'image/x-icon',
  'image/vnd.microsoft.icon',
])
const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  ...ICON_MIME_TYPES,
])

export type LinkPreviewResourceRequest = Readonly<{
  url: string
  maxBytes: number
  accept: 'html' | 'image'
  signal?: AbortSignal
}>

export type LinkPreviewResource = Readonly<{
  finalUrl: string
  mimeType: string
  bytes: Uint8Array
}>

export type LinkPreviewResourceReader = (
  request: LinkPreviewResourceRequest,
) => Promise<LinkPreviewResource>

export type LinkPreviewService = Readonly<{
  load(url: string): Promise<LoadedLinkPreview | null>
}>

export type ParsedLinkPreviewDocument = Readonly<{
  title?: string
  description?: string
  siteName?: string
  imageUrl?: string
  faviconCandidates: readonly string[]
}>

class LinkPreviewQueueFull extends Data.TaggedError('LinkPreviewQueueFull') {
  override readonly message = 'Link preview queue is full'
}

class LinkPreviewTimedOut extends Data.TaggedError('LinkPreviewTimedOut') {
  override readonly message = 'Link preview request timed out'
}

class LinkPreviewUrlInvalid extends Data.TaggedError('LinkPreviewUrlInvalid') {
  override readonly message = 'Link preview URL was invalid'
}

class LinkPreviewPortNotAllowed extends Data.TaggedError('LinkPreviewPortNotAllowed') {
  override readonly message = 'Link preview port was not allowed'
}

class LinkPreviewTargetNotPublic extends Data.TaggedError('LinkPreviewTargetNotPublic') {
  override readonly message = 'Link preview target is not public'
}

class LinkPreviewRedirectedTooOften extends Data.TaggedError('LinkPreviewRedirectedTooOften') {
  override readonly message = 'Link preview redirected too many times'
}

class LinkPreviewRequestRefused extends Data.TaggedError('LinkPreviewRequestRefused')<{
  status: number
}> {
  override readonly message = 'Link preview request failed'
}

class LinkPreviewResponseTooLarge extends Data.TaggedError('LinkPreviewResponseTooLarge') {
  override readonly message = 'Link preview response was too large'
}

class LinkPreviewSiteUnreachable extends Data.TaggedError('LinkPreviewSiteUnreachable')<{
  cause: unknown
}> {}

class LinkPreviewPageUnreadable extends Data.TaggedError('LinkPreviewPageUnreadable')<{
  cause: unknown
}> {}

export type LinkPreviewResourceFailure =
  | LinkPreviewTimedOut
  | LinkPreviewUrlInvalid
  | LinkPreviewPortNotAllowed
  | LinkPreviewTargetNotPublic
  | LinkPreviewRedirectedTooOften
  | LinkPreviewRequestRefused
  | LinkPreviewResponseTooLarge
  | LinkPreviewSiteUnreachable

type ResourceRequest = Omit<LinkPreviewResourceRequest, 'signal'>

type ReadResource = (
  request: ResourceRequest,
) => Effect.Effect<LinkPreviewResource, LinkPreviewResourceFailure>

export function createLinkPreviewService({
  readResource,
  requestDeadlineMs = REQUEST_TIMEOUT_MS,
}: Readonly<{
  readResource?: LinkPreviewResourceReader
  requestDeadlineMs?: number
}> = {}): LinkPreviewService {
  const read = readResource ? resourceReadBy(readResource) : readPublicResource
  const gate = createTaskGate(
    LINK_PREVIEW_MAX_CONCURRENT,
    MAX_QUEUED_PREVIEWS,
    () => new LinkPreviewQueueFull(),
  )
  return Object.freeze({
    load: (url: string): Promise<LoadedLinkPreview | null> => Effect.runPromise(Effect.suspend(() => (
      webUrlFromClipboardText(url) === url
        ? gate.run(loadPreview(url, read, requestDeadlineMs)).pipe(
            Effect.catchTag('LinkPreviewQueueFull', () => Effect.succeed(null)),
            Effect.orElseSucceed(() => linkPreviewFallback(url)),
          )
        : Effect.succeed(linkPreviewFallback(url))
    ))),
  })
}

const resourceReadBy = (reader: LinkPreviewResourceReader): ReadResource => (request) => (
  Effect.tryPromise({
    try: (signal) => reader({ ...request, signal }),
    catch: (cause) => new LinkPreviewSiteUnreachable({ cause }),
  })
)

const fromPage = <A>(evaluate: () => A) => Effect.try({
  try: evaluate,
  catch: (cause) => new LinkPreviewPageUnreadable({ cause }),
})

const loadPreview = Effect.fnUntraced(function* (
  url: string,
  read: ReadResource,
  deadlineMs: number,
) {
  const startedAt = yield* Clock.currentTimeMillis
  const page = yield* read({ url, maxBytes: HTML_BYTE_LIMIT, accept: 'html' }).pipe(
    Effect.timeoutOrElse({
      duration: deadlineMs,
      orElse: () => Effect.fail(new LinkPreviewTimedOut()),
    }),
  )
  if (mimeTypeOnly(page.mimeType) !== 'text/html') return linkPreviewFallback(url)
  const document = yield* fromPage(() => (
    parseLinkPreviewDocument(new TextDecoder().decode(page.bytes), page.finalUrl)
  ))
  const faviconAttempts = [...dedupeUrls([
    ...document.faviconCandidates,
    wellKnownFaviconUrl(page.finalUrl),
  ])].sort((left, right) => Number(isSvgUrl(left)) - Number(isSvgUrl(right)))
  const remainingMs = Math.max(0, startedAt + deadlineMs - (yield* Clock.currentTimeMillis))
  const orNothingAtDeadline = Effect.timeoutOrElse({
    duration: remainingMs,
    orElse: () => Effect.succeed(undefined),
  })
  const [imageDataUrl, faviconDataUrl] = yield* Effect.all([
    document.imageUrl
      ? readImageDataUrl(read, document.imageUrl, IMAGE_BYTE_LIMIT).pipe(orNothingAtDeadline)
      : Effect.succeed(undefined),
    firstUsableImageDataUrl(read, faviconAttempts, FAVICON_BYTE_LIMIT).pipe(orNothingAtDeadline),
  ], { concurrency: 'unbounded' })
  return yield* fromPage(() => (
    previewOf(url, page.finalUrl, document, imageDataUrl, faviconDataUrl)
  ))
})

function previewOf(
  url: string,
  finalUrl: string,
  document: ParsedLinkPreviewDocument,
  imageDataUrl: string | undefined,
  faviconDataUrl: string | undefined,
): LoadedLinkPreview {
  const siteName = bounded(document.siteName, LINK_PREVIEW_LIMITS.siteName)
    ?? bounded(new URL(finalUrl).hostname.replace(/^www\./i, ''), LINK_PREVIEW_LIMITS.siteName)
  if (!document.title
    && !document.description
    && !document.siteName
    && !imageDataUrl
    && !faviconDataUrl) {
    return linkPreviewFallback(url)
  }
  return Object.freeze({
    url,
    status: 'ready',
    ...optional('title', bounded(document.title, LINK_PREVIEW_LIMITS.title)),
    ...optional('description', bounded(document.description, LINK_PREVIEW_LIMITS.description)),
    ...optional('siteName', siteName),
    ...optional('imageDataUrl', imageDataUrl),
    ...optional('faviconDataUrl', faviconDataUrl),
  })
}

export function parseLinkPreviewDocument(
  html: string,
  pageUrl: string,
): ParsedLinkPreviewDocument {
  const metadata = new Map<string, string>()
  const faviconsBySize = new Map<string, number>()
  for (const match of html.matchAll(/<(meta|link)\b[^>]*>/gi)) {
    const tag = match[0]
    const attributes = attributesOf(tag)
    if (match[1]?.toLowerCase() === 'meta') {
      const key = (attributes.property ?? attributes.name)?.toLowerCase()
      const content = cleanText(attributes.content)
      if (key && content && !metadata.has(key)) metadata.set(key, content)
      continue
    }
    const relations = (attributes.rel ?? '').toLowerCase().split(/\s+/)
    if (relations.includes('icon') || relations.includes('apple-touch-icon')) {
      const href = safeReferencedUrl(attributes.href, pageUrl)
      if (href && !faviconsBySize.has(href)) {
        faviconsBySize.set(href, declaredIconArea(attributes.sizes))
      }
    }
  }
  const faviconCandidates = Object.freeze(
    [...faviconsBySize.entries()]
      .sort(([, areaA], [, areaB]) => areaA - areaB)
      .map(([href]) => href),
  )

  const rawTitle = first(metadata.get('og:title'), metadata.get('twitter:title'), titleOf(html))
  const rawDescription = first(
    metadata.get('og:description'),
    metadata.get('twitter:description'),
    metadata.get('description'),
  )
  return Object.freeze({
    ...optional('title', cleanText(rawTitle)),
    ...optional('description', cleanText(rawDescription)),
    ...optional('siteName', cleanText(metadata.get('og:site_name'))),
    ...optional('imageUrl', safeReferencedUrl(first(
      metadata.get('og:image:secure_url'),
      metadata.get('og:image'),
      metadata.get('twitter:image'),
      metadata.get('twitter:image:src'),
    ), pageUrl)),
    faviconCandidates,
  })
}

function declaredIconArea(sizes: string | undefined): number {
  const firstSize = sizes?.trim().split(/\s+/)[0]
  const match = firstSize ? /^(\d+)x(\d+)$/i.exec(firstSize) : null
  if (!match) return Number.POSITIVE_INFINITY
  const width = Number(match[1])
  const height = Number(match[2])
  return width * height
}

function wellKnownFaviconUrl(pageUrl: string): string | undefined {
  try {
    return new URL('/favicon.ico', pageUrl).toString()
  } catch {
    return undefined
  }
}

function isSvgUrl(url: string): boolean {
  return /\.svg$/i.test(new URL(url).pathname)
}

function dedupeUrls(urls: readonly (string | undefined)[]): readonly string[] {
  const seen = new Set<string>()
  const ordered: string[] = []
  for (const url of urls) {
    if (url && !seen.has(url)) {
      seen.add(url)
      ordered.push(url)
    }
  }
  return ordered
}

const firstUsableImageDataUrl = Effect.fnUntraced(function* (
  read: ReadResource,
  candidates: readonly string[],
  maxBytes: number,
) {
  for (const candidate of candidates) {
    const dataUrl = yield* readImageDataUrl(read, candidate, maxBytes)
    if (dataUrl) return dataUrl
  }
  return undefined
})

export function isPublicAddress(candidate: string): boolean {
  const address = candidate.replace(/^\[|\]$/g, '').toLowerCase()
  const mapped = address.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/)?.[1]
  if (mapped) return isPublicAddress(mapped)
  const family = isIP(address)
  if (family === 4) {
    const parts = address.split('.').map(Number)
    if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
      return false
    }
    const [a, b] = parts as [number, number, number, number]
    return !(
      a === 0
      || a === 10
      || a === 127
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0)
      || (a === 192 && b === 88)
      || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51 && parts[2] === 100)
      || (a === 203 && b === 0 && parts[2] === 113)
      || a >= 224
    )
  }
  if (family !== 6) return false
  return !(
    !/^[23]/.test(address)
    || address === '::'
    || address === '::1'
    || /^f[cd]/.test(address)
    || /^fe[89ab]/.test(address)
    || /^ff/.test(address)
    || /^2001:db8(?::|$)/.test(address)
    || /^2001:0(?::|$)/.test(address)
    || /^2002:/.test(address)
    || /^64:ff9b(?::|$)/.test(address)
  )
}

export function isAllowedLinkPreviewPort(url: URL): boolean {
  return (url.protocol === 'http:' && (url.port === '' || url.port === '80'))
    || (url.protocol === 'https:' && (url.port === '' || url.port === '443'))
}

const readPublicResource: ReadResource = Effect.fnUntraced(function* (request) {
  let current = yield* requireWebUrl(request.url)
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const response = yield* readPublicUrlOnce(current, request)
    if (response.redirect === undefined) {
      return {
        finalUrl: current.toString(),
        mimeType: response.mimeType,
        bytes: response.bytes,
      }
    }
    if (redirects < MAX_REDIRECTS) {
      current = yield* requireWebUrl(yield* redirectTarget(response.redirect, current))
    }
  }
  return yield* new LinkPreviewRedirectedTooOften()
})

const redirectTarget = (location: string, from: URL) => Effect.try({
  try: () => new URL(location, from).toString(),
  catch: () => new LinkPreviewUrlInvalid(),
})

type PublicUrlResponse = Readonly<
  | { redirect: string }
  | { redirect?: undefined; mimeType: string; bytes: Uint8Array }
>

const readPublicUrlOnce = Effect.fnUntraced(function* (url: URL, request: ResourceRequest) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const literalFamily = isIP(hostname)
  const addresses = literalFamily
    ? [{ address: hostname, family: literalFamily }]
    : yield* resolveHostAddresses(hostname)
  const target = addresses.find(({ family }) => family === 4) ?? addresses[0]
  if (!target || addresses.some(({ address }) => !isPublicAddress(address))) {
    return yield* new LinkPreviewTargetNotPublic()
  }

  const options: RequestOptions & { servername?: string } = {
    protocol: url.protocol,
    hostname: target.address,
    family: target.family,
    port: url.port || undefined,
    method: 'GET',
    path: `${url.pathname}${url.search}`,
    servername: url.protocol === 'https:' ? hostname : undefined,
    headers: {
      Host: url.host,
      Accept: request.accept === 'html'
        ? 'text/html,application/xhtml+xml;q=0.9'
        : 'image/png,image/jpeg,image/x-icon,image/vnd.microsoft.icon',
      'Accept-Encoding': 'identity',
      'User-Agent': 'Eido-Link-Preview/1.0',
    },
  }
  const transport = url.protocol === 'https:' ? requestHttps : requestHttp
  return yield* Effect.callback<PublicUrlResponse, LinkPreviewResourceFailure>((resume, signal) => {
    const outgoing = transport({ ...options, signal }, (incoming) => {
      resume(readResponse(incoming, request).pipe(
        Effect.ensuring(Effect.sync(() => incoming.destroy())),
      ))
    })
    outgoing.setTimeout(REQUEST_TIMEOUT_MS, () => {
      outgoing.destroy()
      resume(Effect.fail(new LinkPreviewTimedOut()))
    })
    outgoing.on('error', (cause) => resume(Effect.fail(new LinkPreviewSiteUnreachable({ cause }))))
    outgoing.end()
  })
})

const readResponse = Effect.fnUntraced(function* (
  response: IncomingMessage,
  { accept, maxBytes }: ResourceRequest,
): Effect.fn.Return<PublicUrlResponse, LinkPreviewResourceFailure> {
  const status = response.statusCode ?? 0
  if (status >= 300 && status < 400 && response.headers.location) {
    return { redirect: response.headers.location }
  }
  if (status < 200 || status >= 300) return yield* new LinkPreviewRequestRefused({ status })
  const truncatable = accept === 'html'
  const declaredLength = Number(response.headers['content-length'])
  if (!truncatable && Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return yield* new LinkPreviewResponseTooLarge()
  }
  const bytes = yield* Effect.tryPromise({
    try: () => readPastLimit(response, maxBytes),
    catch: (cause) => new LinkPreviewSiteUnreachable({ cause }),
  })
  if (!truncatable && bytes.length > maxBytes) return yield* new LinkPreviewResponseTooLarge()
  return {
    mimeType: response.headers['content-type'] ?? 'application/octet-stream',
    bytes: bytes.subarray(0, maxBytes),
  }
})

async function readPastLimit(response: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of response) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    chunks.push(buffer)
    length += buffer.length
    if (length > limit) break
  }
  return Buffer.concat(chunks)
}

const readImageDataUrl = (read: ReadResource, url: string, maxBytes: number) => (
  read({ url, maxBytes, accept: 'image' }).pipe(
    Effect.map((image) => imageDataUrlOf(image, maxBytes)),
    Effect.orElseSucceed(() => undefined),
  )
)

function imageDataUrlOf(image: LinkPreviewResource, maxBytes: number): string | undefined {
  const mimeType = mimeTypeOnly(image.mimeType)
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)
    || !isBoundedStaticImage(mimeType, image.bytes)) return undefined
  const outputMimeType = ICON_MIME_TYPES.has(mimeType) ? 'image/x-icon' : mimeType
  const dataUrl = `data:${outputMimeType};base64,${Buffer.from(image.bytes).toString('base64')}`
  const limit = maxBytes === FAVICON_BYTE_LIMIT
    ? LINK_PREVIEW_LIMITS.faviconDataUrl
    : LINK_PREVIEW_LIMITS.imageDataUrl
  return dataUrl.length <= limit ? dataUrl : undefined
}

const resolveHostAddresses = (hostname: string) => (
  Effect.promise(() => Promise.allSettled([resolve4(hostname), resolve6(hostname)])).pipe(
    Effect.map((results) => results.flatMap((result, index) => (
      result.status === 'fulfilled'
        ? result.value.map((address) => ({ address, family: index === 0 ? 4 : 6 }))
        : []
    ))),
  )
)

export function isBoundedStaticImage(mimeType: string, bytes: Uint8Array): boolean {
  const size = mimeType === 'image/png'
    ? pngSize(bytes)
    : mimeType === 'image/jpeg'
      ? jpegSize(bytes)
      : ICON_MIME_TYPES.has(mimeType)
        ? icoSize(bytes)
        : null
  return Boolean(size
    && size.width <= MAX_IMAGE_WIDTH
    && size.height <= MAX_IMAGE_HEIGHT
    && size.width * size.height <= MAX_IMAGE_PIXELS)
}

function icoSize(bytes: Uint8Array): Readonly<{ width: number; height: number }> | null {
  if (bytes.length < 22) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const reserved = view.getUint16(0, true)
  const type = view.getUint16(2, true)
  const count = view.getUint16(4, true)
  if (reserved !== 0 || type !== 1 || count < 1) return null
  const rawWidth = bytes[6]
  const rawHeight = bytes[7]
  if (rawWidth === undefined || rawHeight === undefined) return null
  return Object.freeze({
    width: rawWidth === 0 ? 256 : rawWidth,
    height: rawHeight === 0 ? 256 : rawHeight,
  })
}

function pngSize(bytes: Uint8Array): Readonly<{ width: number; height: number }> | null {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10]
  if (bytes.length < 33 || !signature.every((byte, index) => bytes[index] === byte)) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 8
  let size: Readonly<{ width: number; height: number }> | null = null
  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset)
    const chunkEnd = offset + 12 + length
    if (chunkEnd > bytes.length) return null
    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8))
    if (type === 'acTL') return null
    if (type === 'IHDR') {
      if (offset !== 8 || length !== 13) return null
      const width = view.getUint32(offset + 8)
      const height = view.getUint32(offset + 12)
      if (!width || !height) return null
      size = Object.freeze({ width, height })
    }
    offset = chunkEnd
    if (type === 'IEND') return size
  }
  return null
}

function jpegSize(bytes: Uint8Array): Readonly<{ width: number; height: number }> | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 2
  while (offset + 3 < bytes.length) {
    while (bytes[offset] === 0xff) offset += 1
    const marker = bytes[offset]
    offset += 1
    if (marker === undefined || marker === 0xd9 || marker === 0xda) return null
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > bytes.length) return null
    const length = view.getUint16(offset)
    if (length < 2 || offset + length > bytes.length) return null
    const isStartOfFrame = marker >= 0xc0 && marker <= 0xcf
      && ![0xc4, 0xc8, 0xcc].includes(marker)
    if (isStartOfFrame) {
      if (length < 7) return null
      const height = view.getUint16(offset + 3)
      const width = view.getUint16(offset + 5)
      return width && height ? Object.freeze({ width, height }) : null
    }
    offset += length
  }
  return null
}

function attributesOf(tag: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  const pattern = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  for (const match of tag.matchAll(pattern)) {
    const name = match[1]?.toLowerCase()
    const value = match[2] ?? match[3] ?? match[4]
    if (name && value !== undefined && attributes[name] === undefined) attributes[name] = value
  }
  return attributes
}

function titleOf(html: string): string | undefined {
  const match = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1]
  return match ? match.replace(/<[^>]*>/g, ' ') : undefined
}

function cleanText(value: string | undefined): string | undefined {
  if (!value) return undefined
  const decoded = decodeHtmlEntities(value).replace(/\s+/g, ' ').trim()
  return decoded || undefined
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    nbsp: ' ',
    quot: '"',
  }
  return value.replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/gi, (entity, key: string) => {
    if (key.startsWith('#')) {
      const hexadecimal = key[1]?.toLowerCase() === 'x'
      const codePoint = Number.parseInt(key.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10)
      return Number.isSafeInteger(codePoint) && codePoint > 0
        ? String.fromCodePoint(codePoint)
        : entity
    }
    return named[key.toLowerCase()] ?? entity
  })
}

function safeReferencedUrl(value: string | undefined, pageUrl: string): string | undefined {
  if (!value) return undefined
  try {
    const url = new URL(decodeHtmlEntities(value), pageUrl)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:')
      || !url.hostname
      || url.username
      || url.password) return undefined
    return url.toString()
  } catch {
    return undefined
  }
}

const requireWebUrl = Effect.fnUntraced(function* (value: string) {
  if (webUrlFromClipboardText(value) !== value) return yield* new LinkPreviewUrlInvalid()
  const url = new URL(value)
  if (!isAllowedLinkPreviewPort(url)) return yield* new LinkPreviewPortNotAllowed()
  return url
})

function mimeTypeOnly(value: string): string {
  return value.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

function bounded(value: string | undefined, limit: number): string | undefined {
  const cleaned = cleanText(value)
  if (!cleaned) return undefined
  return cleaned.slice(0, limit)
}

function first(...values: Array<string | undefined>): string | undefined {
  return values.find((value) => Boolean(value))
}

function optional<Key extends string, Value>(
  key: Key,
  value: Value | undefined,
): { [Property in Key]?: Value } {
  return value === undefined ? {} : { [key]: value } as { [Property in Key]?: Value }
}
