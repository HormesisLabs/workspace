import { test, expect } from '@playwright/test'
import { launchApp } from './helpers'
import { tmpdir } from 'os'
import { join } from 'path'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { randomBytes } from 'crypto'

/**
 * Window-drag surface guard — GEOMETRY half. See src/renderer/drag-region.test.ts
 * for the source-text half and for why it alone was not enough.
 *
 * #105 was two complaints — "the edge above the tabs is too thin" and "there is
 * a dead zone right of the title" — and neither was visible in the markup. Every
 * control involved was correctly sized and correctly opted out. What went wrong
 * was what was LEFT: 3.5px of drag above the tab chips, and a sidebar resize
 * handle that ran to the top of the window and took the 6px immediately right
 * of the title. You cannot read either fact; you have to measure it.
 *
 * So this spec launches the app and asks the only question that matters: after
 * every control, handle and overlay has taken its box, is there anywhere left
 * that a person can grab without aiming? It computes the effective app-region
 * geometrically — nearest-ancestor-with-a-value wins, which is how Chromium
 * composites the draggable region — rather than by hit-testing, because a
 * `pointer-events: none` box still subtracts and `elementFromPoint` cannot see it.
 */

const GRAB_MIN = 44

function makeFakeProject(suffix: string): string {
  const path = join(tmpdir(), `hw-e2e-${randomBytes(4).toString('hex')}-${suffix}`)
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'CLAUDE.md'), '# drag region guard\n', 'utf8')
  return path
}

interface BandReport {
  runs: [number, number][]
  dead: { from: number; to: number; desc: string }[]
  longest: number
}

/**
 * Returns, for a horizontal band, the contiguous runs of draggable pixels —
 * the thing a hand actually aims at — plus who owns each dead stretch.
 *
 * Runs inside the page. Effective app-region is the nearest ancestor that sets
 * one (deepest box wins), which is how Chromium builds the draggable region.
 */
async function probe(
  page: import('@playwright/test').Page,
  band: { y: number; x0: number; x1: number },
): Promise<BandReport> {
  return page.evaluate(({ y, x0, x1 }) => {
    interface Box {
      v: string
      r: { left: number; right: number; top: number; bottom: number }
      depth: number
      el: Element
    }
    const boxes: Box[] = []
    for (const el of Array.from(document.querySelectorAll('*'))) {
      const v = getComputedStyle(el).getPropertyValue('-webkit-app-region').trim()
      if (v !== 'drag' && v !== 'no-drag') continue
      const b = el.getBoundingClientRect()
      let depth = 0
      const r = { left: b.left, right: b.right, top: b.top, bottom: b.bottom }
      // Clip to every scrolling/overflow ancestor. The drag region is built at
      // PAINT time, so a tab scrolled out of the strip contributes nothing —
      // but its getBoundingClientRect still reports where it would have been.
      // Without this the eighteenth tab "covers" the grab gutter on paper.
      for (let p: Element | null = el; p; p = p.parentElement) {
        depth++
        if (p === el) continue
        const cs = getComputedStyle(p)
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
        const pr = p.getBoundingClientRect()
        r.left = Math.max(r.left, pr.left)
        r.right = Math.min(r.right, pr.right)
        r.top = Math.max(r.top, pr.top)
        r.bottom = Math.min(r.bottom, pr.bottom)
      }
      if (r.right <= r.left || r.bottom <= r.top) continue
      boxes.push({ v, r, depth, el })
    }
    const at = (x: number) => {
      let best: (typeof boxes)[number] | null = null
      for (const b of boxes) {
        if (x < b.r.left || x >= b.r.right || y < b.r.top || y >= b.r.bottom) continue
        if (!best || b.depth > best.depth) best = b
      }
      return best
    }
    const runs: [number, number][] = []
    let start: number | null = null
    const dead: { from: number; to: number; desc: string }[] = []
    for (let x = Math.ceil(x0); x < Math.floor(x1); x++) {
      const hit = at(x)
      if (hit && hit.v === 'drag') {
        if (start === null) start = x
        continue
      }
      if (start !== null) {
        runs.push([start, x])
        start = null
      }
      const el = hit ? hit.el : document.body
      const cls =
        typeof el.className === 'string' ? el.className.split(/\s+/).slice(0, 3).join('.') : ''
      const role = el.getAttribute('role')
      const desc = `${el.tagName.toLowerCase()}${role ? `[role=${role}]` : ''}.${cls}`
      const last = dead[dead.length - 1]
      if (last && last.desc === desc && last.to === x) last.to = x + 1
      else dead.push({ from: x, to: x + 1, desc })
    }
    if (start !== null) runs.push([start, Math.floor(x1)])
    return { runs, dead, longest: runs.reduce((m, r) => Math.max(m, r[1] - r[0]), 0) }
  }, band)
}

function explain(r: { dead: { from: number; to: number; desc: string }[]; longest: number }) {
  return `longest draggable run ${r.longest}px; dead: ${r.dead
    .map((d) => `${d.from}..${d.to} (${d.to - d.from}px) ${d.desc}`)
    .join(' | ')}`
}

async function seed(page: import('@playwright/test').Page, projPath: string, tabs: number) {
  const projectId = await page.evaluate(
    async ({ name, path }) => {
      const d = (await window.workspace.createDomain({ name, projectPath: path })) as { id: string }
      return d.id
    },
    { name: 'DragGuard', path: projPath },
  )
  await page.getByRole('button', { name: /DragGuard/ }).first().click()
  await page.evaluate(
    async ({ projectId, cwd, n }) => {
      for (let i = 0; i < n; i++) {
        const sid = await window.workspace.createTerminal({ cwd, domainId: projectId, kind: 'shell' })
        const tab = (await window.workspace.tabs.add({
          sessionId: sid,
          domainId: projectId,
          cwd,
          title: `a-fairly-long-pane-title-${i}`,
          paneKind: 'shell',
        })) as { id: string }
        await window.workspace.tabs.setActiveTab(projectId, tab.id)
      }
    },
    { projectId, cwd: projPath, n: tabs },
  )
  await page.locator('.xterm').first().waitFor({ timeout: 15_000 })
  await page.waitForTimeout(800)
}

test('a saturated tab strip still has somewhere to grab', async () => {
  // The #105 condition: enough tabs that the strip scrolls. Before the fix the
  // whole strip was chips and the only drag left was 2px between them.
  const projPath = makeFakeProject('sat')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await seed(page, projPath, 18)

    const strip = await page.evaluate(() => {
      const r = document.querySelector('main .draggable-region')!.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }
    })
    // Sampled at the chips' mid-height: the worst case, where every chip and
    // every trailing control is in the way.
    const mid = await probe(page, {
      y: (strip.top + strip.bottom) / 2,
      x0: strip.left,
      x1: strip.right,
    })
    expect(mid.longest, `tab strip mid-height — ${explain(mid)}`).toBeGreaterThanOrEqual(GRAB_MIN)

    // And it must be a stable place, not a gap that moves when tabs scroll.
    const gutter = page.locator('[data-drag-gutter]')
    await expect(gutter).toHaveCount(1)
    const box = (await gutter.boundingBox())!
    expect(box.width).toBeGreaterThanOrEqual(GRAB_MIN - 4)
  } finally {
    await cleanup()
    rmSync(projPath, { recursive: true, force: true })
  }
})

test('the window top edge is draggable across the whole chrome', async () => {
  // The founder's gesture: grab the top of the window and move it. Every x
  // along the top edge that is not a real control must be draggable — which is
  // where the sidebar resize handle was caught claiming the 6px right of the
  // title, and where any future full-height overlay would be caught too.
  const projPath = makeFakeProject('top')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await seed(page, projPath, 6)

    // Skip the outermost column on each side: that belongs to the OS window
    // frame (resize), not to us, on every platform this ships on.
    const width = await page.evaluate(() => window.innerWidth)
    const top = await probe(page, { y: 2, x0: 1, x1: width - 1 })
    // A single control may legitimately interrupt the top edge, but nothing
    // should carve it into confetti, and the dead pixels must belong to
    // controls rather than to layout scaffolding.
    const scaffolding = top.dead.filter(
      (d) => !/^(button|a|input)/.test(d.desc) && !/\[role=(button|tab|menuitem)\]/.test(d.desc),
    )
    expect(
      scaffolding,
      `non-control element owns pixels on the window's top edge — ${explain(top)}`,
    ).toEqual([])
  } finally {
    await cleanup()
    rmSync(projPath, { recursive: true, force: true })
  }
})

test('the band beside the app title is grabbable', async () => {
  // "A dead zone just right of the Hormesis Workspace title." Measured at the
  // title's own mid-height, from where the title ends to where the tab strip
  // begins: before the fix that run was 43px wide with 35px dead.
  const projPath = makeFakeProject('title')
  const { page, cleanup, waitForReady } = await launchApp({ skipOnboarding: true })
  try {
    await waitForReady()
    await seed(page, projPath, 6)

    const geo = await page.evaluate(() => {
      const header = document.querySelector('aside .draggable-region')!
      const title = Array.from(header.querySelectorAll('span')).find((s) =>
        s.textContent?.includes('Hormesis Workspace'),
      )!
      const t = title.getBoundingClientRect()
      const strip = document.querySelector('main .draggable-region')!.getBoundingClientRect()
      return { titleRight: t.right, midY: (t.top + t.bottom) / 2, stripLeft: strip.left }
    })

    const band = await probe(page, { y: geo.midY, x0: geo.titleRight, x1: geo.stripLeft })

    // The sidebar's collapse button legitimately sits in this band and is
    // legitimately no-drag — you are allowed to put a control beside the title.
    // What you are NOT allowed to do is put anything else there. The 6px resize
    // handle and the 1px sidebar border that made up the rest of the reported
    // dead zone were both scaffolding, invisible and unclickable, and both are
    // caught here.
    const notAControl = band.dead.filter(
      (d) => !/^(button|a|input)/.test(d.desc) && !/\[role=(button|tab|menuitem)\]/.test(d.desc),
    )
    expect(
      notAControl,
      `dead pixels beside the title that are not a control — ${explain(band)}`,
    ).toEqual([])

    // And what is left has to be one unbroken piece running into the tab strip,
    // not slivers on either side of a control.
    const tail = band.runs[band.runs.length - 1]
    expect(tail, `no draggable run between the title and the tab strip — ${explain(band)}`).toBeTruthy()
    expect(
      Math.round(tail[1]),
      `the drag beside the title does not reach the tab strip — ${explain(band)}`,
    ).toBeGreaterThanOrEqual(Math.floor(geo.stripLeft))
  } finally {
    await cleanup()
    rmSync(projPath, { recursive: true, force: true })
  }
})
