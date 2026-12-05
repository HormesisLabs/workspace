import { FEATURES } from '../../shared/feature-flags'
import { act, render } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hermeticEnv } from '../../shared/hermetic-env'
import { DOCK_FIT, HomeDockHeader, dockHeaderFit } from './HomeDockHeader'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import type { LeafNode } from '../../shared/splitTree'

/**
 * 280-r3 (verifier F2): the dock's spelled-out "Claude"/"Codex" label is the FIRST thing the header gives up — before the
 * Follow-ups toggle folds and long before the name wraps (223-r2: the name is never cut and wraps last). The real header
 * markup, laid out in headless Chromium with the app's CSS, decided by the real `dockHeaderFit` (run there as is).
 */
const chromium = (() => {
  for (const root of [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]) {
    if (!root || !existsSync(root)) continue
    for (const dir of readdirSync(root).filter(d => d.startsWith('chromium_headless_shell-')).sort().reverse())
      for (const p of readdirSync(join(root, dir)).filter(d => d.startsWith('chrome-headless-shell'))) { const bin = join(root, dir, p, 'chrome-headless-shell'); if (existsSync(bin)) return bin }
  }
  return null
})()
const allCss = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? allCss(join(dir, e.name)) : e.name.endsWith('.css') && e.name !== 'index.css' ? [join(dir, e.name)] : [])

// 359 N1: the header gained the 22 px "full view" button, so the name that sits in the label-only band at 640 px is ~30 px
// shorter than it was ('round three' → 'round 3'); the shedding order under test is unchanged.
const LONG = 'Leo E. — Verifier · provider icons, round 3'
const leaf = (id: string): LeafNode => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude' } as LeafNode)
const tab = (id: string, title: string): TerminalTab => ({ id, domainId: 'hw', cwd: '/w', title, tree: leaf(`${id}p`), activePaneId: `${id}p` })

async function headerMarkup(name: string): Promise<string> {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  ;(window as unknown as { workspace: unknown }).workspace = { tabs: { renamePane: vi.fn() }, settings: { get: vi.fn(async () => ({ ui: {} })), setUi: vi.fn() } }
  useTerminalStore.getState().hydrate({ tabs: { t1: tab('t1', name) }, tabsByDomain: { hw: ['t1'] }, activeTabByDomain: {} })
  const r = render(<HomeDockHeader terminal={{ tabId: 't1', paneId: 't1p', title: name }} />)
  await act(async () => { await new Promise(res => setTimeout(res, 50)) })
  const html = r.container.innerHTML; r.unmount(); return html
}

type Got = { width: number; labelShed: boolean; folded: boolean; wrap: boolean; nameLines: number; labelShown: boolean; labelLines: number; scrollWidth: number; clientWidth: number }

describe.skipIf(!chromium)('dock header: the provider label sheds first (280-r3, Chromium)', () => {
  it('fits a long name at 280 px and keeps one line at 640/900 px with the selected marks', async () => {
    const html = await headerMarkup(LONG)
    if (FEATURES.officialProviderMarks) {
      expect(html).toContain('data-official')
      expect(html).not.toContain('data-provider-label')
    } else expect(html, 'the header carries the glyph-state label').toContain('data-provider-label="claude"')
    const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
    const theme = (await postcss([tailwind({ content: [{ raw: html }] } as never)]).process(readFileSync('src/renderer/index.css', 'utf8'), { from: undefined })).css
    const own = allCss('src/renderer').map(f => readFileSync(f, 'utf8')).join('\n')
    const page = `<!doctype html><html data-theme="dark"><head><style>${theme}\n${own}</style></head><body style="margin:0;font-family:-apple-system,system-ui,sans-serif"><div id="host">${html}</div></body></html>`
    const script = `import { chromium } from '@playwright/test'
      let input = ''; for await (const c of process.stdin) input += c
      const { page: html, exe, fit, k, widths } = JSON.parse(input), out = []
      const browser = await chromium.launch({ executablePath: exe })
      try { const p = await browser.newPage()
        for (const width of widths) {
          await p.setViewportSize({ width, height: 120 }); await p.setContent(html)
          await p.addScriptTag({ content: 'var __name = (f) => f; window.dockHeaderFit = ' + fit })
          out.push(await p.evaluate(({ width, k }) => {
            document.getElementById('host').style.width = width + 'px'
            const h = document.querySelector('header'), ctx = document.createElement('canvas').getContext('2d')
            const measure = (el) => { ctx.font = getComputedStyle(el).font; return ctx.measureText(el.textContent || '').width }
            const d = window.dockHeaderFit(h, k, measure)
            for (const [a, on] of [['data-label-shed', d.labelShed], ['data-followups-folded', d.folded], ['data-name-wrap', d.wrap]]) on ? h.setAttribute(a, '') : h.removeAttribute(a)
            const lines = (el) => { if (!el || !el.getClientRects().length) return 0; const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].map(x => Math.round(x.top))).size }
            const label = h.querySelector('[data-provider-label]'), text = h.querySelector('.home-dock-name-text')
            return { width, ...d, nameLines: lines(text), labelShown: !!label && label.getClientRects().length > 0, labelLines: lines(label), scrollWidth: h.scrollWidth, clientWidth: h.clientWidth }
          }, { width, k }))
        }
      } finally { await browser.close() }
      console.log(JSON.stringify(out))`
    const got = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      input: JSON.stringify({ page, exe: chromium, fit: dockHeaderFit.toString(), k: DOCK_FIT, widths: [280, 640, 900] }), encoding: 'utf8', timeout: 60_000, env: hermeticEnv(process.env) })) as Got[]
    console.info('DOCK280 ' + JSON.stringify(got))
    const [at280, at640, at900] = got
    // The narrow dock keeps the full name by wrapping after the toggle folds; it never overflows horizontally.
    expect(at280.wrap).toBe(true)
    expect(at280.folded).toBe(true)
    expect(at280.nameLines).toBeGreaterThan(1)
    for (const row of got) expect(row.scrollWidth, `${row.width} px: header fits`).toBeLessThanOrEqual(row.clientWidth)
    // 640: the label alone tips the row over — it is shed, nothing else gives way, and the name stays on one line.
    // What the founder sees first: nothing but the label gave way…
    expect(at640.wrap, '640 px: the name is not set to wrap').toBe(false)
    expect(at640.nameLines, '640 px: the name is on one line').toBe(1)
    expect(at640.folded, '640 px: the Follow-ups toggle is NOT folded (the label went first)').toBe(false)
    // …because the label went.
    expect(at640.labelShed, '640 px: only the neutral mode has a label to shed').toBe(!FEATURES.officialProviderMarks)
    expect(at640.labelShown, '640 px: the label is hidden').toBe(false)
    // 900: room for everything — the label shows, on one line, and so does the name.
    expect(at900.labelShed, '900 px: the label is kept').toBe(false)
    expect(at900.labelShown, '900 px: neutral mode shows its label').toBe(!FEATURES.officialProviderMarks)
    expect(at900.labelLines, '900 px: the neutral label uses one line, the official mark has none').toBe(FEATURES.officialProviderMarks ? 0 : 1)
    expect(at900.nameLines, '900 px: the name is on one line').toBe(1)
  }, 90_000)
})
