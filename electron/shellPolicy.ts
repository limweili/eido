export const EIDO_APP_URL = 'eido://app/'
const NO_NAME_LOOKUPS = ['blink-settings', 'dnsPrefetchingEnabled=false'] as const
export const NO_NAME_LOOKUPS_ARGUMENT = `--${NO_NAME_LOOKUPS.join('=')}`

export function forbidPageNameLookups(appendSwitch: (name: string, value: string) => void): void {
  appendSwitch(...NO_NAME_LOOKUPS)
  appendSwitch('disable-features', 'IsolateSandboxedIframes')
}

interface SchemeRegistration {
  readonly scheme: 'eido' | 'report'
  readonly privileges: {
    readonly standard: true
    readonly secure: true
    readonly supportFetchAPI: boolean
    readonly corsEnabled: false
    readonly allowServiceWorkers: false
    readonly bypassCSP: false
  }
}

export function registerEidoSchemes(register: (schemes: SchemeRegistration[]) => void): void {
  register([
    {
      scheme: 'eido',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: false,
        allowServiceWorkers: false,
        bypassCSP: false,
      },
    },
    {
      scheme: 'report',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: false,
        corsEnabled: false,
        allowServiceWorkers: false,
        bypassCSP: false,
      },
    },
  ])
}

export function createSecureWebPreferences(preload: string) {
  return {
    preload,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: true,
    enableWebSQL: false,
    safeDialogs: true,
    navigateOnDragDrop: false,
  } as const
}
