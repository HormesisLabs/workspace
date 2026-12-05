import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'
import { tmpdir } from 'os'
import { join } from 'path'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'

/**
 * Tab GROUPS in the horizontal strip.
 *
 * The sidebar tree and the strip render the same groups, and for a while only
 * the sidebar drew them — the strip showed a group's tabs flat, with no header,
 * so a project with an open group looked ungrouped up top. These cover the
 * strip half: header present, collapse folds the run, and the collapse doesn't
 * hide the tab you're actually looking at.
 *
 * GROUPS IN THE STRIP ARE OPT-IN (`ui.showGroupsInTabStrip`, default OFF —
 * see settings.ts for why it is a setting rather than a verdict). Every test
 * here turns it on first; without that the strip renders the flat list and
 * none of these headers exist, which is the correct default behaviour, not a
 * failure.
 */

/** Flip the setting on and wait for the strip to repaint. The setter
 *  dispatches the same event the live hook listens to, so no reload. */
async function enableGroupsInStrip(page: Awaited<ReturnType<typeof launchApp>>['page']) {
  await page.evaluate(async () => {
    await (window as unknown as {
      workspace: { settings: { setUi: (p: Record<string, unknown>) => Promise<unknown> } }
    }).workspace.settings.setUi({ showGroupsInTabStrip: true })
    window.dispatchEvent(
      new CustomEvent('workspace-show-groups-in-strip-changed', { detail: { on: true } }),
    )
  })
}

function makeProject(label: string): string {
  const p = join(tmpdir(), `hw-e2e-groups-${randomBytes(4).toString('hex')}-${label}`)
  mkdirSync(p, { recursive: true })
  writeFileSync(join(p, 'CLAUDE.md'), `# ${label}\n`, 'utf8')
  return p
}

/** Create a project with `count` shell tabs, all assigned to `group`, and
 *  activate it. Returns the tab ids in order. */
async function projectWithGroup(
  page: import('@playwright/test').Page,
  name: string,
  projectPath: string,
  group: string,
  count: number,
): Promise<string[]> {
  const { projectId, ids } = await page.evaluate(
    async ({ name, projectPath, group, count }) => {
      const d = (await window.workspace.createDomain({ name, projectPath })) as { id: string }
      const ids: string[] = []
      for (let i = 0; i < count; i++) {
        const tabId = crypto.randomUUID()
        await window.workspace.tabs.add({
          tabId,
          paneId: crypto.randomUUID(),
          sessionId: crypto.randomUUID(),
          domainId: d.id,
          cwd: projectPath,
          title: `Research task ${i + 1}`,
          paneKind: 'shell',
        })
        ids.push(tabId)
      }
      for (const id of ids) await window.workspace.tabs.setGroup(id, group)
      await window.workspace.tabs.setActiveTab(d.id, ids[0])
      return { projectId: d.id, ids }
    },
    { name, projectPath, group, count },
  )
  // Focus the project so its strip is the one on screen.
  await page.getByRole('button', { name: new RegExp(name) }).first().click()
  await page.getByRole('tab').first().waitFor({ timeout: 10_000 })
  expect(projectId).toBeTruthy()
  return ids
}

test('the strip draws a header for a group the sidebar shows', async () => {
  const path = makeProject('strip')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await enableGroupsInStrip(page)
    await projectWithGroup(page, 'GroupProj', path, 'Bug research', 3)

    // The group header is a button in the strip carrying the group name and
    // its member count in the tooltip. Scope to the strip (role=tab's parent
    // region) by looking for the collapse affordance's title text.
    const header = page.getByRole('button', { name: /Bug research/ }).filter({
      has: page.locator('svg'),
    })
    await expect(header.first()).toBeVisible({ timeout: 10_000 })

    // All three members are on screen while the group is expanded.
    await expect(page.getByRole('tab')).toHaveCount(3, { timeout: 5_000 })

    await page.screenshot({ path: 'tests/.tmp/group-strip-expanded.png' })
  } finally {
    await cleanup()
    rmSync(path, { recursive: true, force: true })
  }
})

test('collapsing a group folds its tabs but keeps the active one visible', async () => {
  const path = makeProject('collapse')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await enableGroupsInStrip(page)
    const ids = await projectWithGroup(page, 'CollapseProj', path, 'Bug research', 3)
    await expect(page.getByRole('tab')).toHaveCount(3, { timeout: 10_000 })

    // Select the LAST member, then collapse. The active tab must survive the
    // fold — otherwise the strip shows nothing selected while that tab's pane
    // fills the window.
    await page.getByRole('tab').nth(2).click()
    await expect(page.getByRole('tab').nth(2)).toHaveAttribute('aria-selected', 'true')

    const header = page
      .getByRole('button', { name: /Bug research/ })
      .filter({ has: page.locator('svg') })
      .first()
    await header.click()

    // Folded down to just the active member.
    await expect(page.getByRole('tab')).toHaveCount(1, { timeout: 5_000 })
    await expect(page.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true')
    const stillActive = await page.evaluate(
      async (id) => ((await window.workspace.tabs.get(id)) as { id: string } | null)?.id,
      ids[2],
    )
    expect(stillActive).toBe(ids[2])

    await page.screenshot({ path: 'tests/.tmp/group-strip-collapsed.png' })

    // Expanding brings the run back.
    await header.click()
    await expect(page.getByRole('tab')).toHaveCount(3, { timeout: 5_000 })
  } finally {
    await cleanup()
    rmSync(path, { recursive: true, force: true })
  }
})
