import path from 'node:path'

const secretName = /^(?:credentials?|secrets?|auth|tokens?|id_rsa|id_ed25519)(?:\.|$)/i
const designFile = /\.(?:css|png|jpe?g|gif|webp|avif|bmp|ico|svg|woff2?|ttf|otf)$/i

export function resolveWorkspaceAssetPath(root: string, requested: string, platform: NodeJS.Platform = process.platform): string | null {
  return resolveOrdinaryPath(root, requested, platform, designFile.test(requested))?.absolute ?? null
}

export function resolveWorkspacePreviewPath(root: string, requested: string, platform: NodeJS.Platform = process.platform): Readonly<{ absolute: string; parts: readonly string[] }> | null {
  return resolveOrdinaryPath(root, requested, platform, false)
}

function resolveOrdinaryPath(root: string, requested: string, platform: NodeJS.Platform, anyName: boolean): Readonly<{ absolute: string; parts: readonly string[] }> | null {
  if (!requested || requested.length > 4096 || /[\0\r\n]/.test(requested)) return null
  if (requested.split(/[\\/]/).some((part) => part === '..' || part === '.')) return null
  const paths = platform === 'win32' ? path.win32 : path.posix
  if (platform === 'win32' && (/^[a-z]:[^\\/]/i.test(requested) || /^[\\/]{2}[?.][\\/]/.test(requested))) return null
  const absolute = paths.resolve(root, requested)
  const relative = paths.relative(root, absolute)
  if (!relative || relative.startsWith(`..${paths.sep}`) || relative === '..' || paths.isAbsolute(relative)) return null
  const parts = relative.split(paths.sep)
  if (parts.some((part) => part.startsWith('.') || (!anyName && secretName.test(part)))) return null
  if (platform === 'win32' && parts.some((part) => /[:<>"|?*]/.test(part) || /[. ]$/.test(part)
    || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return null
  return { absolute: paths.join(root, ...parts), parts }
}

export function sameWorkspacePath(left: string, right: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') return path.win32.normalize(left).toLowerCase() === path.win32.normalize(right).toLowerCase()
  return path.posix.normalize(left) === path.posix.normalize(right)
}
