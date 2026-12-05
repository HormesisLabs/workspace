import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'
import { tmpdir } from 'os'
import { join } from 'path'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'

/**
 * External terminal launcher — right-click → "Open in Terminal". On
 * macOS this spawns `open -a iTerm` or `open -a Terminal` against the
 * project's cwd. We can't assert "iTerm opens" in CI, but we can:
 *   - verify the menu item exists and is enabled when the project
 *     has a projectPath
 *   - verify clicking it invokes the IPC and the IPC handler returns
 *     { ok: true, used: 'iTerm' | 'Terminal' | ... }
 */

function makeProject(): string {
  const p = join(tmpdir(), `hw-e2e-ext-term-${randomBytes(4).toString('hex')}`)
  mkdirSync(p, { recursive: true })
  writeFileSync(join(p, 'CLAUDE.md'), '# Ext term test\n', 'utf8')
  return p
}

test('right-click → Open in Terminal is present and enabled with a projectPath', async () => {
  const path = makeProject()
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.evaluate(
      async ({ name, p }) => {
        await window.workspace.createDomain({ name, projectPath: p })
      },
      { name: 'ExtTermProj', p: path },
    )
    const row = page.getByRole('button', { name: /ExtTermProj/ }).first()
    await expect(row).toBeVisible({ timeout: 5_000 })
    await row.click({ button: 'right' })
    const item = page.getByRole('button', { name: /^open in terminal$/i }).first()
    await expect(item).toBeVisible({ timeout: 3_000 })
    await expect(item).toBeEnabled()
    await page.keyboard.press('Escape')
  } finally {
    await cleanup()
    rmSync(path, { recursive: true, force: true })
  }
})

test('IPC handler returns ok and the used terminal name on macOS', async () => {
  // Skip on CI Linux without a terminal emulator — the handler iterates
  // candidates and returns ok=false if none are present.
  test.skip(process.platform === 'linux', 'Linux CI may not have a terminal emulator installed')

  const path = makeProject()
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    const r = await page.evaluate(async (cwd) => {
      return await window.workspace.openExternalTerminal(cwd)
    }, path)
    expect(r.ok).toBe(true)
    expect(typeof r.used).toBe('string')
  } finally {
    await cleanup()
    rmSync(path, { recursive: true, force: true })
  }
})

test('IPC handler returns ok:false for a missing cwd', async () => {
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    const r = await page.evaluate(async () => {
      return await window.workspace.openExternalTerminal('/no/such/dir/anywhere')
    })
    expect(r.ok).toBe(false)
    expect(r.error).toBeTruthy()
  } finally {
    await cleanup()
  }
})
