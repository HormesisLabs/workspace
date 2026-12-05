import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'
import { tmpdir } from 'os'
import { join } from 'path'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'

/**
 * Tab right-click menu — Rename / Set color / Move to project / Close
 * tab / Close other tabs. Tests cover menu visibility + the
 * "move to project" submenu when multiple projects exist.
 */

function makeProject(label: string): string {
  const p = join(tmpdir(), `hw-e2e-tabctx-${randomBytes(4).toString('hex')}-${label}`)
  mkdirSync(p, { recursive: true })
  writeFileSync(join(p, 'CLAUDE.md'), `# ${label}\n`, 'utf8')
  return p
}

async function createProjectAndShell(
  page: import('@playwright/test').Page,
  name: string,
  path: string,
): Promise<{ projectId: string; tabId: string }> {
  const projectId = await page.evaluate(
    async ({ name, projectPath }) => {
      const d = (await window.workspace.createDomain({ name, projectPath })) as { id: string }
      return d.id
    },
    { name, projectPath: path },
  )
  // Activating the project auto-spawns a single shell tab (TerminalGrid
  // auto-spawns when a project has no tabs). We use THAT tab instead of
  // creating a second one — avoids the "which tab is .first()" ambiguity.
  await page.getByRole('button', { name: new RegExp(name) }).first().click()
  await page.getByRole('tab').first().waitFor({ timeout: 5_000 })
  // Resolve the auto-created tab's id from the store for this domain.
  const tabId = await page.evaluate(async (projectId) => {
    // Poll briefly for the auto-spawned tab to land in the snapshot.
    for (let i = 0; i < 20; i++) {
      const snap = (await window.workspace.tabs.snapshot()) as {
        tabsByDomain: Record<string, string[]>
      }
      const ids = snap.tabsByDomain[projectId] ?? []
      if (ids.length > 0) return ids[0]
      await new Promise((r) => setTimeout(r, 100))
    }
    return ''
  }, projectId)
  return { projectId, tabId }
}

test('right-clicking a tab opens its context menu', async () => {
  const path = makeProject('ctx')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    const { tabId: _id } = await createProjectAndShell(page, 'CtxProj', path)
    // Tab chips are in the tab strip — find by role=tab.
    const tab = page.getByRole('tab').first()
    await expect(tab).toBeVisible({ timeout: 5_000 })
    await tab.click({ button: 'right' })
    // The menu items: Rename, Set color, Move to project, Close tab,
    // Close other tabs.
    await expect(page.getByRole('button', { name: /^rename/i }).first()).toBeVisible({
      timeout: 3_000,
    })
    await expect(page.getByRole('button', { name: /^close tab$/i }).first()).toBeVisible()
    await page.keyboard.press('Escape')
  } finally {
    await cleanup()
    rmSync(path, { recursive: true, force: true })
  }
})

test('Move to project submenu shows other projects', async () => {
  const pathA = makeProject('moveA')
  const pathB = makeProject('moveB')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await createProjectAndShell(page, 'MoveAlpha', pathA)
    await page.evaluate(
      async ({ name, projectPath }) => {
        await window.workspace.createDomain({ name, projectPath })
      },
      { name: 'MoveBravo', projectPath: pathB },
    )
    const tab = page.getByRole('tab').first()
    await tab.click({ button: 'right' })
    await page.getByRole('button', { name: /move to project/i }).first().click()
    // Submenu lists OTHER projects — MoveBravo should be a clickable
    // target. (We don't assert MoveAlpha's absence because the sidebar
    // also has a "MoveAlpha" button; scoping to the menu is brittle.)
    await expect(page.locator('text=MoveBravo').first()).toBeVisible({ timeout: 3_000 })
  } finally {
    await cleanup()
    rmSync(pathA, { recursive: true, force: true })
    rmSync(pathB, { recursive: true, force: true })
  }
})

test('Set color submenu commits via setTabColor', async () => {
  const path = makeProject('color')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    const { tabId } = await createProjectAndShell(page, 'ColorProj', path)
    const tab = page.getByRole('tab').first()
    await tab.click({ button: 'right' })
    await page.getByRole('button', { name: /set color/i }).first().click()
    // Each color swatch has the color name in its title attribute.
    await page.locator('[title="Brick"]').first().click()
    // Verify the color persisted on the tab record.
    const color = await page.evaluate(async (id) => {
      const t = (await window.workspace.tabs.get(id)) as { colorId: string | null } | null
      return t?.colorId
    }, tabId)
    expect(color).toBe('brick')
  } finally {
    await cleanup()
    rmSync(path, { recursive: true, force: true })
  }
})
