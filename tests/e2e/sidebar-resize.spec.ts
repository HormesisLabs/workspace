import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'

/**
 * Sidebar width, and specifically its ceiling.
 *
 * The cap was a flat 480px, which on a wide window is narrower than a project
 * tree with nested folders needs — long names truncated with room to spare on
 * either side of the app. It is now 720, yielding to 60% of the window so the
 * sidebar can never squeeze the panes it exists to navigate.
 *
 * Dragging is a real mouse drag rather than a store poke, because the clamp
 * lives in the drag handler — asserting on state would skip the thing that
 * was wrong.
 */

/** The resize handle sits in a 6px column immediately right of the aside. */
const HANDLE = '[title="Drag to resize · double-click to reset"]'

type Page = Awaited<ReturnType<typeof launchApp>>['page']

async function sidebarWidth(page: Page): Promise<number> {
  return page.evaluate(() => document.querySelector('aside')?.getBoundingClientRect().width ?? -1)
}

/**
 * Resize and WAIT for it to land. On Electron `setViewportSize` resolves
 * before the renderer sees the new size, so measuring the drag handle right
 * after it reads a stale box and the drag starts from the wrong x — which
 * shows up only under parallel workers, as a flake.
 */
async function resizeTo(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height })
  await expect.poll(() => page.evaluate(() => window.innerWidth), { timeout: 5_000 }).toBe(width)
}

/** Drag the divider to an absolute x, whatever the sidebar currently is. */
async function dragHandleTo(page: Page, x: number): Promise<void> {
  const box = await page.locator(HANDLE).first().boundingBox()
  expect(box).not.toBeNull()
  const y = box!.y + box!.height / 2
  await page.mouse.move(box!.x + box!.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(x, y, { steps: 12 })
  await page.mouse.up()
}

test('the sidebar drags past the old 480px ceiling', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    // A window wide enough that the 60% rule isn't what's binding.
    await resizeTo(page, 1600, 900)
    // Well past both the old cap and the new one, so the clamp is what stops it.
    await dragHandleTo(page, 1000)

    const width = await sidebarWidth(page)
    expect(width).toBeGreaterThan(480)
    expect(width).toBeLessThanOrEqual(720)
  } finally {
    await cleanup()
  }
})

test('a narrow window pulls an over-wide sidebar back with it', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await resizeTo(page, 1600, 900)
    await dragHandleTo(page, 1000)
    expect(await sidebarWidth(page)).toBeGreaterThan(480)

    // Shrink the window: 60% of 800 is 480, so the sidebar must give way
    // rather than stranding the panes it navigates.
    await resizeTo(page, 800, 900)
    await expect
      .poll(() => sidebarWidth(page), { timeout: 5_000 })
      .toBeLessThanOrEqual(480)
  } finally {
    await cleanup()
  }
})
