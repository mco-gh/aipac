import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// Each run gets its own port and results folder, so runs can overlap (two Claude sessions, say).
// Each app in mco.dev has its own range, so they never meet.
// Worker processes load this file again; they inherit the port through the environment.
process.env.TEST_PORT ??= String(31000 + (process.pid % 500));
const PORT = Number(process.env.TEST_PORT);
const RESULTS = path.join(import.meta.dirname, 'test-results');

// Clear out results more than a day old, once per run.
if (!process.env.TEST_WORKER_INDEX && fs.existsSync(RESULTS)) {
  for (const name of fs.readdirSync(RESULTS)) {
    const old = path.join(RESULTS, name);
    const age = Date.now() - (fs.statSync(old, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
    if (age > 864e5) fs.rmSync(old, { recursive: true, force: true });
  }
}

export default defineConfig({
  testDir: './tests',
  outputDir: path.join(RESULTS, String(PORT)),
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0, // a flaky test should be fixed, not hidden
  reporter: 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: 'en-US',
    timezoneId: 'UTC',
    // Only the offline journey needs the service worker; it turns this back on.
    serviceWorkers: 'block',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `python3 -m http.server ${PORT} --bind 127.0.0.1 --directory .`,
    url: `http://127.0.0.1:${PORT}/index.html`,
    reuseExistingServer: false,
    stdout: 'ignore',
    stderr: 'ignore',
  },
});
