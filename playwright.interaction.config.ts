import { defineConfig } from '@playwright/test'

const port = Number(process.env.EIDO_INTERACTION_TEST_PORT ?? 5174)
const dataFile = process.env.EIDO_INTERACTION_TEST_DATA_FILE ?? `/tmp/eido-card-edit-interaction-${port}.json`

export default defineConfig({
  testDir: './src/canvas',
  testMatch: '**/*.browser.test.ts',
  testIgnore: '**/*.production.browser.test.ts',
  timeout: process.env.CI ? 30_000 : 60_000,
  maxFailures: Number(process.env.EIDO_INTERACTION_MAX_FAILURES ?? (process.env.CI ? 1 : 0)),
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: process.env.CI
    ? [['github'], ['html', { open: 'never', outputFolder: 'playwright-report' }]]
    : [['list']],
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    headless: true,
    viewport: { width: 1280, height: 800 },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `rm -f ${dataFile} && EIDO_DATA_FILE=${dataFile} npm run dev -- --host 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
})
