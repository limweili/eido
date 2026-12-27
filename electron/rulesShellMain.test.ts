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

  it('never lets the spelling checker download a dictionary', () => {
    expect(main.match(/setSpellCheckerEnabled\([^)]*\)/g)).toEqual(['setSpellCheckerEnabled(false)'])
    expect(main).toContain("if (process.platform !== 'darwin') session.defaultSession.setSpellCheckerEnabled(false)")
  })

  it('keeps the window open when the Profile service stops before the window has its Boards', () => {
    expect(main.match(/onTerminalLoss\(loss\) \{.*?\}/)?.[0]).toBe('onTerminalLoss(loss) { pendingTerminalLoss = loss.error '
      + 'if (installedHost && !installedSession?.awaitingRenderer()) void failClosed(loss.error) }')
  })

  it('changes no saved key while a development review looks at the real app data', () => {
    expect(main).toContain("const readOnly = credentialInstallation.access === 'read-only'")
    expect(main.match(/removeRetiredSearchCredential\(/g)).toHaveLength(1)
    expect(main).toContain('if (!readOnly) void removeRetiredSearchCredential(')
    expect(main).toContain('store: readOnly ? createReadOnlyCredentialStore(credentialStore) : credentialStore,')
    expect(main).toContain('linkup: readOnly ? createReadOnlyCredentialStore(linkupCredentialStore) : linkupCredentialStore,')
  })
})
