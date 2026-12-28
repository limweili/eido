import { fileURLToPath } from 'node:url'
import { build, type Plugin, type Rolldown } from 'vite'
import { CLI_PAGE_CLEANER_PATH } from '../../src/shared/cliPageCleanerPath'

export async function bundleCliPageCleaner(): Promise<string> {
  const [{ output }] = await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      lib: {
        entry: fileURLToPath(new URL('../../src/canvas/cliPageCleanerFrame.ts', import.meta.url)),
        formats: ['iife'],
        name: 'cliPageCleaner',
      },
    },
  }) as Rolldown.RolldownOutput[]
  return output[0].code
}

export function cliPageCleanerPlugin(): Plugin {
  return {
    name: 'eido-cli-page-cleaner',
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: CLI_PAGE_CLEANER_PATH.slice(1), source: await bundleCliPageCleaner() })
    },
    configureServer({ middlewares, watcher }) {
      let bundled: Promise<string> | undefined
      watcher.on('change', () => { bundled = undefined })
      middlewares.use(CLI_PAGE_CLEANER_PATH, (_request, response, next) => {
        bundled ??= bundleCliPageCleaner()
        bundled.then(code => {
          response.setHeader('content-type', 'text/javascript; charset=utf-8')
          response.end(code)
        }, next)
      })
    },
  }
}
