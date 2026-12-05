import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'
import { tmpdir } from 'os'
import { join } from 'path'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'

/**
 * Per-project Settings overlay — the General / Behavior / Remote
 * tabbed dialog reachable from the project right-click menu.
 *
 * Skips: filesystem dialog interaction for icon/folder picking (not
 * automatable). We exercise the tabs, the persistence of edits to the
 * existing fields, and the live SSH-command preview in the Remote tab.
 */

function makeFakeProject(label: string): string {
  const p = join(tmpdir(), `hw-e2e-projset-${randomBytes(4).toString('hex')}-${label}`)
  mkdirSync(p, { recursive: true })
  writeFileSync(join(p, 'CLAUDE.md'), `# ${label}\n`, 'utf8')
  return p
}

async function createProject(
  page: import('@playwright/test').Page,
  name: string,
  path: string,
): Promise<string> {
  return page.evaluate(
    async ({ name, projectPath }) => {
      const d = (await window.workspace.createDomain({ name, projectPath })) as { id: string }
      return d.id
    },
    { name, projectPath: path },
  )
}

async function openProjectSettings(
  page: import('@playwright/test').Page,
  projectName: string | RegExp,
): Promise<void> {
  await page.getByRole('button', { name: projectName }).first().click({ button: 'right' })
  await page.getByRole('button', { name: /project settings/i }).first().click()
  await expect(page.locator(`text=${typeof projectName === 'string' ? projectName : 'settings'}`).first()).toBeVisible({
    timeout: 5_000,
  })
}

test('Project Settings overlay opens with three tabs', async () => {
  const path = makeFakeProject('alpha')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await createProject(page, 'AlphaSettings', path)
    await openProjectSettings(page, /AlphaSettings/)
    // Three tabs.
    for (const tab of ['general', 'behavior', 'remote']) {
      await expect(page.getByRole('button', { name: new RegExp(`^${tab}$`, 'i') }).first()).toBeVisible()
    }
  } finally {
    await cleanup()
    rmSync(path, { recursive: true, force: true })
  }
})

test('description edit persists across overlay close+reopen', async () => {
  const path = makeFakeProject('beta')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await createProject(page, 'BetaSettings', path)
    await openProjectSettings(page, /BetaSettings/)
    const desc = page.getByRole('textbox').nth(2)  // 0: name, 1: folder (readonly), 2: description
    await desc.fill('A test description for Beta')
    await desc.blur()
    // Close + reopen.
    await page.keyboard.press('Escape')
    await openProjectSettings(page, /BetaSettings/)
    await expect(page.getByRole('textbox').nth(2)).toHaveValue('A test description for Beta')
  } finally {
    await cleanup()
    rmSync(path, { recursive: true, force: true })
  }
})

test('Behavior tab: default pane kind toggles persist', async () => {
  const path = makeFakeProject('gamma')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    const id = await createProject(page, 'GammaSettings', path)
    await openProjectSettings(page, /GammaSettings/)
    await page.getByRole('button', { name: /^behavior$/i }).first().click()
    await page.getByRole('button', { name: /^claude$/i }).first().click()
    // Verify by re-reading the domain via the API.
    const updated = await page.evaluate(async (id) => {
      const all = (await window.workspace.listDomains()) as Array<{
        id: string
        defaultPaneKind: string | null
      }>
      return all.find((d) => d.id === id)?.defaultPaneKind
    }, id)
    expect(updated).toBe('claude')
  } finally {
    await cleanup()
    rmSync(path, { recursive: true, force: true })
  }
})

test('Remote tab: SSH command preview updates as the user types', async () => {
  const path = makeFakeProject('delta')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await createProject(page, 'DeltaSettings', path)
    await openProjectSettings(page, /DeltaSettings/)
    await page.getByRole('button', { name: /^remote$/i }).first().click()
    const sshInput = page.getByPlaceholder(/user@host/i).first()
    await sshInput.fill('root@example.com')
    await sshInput.blur()
    // The preview block renders the ssh command. Just check the host
    // appears somewhere in the preview area.
    await expect(page.locator('text=/root@example\\.com/').first()).toBeVisible({ timeout: 3_000 })
    // Now add a tmux session.
    const tmuxInput = page.getByPlaceholder(/enkidu/i).first()
    await tmuxInput.fill('myproject')
    await tmuxInput.blur()
    // Preview should now reference tmux attach.
    await expect(page.locator('text=/tmux attach -t myproject/').first()).toBeVisible({
      timeout: 3_000,
    })
  } finally {
    await cleanup()
    rmSync(path, { recursive: true, force: true })
  }
})

test('Behavior: Mute toasts toggle commits via updateDomain', async () => {
  const path = makeFakeProject('epsilon')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    const id = await createProject(page, 'EpsilonSettings', path)
    await openProjectSettings(page, /EpsilonSettings/)
    await page.getByRole('button', { name: /^behavior$/i }).first().click()
    // The toggle is the sole control inside its <label> Field, so its
    // accessible NAME is the field label ("Mute toasts from this
    // project") — not the visible "Unmuted"/"Muted" text. Match the name.
    const toggle = page.getByRole('button', { name: /mute toasts/i }).first()
    await toggle.waitFor({ state: 'visible', timeout: 5_000 })
    await toggle.click()
    const muted = await page.evaluate(async (id) => {
      const all = (await window.workspace.listDomains()) as Array<{
        id: string
        muteToasts: boolean
      }>
      return all.find((d) => d.id === id)?.muteToasts
    }, id)
    expect(muted).toBe(true)
  } finally {
    await cleanup()
    rmSync(path, { recursive: true, force: true })
  }
})
