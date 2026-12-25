export const PROFILE_AUTHORITY_INSTALLED = 'installed' as const

export type RuntimeProbeResult = {
  chromium: string
  electron: string
  node: string
  profileAuthority: typeof PROFILE_AUTHORITY_INSTALLED
  sqlite: string
}
