import path from 'node:path'
import { fileURLToPath } from 'node:url'
import addProfileMcpSeaEntry, { MAC_STANDALONE_BINARIES } from '../../scripts/electron/profile-mcp-sea-after-pack.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const inPackaged = (...parts) => path.join(ROOT, 'release', 'packaged', ...parts)

export const INSTALLER_TARGETS = Object.freeze({
  darwin: Object.freeze({ arch: 'arm64', target: 'dmg' }),
  win32: Object.freeze({ arch: 'x64', target: 'nsis' }),
})

export function createInstallerConfig({ version, appId, productName, artifactName, uninstallDisplayName, output }) {
  return {
    appId,
    productName,
    artifactName,
    extraMetadata: { version },
    directories: { output },
    asar: true,
    npmRebuild: false,
    forceCodeSigning: false,
    afterPack: addProfileMcpSeaEntry,
    files: [
      'dist/**/*',
      'dist-electron/**/*',
      'package.json',
      '!node_modules/effect/**/*',
      '!**/*.[mM][dD]',
      '!**/*.[mM][aA][rR][kK][dD][oO][wW][nN]',
      '!**/*.[tT][sS]',
      '!**/*.[tT][sS][xX]',
      '!**/*.[jJ][sS][xX]',
      '!**/*.[sS][cC][sS][sS]',
      '!**/*.[lL][eE][sS][sS]',
      '!**/*.[pP][eE][mM]',
      '!**/*.[kK][eE][yY]',
      '!**/*.[pP]12',
      '!**/*.[pP][fF][xX]',
      '!**/.[eE][nN][vV]',
      '!**/.[eE][nN][vV].*',
      '!**/*.[mM][aA][pP]',
      '!**/{[dD][oO][cC],[dD][oO][cC][sS],[rR][eE][sS][eE][aA][rR][cC][hH],[pP][rR][oO][tT][oO][tT][yY][pP][eE],[pP][rR][oO][tT][oO][tT][yY][pP][eE][sS],[rR][eE][tT][rR][oO],[rR][eE][tT][rR][oO][sS],[aA][dD][rR],[aA][gG][eE][nN][tT],[aA][gG][eE][nN][tT][sS],[sS][kK][iI][lL][lL],[sS][kK][iI][lL][lL][sS],[tT][eE][sS][tT],[tT][eE][sS][tT][sS],__[tT][eE][sS][tT][sS]__,[fF][iI][xX][tT][uU][rR][eE],[fF][iI][xX][tT][uU][rR][eE][sS],[tT][oO][oO][lL][iI][nN][gG],[sS][cC][rR][iI][pP][tT],[sS][cC][rR][iI][pP][tT][sS],[cC][iI]}/**',
      '!**/{[vV][eE][cC][tT][oO][rR],[vV][eE][cC][tT][oO][rR][sS],[eE][mM][bB][eE][dD][dD][iI][nN][gG],[eE][mM][bB][eE][dD][dD][iI][nN][gG][sS],[mM][oO][dD][eE][lL],[mM][oO][dD][eE][lL][sS],[sS][cC][hH][eE][mM][aA],[sS][cC][hH][eE][mM][aA][sS],[iI][nN][dD][eE][xX],[iI][nN][dD][eE][xX][eE][sS]}/**/*.{[bB][iI][nN],[dD][bB],[sS][qQ][lL][iI][tT][eE],[oO][nN][nN][xX],[sS][aA][fF][eE][tT][eE][nN][sS][oO][rR][sS]}',
      '!**/*{[vV][eE][cC][tT][oO][rR],[eE][mM][bB][eE][dD][dD][iI][nN][gG],[mM][oO][dD][eE][lL],[sS][cC][hH][eE][mM][aA],[iI][nN][dD][eE][xX]}[-_.]*.{[bB][iI][nN],[dD][bB],[sS][qQ][lL][iI][tT][eE],[oO][nN][nN][xX],[sS][aA][fF][eE][tT][eE][nN][sS][oO][rR][sS]}',
    ],
    extraResources: [
      { from: inPackaged('THIRD_PARTY_NOTICES.txt'), to: 'THIRD_PARTY_NOTICES.txt' },
      { from: path.join(ROOT, 'LICENSE'), to: 'LICENSE' },
    ],
    mac: {
      identity: null,
      binaries: MAC_STANDALONE_BINARIES,
      hardenedRuntime: false,
      notarize: false,
      minimumSystemVersion: '13.5.0',
      target: [{ target: 'dmg', arch: ['arm64'] }],
      icon: inPackaged('icons', 'icon.icns'),
    },
    dmg: {
      sign: false,
      writeUpdateInfo: false,
      icon: null,
      backgroundColor: '#ffffff',
      window: { width: 540, height: 380 },
    },
    win: {
      cscLink: '',
      target: [{ target: 'nsis', arch: ['x64'] }],
      requestedExecutionLevel: 'asInvoker',
      signExecutable: false,
      signExts: ['.exe'],
      verifyUpdateCodeSignature: false,
      icon: inPackaged('icons', 'icon.ico'),
    },
    nsis: {
      include: path.join(ROOT, 'build', 'eido-path.nsh'),
      oneClick: true,
      perMachine: false,
      runAfterFinish: false,
      createDesktopShortcut: false,
      createStartMenuShortcut: true,
      shortcutName: productName,
      uninstallDisplayName,
      deleteAppDataOnUninstall: false,
      packElevateHelper: false,
    },
    electronFuses: {
      resetAdHocDarwinSignature: true,
      runAsNode: false,
      enableCookieEncryption: false,
      enableNodeOptionsEnvironmentVariable: false,
      enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true,
      onlyLoadAppFromAsar: true,
      loadBrowserProcessSpecificV8Snapshot: false,
      grantFileProtocolExtraPrivileges: false,
    },
  }
}
