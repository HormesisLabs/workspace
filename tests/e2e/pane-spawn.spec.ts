import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'
import { tmpdir } from 'os'
import { join } from 'path'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'

/**
 * Terminal pane lifecycle — spawn a shell, write a command, verify the
 * output appears in xterm. Touches every load-bearing layer: PTY
 * manager, IPC, xterm renderer, scrollback. Most likely to fail loudly
 * if anything regresses.
 */

const CMD = process.platform === 'darwin' ? 'Meta' : 'Control'

function makeFakeProject(): string {
  const path = join(tmpdir(), `hw-e2e-${randomBytes(4).toString('hex')}-pane`)
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'CLAUDE.md'), '# Pane test project\n', 'utf8')
  return path
}

test('⌘T spawns a shell pane and renders xterm', async () => {
  const projPath = makeFakeProject()
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    // Create a project so there's somewhere to spawn the pane.
    const projectId = await page.evaluate(
      async ({ name, path }) => {
        const d = (await window.workspace.createDomain({ name, projectPath: path })) as { id: string }
        return d.id
      },
      { name: 'PaneTest', path: projPath },
    )
    // Activate the project so its TerminalGrid mounts.
    await page.getByRole('button', { name: /PaneTest/ }).first().click()
    // Spawn a shell pane via the renderer API — bypasses the dropdown
    // UI to keep this focused on PTY lifecycle, not menu mechanics.
    await page.evaluate(
      async ({ projectId, cwd }) => {
        const sid = await window.workspace.createTerminal({ cwd, domainId: projectId, kind: 'shell' })
        const tab = (await window.workspace.tabs.add({
          sessionId: sid,
          domainId: projectId,
          cwd,
          title: 'shell-e2e',
          paneKind: 'shell',
        })) as { id: string }
        // Activate the new tab so its pane becomes visible — xterm
        // lazy-opens only on first visibility.
        await window.workspace.tabs.setActiveTab(projectId, tab.id)
      },
      { projectId, cwd: projPath },
    )
    // xterm mounts an element with the .xterm class.
    await expect(page.locator('.xterm').first()).toBeVisible({ timeout: 10_000 })
  } finally {
    await cleanup()
    rmSync(projPath, { recursive: true, force: true })
  }
})

test('typing into the pane writes back to xterm', async () => {
  const projPath = makeFakeProject()
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.evaluate(
      async ({ name, path }) => {
        await window.workspace.createDomain({ name, projectPath: path })
      },
      { name: 'TypeTest', path: projPath },
    )
    // Activating the project auto-spawns a single shell tab — use THAT
    // pane (the sole visible one) rather than creating a second tab.
    await page.getByRole('button', { name: /TypeTest/ }).first().click()
    const term = page.locator('.xterm:visible').first()
    await term.waitFor({ state: 'visible', timeout: 10_000 })
    // Wait for the shell prompt to settle before injecting input — a cold
    // login shell (rc files, prompt framework) can take >1s to be ready.
    await page.waitForTimeout(1_500)
    // Type through the real input path: focus the pane, then type. xterm's
    // onData → writeTerminal → PTY → echo round-trips back to .xterm-rows.
    // (Under automation the DOM renderer is used, so .xterm-rows holds text.)
    await term.click()
    await page.keyboard.type('echo hormesis-test-marker')
    await page.keyboard.press('Enter')
    await expect.poll(
      async () => page.locator('.xterm-rows:visible').first().innerText(),
      { timeout: 12_000, intervals: [200, 400, 800, 1200] },
    ).toMatch(/hormesis-test-marker/)
  } finally {
    await cleanup()
    rmSync(projPath, { recursive: true, force: true })
  }
})

test('right-clicking xterm shows the terminal context menu', async () => {
  const projPath = makeFakeProject()
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await page.evaluate(
      async ({ name, path }) => {
        await window.workspace.createDomain({ name, projectPath: path })
      },
      { name: 'CtxMenu', path: projPath },
    )
    // Use the auto-spawned shell pane (the sole visible one).
    await page.getByRole('button', { name: /CtxMenu/ }).first().click()
    const term = page.locator('.xterm:visible').first()
    await term.waitFor({ state: 'visible', timeout: 10_000 })
    await page.waitForTimeout(1_000)
    await term.click({ button: 'right' })
    // The menu items: Copy, Paste, Select all, Find…, Clear scrollback,
    // Reset terminal. Test against the always-present "Paste" item — its
    // accessible name is "Paste ⌘V" (label + shortcut), so don't anchor.
    await expect(page.getByRole('button', { name: /paste/i }).first()).toBeVisible({ timeout: 5_000 })
    await page.keyboard.press('Escape')
  } finally {
    await cleanup()
    rmSync(projPath, { recursive: true, force: true })
  }
})
