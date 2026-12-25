import os from 'node:os'
import path from 'node:path'

export function harnessEnvironment(): NodeJS.ProcessEnv {
  const currentPath = process.env.PATH ?? ''
  const localAppData = process.env.LOCALAPPDATA?.trim()
  const extra = [
    path.join(os.homedir(), '.local', 'bin'),
    ...(process.platform === 'win32'
      ? [
          path.join(process.env.APPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Roaming'), 'npm'),
          path.join(localAppData || path.join(os.homedir(), 'AppData', 'Local'), 'Microsoft', 'WinGet', 'Links'),
        ]
      : [
          '/opt/homebrew/bin', '/usr/local/bin',
          path.join(os.homedir(), '.volta', 'bin'),
          path.join(os.homedir(), '.npm-global', 'bin'),
          path.join(os.homedir(), '.nvm', 'current', 'bin'),
        ]),
    ...(localAppData
      ? [
          path.join(localAppData, 'agy', 'bin'),
          path.join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin'),
        ]
      : process.platform === 'win32'
        ? [
            path.join(os.homedir(), 'AppData', 'Local', 'agy', 'bin'),
            path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'OpenAI', 'Codex', 'bin'),
          ]
        : []),
  ]
  const pathParts = new Set([...currentPath.split(path.delimiter), ...extra].filter((entry) =>
    path.isAbsolute(entry) || (process.platform === 'win32' && path.win32.isAbsolute(entry))))
  const env = { ...process.env }
  if (process.platform === 'win32') {
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key]
  }
  return { ...env, PATH: [...pathParts].join(path.delimiter) }
}
