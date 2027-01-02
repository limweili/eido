import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  fstatSync,
  mkdirSync,
  read as readFileDescriptor,
  realpathSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { Data, Effect } from 'effect'
import { EIDO_CLI_MCP_BRIDGE_CHANNEL } from '../src/shared/eidoCliMcpContract'
import {
  PROFILE_REVIEW_POLICY_PARAMETER,
  PROFILE_REVIEW_POLICY_VERSION,
} from '../src/shared/profileReviewPolicy'
import { words } from '../src/shared/words'
import { createProfileGatewaySession } from '../src/persistence/profileAgentGateway'
import { callsFailingAs, runRejectingUntagged } from '../src/shared/promiseBoundary'
import {
  app,
  autoUpdater,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  protocol,
  safeStorage,
  session,
  shell,
  utilityProcess,
} from 'electron'
import { installMacosEidoCommand } from './eidoCommandInstaller'
import { parseEidoCliMcpWireRequest } from './eidoCliMcpBridgeContract'
import { createEidoCliMcpSetupService } from './eidoCliMcpSetup'
import { createDesktopLaunchIntentDispatcher } from './desktopLaunchIntent'
import {
  createInstalledKeychainMainSession,
  type InstalledKeychainMainSession,
} from './installedKeychainMainSession'
import { KEYCHAIN_BRIDGE_CHANNEL } from './keychainBridgeContract'
import { WORKSPACE_BRIDGE_CHANNEL } from './workspaceBridgeContract'
import { CLI_SETUP_CHANNEL } from './cliSetupBridgeContract'
import { CLI_SETUP_INSTALL_SOURCES, listCliModels, runCliSetup } from './cliSetupProcess'
import { createInstalledCliSetupMainSession, type InstalledCliSetupMainSession } from './installedCliSetupMainSession'
import { createWorkspaceService } from './workspaceService'
import { createInstalledWorkspacesMainSession, type InstalledWorkspacesMainSession } from './installedWorkspacesMainSession'
import {
  AI_HARNESS_BRIDGE_CHANNEL,
} from './aiHarnessBridgeContract'
import {
  createInstalledAiHarnessMainSession,
  type InstalledAiHarnessMainSession,
} from './aiHarnessMainSession'
import { createBoardToolsServer } from './boardToolsServer'
import { profileServiceFailure } from '../src/persistence/profileServiceContract'
import { createLocalCredentialStore, removeRetiredSearchCredential } from './localCredentialStore'
import {
  createReadOnlyCredentialStore,
  resolveProfileCredentialInstallation,
  type ProfileCredentialInstallation,
} from './profileCredentialInstallation'
import type { InstalledProfileHost } from './installedProfileHost'
import { planEidoCliIdentity, runEidoCli, type EidoCliRawIo } from './eidoCli'
import {
  createInstalledProfileMainSession,
  type InstalledProfileMainSession,
} from './installedProfileMainSession'
import {
  createInstalledProfileSessionFactory,
} from './installedProfileSession'
import { acquireInstalledProfileSingleInstance } from './installedProfileSingleInstance'
import {
  PROFILE_BRIDGE_CHANNEL,
} from './profileBridgeContract'
import {
  startProfileLiveGatewayServer,
} from './profileLiveGatewayServer'
import { createInstalledProfileLiveGatewayLifecycle } from './installedProfileLiveGatewayLifecycle'
import {
  finishProfileJsonCliPreflightFailure,
  PROFILE_JSON_CLI_EXIT_CODES,
  runProfileJsonCli,
  type ProfileJsonCliWriter,
} from './profileJsonCli'
import {
  resolveProfileInstallation,
  type ProfileInstallation,
} from './profileInstallation'
import {
  requireProfileProofId,
  resolveProfileAuxiliaryLaunch,
  type ProfileProofRequest,
} from './profileAuxiliaryLaunch'
import {
  resolveProfileLaunchMode,
  type ProfileLaunchMode,
} from './profileLaunchMode'
import { createProfileLiveGatewayClient } from './profileLiveGatewayClient'
import {
  createLocalProfileMcpGateway,
  createProfileMcpLiveBridge,
  type ProfileMcpGateway,
} from './profileMcpLiveBridge'
import { runProfileMcpStdio } from './profileMcpStdio'
import { waitForProfileProofDriver } from './profileProofDriver'
import { holdWindowForUpdate, requestConversationStop } from './conversationStop'
import { RendererFailureShownError, requestRendererProfileCheckpoint } from './profileRendererCheckpoint'
import { requestRendererProfileAgentBarrier } from './profileRendererAgentBarrier'
import {
  createProfileAgentRunRendererBroker,
  type ProfileAgentRunRendererBroker,
} from './profileAgentRunRendererBroker'
import { createProfileAgentRunLiveService } from './profileAgentRunLiveService'
import { createInstalledProfileSaveIdentity } from './profileSaveIdentity'
import { createEidoProtocolHandler, EIDO_CONNECT_SRC, isEidoProviderRequest } from './protocol'
import { drawAllTextForScreenReaders } from './screenReaderText'
import { createWindowSecurityPolicy, isTrustedAppUrl } from './security'
import { createSecureWebPreferences, EIDO_APP_URL, forbidPageNameLookups, registerEidoSchemes } from './shellPolicy'
import {
  createInstalledLinkPreviewMainSession,
  type InstalledLinkPreviewMainSession,
} from './installedLinkPreviewMainSession'
import { LINK_PREVIEW_BRIDGE_CHANNEL } from './linkPreviewContract'
import { createLinkPreviewService } from './linkPreviewService'
import { createElectronLocalHtmlPageCapturer } from './localHtmlPageCapturer'
import { createLivePages, LIVE_PAGE_PARTITION } from './livePages'
import { confirmOpenLink } from './linkDialogs'
import { createLocalHtmlPreviewService } from './localHtmlPreviewService'
import { createLocalHtmlPreviewSourceStore } from './localHtmlPreviewSourceStore'
import { startInstalledUpdater, type InstalledUpdater } from './installedUpdater'
import { isOfficialInstalledApp } from './officialInstalledApp'
import { UPDATE_BRIDGE_CHANNEL } from './updateBridgeContract'
import { confirmFolderEditing } from './folderDialogs'
import { askToOpenAgain, startFailureReason, type ClosedReason } from './closedDialog'
import { showNativeUpdateUncertain, showUpdateNotInstalled } from './updateDialogs'
const PROFILE_PROOF_ROOT_ARGUMENT = '--eido-profile-proof-root='
const PROFILE_PROOF_OUTPUT_PREFIX = 'EIDO_PROFILE_PROOF:'
const PROFILE_UTILITY_SERVICE_NAME = 'Eido Profile Service'
const PROFILE_TRUSTED_ACTOR_ID = 'eido-desktop-gui'

type ProfileProofSecurity = Readonly<{
  origin: 'eido://app'
  nodeGlobal: 'undefined'
  requireGlobal: 'undefined'
  permissionState: 'denied'
  popupDenied: true
  webviewCapability: 'function'
  connectSrc: typeof EIDO_CONNECT_SRC
}>

type ProfileProofCredential = Readonly<{
  localRoundTrip: true
  legacyPlaintextRemoved: true
  linkupRoundTrip: true
}>

type ProfileProofRendererResult =
  | Readonly<{
      phase: 'stamp'
      cardId: string
      modId: string
      security: ProfileProofSecurity
      credential: ProfileProofCredential
    }>
  | Readonly<{
      phase: 'verify'
      cardId: string
      modId: string
      adapter: 'sqlite'
      queryRevision: number
      credential: ProfileProofCredential
    }>

class ShellCallFailed extends Data.TaggedError('ShellCallFailed')<{ cause: unknown }> {}

const shellCall = callsFailingAs(ShellCallFailed)

const shellStep = <A>(work: () => A) => Effect.try({
  try: work,
  catch: (cause) => new ShellCallFailed({ cause }),
})

let mainWindow: BrowserWindow | null = null
let installedHost: InstalledProfileHost | undefined
let installedHostStartup: Promise<InstalledProfileHost> | undefined
const startupQuit = new AbortController()
let installedSession: InstalledProfileMainSession | undefined
let installedAgentRunBroker: ProfileAgentRunRendererBroker | undefined
let installedKeychainSession: InstalledKeychainMainSession | undefined
let installedLinkPreviewSession: InstalledLinkPreviewMainSession | undefined
let installedAiHarnessSession: InstalledAiHarnessMainSession | undefined
const boardToolsServer = createBoardToolsServer({
  openService: (identity) => installedHost?.openAgentService(identity) ?? profileServiceFailure('busy'),
})
let installedWorkspacesSession: InstalledWorkspacesMainSession | undefined
let installedCliSetupSession: InstalledCliSetupMainSession | undefined
let installedUpdater: InstalledUpdater | undefined
let joinedShutdown = false
let boardsWereOpened = false
let profileStopped = false
let mayShowClosedMessage = false
let openAgain: (() => void) | undefined
let shutdownPromise: Promise<void> | undefined
let fatalPromise: Promise<void> | undefined
let profileProofRequest: ProfileProofRequest | undefined
let profileProofRendererResult: ProfileProofRendererResult | undefined
let profileProofExternalRequestCount = 0
let liveGatewayReady = false

const installedLiveGatewayLifecycle = createInstalledProfileLiveGatewayLifecycle((error) => {
  liveGatewayReady = false
  if (!shutdownPromise && !fatalPromise) {
    console.error('EIDO_PROFILE_LIVE_GATEWAY_UNAVAILABLE:', error)
  }
})

function resolveInstalledProfile(argv: readonly string[]): ProfileInstallation {
  return resolveProfileInstallation({
    appData: app.getPath('appData'),
    ...explicitProofRoot(argv),
  })
}

function configurePrimaryBeforeReady(): void {
  registerEidoSchemes((schemes) => protocol.registerSchemesAsPrivileged(schemes))
  forbidPageNameLookups((name, value) => app.commandLine.appendSwitch(name, value))
}

function prepareInstalledProfileRoot(installation: ProfileInstallation): void {
  if (app.isReady()) throw new Error('Installed Profile root must be pinned before Electron readiness')
  mkdirSync(installation.userDataRoot, { recursive: true, mode: 0o700 })
  app.setPath('userData', installation.userDataRoot)
}

function explicitProofRoot(argv: readonly string[]): Readonly<{ proofRoot?: string }> {
  const matches = argv.filter((argument) => argument.startsWith(PROFILE_PROOF_ROOT_ARGUMENT))
  if (matches.length > 1) throw new Error('Profile proof root was supplied more than once')
  const proofRoot = matches[0]?.slice(PROFILE_PROOF_ROOT_ARGUMENT.length)
  return proofRoot === undefined ? {} : { proofRoot }
}

function requireDisposableProfileProofRoot(installation: ProfileInstallation): void {
  if (installation.mode !== 'proof' || installation.disposable !== true) {
    throw new Error('Packaged Profile proof requires a disposable explicit root')
  }
  const proofRoot = realpathSync.native(installation.userDataRoot)
  const temporaryRoot = realpathSync.native(os.tmpdir())
  const relative = path.relative(temporaryRoot, proofRoot)
  const basename = path.basename(proofRoot)
  if (relative === ''
    || path.isAbsolute(relative)
    || relative.startsWith(`..${path.sep}`)
    || relative === '..'
    || path.dirname(relative) !== '.'
    || (!basename.startsWith('eido-profile-proof-')
      && !basename.startsWith('eido-profile-signing-'))) {
    throw new Error('Packaged Profile proof requires a disposable explicit root')
  }
}

const startApplication = Effect.fnUntraced(function* (
  installation: ProfileInstallation,
  credentialInstallation: ProfileCredentialInstallation,
) {
  yield* shellCall(() => app.whenReady())
  if (shutdownPromise || fatalPromise) return

  installApplicationMenu()

  protocol.handle('eido', createEidoProtocolHandler(path.join(app.getAppPath(), 'dist')))
  const securityPolicy = createWindowSecurityPolicy((url) => shell.openExternal(url))
  session.defaultSession.setPermissionCheckHandler(securityPolicy.checkPermission)
  session.defaultSession.setPermissionRequestHandler(securityPolicy.denyPermissionRequest)
  if (process.platform !== 'darwin') session.defaultSession.setSpellCheckerEnabled(false)
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    ({ url, method }, callback) => {
      if (profileProofRequest) profileProofExternalRequestCount += 1
      callback({ cancel: !isEidoProviderRequest(url, method) })
    },
  )

  const sessions = createInstalledProfileSessions(installation)

  let pendingTerminalLoss: Error | undefined
  const hostStartup = sessions.openActive({
    trustedActorId: PROFILE_TRUSTED_ACTOR_ID,
    createIdentity: createInstalledProfileSaveIdentity,
    createHydrationEpoch: randomUUID,
    acquireRendererAgentMutationBarrier() {
      const target = mainWindow?.webContents
      if (!target || target.isDestroyed()) {
        throw new Error('Installed Profile renderer cannot acquire the Agent mutation barrier')
      }
      return requestRendererProfileAgentBarrier({
        ipc: ipcMain,
        target,
        createToken: randomUUID,
      })
    },
    onRendererAgentMutationBarrierFailure(error) {
      console.error('EIDO_PROFILE_LIVE_GATEWAY_UNAVAILABLE:', error)
      void failClosed(error, 'saving')
    },
    choosePortableExportPath: choosePortableExportPath,
    chooseIdeaExportPath: chooseIdeaExportPath,
    choosePortableImportPath: choosePortableImportPath,
    choosePortableRestorePath: choosePortableRestorePath,
    allowExportOverwrite: true,
    onTerminalLoss(loss) {
      pendingTerminalLoss = loss.error
      if (installedHost) void failClosed(loss.error, 'saving')
    },
    quitSignal: startupQuit.signal,
  })
  installedHostStartup = hostStartup
  const host = yield* shellCall(() => hostStartup).pipe(
    Effect.tap((started) => Effect.sync(() => { installedHost = started })),
    Effect.ensuring(Effect.sync(() => { installedHostStartup = undefined })),
  )
  if (pendingTerminalLoss) return yield* new ShellCallFailed({ cause: pendingTerminalLoss })
  const closing = shutdownPromise ?? fatalPromise
  if (closing) return yield* shellCall(() => closing)

  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    webPreferences: createSecureWebPreferences(
      path.join(app.getAppPath(), 'dist-electron', 'preload.cjs'),
    ),
  })
  mainWindow = window
  drawAllTextForScreenReaders(app, window.webContents)
  installedAgentRunBroker = createProfileAgentRunRendererBroker({
    ipc: ipcMain,
    target: window.webContents,
    createToken: randomUUID,
  })
  if (profileProofRequest?.phase === 'verify') {
    window.webContents.session.enableNetworkEmulation({ offline: true })
  }
  installedSession = createInstalledProfileMainSession({
    host,
    target: window.webContents,
    requestCheckpoint: () => requestRendererProfileCheckpoint({
      ipc: ipcMain,
      target: window.webContents,
      createToken: randomUUID,
    }),
    onRendererAuthorityAdopted() {
      boardsWereOpened = true
      startInstalledProfileLiveGateway(installation, host)
    },
  })
  const protectedStorage = process.platform === 'linux' ? safeStorage : {
    isEncryptionAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
    encryptString: (plainText: string) => safeStorage.encryptStringAsync(plainText),
    async decryptString(ciphertext: Buffer) {
      return (await safeStorage.decryptStringAsync(ciphertext)).result
    },
  }
  const credentialStore = createLocalCredentialStore({
    userDataRoot: credentialInstallation.userDataRoot,
    protection: protectedStorage,
  })
  const linkupCredentialStore = createLocalCredentialStore({
    userDataRoot: credentialInstallation.userDataRoot,
    credential: 'linkup',
    protection: protectedStorage,
  })
  const readOnly = credentialInstallation.access === 'read-only'
  if (!readOnly) void removeRetiredSearchCredential(credentialInstallation.userDataRoot)
  installedKeychainSession = createInstalledKeychainMainSession({
    store: readOnly ? createReadOnlyCredentialStore(credentialStore) : credentialStore,
    stores: {
      linkup: readOnly ? createReadOnlyCredentialStore(linkupCredentialStore) : linkupCredentialStore,
    },
    target: window.webContents,
  })
  installedLinkPreviewSession = createInstalledLinkPreviewMainSession({
    service: createLinkPreviewService(),
    localService: createLocalHtmlPreviewService({
      sources: createLocalHtmlPreviewSourceStore({ userDataRoot: installation.userDataRoot }),
      capture: createElectronLocalHtmlPageCapturer(),
      openPath: (sourcePath) => shell.openPath(sourcePath),
    }),
    target: window.webContents,
  })
  const livePages = createLivePages({
    session: session.fromPartition(LIVE_PAGE_PARTITION),
    confirmOpenLink: (url) => confirmOpenLink(window, url),
    openExternal: (url) => shell.openExternal(url),
    processes: () => app.getAppMetrics(),
  })
  livePages.guard(window.webContents)
  const workspaces = createWorkspaceService({
    root: readOnly ? undefined : path.join(installation.userDataRoot, 'cli-workspaces'),
    filesRoot: readOnly ? undefined : path.join(installation.userDataRoot, 'ai-files'),
    showPage: livePages.show,
    protectedDirectories: [installation.userDataRoot, credentialInstallation.userDataRoot],
    beforeFolderChange: (ideaId, deleting) => installedAiHarnessSession?.beforeFolderChange(ideaId, deleting),
    chooseDirectory: async (readOnly) => {
      const result = await dialog.showOpenDialog(window, {
        title: readOnly ? 'Allow agents on this Board to read files' : 'Allow agents on this Board to read and edit files',
        message: readOnly ? 'All agents on this Board can read files in this folder, but not change them.'
          : 'All agents on this Board can read and edit files in this folder.',
        buttonLabel: readOnly ? 'Allow reading' : 'Allow file edits',
        properties: ['openDirectory'],
      })
      return result.canceled ? null : result.filePaths[0] ?? null
    },
    confirmEditing: (folder) => confirmFolderEditing(window, folder),
    async openFile(file, mode) {
      if (mode === 'folder') return shell.showItemInFolder(file)
      const browser = process.platform === 'darwin'
        && await app.getApplicationInfoForProtocol('https://').catch(() => undefined)
      if (browser) await promisify(execFile)('/usr/bin/open', ['-a', browser.path, file])
      else await shell.openExternal(pathToFileURL(file).href)
    },
  })
  installedWorkspacesSession = createInstalledWorkspacesMainSession({ service: workspaces, target: window.webContents })
  if (!readOnly) installedCliSetupSession = createInstalledCliSetupMainSession({
    target: window.webContents,
    run: runCliSetup,
    models: listCliModels,
    async confirm(provider, action) {
      if (process.platform !== 'darwin' && process.platform !== 'win32') return false
      const tool = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' }[provider]
      const source = CLI_SETUP_INSTALL_SOURCES[provider][process.platform]
      const verb = action === 'update' ? 'Update ' : 'Install '
      const method = action === 'update' ? 'Eido will run the updater of ' + tool + (process.platform === 'win32' && provider !== 'antigravity' ? ', or Windows Package Manager if that installed it,' : '')
        : process.platform === 'win32'
        ? 'Eido will ask Windows Package Manager to install ' + source
        : 'Eido will download and run the official installer from ' + new URL(source).hostname
      const choice = await dialog.showMessageBox(window, {
        type: 'question',
        buttons: ['Cancel', verb + tool],
        defaultId: 0,
        cancelId: 0,
        message: verb + tool + ' on this computer?',
        detail: method + ' for your user account. It can change files on this computer. Your Cards stay in Eido during setup.'
          + (action === 'update' ? ' Wait for running answers to finish first.' : ''),
      })
      return choice.response === 1
    },
  })
  installedAiHarnessSession = createInstalledAiHarnessMainSession({
    target: window.webContents,
    conversationRoot: readOnly ? undefined : path.join(installation.userDataRoot, 'ai-sessions'),
    resolveWorkspaceRoots: workspaces.resolveWorkspaceRoots,
    boardFilesDirectory: workspaces.boardFilesDirectory,
    ...(readOnly ? {} : { openBoardTools: boardToolsServer.open }),
  })
  const cliMcpSetup = createEidoCliMcpSetupService({
    isPackaged: app.isPackaged,
    platform: process.platform,
    resourcesPath: process.resourcesPath,
    proofRoot: installation.mode === 'proof' ? installation.userDataRoot : undefined,
    liveGatewayReady: () => liveGatewayReady && !shutdownPromise && !fatalPromise,
  })

  ipcMain.handle(PROFILE_BRIDGE_CHANNEL, (event, ...args: unknown[]) => {
    const active = installedSession
    if (!active) throw new Error('Installed Profile bridge is unavailable')
    return active.route(event, args)
  })
  ipcMain.handle(KEYCHAIN_BRIDGE_CHANNEL, (event, ...args: unknown[]) => {
    const active = installedKeychainSession
    if (!active) throw new Error('Installed Keychain bridge is unavailable')
    return active.route(event, args)
  })
  ipcMain.handle(LINK_PREVIEW_BRIDGE_CHANNEL, (event, ...args: unknown[]) => {
    const active = installedLinkPreviewSession
    if (!active) throw new Error('Installed link preview bridge is unavailable')
    return active.route(event, args)
  })
  ipcMain.handle(AI_HARNESS_BRIDGE_CHANNEL, (event, ...args: unknown[]) => {
    const active = installedAiHarnessSession
    if (!active) throw new Error('AI harness bridge is unavailable')
    return active.route(event, args)
  })
  ipcMain.handle(WORKSPACE_BRIDGE_CHANNEL, (event, ...args: unknown[]) => {
    const active = installedWorkspacesSession
    if (!active) throw new Error('Workspace bridge is unavailable')
    return active.route(event, args)
  })
  ipcMain.handle(CLI_SETUP_CHANNEL, (event, ...args: unknown[]) => {
    const active = installedCliSetupSession
    if (!active) throw new Error('AI setup is unavailable')
    return active.route(event, args)
  })
  ipcMain.handle(EIDO_CLI_MCP_BRIDGE_CHANNEL, (event, ...args: unknown[]) => {
    if (shutdownPromise || fatalPromise || mainWindow !== window || window.isDestroyed()
      || event.sender !== window.webContents || !event.senderFrame
      || event.senderFrame !== window.webContents.mainFrame || !isTrustedAppUrl(event.senderFrame.url)
      || args.length !== 1) {
      throw new Error('Eido CLI setup request was denied')
    }
    const request = parseEidoCliMcpWireRequest(args[0])
    if (readOnly && request.kind !== 'inspect') throw new Error('Profile review is read-only')
    switch (request.kind) {
      case 'inspect': return cliMcpSetup.inspect()
      case 'install-command': return cliMcpSetup.installCommand()
      case 'connect-client': return cliMcpSetup.connectClient(request.client)
      case 'test-connection': return cliMcpSetup.testConnection()
    }
  })

  window.webContents.on('will-navigate', securityPolicy.preventNavigation)
  window.webContents.setWindowOpenHandler(securityPolicy.handleWindowOpen)
  window.webContents.on('did-navigate', () => installedAiHarnessSession?.cancelRuns())
  window.webContents.on('render-process-gone', (_event, details) => {
    void failClosed(new Error(`Eido renderer terminated: ${details.reason}`), 'window')
  })
  window.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame) void failClosed(new Error(`Eido renderer failed to load (${code}): ${description}`), 'window')
  })
  window.webContents.on('did-navigate-in-page', (
    _event,
    currentUrl,
    isMainFrame,
    frameProcessId,
    frameRoutingId,
  ) => {
    if (!profileProofRequest || !isMainFrame) return
    const mainFrame = window.webContents.mainFrame
    if (frameProcessId !== mainFrame.processId || frameRoutingId !== mainFrame.routingId) {
      void failClosed(new Error('Packaged Profile proof result came from an unexpected frame'), 'window')
      return
    }
    try {
      profileProofRendererResult = readProfileProofRendererResult(currentUrl, profileProofRequest)
    } catch (error) {
      void failClosed(error instanceof Error ? error : new Error('Packaged Profile proof failed'), 'window')
      return
    }
    if (profileProofRequest.phase === 'stamp' && profileProofRequest.waitForDriver) {
      void waitForProfileProofDriver(createProfileJsonCliInput()).then(
        () => window.close(),
        error => failClosed(error, 'window'),
      )
    } else {
      window.close()
    }
  })
  window.on('close', (event) => {
    if (joinedShutdown) return
    event.preventDefault()
    if (fatalPromise) return
    if (profileProofRequest && !profileProofRendererResult) {
      try {
        profileProofRendererResult = readProfileProofRendererResult(
          window.webContents.getURL(),
          profileProofRequest,
        )
      } catch (error) {
        void failClosed(error instanceof Error ? error : new Error('Packaged Profile proof failed'), 'window')
        return
      }
    }
    void requestJoinedShutdown()
  })
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
    if (!joinedShutdown && !fatalPromise) {
      void failClosed(new Error('Eido renderer closed before Profile shutdown joined'), 'window')
    }
  })

  const applicationUrl = new URL(EIDO_APP_URL)
  applicationUrl.searchParams.set('profile-mode', host.startup.state)
  if (credentialInstallation.access === 'read-only') {
    applicationUrl.searchParams.set(
      PROFILE_REVIEW_POLICY_PARAMETER,
      PROFILE_REVIEW_POLICY_VERSION,
    )
  }
  if (profileProofRequest) {
    applicationUrl.searchParams.set('profile-proof-phase', profileProofRequest.phase)
    if (profileProofRequest.phase === 'verify') {
      applicationUrl.searchParams.set('profile-proof-card-id', profileProofRequest.cardId)
      applicationUrl.searchParams.set('profile-proof-mod-id', profileProofRequest.modId)
      applicationUrl.searchParams.set('profile-proof-revision', String(profileProofRequest.revision))
    }
  }
  const hasUpdater = isOfficialInstalledApp({
    packaged: app.isPackaged,
    name: app.getName(),
    version: app.getVersion(),
  }) && installation.mode !== 'proof'
  if (!hasUpdater) ipcMain.handle(UPDATE_BRIDGE_CHANNEL, () => undefined)
  yield* shellCall(() => window.loadURL(applicationUrl.toString()))
  if (!window.isDestroyed()) window.show()
  if (hasUpdater && !window.isDestroyed()) {
    startUpdater(window)
  }
})

function startUpdater(window: BrowserWindow): void {
  installedUpdater = startInstalledUpdater({
    ipc: ipcMain,
    contents: window.webContents,
    processPlatform: process.platform,
    currentVersion: app.getVersion(),
    userDataRoot: app.getPath('userData'),
    windowDecidesRestart: true,
    quitStarted: () => joinedShutdown || Boolean(shutdownPromise || fatalPromise),
    requestQuit: () => { void requestJoinedShutdown() },
    commitQuit() {
      joinedShutdown = true
      releaseRendererBridges()
    },
    exitForInstaller() {
      joinedShutdown = true
      releaseRendererBridges()
      if (!window.isDestroyed()) window.destroy()
      app.exit(0)
    },
    async saveAndCloseProfile() {
      await stopAgentWork()
      return requestJoinedPersistenceDrain()
    },
    macosProfile: {
      host() {
        if (!installedHost) throw new Error('Installed Profile is unavailable for the update')
        return installedHost
      },
      holdRendererChanges: () => holdWindowForUpdate({
        target: window.webContents,
        stop: stopConversations,
        hold: () => requestRendererProfileAgentBarrier({
          ipc: ipcMain,
          target: window.webContents,
          createToken: randomUUID,
        }),
      }),
      stopAgentWork,
    },
    nativeUpdater: autoUpdater,
    openDownloadPage(url) {
      shell.openExternal(url).catch((error) => console.error('EIDO_UPDATE_PAGE_NOT_OPENED:', error))
    },
    tellInstallFailed: showUpdateNotInstalled,
    tellNativeInstallUncertain: showNativeUpdateUncertain,
    restartAfterFailure(error) {
      if (openAgain) return openAgain()
      mayShowClosedMessage = false
      app.relaunch()
      void failClosed(error, 'saving')
    },
  })
}

async function stopAgentWork(): Promise<void> {
  installedAgentRunBroker?.close()
  await stopConversations()
  await shutdownAiHarnesses()
  await stopInstalledProfileLiveGateway(false)
}

function installApplicationMenu(): void {
  if (process.platform !== 'darwin' || !app.isPackaged) return
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        {
          label: 'Install “eido” Command…',
          click: () => { void runRejectingUntagged(offerMacosEidoCommandInstall) },
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
      ],
    },
  ]))
}

const offerMacosEidoCommandInstall = Effect.gen(function* () {
  const choice = yield* shellCall(() => dialog.showMessageBox({
    type: 'info',
    title: 'Install eido command',
    message: 'Make the eido command available in Terminal?',
    detail: 'Eido will install a command launcher at /usr/local/bin/eido. macOS may ask for an administrator password.',
    buttons: ['Install', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
  }))
  if (choice.response !== 0) return
  yield* shellCall(() => installMacosEidoCommand(process.resourcesPath)).pipe(
    Effect.andThen(shellCall(() => dialog.showMessageBox({
      type: 'info',
      title: 'eido command installed',
      message: 'The eido command is ready in Terminal.',
      buttons: ['OK'],
    }))),
    Effect.catchTag('ShellCallFailed', () => shellCall(() => dialog.showMessageBox({
      type: 'error',
      title: 'Could not install eido command',
      message: 'Eido left the existing command unchanged.',
      detail: 'If another file already uses /usr/local/bin/eido, remove or rename it and try again.',
      buttons: ['OK'],
    }))),
  )
})

async function runInstalledProfileJsonCli(argv: readonly string[]): Promise<void> {
  const stdout = createProfileJsonCliWriter(process.stdout)
  const stderr = createProfileJsonCliWriter(process.stderr)
  let installation: ProfileInstallation
  const identity = planEidoCliIdentity([], process.env, randomUUID)
  try {
    if (!identity.ok) throw new Error('Installed CLI identity is invalid')
    installation = resolveInstalledProfile(argv)
    if (installation.mode === 'proof') requireDisposableProfileProofRoot(installation)
    prepareInstalledProfileRoot(installation)
  } catch {
    const exitCode = await finishProfileJsonCliPreflightFailure({ stdout, stderr })
    app.exit(exitCode)
    return
  }

  const exitCode = await runProfileJsonCli({
    openService: async () => {
      await app.whenReady()
      return createInstalledProfileSessions(
        installation,
        identity.identity,
      ).existingOnly.cli.open()
    },
    stdin: createProfileJsonCliInput(),
    stdout,
    stderr,
  })
  app.exit(exitCode)
}

async function runInstalledEidoCli(argv: readonly string[]): Promise<void> {
  const stdout = createProfileJsonCliWriter(process.stdout)
  const stderr = createProfileJsonCliWriter(process.stderr)
  let installation: ProfileInstallation | undefined
  const identity = planEidoCliIdentity(
    argv.slice(2).filter(argument => !argument.startsWith(PROFILE_PROOF_ROOT_ARGUMENT)),
    process.env,
    randomUUID,
  )

  const prepareRawMode = (): ProfileInstallation => {
    if (installation) return installation
    const candidate = resolveInstalledProfile(argv)
    if (candidate.mode === 'proof') requireDisposableProfileProofRoot(candidate)
    prepareInstalledProfileRoot(candidate)
    installation = candidate
    return candidate
  }
  const openService = async () => {
    if (!identity.ok) throw new Error('Installed CLI identity is invalid')
    const selected = prepareRawMode()
    await app.whenReady()
    return createInstalledProfileSessions(selected, identity.identity).existingOnly.cli.open()
  }
  const discovery = createProfileGatewaySession({ openService })
  const runRaw = async (io: EidoCliRawIo): Promise<number> => {
    try {
      prepareRawMode()
    } catch {
      return finishProfileJsonCliPreflightFailure(io)
    }
    return runProfileJsonCli({
      openService,
      ...io,
    })
  }

  const exitCode = await runEidoCli({
    argv: identity.ok ? identity.argv : ['--invalid-cli-identity'],
    createRequestId: randomUUID,
    describeGateway: () => discovery.describeAgentCli(),
    stdin: createProfileJsonCliInput(),
    stdout,
    stderr,
    runRaw,
  })
  await discovery.close()
  app.exit(exitCode)
}

async function runInstalledProfileMcp(): Promise<void> {
  let streams: Readonly<{ stdin: Readable; stdout: Writable; stderr: Writable }>
  try {
    streams = createInstalledProfileMcpStreams()
  } catch {
    app.exit(1)
    return
  }

  const shutdownController = new AbortController()
  const requestShutdown = (): void => shutdownController.abort()
  process.on('SIGINT', requestShutdown)
  process.on('SIGTERM', requestShutdown)
  let gateway: ProfileMcpGateway | undefined
  let exitCode = 0
  try {
    const installation = resolveInstalledProfile([])
    prepareInstalledProfileRoot(installation)
    const sessions = createInstalledProfileSessions(installation)
    const openService = async () => {
      await app.whenReady()
      return sessions.existingOnly.mcp.open()
    }
    const platform = process.platform
    if (platform === 'darwin' || platform === 'win32') {
      const helperName = platform === 'win32'
        ? 'eido-profile-live-gateway-helper.exe'
        : 'eido-profile-live-gateway-helper'
      const helperPath = app.isPackaged
        ? path.join(process.resourcesPath, 'bin', helperName)
        : path.join(app.getAppPath(), 'dist-electron', helperName)
      gateway = createProfileMcpLiveBridge({
        liveClient: createProfileLiveGatewayClient({ installation, platform, helperPath }),
        identity: { client: 'eido-mcp', sessionId: randomUUID() },
        openService,
      })
    } else {
      gateway = createLocalProfileMcpGateway({ openService })
    }
    await runProfileMcpStdio({
      gateway,
      createRequestId: randomUUID,
      shutdownSignal: shutdownController.signal,
      ...streams,
    })
  } catch {
    await gateway?.close().catch(() => undefined)
    await writeProfileMcpFatalDiagnostic(streams.stderr)
    exitCode = 1
  } finally {
    process.removeListener('SIGINT', requestShutdown)
    process.removeListener('SIGTERM', requestShutdown)
  }
  app.exit(exitCode)
}

function createInstalledProfileMcpStreams(): Readonly<{
  stdin: Readable
  stdout: Writable
  stderr: Writable
}> {
  if (process.platform !== 'win32') {
    return Object.freeze({
      stdin: process.stdin,
      stdout: process.stdout,
      stderr: process.stderr,
    })
  }

  for (const descriptor of [3, 4, 5]) fstatSync(descriptor)
  return Object.freeze({
    stdin: createReadStream('', { fd: 3, autoClose: false }),
    stdout: createWriteStream('', { fd: 4, autoClose: false }),
    stderr: createWriteStream('', { fd: 5, autoClose: false }),
  })
}

function writeProfileMcpFatalDiagnostic(stderr: Writable): Promise<void> {
  return new Promise((resolve) => {
    try {
      stderr.write('Eido Profile MCP failed.\n', 'utf8', () => resolve())
    } catch {
      resolve()
    }
  })
}

function createProfileJsonCliInput(): AsyncIterable<Uint8Array> {
  if (process.platform !== 'win32') return process.stdin
  return readProfileJsonCliInput(0)
}

async function* readProfileJsonCliInput(fileDescriptor: number): AsyncGenerator<Uint8Array> {
  while (true) {
    const buffer = Buffer.allocUnsafe(64 * 1024)
    const bytesRead = await new Promise<number>((resolve, reject) => {
      readFileDescriptor(fileDescriptor, buffer, 0, buffer.byteLength, null, (error, count) => {
        if (error) reject(error)
        else resolve(count)
      })
    })
    if (bytesRead === 0) return
    yield buffer.subarray(0, bytesRead)
  }
}

function createInstalledProfileSessions(
  installation: ProfileInstallation,
  cliIdentity?: Readonly<{ client: string; sessionId: string }>,
) {
  return createInstalledProfileSessionFactory({
    installation,
    createTransport: () => utilityProcess.fork(
      path.join(app.getAppPath(), 'dist-electron', 'profile-utility.cjs'),
      [],
      {
        serviceName: PROFILE_UTILITY_SERVICE_NAME,
        stdio: ['ignore', 'ignore', 'ignore'],
      },
    ),
    createRequestId: randomUUID,
    ...(cliIdentity === undefined
      ? {}
      : {
          cliAgentClient: cliIdentity.client,
          createCliAgentSessionId: () => cliIdentity.sessionId,
        }),
  })
}

function startInstalledProfileLiveGateway(
  installation: ProfileInstallation,
  host: InstalledProfileHost,
): void {
  if (shutdownPromise || fatalPromise) return
  const runBroker = installedAgentRunBroker
  if (!runBroker) {
    console.error('EIDO_PROFILE_LIVE_GATEWAY_UNAVAILABLE: renderer run broker is unavailable')
    return
  }
  const platform = process.platform
  if (platform !== 'darwin' && platform !== 'win32') {
    console.error('EIDO_PROFILE_LIVE_GATEWAY_UNAVAILABLE: unsupported platform')
    return
  }
  const helperName = platform === 'win32'
    ? 'eido-profile-live-gateway-helper.exe'
    : 'eido-profile-live-gateway-helper'
  const helperPath = app.isPackaged
    ? path.join(process.resourcesPath, 'bin', helperName)
    : path.join(app.getAppPath(), 'dist-electron', helperName)
  installedLiveGatewayLifecycle.start(() => startProfileLiveGatewayServer({
    installation,
    platform,
    helperPath,
    openService: (identity) => {
      const opened = host.openAgentService(identity)
      return opened.ok
        ? Object.freeze({
            ok: true as const,
            value: createProfileAgentRunLiveService(opened.value, identity, runBroker),
          })
        : opened
    },
    onFailure(error) {
      liveGatewayReady = false
      console.error('EIDO_PROFILE_LIVE_GATEWAY_UNAVAILABLE:', error)
    },
  }).then(server => {
    liveGatewayReady = !shutdownPromise && !fatalPromise
    return server
  }))
}

async function stopInstalledProfileLiveGateway(force: boolean): Promise<void> {
  liveGatewayReady = false
  return installedLiveGatewayLifecycle.stop(force)
}

function createProfileJsonCliWriter(stream: NodeJS.WriteStream): ProfileJsonCliWriter {
  return Object.freeze({
    write(value: string): Promise<void> {
      return new Promise((resolve, reject) => {
        stream.write(value, 'utf8', (error) => {
          if (error) reject(error)
          else resolve()
        })
      })
    },
  })
}

const closeGatewayAndProfile = Effect.gen(function* () {
  yield* shellCall(stopConversations)
  yield* shellCall(shutdownAiHarnesses)
  yield* shellCall(() => stopInstalledProfileLiveGateway(false))
  if (installedSession) {
    const receipt = yield* shellCall(requestJoinedPersistenceDrain)
    const proof = profileProofRequest
    if (proof) yield* shellStep(() => emitProfileProofResult(proof, receipt))
    return
  }
  yield* shellCall(async () => {
    startupQuit.abort()
    const activeHost = installedHost ?? await installedHostStartup?.catch((error) => {
      if (!stoppedByQuit(error)) throw error
    })
    await activeHost?.terminate()
  })
})

function stoppedByQuit(error: unknown): boolean {
  return startupQuit.signal.aborted && error === startupQuit.signal.reason
}

function requestJoinedShutdown(): Promise<void> {
  if (shutdownPromise) return shutdownPromise
  if (installedUpdater?.deferQuit()) return Promise.resolve()
  installedAgentRunBroker?.close()
  shutdownPromise = runRejectingUntagged(Effect.matchEffect(closeGatewayAndProfile, {
    onFailure: ({ cause }) => shellCall(() => (
      failClosed(
        cause instanceof Error ? cause : new Error('Installed Profile shutdown failed'),
        boardsWereOpened && !(cause instanceof RendererFailureShownError) ? 'quit' : 'silent',
      )
    )),
    onSuccess: () => Effect.sync(() => {
      joinedShutdown = true
      releaseRendererBridges()
      const window = mainWindow
      if (window && !window.isDestroyed()) window.destroy()
      app.quit()
    }),
  }))
  return shutdownPromise
}

function requestJoinedPersistenceDrain(): Promise<Awaited<ReturnType<InstalledProfileMainSession['shutdown']>>> {
  const activeSession = installedSession
  if (!activeSession) {
    return Promise.reject(new Error('Installed Profile session is unavailable for joined shutdown'))
  }
  return activeSession.shutdown()
}

function emitProfileProofResult(
  request: ProfileProofRequest,
  receipt: Awaited<ReturnType<InstalledProfileMainSession['shutdown']>>,
): void {
  const renderer = profileProofRendererResult
  if (!renderer || renderer.phase !== request.phase || receipt.state !== 'flushed') {
    throw new Error('Packaged Profile proof did not reach a flushed joined shutdown')
  }
  if (request.phase === 'verify') {
    if (renderer.phase !== 'verify'
      || renderer.cardId !== request.cardId
      || renderer.modId !== request.modId
      || renderer.queryRevision !== request.revision) {
      throw new Error('Packaged Profile proof reopen did not match the first launch')
    }
  }
  console.log(`${PROFILE_PROOF_OUTPUT_PREFIX}${JSON.stringify({
    phase: request.phase,
    cardId: renderer.cardId,
    modId: renderer.modId,
    credential: renderer.credential,
    egress: {
      externalRequestCount: profileProofExternalRequestCount,
    },
    ...(renderer.phase === 'stamp'
      ? { security: renderer.security }
      : {
          adapter: renderer.adapter,
          queryRevision: renderer.queryRevision,
          offline: {
            scope: 'window-session',
            networkEmulationEnabled: true,
          },
        }),
    nativeGeneration: receipt.generation,
    revision: receipt.revision,
    logicalClose: true,
    utilityJoined: true,
  })}`)
}

function readProfileProofRendererResult(
  currentUrl: string,
  request: ProfileProofRequest,
): ProfileProofRendererResult {
  const url = new URL(currentUrl)
  if (!isTrustedAppUrl(currentUrl)
    || url.searchParams.get('profile-proof-phase') !== request.phase
    || url.searchParams.get('profile-proof-result') !== 'passed') {
    throw new Error('Packaged Profile proof renderer did not report success')
  }
  const cardId = requireProfileProofId(
    url.searchParams.get('profile-proof-result-card-id'),
    'card',
  )
  const modId = requireProfileProofId(url.searchParams.get('profile-proof-result-mod-id'), 'Mod')
  const credential = Object.freeze({
    localRoundTrip: url.searchParams.get('profile-proof-credential-round-trip') === 'true',
    legacyPlaintextRemoved: url.searchParams.get('profile-proof-legacy-plaintext-removed') === 'true',
    linkupRoundTrip: url.searchParams.get('profile-proof-linkup-round-trip') === 'true',
  })
  if (!credential.localRoundTrip
    || !credential.legacyPlaintextRemoved
    || !credential.linkupRoundTrip) {
    throw new Error('Packaged credential proof failed')
  }
  if (request.phase === 'stamp') {
    const security = Object.freeze({
      origin: url.searchParams.get('profile-proof-origin'),
      nodeGlobal: url.searchParams.get('profile-proof-node-global'),
      requireGlobal: url.searchParams.get('profile-proof-require-global'),
      permissionState: url.searchParams.get('profile-proof-permission-state'),
      popupDenied: url.searchParams.get('profile-proof-popup-denied') === 'true',
      webviewCapability: url.searchParams.get('profile-proof-webview-capability'),
      connectSrc: url.searchParams.get('profile-proof-connect-src'),
    })
    if (security.origin !== 'eido://app'
      || security.nodeGlobal !== 'undefined'
      || security.requireGlobal !== 'undefined'
      || security.permissionState !== 'denied'
      || security.popupDenied !== true
      || security.webviewCapability !== 'function'
      || security.connectSrc !== EIDO_CONNECT_SRC) {
      throw new Error('Packaged Profile proof renderer security boundary failed')
    }
    return Object.freeze({
      phase: request.phase,
      cardId,
      modId,
      security: security as ProfileProofSecurity,
      credential: credential as ProfileProofCredential,
    })
  }
  const queryRevision = Number(url.searchParams.get('profile-proof-query-revision'))
  if (url.searchParams.get('profile-proof-adapter') !== 'sqlite'
    || !Number.isSafeInteger(queryRevision)
    || queryRevision <= 0) {
    throw new Error('Packaged Profile proof query evidence was invalid')
  }
  return Object.freeze({
    phase: request.phase,
    cardId,
    modId,
    adapter: 'sqlite',
    queryRevision,
    credential: credential as ProfileProofCredential,
  })
}

const terminateGatewayAndProfile = Effect.gen(function* () {
  yield* shellCall(() => stopInstalledProfileLiveGateway(true))
  startupQuit.abort()
  const startup = installedHostStartup
  const failedStartupIsJoined = () => undefined
  const activeHost = installedHost ?? (startup
    ? yield* Effect.orElseSucceed(shellCall(() => startup), failedStartupIsJoined)
    : undefined)
  if (activeHost) yield* shellCall(() => activeHost.terminate())
  profileStopped = true
  yield* shellCall(shutdownAiHarnesses)
})

function failClosed(error: Error, reason: ClosedReason | 'silent'): Promise<void> {
  if (fatalPromise) return fatalPromise
  if (joinedShutdown) return Promise.resolve()
  if (installedUpdater?.mustStayOpen()) {
    console.error('EIDO_UPDATE_REQUIRES_OPEN_PROCESS:', error)
    return Promise.resolve()
  }
  installedAgentRunBroker?.close()
  console.error('EIDO_SHELL_FATAL:', error)
  fatalPromise = runRejectingUntagged(terminateGatewayAndProfile.pipe(
    Effect.catchTag('ShellCallFailed', ({ cause }) => Effect.sync(() => {
      console.error('EIDO_PROFILE_TERMINATION_FATAL:', cause)
    })),
    Effect.ensuring(Effect.promise(async () => {
      if (joinedShutdown || installedUpdater?.mustStayOpen()) return
      releaseRendererBridges()
      const window = mainWindow
      if (window && !window.isDestroyed()) window.destroy()
      if (profileStopped && mayShowClosedMessage && reason !== 'silent') {
        joinedShutdown = true
        const askedOutsideMessage = new Promise<boolean>((resolve) => { openAgain = () => resolve(true) })
        const message = askToOpenAgain(boardsWereOpened || reason === 'newer' || reason === 'busy' ? reason : 'start')
        if (await Promise.race([message, askedOutsideMessage])) app.relaunch()
      }
      app.exit(1)
    })),
  ))
  return fatalPromise
}

function releaseRendererBridges(): void {
  installedUpdater?.stop()
  ipcMain.removeHandler(UPDATE_BRIDGE_CHANNEL)
  installedSession = undefined
  installedAgentRunBroker?.close()
  installedAgentRunBroker = undefined
  installedKeychainSession = undefined
  installedLinkPreviewSession?.close()
  installedLinkPreviewSession = undefined
  installedAiHarnessSession = undefined
  installedWorkspacesSession?.close()
  installedWorkspacesSession = undefined
  void installedCliSetupSession?.close()
  installedCliSetupSession = undefined
  ipcMain.removeHandler(CLI_SETUP_CHANNEL)
  ipcMain.removeHandler(PROFILE_BRIDGE_CHANNEL)
  ipcMain.removeHandler(KEYCHAIN_BRIDGE_CHANNEL)
  ipcMain.removeHandler(LINK_PREVIEW_BRIDGE_CHANNEL)
  ipcMain.removeHandler(AI_HARNESS_BRIDGE_CHANNEL)
  ipcMain.removeHandler(WORKSPACE_BRIDGE_CHANNEL)
  ipcMain.removeHandler(EIDO_CLI_MCP_BRIDGE_CHANNEL)
}

async function stopConversations(): Promise<void> {
  const target = mainWindow?.webContents
  if (!boardsWereOpened || !target || target.isDestroyed()) return
  await requestConversationStop({ ipc: ipcMain, target, createToken: randomUUID })
}

async function shutdownAiHarnesses(): Promise<void> {
  const setupStopped = installedCliSetupSession?.close()
  const active = installedAiHarnessSession
  installedAiHarnessSession = undefined
  await active?.close()
  await setupStopped
  await boardToolsServer.close()
}

function activeDialogParent(): BrowserWindow | undefined {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined
}

function sanitizeExportBaseName(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return cleaned || fallback
}

function formatIsoDateStamp(): string {
  return new Date().toISOString().slice(0, 10)
}

const cancelWhenDialogFails = Effect.orElseSucceed(() => undefined)

function askForSavePath(options: Electron.SaveDialogOptions): Promise<string | undefined> {
  const parent = activeDialogParent()
  return runRejectingUntagged(shellCall(() => (
    parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options)
  )).pipe(
    Effect.map((choice) => choice.canceled ? undefined : choice.filePath),
    cancelWhenDialogFails,
  ))
}

function askForFile(options: Electron.OpenDialogOptions): Promise<string | undefined> {
  const parent = activeDialogParent()
  return runRejectingUntagged(shellCall(() => (
    parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options)
  )).pipe(
    Effect.map((choice) => choice.canceled ? undefined : choice.filePaths[0]),
    cancelWhenDialogFails,
  ))
}

function choosePortableExportPath(): Promise<string | undefined> {
  return askForSavePath({
    title: words.profileExportDialogTitle,
    defaultPath: `eido-backup-${formatIsoDateStamp()}.eido.zip`,
    filters: [{ name: words.profileArchiveFileType, extensions: ['zip'] }],
  })
}

function chooseIdeaExportPath(request: { suggestedName?: string }): Promise<string | undefined> {
  return askForSavePath({
    title: 'Export Board',
    defaultPath: `${sanitizeExportBaseName(request.suggestedName, 'board')}.eido-board.zip`,
    filters: [{ name: 'Eido Board Archive', extensions: ['zip'] }],
  })
}

function choosePortableImportPath(): Promise<string | undefined> {
  return askForFile({
    title: words.profileImportDialogTitle,
    properties: ['openFile'],
    filters: [
      { name: words.profilePortableDataFileType, extensions: ['zip', 'json'] },
    ],
  })
}

function choosePortableRestorePath(): Promise<string | undefined> {
  return askForFile({
    title: 'Restore Full Backup',
    properties: ['openFile'],
    filters: [
      { name: words.profileArchiveFileType, extensions: ['zip'] },
    ],
  })
}

let profileLaunchMode: ProfileLaunchMode | undefined
try {
  profileLaunchMode = resolveProfileLaunchMode(process.argv)
} catch {
  process.stderr.write('Eido launch mode is invalid.\n')
  app.exit(1)
}

if (profileLaunchMode === 'json') {
  void runInstalledProfileJsonCli(process.argv).catch(() => {
    app.exit(PROFILE_JSON_CLI_EXIT_CODES.internal)
  })
} else if (profileLaunchMode === 'mcp') {
  void runInstalledProfileMcp()
} else if (profileLaunchMode === 'cli') {
  void runInstalledEidoCli(process.argv).catch(() => {
    app.exit(PROFILE_JSON_CLI_EXIT_CODES.internal)
  })
} else if (profileLaunchMode === 'gui') {
  const installedAppData = app.getPath('appData')
  const profileInstallation = resolveInstalledProfile(process.argv)
  const auxiliaryLaunch = resolveProfileAuxiliaryLaunch({
    argv: process.argv,
    installation: profileInstallation,
    isPackaged: app.isPackaged,
  })
  if (auxiliaryLaunch.kind !== 'ordinary') {
    requireDisposableProfileProofRoot(profileInstallation)
  }
  const credentialInstallation = resolveProfileCredentialInstallation({
    appData: installedAppData,
    profileInstallation,
    launch: auxiliaryLaunch,
  })
  profileProofRequest = auxiliaryLaunch.kind === 'proof'
    ? auxiliaryLaunch.request
    : undefined
  mayShowClosedMessage = app.isPackaged && profileInstallation.mode !== 'proof'
  const launchIntents = createDesktopLaunchIntentDispatcher({
    activatePrimary: () => {
      if (openAgain) return openAgain()
      const window = mainWindow
      if (!window || window.isDestroyed()) return
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
    },
  })
  const singleInstanceAdmission = acquireInstalledProfileSingleInstance({
    initialArgv: process.argv,
    dispatchLaunchIntent: (request) => launchIntents.dispatch(request),
    prepareLockIdentity: () => prepareInstalledProfileRoot(profileInstallation),
    requestLock: () => app.requestSingleInstanceLock(),
    onSecondInstance: (listener) => app.on(
      'second-instance',
      (_event, commandLine) => listener(commandLine),
    ),
  })

  if (singleInstanceAdmission === 'rejected') {
    console.error('EIDO_LAUNCH_INTENT_REJECTED: external launch request was denied')
    app.exit(1)
  } else if (singleInstanceAdmission === 'busy') {
    console.error('EIDO_PROFILE_BUSY: another Eido instance owns the installed Profile')
    app.exit(2)
  } else {
    configurePrimaryBeforeReady()
    app.on('before-quit', (event) => {
      if (joinedShutdown) return
      event.preventDefault()
      if (fatalPromise) return
      void requestJoinedShutdown()
    })
    app.on('window-all-closed', () => {
      if (joinedShutdown || fatalPromise) return
      void requestJoinedShutdown()
    })
    void runRejectingUntagged(startApplication(profileInstallation, credentialInstallation)).catch((error) => {
      if (stoppedByQuit(error)) return
      void failClosed(
        error instanceof Error ? error : new Error('Eido shell startup failed'),
        startFailureReason(error),
      )
    })
  }
}
