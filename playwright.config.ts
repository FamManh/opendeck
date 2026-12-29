import { defineConfig, devices } from '@playwright/test'

// The backend runs on workerd via `wrangler dev`, with local D1 and Durable Objects (no account needed).
// E2E_URL=https://… runs the tests against a deployed copy instead (they create test accounts there).
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: [['list']],
  use: { baseURL: process.env.E2E_URL ?? 'http://localhost:5173', trace: 'retain-on-failure', ...devices['Desktop Chrome'] },
  webServer: process.env.E2E_URL ? undefined : [
    {
      command: 'pnpm --filter @opendeck/backend dev',
      url: 'http://localhost:3001/api/health',
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
    {
      command: 'pnpm --filter @opendeck/frontend exec vite --port 5173 --strictPort',
      url: 'http://localhost:5173',
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
    },
  ],
})
