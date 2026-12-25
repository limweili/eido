import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createLocalCredentialStore } from './localCredentialStore'
import type { ProtectedStorage } from './localCredentialStore'

const repositoryRoot = path.resolve(import.meta.dirname, '..')

function createRecordingProtection(
  overrides: Partial<ProtectedStorage> = {},
): ProtectedStorage & Readonly<{ touches: string[] }> {
  const touches: string[] = []
  const base: ProtectedStorage = {
    isEncryptionAvailable() {
      touches.push('isEncryptionAvailable')
      return true
    },
    encryptString(plainText) {
      touches.push('encryptString')
      return Buffer.from(`sealed:${Buffer.from(plainText, 'utf8').toString('base64')}`, 'utf8')
    },
    decryptString(encrypted) {
      touches.push('decryptString')
      const text = encrypted.toString('utf8')
      if (!text.startsWith('sealed:')) throw new Error('not sealed by this store')
      return Buffer.from(text.slice('sealed:'.length), 'base64').toString('utf8')
    },
    getSelectedStorageBackend() {
      touches.push('getSelectedStorageBackend')
      return 'kwallet'
    },
  }
  return Object.freeze({ ...base, ...overrides, touches })
}

describe('protected local AI credentials', () => {
  let userDataRoot: string

  beforeEach(async () => {
    userDataRoot = await mkdtemp(path.join(os.tmpdir(), 'eido-no-keychain-test-'))
  })

  afterEach(async () => {
    await rm(userDataRoot, { force: true, recursive: true })
  })

  it('isolates the macOS packaged smoke from the real login Keychain', async () => {
    const source = await readFile(
      path.join(repositoryRoot, 'scripts/electron/packaged-smoke.mjs'),
      'utf8',
    )
    expect(source).toContain("process.platform === 'darwin' ? ['--use-mock-keychain'] : []")
    expect(source).not.toContain('--eido-profile-review')
    const main = await readFile(path.join(repositoryRoot, 'electron/main.ts'), 'utf8')
    expect(main).not.toContain('use-mock-keychain')
  })

  it('gets, sets, and migrates the device-local key without importing Electron directly', async () => {
    const store = createLocalCredentialStore({
      userDataRoot,
      protection: createRecordingProtection(),
    })

    await expect(store.read()).resolves.toEqual({ state: 'absent' })
    await store.set('sk-local-only')
    await expect(store.read()).resolves.toEqual({ state: 'present', apiKey: 'sk-local-only' })
    await store.clear()
    await expect(store.migrateLegacy('sk-local-migrated')).resolves.toEqual({ migrated: true })
    await expect(store.read()).resolves.toEqual({ state: 'present', apiKey: 'sk-local-migrated' })

    const credentialStore = await readFile(
      path.join(repositoryRoot, 'electron/localCredentialStore.ts'),
      'utf8',
    )
    expect(credentialStore).not.toMatch(/from 'electron'/)
  })

  it('permits exactly one OS-protected-storage import, and counts every consumer', async () => {
    const electronDirectory = path.join(repositoryRoot, 'electron')

    const walk = async (directory: string): Promise<string[]> => {
      const found: string[] = []
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const absolute = path.join(directory, entry.name)
        if (entry.isDirectory()) {
          found.push(...await walk(absolute))
          continue
        }
        if (!entry.isFile()) continue
        if (/\bsafeStorage\b/.test(await readFile(absolute, 'utf8'))) {
          found.push(path.relative(repositoryRoot, absolute).split(path.sep).join('/'))
        }
      }
      return found
    }

    expect((await walk(electronDirectory)).sort()).toEqual([
      'electron/keychainNoPasswordPolicy.test.ts',
      'electron/main.ts',
    ])

    const main = await readFile(path.join(repositoryRoot, 'electron/main.ts'), 'utf8')
    expect(main.match(/\bsafeStorage\b/g)).toHaveLength(5)
    expect(main).not.toMatch(/safeStorage\.(encryptString|decryptString|isEncryptionAvailable)\b/)
    expect(main).toContain("const protectedStorage = process.platform === 'linux' ? safeStorage : {")
    expect(main).toContain('() => safeStorage.isAsyncEncryptionAvailable()')
    expect(main).toContain('=> safeStorage.encryptStringAsync(plainText)')
    expect(main).toContain('(await safeStorage.decryptStringAsync(ciphertext)).result')
    expect(main.match(/protection: protectedStorage,/g)).toHaveLength(2)
    expect(main.match(/createLocalCredentialStore\(\{/g)).toHaveLength(2)

    for (const relativePath of [
      'electron/localCredentialStore.ts',
    ]) {
      const store = await readFile(path.join(repositoryRoot, relativePath), 'utf8')
      expect(store).not.toMatch(/from 'electron'/)
    }
  })

  it('never approaches the protected store for a Profile that holds no credential', async () => {
    const protection = createRecordingProtection()
    const store = createLocalCredentialStore({ userDataRoot, protection })

    await expect(store.read()).resolves.toEqual({ state: 'absent' })

    const second = createLocalCredentialStore({
      userDataRoot,
      credential: 'linkup',
      protection,
    })
    await store.clear()
    await expect(second.read()).resolves.toEqual({ state: 'absent' })

    expect(protection.touches).toEqual([])
  })

  it('reports a credential it cannot open as locked, not as absent, and keeps it', async () => {
    const openable = createRecordingProtection()
    const store = createLocalCredentialStore({ userDataRoot, protection: openable })
    await store.set('sk-locked-away')

    const lockedStore = createLocalCredentialStore({
      userDataRoot,
      protection: createRecordingProtection({ isEncryptionAvailable: () => false }),
    })
    await expect(lockedStore.read()).resolves.toEqual({ state: 'locked' })
    await expect(lockedStore.set('sk-anything')).rejects.toThrow()

    await expect(store.read()).resolves.toEqual({ state: 'present', apiKey: 'sk-locked-away' })
  })

  it('never writes the key anywhere under the Profile in readable form', async () => {
    const apiKey = 'sk-or-v1-the-exact-secret-that-must-not-appear-on-disk'
    const store = createLocalCredentialStore({
      userDataRoot,
      protection: createRecordingProtection(),
    })
    await store.set(apiKey)

    const readable: string[] = []
    const walk = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const absolute = path.join(directory, entry.name)
        if (entry.isDirectory()) {
          await walk(absolute)
          continue
        }
        if (!entry.isFile()) continue
        const bytes = await readFile(absolute)
        if (bytes.includes(Buffer.from(apiKey, 'utf8'))
          || bytes.toString('utf8').includes(apiKey)) {
          readable.push(path.relative(userDataRoot, absolute))
        }
      }
    }
    await walk(userDataRoot)
    expect(readable).toEqual([])

    const credentialPath = path.join(userDataRoot, 'credentials', 'openrouter-api-key.v2.json')
    const frame = JSON.parse(await readFile(credentialPath, 'utf8')) as Record<string, unknown>
    expect(Object.keys(frame).sort()).toEqual(['protected', 'version'])
    expect(frame.version).toBe(2)
    if (process.platform !== 'win32') {
      expect((await stat(credentialPath)).mode & 0o777).toBe(0o600)
    }
  })

  it('refuses a protection mechanism whose output still contains the key', async () => {
    const passthrough = createRecordingProtection({
      encryptString: (plainText) => Buffer.from(plainText, 'utf8'),
      decryptString: (encrypted) => encrypted.toString('utf8'),
    })
    const store = createLocalCredentialStore({ userDataRoot, protection: passthrough })
    await expect(store.set('sk-would-have-been-readable')).rejects.toThrow()
    await expect(store.read()).resolves.toEqual({ state: 'absent' })
  })

  it('refuses a protected store that is only pretending', async () => {
    const pretending = createRecordingProtection({
      getSelectedStorageBackend: () => 'basic_text',
    })
    const store = createLocalCredentialStore({ userDataRoot, protection: pretending })
    await expect(store.set('sk-not-really-protected')).rejects.toThrow()
    await expect(store.read()).resolves.toEqual({ state: 'absent' })
  })

  it('migrates a readable credential in place and leaves no readable copy', async () => {
    const apiKey = 'sk-or-v1-already-on-this-persons-disk'
    const { mkdir, writeFile } = await import('node:fs/promises')
    const credentialsDirectory = path.join(userDataRoot, 'credentials')
    await mkdir(credentialsDirectory, { mode: 0o700, recursive: true })
    const plaintextPath = path.join(credentialsDirectory, 'openrouter-api-key.v1.json')
    await writeFile(plaintextPath, JSON.stringify({ version: 1, apiKey }), { mode: 0o600 })

    const protection = createRecordingProtection()
    const store = createLocalCredentialStore({ userDataRoot, protection })
    await expect(store.read()).resolves.toEqual({ state: 'present', apiKey })

    await expect(stat(plaintextPath)).rejects.toThrow()
    const protectedBytes = await readFile(
      path.join(credentialsDirectory, 'openrouter-api-key.v2.json'),
    )
    expect(protectedBytes.includes(Buffer.from(apiKey, 'utf8'))).toBe(false)
    const reopened = createLocalCredentialStore({ userDataRoot, protection })
    await expect(reopened.read()).resolves.toEqual({ state: 'present', apiKey })
  })

  it('does not destroy a readable credential it cannot yet protect', async () => {
    const apiKey = 'sk-or-v1-cannot-protect-this-today'
    const { mkdir, writeFile } = await import('node:fs/promises')
    const credentialsDirectory = path.join(userDataRoot, 'credentials')
    await mkdir(credentialsDirectory, { mode: 0o700, recursive: true })
    const plaintextPath = path.join(credentialsDirectory, 'openrouter-api-key.v1.json')
    await writeFile(plaintextPath, JSON.stringify({ version: 1, apiKey }), { mode: 0o600 })

    const locked = createLocalCredentialStore({
      userDataRoot,
      protection: createRecordingProtection({ isEncryptionAvailable: () => false }),
    })
    await expect(locked.read()).resolves.toEqual({ state: 'locked' })
    expect(JSON.parse(await readFile(plaintextPath, 'utf8'))).toEqual({ version: 1, apiKey })

    const unlocked = createLocalCredentialStore({
      userDataRoot,
      protection: createRecordingProtection(),
    })
    await expect(unlocked.read()).resolves.toEqual({ state: 'present', apiKey })
    await expect(stat(plaintextPath)).rejects.toThrow()
  })

  it('clearing removes every generation of the credential', async () => {
    const { mkdir, writeFile } = await import('node:fs/promises')
    const credentialsDirectory = path.join(userDataRoot, 'credentials')
    await mkdir(credentialsDirectory, { mode: 0o700, recursive: true })
    await writeFile(
      path.join(credentialsDirectory, 'openrouter-api-key.v1.json'),
      JSON.stringify({ version: 1, apiKey: 'sk-or-v1-old-generation' }),
      { mode: 0o600 },
    )
    const protection = createRecordingProtection()
    const store = createLocalCredentialStore({ userDataRoot, protection })

    await store.clear()

    expect((await readdir(credentialsDirectory)).sort()).toEqual([])
    await expect(
      createLocalCredentialStore({ userDataRoot, protection }).read(),
    ).resolves.toEqual({ state: 'absent' })
  })

  it('clearing removes a protected credential too', async () => {
    const protection = createRecordingProtection()
    const store = createLocalCredentialStore({ userDataRoot, protection })
    await store.set('sk-or-v1-new-generation')
    await store.clear()
    await expect(store.read()).resolves.toEqual({ state: 'absent' })
    expect((await readdir(path.join(userDataRoot, 'credentials'))).sort()).toEqual([])
  })

  it('reads a readable credential without migrating it when migration is refused', async () => {
    const apiKey = 'sk-or-v1-belongs-to-the-real-profile'
    const { mkdir, writeFile } = await import('node:fs/promises')
    const credentialsDirectory = path.join(userDataRoot, 'credentials')
    await mkdir(credentialsDirectory, { mode: 0o700, recursive: true })
    const plaintextPath = path.join(credentialsDirectory, 'openrouter-api-key.v1.json')
    await writeFile(plaintextPath, JSON.stringify({ version: 1, apiKey }), { mode: 0o600 })

    const protection = createRecordingProtection()
    const store = createLocalCredentialStore({ userDataRoot, protection })
    await expect(store.read({ migrate: false })).resolves.toEqual({ state: 'present', apiKey })

    expect((await readdir(credentialsDirectory)).sort()).toEqual(['openrouter-api-key.v1.json'])
    expect(JSON.parse(await readFile(plaintextPath, 'utf8'))).toEqual({ version: 1, apiKey })
    expect(protection.touches).toEqual([])
  })

  it('refuses to migrate renderer storage over a locked credential', async () => {
    const store = createLocalCredentialStore({
      userDataRoot,
      protection: createRecordingProtection(),
    })
    await store.set('sk-the-real-one')

    const locked = createLocalCredentialStore({
      userDataRoot,
      protection: createRecordingProtection({ isEncryptionAvailable: () => false }),
    })
    await expect(locked.migrateLegacy('sk-stale-from-localstorage')).rejects.toThrow(
      'Local credential storage is unavailable',
    )
    await expect(store.read()).resolves.toEqual({ state: 'present', apiKey: 'sk-the-real-one' })
  })

  it('leaves no readable temp file behind when a protected write is interrupted', async () => {
    const protection = createRecordingProtection({
      encryptString: () => {
        throw new Error('protected store went away mid-write')
      },
    })
    const store = createLocalCredentialStore({ userDataRoot, protection })
    await expect(store.set('sk-interrupted')).rejects.toThrow()
    const credentialsDirectory = path.join(userDataRoot, 'credentials')
    await expect(readdir(credentialsDirectory)).rejects.toThrow()
  })
})

describe('password-free Electron fuse policy', () => {
  it('disables cookie encryption in every packaged and signing builder', async () => {
    const builderPaths = [
      'electron-builder.yml',
      'release/packaged/installer-config.mjs',
    ] as const

    const observed: Record<string, string[]> = {}
    for (const relativePath of builderPaths) {
      const config = await readFile(path.join(repositoryRoot, relativePath), 'utf8')
      observed[relativePath] = [...config.matchAll(/enableCookieEncryption:\s*(true|false)/g)]
        .map((match) => match[1]!)
    }

    expect.soft(observed).toEqual(Object.fromEntries(
      builderPaths.map((relativePath) => [relativePath, ['false']]),
    ))

    const packagedSmoke = await readFile(
      path.join(repositoryRoot, 'scripts/electron/packaged-smoke.mjs'),
      'utf8',
    )
    expect({
      expectsDisabled: packagedSmoke.includes('EnableCookieEncryption is Disabled'),
      expectsEnabled: packagedSmoke.includes('EnableCookieEncryption is Enabled'),
      expectsProtectedV2File: packagedSmoke.includes('openrouter-api-key.v2.json'),
      validatesLocalV1File: packagedSmoke.includes('assertLocalCredentialFile'),
      refusesReadableKeyOnDisk: packagedSmoke.includes('assertNoReadableApiKeyOnDisk'),
      retainsCiphertextExpectation: /ciphertext|plaintextAbsent/.test(packagedSmoke),
    }).toEqual({
      expectsDisabled: true,
      expectsEnabled: false,
      expectsProtectedV2File: true,
      validatesLocalV1File: true,
      refusesReadableKeyOnDisk: true,
      retainsCiphertextExpectation: true,
    })
    expect(packagedSmoke.match(/legacySafeStorageBlobRelativePath/g)).toHaveLength(2)
    expect(packagedSmoke).toContain(
      '!existsSync(path.join(root, legacySafeStorageBlobRelativePath))',
    )
    expect(packagedSmoke.match(/legacyPlaintextCredentialRelativePath/g)).toHaveLength(2)

    const packagedProfileProof = await readFile(
      path.join(repositoryRoot, 'src/desktop/packagedProfileProof.ts'),
      'utf8',
    )
    expect(packagedProfileProof).not.toContain('round-trip through protected storage')
  })
})
