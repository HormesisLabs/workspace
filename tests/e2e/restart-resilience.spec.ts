import { test, expect } from '@playwright/test'
import { _electron as electron, type ElectronApplication } from '@playwright/test'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { randomBytes } from 'crypto'
import { tmpdir } from 'os'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

/**
 * Restart resilience — the load-bearing claim of the workspace: close
 * the laptop, reopen it, your tab tree and Claude sessions come back.
 *
 * We launch with a specific userData dir, create state, close, then
 * relaunch with the SAME dir and verify the state is restored. The
 * helpers module doesn't expose a "reuse userData" path (it allocates
 * a fresh dir per test by design), so we drop down to _electron.launch
 * directly here.
 */

const REPO_ROOT = resolve(__dirname, '..', '..')

function freshUserDataDir(): string {
  const id = `restart-${Date.now()}-${randomBytes(4).toString('hex')}`
  const dir = join(REPO_ROOT, 'tests', '.tmp', id)
  mkdirSync(dir, { recursive: true })
  return dir
}

function makeFakeProject(label: string): string {
  const path = join(tmpdir(), `hw-e2e-${randomBytes(4).toString('hex')}-${label}`)
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'CLAUDE.md'), `# ${label}\n`, 'utf8')
  return path
}

async function bootApp(userDataDir: string): Promise<ElectronApplication> {
  return electron.launch({
    args: ['dist/main/index.js'],
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      HORMESIS_E2E: '1',
      HORMESIS_USERDATA_OVERRIDE: userDataDir,
      HORMESIS_OPEN_DEVTOOLS: '0',
      HORMESIS_DISABLE_API_SERVER: '1',
    },
  })
}

/**
 * Resilient close. The main process's before-quit flush (tab store +
 * scrollback journal + PTY teardown) can occasionally hang past the test
 * timeout, especially when a live PTY exists. Race app.close() against a
 * timer and SIGKILL the underlying process as a fallback so the test can
 * proceed to the relaunch step instead of timing out.
 */
async function closeApp(app: ElectronApplication): Promise<void> {
  const proc = app.process()
  await Promise.race([
    app.close().catch(() => undefined),
    new Promise((r) => setTimeout(r, 8_000)),
  ])
  try {
    proc?.kill('SIGKILL')
  } catch {
    /* already gone */
  }
}

test('projects persist across restart', async () => {
  const userDataDir = freshUserDataDir()
  const projPath = makeFakeProject('persist-test')
  let app1: ElectronApplication | null = null
  let app2: ElectronApplication | null = null
  try {
    app1 = await bootApp(userDataDir)
    const page1 = await app1.firstWindow()
    await page1.evaluate(() => localStorage.setItem('workspace.onboarded.v2', 'true'))
    await page1.reload()
    await page1.locator('text=Projects').first().waitFor({ timeout: 15_000 })
    await page1.evaluate(
      async ({ name, path }) => {
        await window.workspace.createDomain({ name, projectPath: path })
      },
      { name: 'PersistMe', path: projPath },
    )
    await expect(page1.getByRole('button', { name: /PersistMe/ }).first()).toBeVisible()
    await closeApp(app1)
    app1 = null

    // Relaunch with the same userData. Project should appear without us
    // doing anything.
    app2 = await bootApp(userDataDir)
    const page2 = await app2.firstWindow()
    // Onboarding flag should ALSO persist via Chromium localStorage.
    await page2.locator('text=Projects').first().waitFor({ timeout: 15_000 })
    await expect(page2.getByRole('button', { name: /PersistMe/ }).first()).toBeVisible({ timeout: 5_000 })
  } finally {
    if (app1) await closeApp(app1)
    if (app2) await closeApp(app2)
    rmSync(userDataDir, { recursive: true, force: true })
    rmSync(projPath, { recursive: true, force: true })
  }
})

test('tab tree + pane respawns on restart (shell pane)', async () => {
  test.setTimeout(90_000)
  const userDataDir = freshUserDataDir()
  const projPath = makeFakeProject('restore-test')
  let app1: ElectronApplication | null = null
  let app2: ElectronApplication | null = null
  try {
    app1 = await bootApp(userDataDir)
    const page1 = await app1.firstWindow()
    await page1.evaluate(() => localStorage.setItem('workspace.onboarded.v2', 'true'))
    await page1.reload()
    await page1.locator('text=Projects').first().waitFor({ timeout: 15_000 })
    const projectId = await page1.evaluate(
      async ({ name, path }) => {
        const d = (await window.workspace.createDomain({ name, projectPath: path })) as { id: string }
        return d.id
      },
      { name: 'RestoreMe', path: projPath },
    )
    await page1.getByRole('button', { name: /RestoreMe/ }).first().click()
    // Spawn a shell pane + persist a tab record for it.
    await page1.evaluate(
      async ({ projectId, cwd }) => {
        const sid = await window.workspace.createTerminal({ cwd, domainId: projectId, kind: 'shell' })
        const tabId = crypto.randomUUID()
        await window.workspace.tabs.add({
          tabId,
          sessionId: sid,
          domainId: projectId,
          cwd,
          title: 'restored-shell',
          paneKind: 'shell',
        })
        // Mark it user-renamed so the title is STICKY: a restored, user-named tab
        // must keep its name and not be clobbered by the shell's own OSC window
        // title. On Windows cmd.exe announces "Administrator: …\\cmd.exe", which
        // would otherwise overwrite a non-user-renamed tab's title (this is what
        // made the test fail there; minimal-config zsh on the mac runner emits no
        // title, so it never surfaced).
        await window.workspace.tabs.renameByUser(tabId, 'restored-shell')
      },
      { projectId, cwd: projPath },
    )
    await page1.locator('.xterm:visible').first().waitFor({ timeout: 10_000 })
    await closeApp(app1)
    app1 = null

    app2 = await bootApp(userDataDir)
    const page2 = await app2.firstWindow()
    await page2.locator('text=Projects').first().waitFor({ timeout: 15_000 })
    // Project should be back.
    await page2.getByRole('button', { name: /RestoreMe/ }).first().click()
    // Tab should be back — title is what we set.
    await expect(page2.locator('text=restored-shell').first()).toBeVisible({ timeout: 5_000 })
    // xterm should mount with a fresh PTY at the same cwd.
    await expect(page2.locator('.xterm:visible').first()).toBeVisible({ timeout: 10_000 })
  } finally {
    if (app1) await closeApp(app1)
    if (app2) await closeApp(app2)
    rmSync(userDataDir, { recursive: true, force: true })
    rmSync(projPath, { recursive: true, force: true })
  }
})

test('theme preference persists across restart', async () => {
  test.setTimeout(90_000)
  const userDataDir = freshUserDataDir()
  let app1: ElectronApplication | null = null
  let app2: ElectronApplication | null = null
  const CMD = process.platform === 'darwin' ? 'Meta' : 'Control'
  try {
    app1 = await bootApp(userDataDir)
    const page1 = await app1.firstWindow()
    await page1.evaluate(() => localStorage.setItem('workspace.onboarded.v2', 'true'))
    await page1.reload()
    await page1.locator('text=Projects').first().waitFor({ timeout: 15_000 })
    await page1.keyboard.press(`${CMD}+,`)
    await page1.getByRole('button', { name: /^appearance$/i }).first().click()
    await page1.getByRole('button', { name: /^light$/i }).first().click()
    await expect.poll(
      () => page1.evaluate(() => document.documentElement.getAttribute('data-theme')),
    ).toBe('light')
    await closeApp(app1)
    app1 = null

    app2 = await bootApp(userDataDir)
    const page2 = await app2.firstWindow()
    await page2.locator('text=Projects').first().waitFor({ timeout: 15_000 })
    // bootTheme() runs before render — by the time PROJECTS shows up
    // the data-theme attribute is whatever was persisted.
    const theme = await page2.evaluate(() => document.documentElement.getAttribute('data-theme'))
    expect(theme).toBe('light')
  } finally {
    if (app1) await closeApp(app1)
    if (app2) await closeApp(app2)
    rmSync(userDataDir, { recursive: true, force: true })
  }
})
