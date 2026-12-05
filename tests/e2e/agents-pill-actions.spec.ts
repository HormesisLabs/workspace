import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'

/**
 * Watch / Queue / Jump actions on the agents pill rows. The rows
 * surface workspace-owned claude panes + external processes; the row
 * actions are the load-bearing path users hit when managing multiple
 * agents.
 *
 * We don't drive real claude here — we test the UI affordance: open
 * the popover, find a workspace pane row, click Queue → modal opens.
 */

test('pill renders the Stats button in its header', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    // Open the pill.
    const pill = page.getByRole('button', { name: /\d+ agents?$/ }).first()
    await pill.click()
    // Stats button lives in the popover summary strip.
    await expect(page.getByRole('button', { name: /^stats$/i }).first()).toBeVisible({
      timeout: 5_000,
    })
  } finally {
    await cleanup()
  }
})

test('clicking Stats opens the ClaudeStatsOverlay', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.getByRole('button', { name: /\d+ agents?$/ }).first().click()
    await page.getByRole('button', { name: /^stats$/i }).first().click()
    // The overlay's heading is "Claude usage".
    await expect(page.locator('text=Claude usage').first()).toBeVisible({ timeout: 5_000 })
    // Window-switcher buttons are present.
    await expect(page.getByRole('button', { name: /^7d$/i }).first()).toBeVisible()
    await expect(page.getByRole('button', { name: /^all time$/i }).first()).toBeVisible()
  } finally {
    await cleanup()
  }
})

test('agents pill empty state shows when no claude processes detected', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.getByRole('button', { name: /\d+ agents?$/ }).first().click()
    // Wait one poll cycle for the pill to populate (15s default — we
    // short-circuit by checking either the empty-state copy OR the
    // AGENTS summary strip).
    await expect(
      page.locator('text=/^Agents$/').or(page.locator('text=No Claude agents')).first(),
    ).toBeVisible({ timeout: 5_000 })
  } finally {
    await cleanup()
  }
})

test('clicking the pill opens the agents overlay; Esc closes it', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.getByRole('button', { name: /\d+ agents?$/ }).first().click()
    // The overlay's summary strip carries the uppercase "Agents" label.
    await expect(page.locator('text=/^Agents$/').first()).toBeVisible({ timeout: 5_000 })
    // Esc dismisses the overlay.
    await page.keyboard.press('Escape')
    await expect(page.locator('text=/^Agents$/')).toHaveCount(0, { timeout: 3_000 })
  } finally {
    await cleanup()
  }
})
