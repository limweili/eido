import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

let main = ''

beforeAll(async () => {
  main = (await readFile(path.join(import.meta.dirname, 'main.ts'), 'utf8'))
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ')
})

describe('how the desktop app starts', () => {
  it('stops every web request from the window that is not for the AI provider', () => {
    const rules = [...main.matchAll(/webRequest\.onBeforeRequest\( \{ urls: \[([^\]]*)\] \}, (.*?callback\(\{[^}]*\}\))/g)]

    expect(rules).toHaveLength(1)
    for (const scheme of ['http', 'https', 'ws', 'wss']) expect(rules[0]![1]).toContain(`'${scheme}://*/*'`)
    expect(rules[0]![2]).toMatch(/callback\(\{ cancel: !isEidoProviderRequest\(url, method\) \}\)$/)
  })

  it('stops pages from looking up the names in their links before the app is ready', () => {
    expect(main).toMatch(/function configurePrimaryBeforeReady\(\): void \{[^}]*forbidPageNameLookups\(\(name, value\) => app\.commandLine\.appendSwitch\(name, value\)\) \}/)
    expect(main.match(/configurePrimaryBeforeReady\(\)(?!:)/g)).toHaveLength(1)
    expect(main.indexOf('} else { configurePrimaryBeforeReady()')).toBeGreaterThan(0)
    expect(main.indexOf('} else { configurePrimaryBeforeReady()')).toBeLessThan(main.indexOf('runRejectingUntagged(startApplication('))
  })

  it('lets a page view into the window only through the guard, and asks before a page opens a link', () => {
    expect(main).toContain('livePages.guard(window.webContents)')
    expect(main.indexOf('livePages.guard(window.webContents)')).toBeLessThan(main.indexOf('window.loadURL('))
    expect(main).toContain('confirmOpenLink: (url) => confirmOpenLink(window, url),')
    expect(main).toContain('session: session.fromPartition(LIVE_PAGE_PARTITION),')
    expect(main).toContain('processes: () => app.getAppMetrics(),')
  })

  it('never lets the spelling checker download a dictionary', () => {
    expect(main.match(/setSpellCheckerEnabled\([^)]*\)/g)).toEqual(['setSpellCheckerEnabled(false)'])
    expect(main).toContain("if (process.platform !== 'darwin') session.defaultSession.setSpellCheckerEnabled(false)")
  })

  it('stops a Profile that still opens when the app quits, and does not report that as a failure', () => {
    expect(main).toContain('quitSignal: startupQuit.signal,')
    expect(main).toContain('yield* shellCall(async () => { startupQuit.abort() const activeHost = installedHost ?? await installedHostStartup?.catch((error) => { if (!stoppedByQuit(error)) throw error })')
    expect(main).toContain('yield* shellCall(() => stopInstalledProfileLiveGateway(true)) startupQuit.abort()')
    expect(main).toMatch(/startApplication\(profileInstallation, credentialInstallation\)\)\.catch\(\(error\) => \{ if \(stoppedByQuit\(error\)\) return void failClosed\(/)
    expect(main).toContain('return startupQuit.signal.aborted && error === startupQuit.signal.reason')
  })

  it('changes no saved key while a development review looks at the real app data', () => {
    expect(main).toContain("const readOnly = credentialInstallation.access === 'read-only'")
    expect(main.match(/removeRetiredSearchCredential\(/g)).toHaveLength(1)
    expect(main).toContain('if (!readOnly) void removeRetiredSearchCredential(')
    expect(main).toContain('store: readOnly ? createReadOnlyCredentialStore(credentialStore) : credentialStore,')
    expect(main).toContain('linkup: readOnly ? createReadOnlyCredentialStore(linkupCredentialStore) : linkupCredentialStore,')
  })
})
