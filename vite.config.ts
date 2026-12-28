import { fileURLToPath } from 'node:url'
import type { Plugin } from 'vite'
import { configDefaults, defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { designTokensVitePlugin } from './scripts/vite/designTokensPlugin'
import { cliPageCleanerPlugin } from './scripts/vite/cliPageCleanerPlugin'
import { eidoStoragePlugin } from './scripts/vite/storagePlugin'
import { eidoLinkPreviewPlugin } from './scripts/vite/linkPreviewPlugin'

const highlightSymbolsPlugin: Plugin = {
  name: 'eido-highlight-symbols',
  enforce: 'pre',
  resolveId: (id, importer) => id === 'micromark-util-symbol' && importer?.includes('micromark-extension-highlight-mark')
    ? fileURLToPath(new URL('./src/shared/highlightSymbols.ts', import.meta.url)) : null,
}

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude],
    execArgv: ['--no-experimental-webstorage'],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
  server: {
    allowedHosts: true,
  },
  plugins: [highlightSymbolsPlugin, designTokensVitePlugin(), react(), cliPageCleanerPlugin(), eidoLinkPreviewPlugin(), eidoStoragePlugin()],
  resolve: {
    alias: [{ find: 'uvu/assert', replacement: fileURLToPath(new URL('./src/shared/assertOk.ts', import.meta.url)) }],
  },
  build: {
    modulePreload: { polyfill: false },
    rolldownOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return 'react'
          if (id.endsWith('/src/graph/store.ts')) return 'store'
          if (id.endsWith('/src/canvas/BoardOverviewLayer.tsx')) return 'board-overview'
        },
      },
    },
  },
})
