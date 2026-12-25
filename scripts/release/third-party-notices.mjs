const MODULES = 'node_modules/'

export function shippedPackages(lock) {
  const packages = new Map()
  for (const [folder, { name, version, dev, link }] of Object.entries(lock.packages)) {
    if (!folder || dev || link) continue
    const key = `${name ?? folder.slice(folder.lastIndexOf(MODULES) + MODULES.length)} ${version}`
    if (!packages.has(key)) packages.set(key, folder)
  }
  return packages
}

export function findNoticeProblems(lock, notices) {
  const listed = new Set([...notices.matchAll(/^={72}\r?\n(\S+ \S+) (?:-|\u2014) [^\r\n]+\r?\n={72}\r?$/gm)].map(([, key]) => key))
  const shipped = shippedPackages(lock)
  return [
    ...[...shipped.keys()].filter((key) => !listed.has(key)).map((key) => `${key} has no notice`),
    ...[...listed].filter((key) => !shipped.has(key) && !key.endsWith(' (font)')).map((key) => `${key} has a notice but is not in the lockfile`),
  ]
}
