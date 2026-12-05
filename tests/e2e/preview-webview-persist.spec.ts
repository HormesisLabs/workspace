import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'

/**
 * Verifies the preview-pane fix:
 *  1. Collapsing the preview (▶) then reopening it (◀) keeps the Browser
 *     <webview> element MOUNTED (collapsed to zero width) rather than
 *     unmounting + recreating it — so the guest page doesn't reload.
 *  2. Closing a browser tab doesn't wipe the renderer (no full-app reload).
 *
 * Discriminator: we stamp an expando (`__hwProbe`) directly on the live
 * <webview> DOM node before collapsing. If the panel unmounts on collapse
 * (the OLD behavior), reopening builds a fresh <webview> and the expando is
 * gone. If it stays mounted (the fix), the same node — expando intact —
 * comes back. We also stamp `window.__hwSession` to detect a renderer reload.
 *
 * Note: no network is needed. The <webview> host element mounts as soon as
 * `src` is set, whether or not the guest page actually loads, so example.com
 * being unreachable in CI is irrelevant to the mount-persistence check.
 */
test('preview collapse/reopen keeps the webview alive; tab close does not reload', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()

    // Session marker — wiped only by a full renderer reload.
    await page.evaluate(() => {
      ;(window as unknown as { __hwSession?: string }).__hwSession = 'S1'
    })

    // Open the preview panel (it boots collapsed on a fresh profile).
    await page.locator('button[title="Show preview panel"]').click()

    // Empty-state launcher → open an in-app Browser tab.
    await page.getByRole('button', { name: 'Browser' }).first().click()

    // Navigate so the <webview> element actually mounts (src goes '' → url).
    const addr = page.getByPlaceholder('Search Google or type a URL')
    await addr.waitFor()
    await addr.fill('https://example.com')
    await addr.press('Enter')

    // The host <webview> element should now exist.
    const webview = page.locator('webview')
    await expect(webview).toHaveCount(1)
    await expect(webview.first()).toBeAttached()

    // Stamp the live node.
    await page.evaluate(() => {
      const el = document.querySelector('webview') as (HTMLElement & { __hwProbe?: string }) | null
      if (el) el.__hwProbe = 'ALIVE'
    })

    // --- Collapse (▶) ---
    await page.locator('button[title="Collapse preview panel"]').click()
    // While collapsed the reopen affordance is shown.
    await expect(page.locator('button[title="Show preview panel"]')).toBeVisible()

    // --- Reopen (◀) ---
    await page.locator('button[title="Show preview panel"]').click()

    // The webview must still be there AND be the same node (expando intact).
    await expect(page.locator('webview')).toHaveCount(1)
    const probeAfterReopen = await page.evaluate(() => {
      const el = document.querySelector('webview') as (HTMLElement & { __hwProbe?: string }) | null
      return el?.__hwProbe ?? null
    })
    expect(probeAfterReopen, 'webview was recreated on reopen (fix regressed)').toBe('ALIVE')

    // 🔍 probe: collapse + reopen a second time — still the same node.
    await page.locator('button[title="Collapse preview panel"]').click()
    await page.locator('button[title="Show preview panel"]').click()
    const probeAfterSecond = await page.evaluate(() => {
      const el = document.querySelector('webview') as (HTMLElement & { __hwProbe?: string }) | null
      return el?.__hwProbe ?? null
    })
    expect(probeAfterSecond, 'webview recreated on 2nd collapse/reopen').toBe('ALIVE')

    // --- Close the browser tab: must not wipe the renderer ---
    // The tab strip renders a per-tab close control; "Close all" in the header
    // clears every preview tab. Use whichever is present.
    const closeAll = page.getByRole('button', { name: 'Close all' })
    if (await closeAll.count()) {
      await closeAll.first().click()
    }
    // Give any crash → render-process-gone → reload path a beat to fire.
    await page.waitForTimeout(1500)

    const sessionStillAlive = await page.evaluate(
      () => (window as unknown as { __hwSession?: string }).__hwSession ?? null,
    )
    expect(sessionStillAlive, 'renderer reloaded after closing the tab').toBe('S1')

    // Panel should now be in its empty/launcher state (tab gone), no webview.
    await expect(page.locator('webview')).toHaveCount(0)
  } finally {
    await cleanup()
  }
})
