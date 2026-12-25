import { defineConfig } from '@playwright/test';

/**
 * Drives the system's own Chrome (already on GitHub's runners and most laptops), so there is
 * no browser to download. Both servers start automatically: the API on in-memory data with the
 * demo workspace, and the web app through Vite, which forwards /api to the API.
 */
export default defineConfig({
  testDir: './tests',
  // The tests share one in-memory server, so they run one after another and in a set order
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  timeout: 30_000,
  use: {
    baseURL: 'http://localhost:5173',
    channel: 'chrome',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'npm run e2e-server -w @app/api',
      url: 'http://localhost:4000/api/health',
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'npm run dev -w @app/web',
      url: 'http://localhost:5173',
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
