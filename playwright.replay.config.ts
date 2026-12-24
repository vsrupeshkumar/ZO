import { defineConfig } from '@playwright/test';

/** Browser tests of the Replay page, apart from those of the main app. Build it first: npm run build:replay */
export default defineConfig({
  testDir: 'tests/replay-browser',
  outputDir: 'test-results/replay',
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: 'http://localhost:4181', trace: 'off' },
  webServer: {
    command: 'npx vite preview --config vite.replay.config.mts',
    url: 'http://localhost:4181',
    reuseExistingServer: !process.env.CI,
  },
});
