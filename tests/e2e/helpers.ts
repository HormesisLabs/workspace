import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { rmSync, existsSync, mkdirSync, writeFileSync, readFileSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { randomBytes } from 'crypto'

// The project's package.json declares "type": "module", so __dirname
// isn't defined. Derive it from import.meta.url.
const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

/**
 * Test fixtures for launching the HormesisWorkspace Electron app under
 * Playwright's control with a clean, per-test userData directory.
 *
 * Why this layer exists:
 *   - The app reads / writes a lot of state (SQLite, scrollback
 *     journals, api-key, settings.json, claude-related files). We need
 *     each test to start from a known-clean slate without nuking the
 *     user's real workspace.
 *   - Electron has lifecycle quirks Playwright's vanilla `launch` API
 *     doesn't paper over: ready-to-show may fire BEFORE the renderer's
 *     initial IPC fetches resolve, so we expose `waitForReady()` that
 *     polls for a stable post-init state.
 *
 * Usage in a spec:
 *   import { test, expect } from '@playwright/test'
 *   import { launchApp } from './helpers'
 *
 *   test('it does the thing', async () => {
 *     const { app, page, cleanup } = await launchApp()
 *     try {
 *       await page.locator('text=Projects').waitFor()
 *       // ...
 *     } finally {
 *       await cleanup()
 *     }
 *   })
 *
 * Or with a test fixture (see launchAppFixture below).
 */

export interface LaunchedApp {
  /** The Electron application handle from Playwright. */
  app: ElectronApplication
  /** The first BrowserWindow's Page object (our main window). */
  page: Page
  /** Per-test userData directory — passed via env to the app's main. */
  userDataDir: string
  /** Call before the test ends. Closes the app and removes userData. */
  cleanup: () => Promise<void>
  /** Wait for the renderer to settle after boot (initial snapshot
   *  loaded, settings warmed). Returns when the sidebar's "Projects"
   *  header is visible. */
  waitForReady: () => Promise<void>
}

export interface LaunchOptions {
  /** Pre-seed the userData directory with these files. Keys are paths
   *  relative to userData; values are file contents. Useful for setting
   *  up "user has run the onboarding before" scenarios. */
  seed?: Record<string, string>
  /** Extra env vars to pass to the Electron main process. */
  env?: Record<string, string>
  /** Skip the onboarding wizard by writing the appropriate localStorage
   *  flag before the app reads it. Default: false (wizard renders). */
  skipOnboarding?: boolean
}

const REPO_ROOT = resolve(__dirname, '..', '..')
const TMP_ROOT = join(REPO_ROOT, 'tests', '.tmp')

if (!existsSync(TMP_ROOT)) mkdirSync(TMP_ROOT, { recursive: true })

function freshTmpDir(): string {
  const id = `${Date.now()}-${randomBytes(4).toString('hex')}`
  const dir = join(TMP_ROOT, id)
  mkdirSync(dir, { recursive: true })
  return dir
}

export async function launchApp(opts: LaunchOptions = {}): Promise<LaunchedApp> {
  const userDataDir = freshTmpDir()

  // Pre-seed any requested files into userData before the app reads them.
  if (opts.seed) {
    for (const [rel, contents] of Object.entries(opts.seed)) {
      const full = join(userDataDir, rel)
      const dir = full.substring(0, full.lastIndexOf('/'))
      if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true })
      writeFileSync(full, contents, 'utf8')
    }
  }

  // Launch the BUILT app — not electron-vite dev — so we exercise the
  // exact code path users get. The main entry is dist/main/index.js.
  // `HORMESIS_E2E=1` lets the app branch its behavior under test if we
  // ever need to (currently unused; future-proofing).
  // `HORMESIS_USERDATA_OVERRIDE` is consumed by main/index.ts to set
  // app.setPath('userData', ...) before any service reads from disk.
  const app = await electron.launch({
    args: ['dist/main/index.js'],
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HORMESIS_E2E: '1',
      HORMESIS_USERDATA_OVERRIDE: userDataDir,
      HORMESIS_OPEN_DEVTOOLS: '0',
      // Disable the api-server during tests by default so concurrent
      // launches don't EADDRINUSE on port 7020. Specific specs can
      // re-enable via opts.env if they need to exercise the HTTP API.
      HORMESIS_DISABLE_API_SERVER: '1',
      // electron-updater is gated on app.isPackaged so it stays quiet
      // in tests, but suppress its log noise just in case.
      DEBUG: '',
      ...(opts.env ?? {}),
    },
  })

  const page = await app.firstWindow()

  // If the test wants to skip onboarding, set the localStorage flag the
  // app checks. We do this BEFORE the wizard's first render check by
  // evaluating in the page context as early as Playwright allows.
  if (opts.skipOnboarding) {
    await page.evaluate(() => {
      try {
        localStorage.setItem('workspace.onboarded.v2', 'true')
      } catch {
        /* private mode / quota — best effort */
      }
    })
    // Reload so the App sees the flag on its next render cycle.
    await page.reload()
  }

  async function waitForReady(): Promise<void> {
    // The Projects header is rendered by WorkspaceLayout once the
    // sidebar mounts. Its presence means: window opened, IPC bridge
    // works, renderer subscribed to TABS snapshot. Good enough as a
    // boot-stable signal.
    // If the onboarding wizard is up, the sidebar isn't visible yet —
    // detect either and unblock callers.
    await Promise.race([
      page.locator('text=Projects').first().waitFor({ timeout: 15_000 }),
      page.locator('[data-test="onboarding-wizard"]').first().waitFor({ timeout: 15_000 }),
    ])
  }

  async function cleanup(): Promise<void> {
    // app.close() waits for before-quit handlers to drain. In our app
    // those handlers stop the tickEngine, the claude-detection sweep,
    // flush scrollback, kill PTYs, close the DB. Some of those can
    // race with in-flight subprocess (lsof scans) and never resolve
    // cleanly under the harness. Race against a 3 s timer so a hung
    // close doesn't blow the entire test budget; we fall back to
    // killing the underlying process. Mirrors what `kill -9` would
    // do — fine in a test where state is throwaway.
    try {
      const closed = app.close().catch(() => undefined)
      const timer = new Promise<void>((resolve) => setTimeout(resolve, 3_000))
      await Promise.race([closed, timer])
      // If the close didn't win the race, kill the process group.
      const proc = app.process()
      if (proc && proc.exitCode === null) {
        try {
          proc.kill('SIGKILL')
        } catch {
          /* already gone */
        }
      }
    } catch {
      /* already closed */
    }
    if (!process.env.HORMESIS_KEEP_TMP) {
      try {
        rmSync(userDataDir, { recursive: true, force: true })
      } catch {
        /* fs gone */
      }
    }
  }

  return { app, page, userDataDir, cleanup, waitForReady }
}

/**
 * Read a file inside the test's userData directory. Useful for asserting
 * that a setting / DB entry / journal landed on disk.
 */
export function readUserData(userDataDir: string, rel: string): string | null {
  const full = join(userDataDir, rel)
  if (!existsSync(full)) return null
  return readFileSync(full, 'utf8')
}

/**
 * One-shot launch that auto-cleans on test teardown. Pair with
 * Playwright's `test.use` or just call from the top of a spec.
 */
export function withApp(
  testFn: (ctx: LaunchedApp) => Promise<void>,
  opts?: LaunchOptions,
): () => Promise<void> {
  return async () => {
    const ctx = await launchApp(opts)
    try {
      await testFn(ctx)
    } finally {
      await ctx.cleanup()
    }
  }
}
