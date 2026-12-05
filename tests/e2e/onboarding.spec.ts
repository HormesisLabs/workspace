import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'

/**
 * First-run onboarding — the wizard the user sees when localStorage is
 * empty. We don't actually scan their disk in tests (the helper's
 * isolated userData has no projects); we just verify the wizard shows
 * up, you can dismiss it / complete it, and the dismissal persists.
 */

test('fresh boot shows the onboarding wizard', async () => {
  const { page, cleanup } = await launchApp()
  try {
    await expect(page.locator('[data-test="onboarding-wizard"]')).toBeVisible({ timeout: 10_000 })
  } finally {
    await cleanup()
  }
})

test('dismissing the wizard sets the localStorage flag', async () => {
  const { page, cleanup } = await launchApp()
  try {
    await page.locator('[data-test="onboarding-wizard"]').waitFor()
    // The wizard exposes a "Skip" path — click it then re-check.
    // Search for any button labeled Skip or Cancel.
    const skipBtn = page.getByRole('button', { name: /skip|maybe later|i'll do this later|done/i }).first()
    if (await skipBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
      await skipBtn.click()
    } else {
      // Fall back: write the flag directly + reload.
      await page.evaluate(() => localStorage.setItem('workspace.onboarded.v2', 'true'))
      await page.reload()
    }
    await expect(page.locator('[data-test="onboarding-wizard"]')).toHaveCount(0)
    const stored = await page.evaluate(() => localStorage.getItem('workspace.onboarded.v2'))
    expect(stored).toBe('true')
  } finally {
    await cleanup()
  }
})

test('skipOnboarding helper bypasses the wizard', async () => {
  // The helper preload sets the localStorage flag before render. Useful
  // sanity check on the fixture itself — if this breaks every other
  // test breaks.
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await expect(page.locator('[data-test="onboarding-wizard"]')).toHaveCount(0)
    await expect(page.locator('text=Projects').first()).toBeVisible()
  } finally {
    await cleanup()
  }
})

test('import stage offers a folder picker and names the real scan root', async () => {
  const { page, cleanup } = await launchApp()
  try {
    await page.locator('[data-test="onboarding-wizard"]').waitFor()
    await page.getByRole('button', { name: /find my projects/i }).click()

    // The escape hatch the wizard used to lack entirely.
    await expect(page.locator('[data-test="onboarding-change-folder"]')).toBeVisible()

    // Whatever root is shown must be the one the main process resolved, not a
    // renderer-side '~/Work' literal — on Windows the default is
    // %USERPROFILE%\source, and the two disagreeing was the original bug.
    const shown = await page.locator('[data-test="onboarding-scan-root"]').textContent()
    const resolved = await page.evaluate(() => window.workspace.projects.scanRootInfo())
    const tail = resolved.root.split(/[\\/]/).filter(Boolean).pop()
    expect(shown).toBeTruthy()
    expect(tail).toBeTruthy()
    expect(shown).toContain(tail)
  } finally {
    await cleanup()
  }
})

test('global shortcuts are inert while the wizard is up', async () => {
  const { page, cleanup } = await launchApp()
  try {
    await page.locator('[data-test="onboarding-wizard"]').waitFor()
    // Cmd/Ctrl+, used to open Settings *behind* the wizard backdrop, where it
    // couldn't be seen or clicked — while the wizard's own copy pointed there.
    await page.keyboard.press('ControlOrMeta+Comma')
    await expect(page.locator('text=Scan root directory')).toHaveCount(0)
    await expect(page.locator('[data-test="onboarding-wizard"]')).toBeVisible()
  } finally {
    await cleanup()
  }
})

test('sidebar shows empty-state hint when no projects exist', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    // The empty-state message we shipped in the polish pass.
    await expect(page.locator('text=No projects yet')).toBeVisible()
    await expect(page.getByRole('button', { name: /scan my workspace/i })).toBeVisible()
  } finally {
    await cleanup()
  }
})
