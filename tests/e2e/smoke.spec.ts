import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'

/**
 * Smoke tests — the workspace boots, the window appears, and basic
 * structure renders. If these fail nothing else will work.
 */

test('app launches and opens a window', async () => {
  const { app, page, cleanup } = await launchApp({ skipOnboarding: true })
  try {
    // BrowserWindow exists.
    expect(app.windows().length).toBeGreaterThanOrEqual(1)
    await page.waitForLoadState('domcontentloaded')
    // The Hormesis Sigil is in the top-left of the sidebar — it
    // renders an SVG with role="img" and aria-label="HormesisWorkspace".
    // If this fails, the sidebar didn't render, which means the IPC
    // handshake to fetch the initial tab snapshot is broken.
    //
    // Assert ATTACHED, not visible: the sigil sits inside the frameless
    // titlebar's `-webkit-app-region: drag` strip, which the HEADLESS macOS CI
    // compositor reports as hidden even though it renders for real users (and
    // in headed/local runs — verified). DOM presence is what actually proves
    // the snapshot handshake + sidebar render here; the `sidebar shows PROJECTS
    // header` test below covers real pixel-visibility (it's outside the drag
    // region, so it's reliable on CI).
    await expect(
      page.getByRole('img', { name: 'HormesisWorkspace' }).first(),
    ).toBeAttached({ timeout: 10_000 })
  } finally {
    await cleanup()
  }
})

test('sidebar shows PROJECTS header', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await expect(page.locator('text=Projects').first()).toBeVisible()
  } finally {
    await cleanup()
  }
})

test('no main-process errors during boot', async () => {
  const { app, page, cleanup } = await launchApp({ skipOnboarding: true })
  const mainErrors: string[] = []
  // Main-process console.error → captured. Renderer errors are
  // captured separately below.
  app.process().stderr?.on('data', (chunk) => {
    const text = chunk.toString()
    if (/error|fatal|uncaught/i.test(text)) mainErrors.push(text)
  })
  const rendererErrors: string[] = []
  page.on('pageerror', (err) => rendererErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') rendererErrors.push(msg.text())
  })
  try {
    await page.waitForLoadState('domcontentloaded')
    // Give the renderer a beat to settle; if any errors fire during
    // initial render they'll land before this returns.
    await page.waitForTimeout(2000)
    // Surface what we caught for debugging without failing on known
    // benign things (electron-vite HMR warnings, etc.).
    const realErrors = [...mainErrors, ...rendererErrors].filter(
      (e) => !/vite|hmr|webgl/i.test(e),
    )
    expect(realErrors, `Errors during boot:\n${realErrors.join('\n---\n')}`).toEqual([])
  } finally {
    await cleanup()
  }
})
