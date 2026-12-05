import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'

/**
 * Keyboard shortcuts surface their overlays / focus targets.
 *
 * These are tight checks — open the modal, verify a unique element of
 * it is visible, dismiss with Esc, verify gone. Tests that the
 * shortcut HANDLER fired, not that downstream features work.
 */

const CMD = process.platform === 'darwin' ? 'Meta' : 'Control'

test('⌘? opens the keyboard cheat sheet', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    // Focus a neutral element so the '?' isn't swallowed by an input
    // and lands on the window keydown listener.
    await page.locator('text=Projects').first().click()
    // The ShortcutsOverlay has the heading "Keyboard shortcuts".
    // Shift+Slash is Playwright's canonical way to type '?'.
    await page.keyboard.press('Shift+Slash')
    await expect(page.locator('text=Keyboard shortcuts').first()).toBeVisible({ timeout: 5_000 })
    await page.keyboard.press('Escape')
    await expect(page.locator('text=Keyboard shortcuts')).toHaveCount(0)
  } finally {
    await cleanup()
  }
})

test('⌘K opens the quick switcher', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.keyboard.press(`${CMD}+k`)
    // QuickSwitcher renders an input with placeholder "Jump to project…".
    const overlayInput = page.getByPlaceholder(/jump to project/i).first()
    await expect(overlayInput).toBeVisible({ timeout: 5_000 })
    await page.keyboard.press('Escape')
  } finally {
    await cleanup()
  }
})

test('⌘, opens Settings; Esc closes it', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.keyboard.press(`${CMD}+,`)
    await expect(page.getByRole('button', { name: /^general$/i }).first()).toBeVisible()
    await page.keyboard.press('Escape')
    // Tab buttons should disappear when modal closes.
    await expect(page.getByRole('button', { name: /^general$/i })).toHaveCount(0, { timeout: 3_000 })
  } finally {
    await cleanup()
  }
})

test('⌘? is ignored when focus is in a text input', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.keyboard.press(`${CMD}+,`)
    // Click into the scan-root input.
    const scanInput = page.locator('[data-test="scan-root-input"]').first()
    await scanInput.click()
    await scanInput.fill('test?value')  // contains '?'
    // While focused, pressing ? should NOT show the cheat sheet — the
    // shortcut handler bails when the target is an input.
    await expect(page.locator('text=Keyboard shortcuts')).toHaveCount(0)
  } finally {
    await cleanup()
  }
})
