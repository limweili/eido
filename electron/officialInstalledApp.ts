const DEVELOPER_BUILD_VERSION = '0.0.0'

export function isOfficialInstalledApp({ packaged, name, version }: Readonly<{
  packaged: boolean
  name: string
  version: string
}>): boolean {
  return packaged && name === 'eido' && version !== DEVELOPER_BUILD_VERSION
}
