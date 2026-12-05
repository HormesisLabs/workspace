import { defineConfig } from '@playwright/test'

/**
 * Playwright config for end-to-end Electron tests.
 *
 * The tests launch the **built** app (not electron-vite dev) so we test
 * the same code path users get. `npm run e2e` runs `electron-vite build`
 * first; raw `playwright test` skips that (faster iteration when the
 * build hasn't changed).
 *
 * Each test gets its own isolated userData directory under
 * `tests/.tmp/<test-id>/` so SQLite databases, scrollback journals,
 * settings, and api-keys don't leak across tests. The helper module
 * (tests/e2e/helpers.ts) handles directory cleanup.
 */

export default defineConfig({
  testDir: 'tests/e2e',
  // Each Electron launch is heavy (~3-4s); cap parallelism so we
  // don't drown the machine. CI should override to 1.
  workers: process.env.CI ? 1 : 2,
  // E2E tests run an actual app — flake on cold filesystem caches is
  // real. One retry on CI catches most of them; locally we want fast
  // signal, so retries off.
  retries: process.env.CI ? 1 : 0,
  // Per-test timeout. Electron boot + IPC handshake takes ~2s on a
  // warm machine; 30s gives plenty of headroom for slow flows like
  // "scan a directory tree".
  timeout: 30_000,
  // Per-assertion timeout (waitFor*). 5s is enough for any UI state
  // change driven by an IPC round-trip; bumping it just hides bugs.
  expect: { timeout: 5_000 },
  reporter: process.env.CI
    ? [['github'], ['list']]
    : [['list']],
  use: {
    // Trace on first retry — keeps CI artifact size down while still
    // giving you a recording when something flakes.
    trace: 'on-first-retry',
    // Screenshots only on failure for the same reason.
    screenshot: 'only-on-failure',
    video: 'off',
  },
})
