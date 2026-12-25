import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('how the main process starts the updater', () => {
  const readMain = () => readFile(path.join(import.meta.dirname, 'main.ts'), 'utf8')

  it('answers the window in a build without an updater before the window loads', async () => {
    const main = await readMain()
    const answer = main.indexOf('if (!hasUpdater) ipcMain.handle(UPDATE_BRIDGE_CHANNEL, () => undefined)')
    expect(answer).toBeGreaterThan(0)
    expect(answer).toBeLessThan(main.indexOf('window.loadURL('))
    expect(main).toMatch(/const hasUpdater = isOfficialInstalledApp\(\{\s+packaged: app\.isPackaged,\s+name: app\.getName\(\),\s+version: app\.getVersion\(\),\s+\}\) && installation\.mode !== 'proof'/)
    expect(main).toMatch(/if \(hasUpdater && [^)]*\(\)\) \{\s+startUpdater\(window\)/)
    expect(main).toMatch(/installedUpdater\?\.stop\(\)\s+ipcMain\.removeHandler\(UPDATE_BRIDGE_CHANNEL\)/)
  })

  it('lets the window decide when a downloaded update may restart Eido', async () => {
    const main = await readMain()
    expect(main.slice(main.indexOf('function startUpdater('))).toMatch(/startInstalledUpdater\(\{[^}]*windowDecidesRestart: true,/)
  })
})
