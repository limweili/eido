import { constants, type BigIntStats } from 'node:fs'
import {
  chmod,
  lstat,
  mkdir,
  open,
  rename,
  unlink,
  type FileHandle,
} from 'node:fs/promises'
import path from 'node:path'
import { Data, Effect } from 'effect'
import {
  DEFAULT_KEYCHAIN_CREDENTIAL,
  KEYCHAIN_API_KEY_MAX_BYTES,
  type KeychainCredentialName,
} from './keychainBridgeContract'
import { createTaskGate } from './taskGate'

export class LocalCredentialStorageUnavailable extends Data.TaggedError(
  'LocalCredentialStorageUnavailable',
) {
  override readonly message = 'Local credential storage is unavailable'
}

class CredentialFileMissing extends Data.TaggedError('CredentialFileMissing') {}

class CredentialDirectoryExists extends Data.TaggedError('CredentialDirectoryExists') {}

export type ProtectedStorage = Readonly<{
  isEncryptionAvailable(): boolean | Promise<boolean>
  encryptString(plainText: string): Buffer | Promise<Buffer>
  decryptString(encrypted: Buffer): string | Promise<string>
  getSelectedStorageBackend?(): string
}>

export const LOCAL_CREDENTIAL_VERSION = 2 as const
export const LOCAL_CREDENTIAL_LEGACY_PLAINTEXT_VERSION = 1 as const

const CREDENTIAL_FILE_STEMS: Readonly<Record<KeychainCredentialName, string>> = {
  openrouter: 'openrouter-api-key',
  linkup: 'linkup-api-key',
}

export const RETIRED_SEARCH_CREDENTIAL_RELATIVE_PATH = path.join(
  'credentials',
  'search-api-key.v1.json',
)

export const LOCAL_CREDENTIAL_RELATIVE_PATH = path.join(
  'credentials',
  'openrouter-api-key.v2.json',
)
export const LEGACY_PLAINTEXT_CREDENTIAL_RELATIVE_PATH = path.join(
  'credentials',
  'openrouter-api-key.v1.json',
)
export const LEGACY_SAFESTORAGE_BLOB_RELATIVE_PATH = path.join(
  'credentials',
  'openrouter-api-key.bin',
)

export function removeRetiredSearchCredential(userDataRoot: string): Promise<void> {
  return Effect.runPromise(removeIfPossible(
    path.join(userDataRoot, RETIRED_SEARCH_CREDENTIAL_RELATIVE_PATH),
  ))
}

export function localCredentialRelativePath(credential: KeychainCredentialName): string {
  return path.join('credentials', `${CREDENTIAL_FILE_STEMS[credential]}.v2.json`)
}

export function legacyPlaintextCredentialRelativePath(
  credential: KeychainCredentialName,
): string {
  return path.join('credentials', `${CREDENTIAL_FILE_STEMS[credential]}.v1.json`)
}

export const LEGACY_PLAINTEXT_CREDENTIAL_FILE_MAX_BYTES = (KEYCHAIN_API_KEY_MAX_BYTES * 6) + 64

export const LOCAL_CREDENTIAL_FILE_MAX_BYTES = 256 * 1024

export type LocalCredentialReading =
  | Readonly<{ state: 'absent' }>
  | Readonly<{ state: 'present'; apiKey: string }>
  | Readonly<{ state: 'locked' }>

export type LocalCredentialReadOptions = Readonly<{
  migrate?: boolean
}>

export type LocalCredentialStore = Readonly<{
  read(options?: LocalCredentialReadOptions): Promise<LocalCredentialReading>
  set(apiKey: string): Promise<void>
  clear(): Promise<void>
  migrateLegacy(apiKey: string): Promise<Readonly<{ migrated: boolean }>>
}>

type PrivateFileIdentity = Readonly<{
  device: bigint
  inode: bigint
  birthtime: bigint
  size: bigint
}>

export function createLocalCredentialStore({
  userDataRoot,
  credential = DEFAULT_KEYCHAIN_CREDENTIAL,
  protection,
}: Readonly<{
  userDataRoot: string
  credential?: KeychainCredentialName
  protection: ProtectedStorage
}>): LocalCredentialStore {
  if (!path.isAbsolute(userDataRoot) || userDataRoot.includes('\0')) {
    throw new LocalCredentialStorageUnavailable()
  }
  const stableUserDataRoot = path.normalize(userDataRoot)
  const credentialPath = path.join(stableUserDataRoot, localCredentialRelativePath(credential))
  const legacyPlaintextPath = path.join(
    stableUserDataRoot,
    legacyPlaintextCredentialRelativePath(credential),
  )
  const credentialDirectory = path.dirname(credentialPath)
  const temporaryPath = path.join(
    credentialDirectory,
    `.${CREDENTIAL_FILE_STEMS[credential]}.v2.json.tmp`,
  )
  const legacyBlobPath = credential === 'openrouter'
    ? path.join(stableUserDataRoot, LEGACY_SAFESTORAGE_BLOB_RELATIVE_PATH)
    : undefined
  const oneAtATime = createTaskGate(1, Number.POSITIVE_INFINITY, unavailable)

  const protectionUsable = Effect.tryPromise({
    try: async () => await protection.isEncryptionAvailable() === true
      && protection.getSelectedStorageBackend?.() !== 'basic_text',
    catch: unavailable,
  }).pipe(Effect.orElseSucceed(() => false))

  const openProtectedPayload = (ciphertext: Buffer) => Effect.tryPromise({
    try: async () => protectedApiKey(JSON.parse(await protection.decryptString(ciphertext))),
    catch: unavailable,
  })

  const readProtectedCredential = Effect.gen(function* () {
    const bytes = yield* readPrivateFile(
      credentialPath,
      LOCAL_CREDENTIAL_FILE_MAX_BYTES,
      (identity) => requirePrivateFile(credentialPath, LOCAL_CREDENTIAL_FILE_MAX_BYTES).pipe(
        Effect.flatMap((current) => requireSamePrivateFile(identity, current)),
      ),
    )
    if (!bytes) return ABSENT
    const ciphertext = yield* checked(() => parseProtectedFrame(bytes))
    if (!(yield* protectionUsable)) return LOCKED
    return yield* openProtectedPayload(ciphertext).pipe(
      Effect.map(present),
      Effect.orElseSucceed(() => LOCKED),
    )
  })

  const readLegacyPlaintextCredential = Effect.gen(function* () {
    const bytes = yield* readPrivateFile(
      legacyPlaintextPath,
      LEGACY_PLAINTEXT_CREDENTIAL_FILE_MAX_BYTES,
    )
    return bytes ? yield* checked(() => parseLegacyPlaintextFrame(bytes)) : ''
  })

  const protectedFrame = Effect.fnUntraced(function* (apiKey: string, verifyRoundTrip: boolean) {
    yield* checked(() => requireApiKey(apiKey))
    if (!(yield* protectionUsable)) return yield* unavailable()
    const ciphertext = yield* Effect.tryPromise({
      try: async () => protection.encryptString(JSON.stringify({ apiKey })),
      catch: unavailable,
    })
    if (!Buffer.isBuffer(ciphertext) || ciphertext.byteLength === 0) return yield* unavailable()
    if (ciphertext.includes(Buffer.from(apiKey, 'utf8'))) return yield* unavailable()
    if (verifyRoundTrip && (yield* openProtectedPayload(ciphertext)) !== apiKey) {
      return yield* unavailable()
    }
    const bytes = Buffer.from(`${JSON.stringify({
      version: LOCAL_CREDENTIAL_VERSION,
      protected: ciphertext.toString('base64'),
    })}\n`, 'utf8')
    if (bytes.byteLength > LOCAL_CREDENTIAL_FILE_MAX_BYTES) return yield* unavailable()
    return bytes
  })

  const writeTemporaryFile = (bytes: Buffer) => Effect.acquireUseRelease(
    onDisk(() => open(
      temporaryPath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | NO_FOLLOW,
      0o600,
    )),
    (handle) => onDisk(async () => {
      await handle.writeFile(bytes)
      await handle.sync()
      await handle.close()
    }),
    closeIfOpen,
  )

  const replaceCredentialFile = Effect.fnUntraced(
    function* (bytes: Buffer) {
      yield* writeTemporaryFile(bytes)
      yield* makePrivate(temporaryPath, 0o600)
      yield* onDisk(() => rename(temporaryPath, credentialPath))
      yield* makePrivate(credentialPath, 0o600)
      const written = yield* requirePrivateFile(credentialPath, LOCAL_CREDENTIAL_FILE_MAX_BYTES)
      if (written.size !== BigInt(bytes.byteLength)) return yield* unavailable()
    },
    Effect.onError(() => removeIfPossible(temporaryPath)),
  )

  const writeProtectedCredential = Effect.fnUntraced(
    function* (apiKey: string, { verifyRoundTrip = false } = {}) {
      const bytes = yield* protectedFrame(apiKey, verifyRoundTrip)
      yield* requireCredentialDirectory({
        credentialDirectory,
        create: true,
        userDataRoot: stableUserDataRoot,
      })
      yield* requireReplaceableDestination(credentialPath)
      yield* removeOwnedCredentialFile(temporaryPath)
      yield* replaceCredentialFile(bytes)
      yield* removeIfPossible(legacyPlaintextPath)
      if (legacyBlobPath) yield* removeIfPossible(legacyBlobPath)
    },
  )

  const readWithMigration = Effect.fnUntraced(function* (
    { migrate = true }: LocalCredentialReadOptions = {},
  ): Effect.fn.Return<LocalCredentialReading, LocalCredentialStorageUnavailable> {
    const directoryPresent = yield* requireCredentialDirectory({
      credentialDirectory,
      create: false,
      userDataRoot: stableUserDataRoot,
    })
    if (!directoryPresent) return ABSENT

    const protectedReading = yield* readProtectedCredential
    if (protectedReading.state !== 'absent') return protectedReading

    const legacy = yield* readLegacyPlaintextCredential
    if (!legacy) return ABSENT

    if (!migrate) return present(legacy)

    return yield* writeProtectedCredential(legacy, { verifyRoundTrip: true }).pipe(
      Effect.as(present(legacy)),
      Effect.orElseSucceed(() => LOCKED),
    )
  })

  const clearEveryGeneration = Effect.gen(function* () {
    const directoryPresent = yield* requireCredentialDirectory({
      credentialDirectory,
      create: false,
      userDataRoot: stableUserDataRoot,
    })
    if (!directoryPresent) return
    yield* removeOwnedCredentialFile(credentialPath)
    yield* removeOwnedCredentialFile(temporaryPath)
    yield* removeOwnedCredentialFile(legacyPlaintextPath)
    if (legacyBlobPath) yield* removeIfPossible(legacyBlobPath)
  })

  const migrateRendererKey = Effect.fnUntraced(function* (apiKey: string) {
    yield* checked(() => requireApiKey(apiKey))
    const existing = yield* readWithMigration({ migrate: true })
    if (existing.state === 'locked') return yield* unavailable()
    if (existing.state === 'present') return Object.freeze({ migrated: false })
    yield* writeProtectedCredential(apiKey, { verifyRoundTrip: true })
    return Object.freeze({ migrated: true })
  })

  const runInTurn = <A>(operation: Effect.Effect<A, LocalCredentialStorageUnavailable>) => (
    Effect.runPromise(oneAtATime.run(operation))
  )
  return Object.freeze({
    read: (options) => runInTurn(readWithMigration(options)),
    set: (apiKey) => runInTurn(writeProtectedCredential(apiKey)),
    clear: () => runInTurn(clearEveryGeneration),
    migrateLegacy: (apiKey) => runInTurn(migrateRendererKey(apiKey)),
  })
}

const NO_FOLLOW = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0

const ABSENT: LocalCredentialReading = Object.freeze({ state: 'absent' })
const LOCKED: LocalCredentialReading = Object.freeze({ state: 'locked' })
const present = (apiKey: string): LocalCredentialReading => (
  Object.freeze({ state: 'present', apiKey })
)

const unavailable = () => new LocalCredentialStorageUnavailable()

const onDisk = <A>(run: () => Promise<A>) => Effect.tryPromise({ try: run, catch: unavailable })

const checked = <A>(check: () => A) => Effect.try({ try: check, catch: unavailable })

const closeIfOpen = (handle: FileHandle) => Effect.ignore(onDisk(() => handle.close()))

const makePrivate = (target: string, mode: number) => (
  process.platform === 'win32' ? Effect.void : onDisk(() => chmod(target, mode))
)

function protectedApiKey(payload: unknown): string {
  if (!isPlainRecord(payload)
    || !hasExactKeys(payload, ['apiKey'])
    || typeof payload.apiKey !== 'string') {
    throw unavailable()
  }
  requireApiKey(payload.apiKey)
  return payload.apiKey
}

const metadataIfPresent = (filePath: string) => Effect.tryPromise({
  try: () => lstat(filePath, { bigint: true }),
  catch: (cause) => (
    hasErrorCode(cause, 'ENOENT') ? new CredentialFileMissing() : unavailable()
  ),
}).pipe(Effect.catchTag('CredentialFileMissing', () => Effect.succeed(undefined)))

const requireCredentialDirectory = Effect.fnUntraced(function* ({
  credentialDirectory,
  create,
  userDataRoot,
}: Readonly<{
  credentialDirectory: string
  create: boolean
  userDataRoot: string
}>) {
  const root = yield* onDisk(() => lstat(userDataRoot))
  if (root.isSymbolicLink() || !root.isDirectory()) return yield* unavailable()

  if (create) {
    yield* Effect.tryPromise({
      try: () => mkdir(credentialDirectory, { mode: 0o700 }),
      catch: (cause) => (
        hasErrorCode(cause, 'EEXIST') ? new CredentialDirectoryExists() : unavailable()
      ),
    }).pipe(Effect.catchTag('CredentialDirectoryExists', () => Effect.void))
  }

  const directory = yield* metadataIfPresent(credentialDirectory)
  if (!directory && !create) return false
  if (!directory || directory.isSymbolicLink() || !directory.isDirectory()) {
    return yield* unavailable()
  }
  if (process.platform !== 'win32') {
    if (create) yield* makePrivate(credentialDirectory, 0o700)
    const { mode } = yield* onDisk(() => lstat(credentialDirectory))
    if ((mode & 0o777) !== 0o700) return yield* unavailable()
  }
  return true
})

const requirePrivateIdentity = Effect.fnUntraced(function* (
  metadata: BigIntStats,
  maxBytes: number,
): Effect.fn.Return<PrivateFileIdentity, LocalCredentialStorageUnavailable> {
  if (metadata.isSymbolicLink()
    || !metadata.isFile()
    || metadata.nlink !== 1n
    || metadata.size <= 0n
    || metadata.size > BigInt(maxBytes)) {
    return yield* unavailable()
  }
  if (process.platform !== 'win32' && (Number(metadata.mode) & 0o777) !== 0o600) {
    return yield* unavailable()
  }
  return Object.freeze({
    device: metadata.dev,
    inode: metadata.ino,
    birthtime: metadata.birthtimeNs,
    size: metadata.size,
  })
})

const requirePrivateFile = Effect.fnUntraced(function* (filePath: string, maxBytes: number) {
  const metadata = yield* onDisk(() => lstat(filePath, { bigint: true }))
  return yield* requirePrivateIdentity(metadata, maxBytes)
})

const requireSamePrivateFile = (expected: PrivateFileIdentity, actual: PrivateFileIdentity) => (
  expected.device !== actual.device
    || expected.inode !== actual.inode
    || expected.birthtime !== actual.birthtime
    || expected.size !== actual.size
    ? Effect.fail(unavailable())
    : Effect.void
)

const readPrivateFile = Effect.fnUntraced(function* (
  filePath: string,
  maxBytes: number,
  recheck: (
    identity: PrivateFileIdentity,
  ) => Effect.Effect<void, LocalCredentialStorageUnavailable> = () => Effect.void,
) {
  const metadata = yield* metadataIfPresent(filePath)
  if (!metadata) return undefined
  const identity = yield* requirePrivateIdentity(metadata, maxBytes)
  return yield* Effect.acquireUseRelease(
    onDisk(() => open(filePath, constants.O_RDONLY | NO_FOLLOW)),
    Effect.fnUntraced(function* (handle: FileHandle) {
      const opened = yield* onDisk(() => handle.stat({ bigint: true }))
      yield* requireSamePrivateFile(identity, yield* requirePrivateIdentity(opened, maxBytes))
      const bytes = yield* onDisk(() => handle.readFile())
      if (bytes.byteLength !== Number(identity.size)) return yield* unavailable()
      yield* recheck(identity)
      return bytes
    }),
    closeIfOpen,
  )
})

const requireReplaceableDestination = Effect.fnUntraced(function* (filePath: string) {
  const metadata = yield* metadataIfPresent(filePath)
  if (metadata && !isOwnedFile(metadata)) return yield* unavailable()
})

const removeOwnedCredentialFile = Effect.fnUntraced(function* (filePath: string) {
  const metadata = yield* metadataIfPresent(filePath)
  if (!metadata) return
  if (!isOwnedFile(metadata)) return yield* unavailable()
  yield* Effect.tryPromise({
    try: () => unlink(filePath),
    catch: (cause) => (
      hasErrorCode(cause, 'ENOENT') ? new CredentialFileMissing() : unavailable()
    ),
  }).pipe(Effect.catchTag('CredentialFileMissing', () => Effect.void))
})

const removeIfPossible = (filePath: string) => Effect.ignore(removeOwnedCredentialFile(filePath))

function isOwnedFile(metadata: BigIntStats): boolean {
  return !metadata.isSymbolicLink() && metadata.isFile() && metadata.nlink === 1n
}

function parseProtectedFrame(bytes: Buffer): Buffer {
  const candidate = parseCredentialJson(bytes)
  if (!hasExactKeys(candidate, ['protected', 'version'])
    || candidate.version !== LOCAL_CREDENTIAL_VERSION
    || typeof candidate.protected !== 'string'
    || candidate.protected.length === 0
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(candidate.protected)) {
    throw unavailable()
  }
  return Buffer.from(candidate.protected, 'base64')
}

function parseLegacyPlaintextFrame(bytes: Buffer): string {
  const candidate = parseCredentialJson(bytes)
  if (!hasExactKeys(candidate, ['apiKey', 'version'])
    || candidate.version !== LOCAL_CREDENTIAL_LEGACY_PLAINTEXT_VERSION
    || typeof candidate.apiKey !== 'string') {
    throw unavailable()
  }
  requireApiKey(candidate.apiKey)
  return candidate.apiKey
}

function parseCredentialJson(bytes: Buffer): Record<string, unknown> {
  const text = bytes.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw unavailable()
  let candidate: unknown
  try {
    candidate = JSON.parse(text) as unknown
  } catch {
    throw unavailable()
  }
  if (!isPlainRecord(candidate)) throw unavailable()
  return candidate
}

function requireApiKey(apiKey: string): void {
  if (apiKey.length === 0
    || apiKey.trim().length === 0
    || Buffer.byteLength(apiKey, 'utf8') > KEYCHAIN_API_KEY_MAX_BYTES) {
    throw unavailable()
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort()
  const sorted = [...expected].sort()
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index])
}

function hasErrorCode(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && Reflect.get(error, 'code') === code)
}
