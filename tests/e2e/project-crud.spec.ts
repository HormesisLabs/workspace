import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'
import { tmpdir } from 'os'
import { join } from 'path'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'

/**
 * Project create / settings / archive lifecycle. We drive the workspace
 * via its UI: open the +Add project menu, then exercise context menu
 * actions on the resulting project row.
 *
 * For folder picking we'd normally hit the native directory dialog,
 * which Playwright can't drive. The helper seeds the SQLite DB with a
 * pre-existing project row via direct fs write — but the workspace
 * loads `domains` via getDb() at startup, so seeding requires a working
 * better-sqlite3 binding outside Electron's Node. We sidestep by
 * exercising the MCP HTTP API endpoint (the same one the renderer
 * uses) once the app is up.
 */

function makeFakeProject(name: string): string {
  // Create a real on-disk directory + a CLAUDE.md so the scanner /
  // icon detector treat it as a plausible project.
  const path = join(tmpdir(), `hw-e2e-${randomBytes(4).toString('hex')}-${name}`)
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'CLAUDE.md'), `# ${name}\n`, 'utf8')
  return path
}

async function createProjectViaApi(page: import('@playwright/test').Page, name: string, path: string): Promise<string> {
  // The renderer exposes window.workspace.createDomain through preload.
  // Use it from the page context to bypass the file picker.
  const id = await page.evaluate(
    async ({ name, projectPath }) => {
      const created = (await window.workspace.createDomain({ name, projectPath })) as { id: string }
      return created.id
    },
    { name, projectPath: path },
  )
  return id
}

test('create a project via the renderer API → row appears', async () => {
  const projPath = makeFakeProject('alpha')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await createProjectViaApi(page, 'AlphaProject', projPath)
    await expect(page.getByRole('button', { name: /AlphaProject/ }).first()).toBeVisible({ timeout: 5_000 })
  } finally {
    await cleanup()
    rmSync(projPath, { recursive: true, force: true })
  }
})

test('right-click → Project settings → set color → row shows stripe', async () => {
  const projPath = makeFakeProject('beta')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await createProjectViaApi(page, 'BetaProject', projPath)
    const row = page.getByRole('button', { name: /BetaProject/ }).first()
    await expect(row).toBeVisible()
    await row.click({ button: 'right' })
    await page.getByRole('button', { name: /project settings/i }).first().click()
    // Project settings overlay opens; click the brick color swatch.
    // Each color swatch has its name as the title attribute.
    await page.locator('[title="Brick"]').first().click()
    // Close the overlay.
    await page.keyboard.press('Escape')
    // The row should now have a colored stripe — we don't probe the
    // exact pixel, just assert the row's data attribute / a styled
    // child element exists. Tighter: re-query the same row and look
    // for the absolute-positioned stripe span.
    const stripe = row.locator('span[aria-hidden]').first()
    await expect(stripe).toBeAttached({ timeout: 3_000 })
  } finally {
    await cleanup()
    rmSync(projPath, { recursive: true, force: true })
  }
})

test('archive → row disappears; Settings → Show archived → row visible there', async () => {
  const projPath = makeFakeProject('gamma')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await createProjectViaApi(page, 'GammaProject', projPath)
    const row = page.getByRole('button', { name: /GammaProject/ }).first()
    await expect(row).toBeVisible()
    await row.click({ button: 'right' })
    await page.getByRole('button', { name: /^archive$/i }).first().click()
    // Row gone from sidebar.
    await expect(page.getByRole('button', { name: /GammaProject/ })).toHaveCount(0, { timeout: 3_000 })
    // Open Settings → General → Show archived. Wait for the settings
    // content (not just the tab nav) to finish loading before clicking
    // — the General body renders only after the initial settings.get()
    // resolves; clicking too early races the async load.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
    await page.getByRole('button', { name: /^general$/i }).first().click()
    const showArchived = page.getByRole('button', { name: /archived projects/i }).first()
    await showArchived.waitFor({ state: 'visible', timeout: 8_000 })
    await showArchived.click()
    await expect(page.locator('text=GammaProject').first()).toBeVisible({ timeout: 3_000 })
  } finally {
    await cleanup()
    rmSync(projPath, { recursive: true, force: true })
  }
})

test('restore from archived view brings the project back', async () => {
  const projPath = makeFakeProject('delta')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    const id = await createProjectViaApi(page, 'DeltaProject', projPath)
    // Archive directly via the renderer API to skip the right-click dance.
    await page.evaluate(async (domainId) => {
      await window.workspace.updateDomain({ domainId, isActive: false })
    }, id)
    await expect(page.getByRole('button', { name: /DeltaProject/ })).toHaveCount(0, { timeout: 3_000 })
    // Open archived view + restore.
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+,' : 'Control+,')
    await page.getByRole('button', { name: /^general$/i }).first().click()
    const showArchived = page.getByRole('button', { name: /archived projects/i }).first()
    await showArchived.waitFor({ state: 'visible', timeout: 8_000 })
    await showArchived.click()
    const archivedRow = page.locator('text=DeltaProject').first()
    await archivedRow.waitFor({ timeout: 3_000 })
    await archivedRow.hover()
    await page.getByRole('button', { name: /^restore$/i }).first().click()
    // Close Settings.
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: /DeltaProject/ }).first()).toBeVisible({ timeout: 3_000 })
  } finally {
    await cleanup()
    rmSync(projPath, { recursive: true, force: true })
  }
})
