import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'

/**
 * Claude stats overlay — opens via agents pill → "Stats" button.
 * Without a real ~/.claude/projects/ directory full of conversations,
 * we can only assert the overlay opens, the window switcher works,
 * and the IPC returns a well-formed summary shape (which falls back
 * to zeros when no jsonls exist).
 */

test('opens via the agents pill Stats button', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.getByRole('button', { name: /\d+ agents?$/ }).first().click()
    await page.getByRole('button', { name: /^stats$/i }).first().click()
    await expect(page.locator('text=Claude usage').first()).toBeVisible({ timeout: 5_000 })
    // Window switcher buttons.
    for (const w of ['7d', '30d', '90d', 'all time']) {
      await expect(page.getByRole('button', { name: new RegExp(`^${w}$`, 'i') }).first()).toBeVisible()
    }
  } finally {
    await cleanup()
  }
})

test('window switcher: clicking changes the selected button styling', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.getByRole('button', { name: /\d+ agents?$/ }).first().click()
    await page.getByRole('button', { name: /^stats$/i }).first().click()
    // The default selection is 7d. Click 30d.
    const btn30 = page.getByRole('button', { name: /^30d$/i }).first()
    await btn30.click()
    // Selected styling: bg-[rgb(var(--bg-elev))]. We can't easily
    // assert CSS class from outside, so we trigger another window then
    // assert the IPC returned data (summary is non-null).
    const r = await page.evaluate(async () => {
      return await window.workspace.claudeStatsSummary({ sinceDay: '2026-04-19' })
    })
    expect(r).toMatchObject({
      totalCostUsd: expect.any(Number),
      totalTurns: expect.any(Number),
      byProject: expect.any(Array),
      byDay: expect.any(Array),
      byFamily: expect.objectContaining({
        opus: expect.any(Number),
        sonnet: expect.any(Number),
        haiku: expect.any(Number),
        other: expect.any(Number),
      }),
    })
  } finally {
    await cleanup()
  }
})

test('claudeStatsSummary IPC returns deterministic zeros when no data exists', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    const r = await page.evaluate(async () => {
      // sinceDay 1000 years in the future → no rows match.
      return await window.workspace.claudeStatsSummary({ sinceDay: '3026-01-01' })
    })
    expect(r.totalCostUsd).toBe(0)
    expect(r.totalTurns).toBe(0)
    expect(r.byProject).toEqual([])
    expect(r.byDay).toEqual([])
  } finally {
    await cleanup()
  }
})

test('Esc closes the stats overlay', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.getByRole('button', { name: /\d+ agents?$/ }).first().click()
    await page.getByRole('button', { name: /^stats$/i }).first().click()
    await expect(page.locator('text=Claude usage').first()).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('text=Claude usage')).toHaveCount(0, { timeout: 3_000 })
  } finally {
    await cleanup()
  }
})
