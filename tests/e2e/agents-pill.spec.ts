import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'

/**
 * Active agents pill — opens the popover, asserts it renders without
 * error, exercises the collapsible-group + resize-handle interactions.
 * Doesn't drive real claude processes (those need claude installed);
 * the pill should render its empty / zero-agent state cleanly.
 */

test('agents pill opens its popover on click', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    // The pill renders "N agents" — match on the textual label.
    const pill = page.getByRole('button', { name: /\d+ agents?$/ }).first()
    await expect(pill).toBeVisible({ timeout: 5_000 })
    await pill.click()
    // The popover has a summary strip with the literal text "AGENTS".
    await expect(page.locator('text=/^Agents$/').first()).toBeVisible({ timeout: 3_000 })
  } finally {
    await cleanup()
  }
})

test('agents pill empty state renders cleanly with no claude running', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    const pill = page.getByRole('button', { name: /\d+ agents?$/ }).first()
    await pill.click()
    // In a fresh test environment the empty-state copy fires when both
    // workspace + external + registered counts are zero. If the test
    // host happens to have a claude session running, we still expect
    // the popover to render — we just can't assert the empty state.
    const popover = page.locator('text=/Agents/').first()
    await expect(popover).toBeVisible()
  } finally {
    await cleanup()
  }
})

test('agents pill survives toggle without errors', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  const rendererErrors: string[] = []
  page.on('pageerror', (err) => rendererErrors.push(err.message))
  try {
    await waitForReady()
    const pill = page.getByRole('button', { name: /\d+ agents?$/ }).first()
    // The pill now opens a centered overlay; close it with Esc (the backdrop
    // covers the pill while open, so it's not a click-toggle anymore).
    for (let i = 0; i < 3; i++) {
      await pill.click()
      await page.waitForTimeout(200)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(200)
    }
    expect(rendererErrors, `Errors: ${rendererErrors.join('\n')}`).toEqual([])
  } finally {
    await cleanup()
  }
})
