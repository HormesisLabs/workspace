/** 447 (founder, 20 Oct, release307: "None of the layout options work"; then "We should be able to easily access this").
 *  The REAL map — HomeActivityMap with its toolbar, Layout menu, right-click menu and useHomeLayout — bundled for headless
 *  Chromium with 7 projects, public and founder builds (founderTools, officialProviderMarks, agentGraphs), driven with the
 *  mouse and keyboard as a person does. On release307 a map under ~800 px folded Layout into "⋯" and every item vanished
 *  under the press (A); now Layout stays inline down to a 640 px map (B), still works when a 330 px map folds it (A), opens
 *  with ⇧⌘L (C) and is in the right-click menu on empty map space (D). Every item must answer: a notice or the Undo toast. */
import { describe, expect, it } from 'vitest'
import { build, type Plugin } from 'esbuild'
import { readFileSync } from 'node:fs'
import { appCss, chromiumBinary, inChromium } from './home/chromium-page.testutil'

const ENTRY = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { HomeActivityMap } from './HomeActivityMap'
const missing = new Set()
const stub = (path, real) => new Proxy(real, { get(t, p) {
  if (p in t) { const v = t[p]; return v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype ? stub(path + String(p) + '.', v) : v }
  if (typeof p === 'symbol' || p === 'then' || p === 'toJSON' || String(p).startsWith('__')) return undefined
  if (/^on[A-Z]/.test(String(p))) return () => () => {}
  const fn = async () => { missing.add(path + String(p)); return undefined }
  return new Proxy(fn, { get: (f, q) => q in f ? f[q] : (typeof q === 'symbol' || q === 'then') ? undefined : stub(path + String(p) + '.', {})[q] })
} })
window.workspace = stub('workspace.', { tabs: { snapshot: async () => ({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} }), get: async () => null } })
const NAMES = { hw: 'HormesisWorkspace', bb: 'BirdBite', rs: 'Roboshop', lr: 'LogRaven', hl: 'HormesisLabs', do: 'DomOrbit', sq: 'Sidequest' }
const a = (paneId, projectId, group, extra = {}) => ({ paneId, sessionId: 's-' + paneId, tabId: 't-' + paneId, title: paneId, projectId, projectName: NAMES[projectId], group, state: 'working', ...extra })
const lead = (paneId, projectId) => a(paneId, projectId, 'Lead', { agentIdentity: { name: paneId, role: 'Lead', source: 'user' } })
const many = (n, prefix, projectId, group) => Array.from({ length: n }, (_, i) => a(prefix + '-' + (i + 1), projectId, group))
const FLEET = [lead('hw-pm', 'hw'), ...many(5, 'hw-fe', 'hw', 'Frontend'), ...many(3, 'hw-ts', 'hw', 'Testing'), ...many(2, 'hw-mk', 'hw', 'Marketing'), ...many(3, 'hw-be', 'hw', 'Backend'), ...many(1, 'hw-ds', 'hw', 'Design'),
  lead('bb-lead', 'bb'), ...many(2, 'bb-be', 'bb', 'Backend'), ...many(1, 'bb-fe', 'bb', 'Frontend'), lead('rs-lead', 'rs'), ...many(3, 'rs-mk', 'rs', 'Marketing'),
  lead('lr-lead', 'lr'), ...many(2, 'lr-be', 'lr', 'Backend'), lead('hl-lead', 'hl'), ...many(1, 'hl-dc', 'hl', 'Docs'), ...many(2, 'do-be', 'do', 'Backend'), lead('sq-lead', 'sq')]
const noop = () => {}
createRoot(document.getElementById('root')).render(React.createElement(HomeActivityMap, { agents: FLEET, foldedAgents: [], runs: [], receipts: [], query: '', now: Date.now(), onAgent: noop, onRun: noop, onInspect: noop }))
`
/** The founder build flips three flags in src/shared/feature-flags.ts (founder-build.mjs); the bundle does the same. */
const founderFlags: Plugin = { name: 'founder-flags', setup(b) {
  b.onLoad({ filter: /shared[\\/]feature-flags\.ts$/ }, args => ({ loader: 'ts', contents: readFileSync(args.path, 'utf8').replace(/^(\s*(?:founderTools|officialProviderMarks|agentGraphs):\s*)false,/gm, '$1true,') }))
} }
async function bundle(founder: boolean): Promise<string> {
  const built = await build({ stdin: { contents: ENTRY, resolveDir: __dirname, loader: 'tsx', sourcefile: 'layout-447-entry.tsx' }, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic',
    loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl' }, plugins: founder ? [founderFlags] : [],
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': JSON.stringify({ MODE: 'production', DEV: false, PROD: true, SSR: false, BASE_URL: '/' }) } })
  return built.outputFiles[0].text
}


/** One page per scenario: how Layout is reached, at what map width, and which item. */
type Scenario = { width: number; via: 'toolbar' | 'shortcut' | 'right-click'; action: 'arrange' | 'rearrange-all' | 'reset' }
const SCENARIOS: Scenario[] = [
  ...([1100, 640, 330, 200] as const).flatMap(width => (['arrange', 'rearrange-all', 'reset'] as const).map(action => ({ width, via: 'toolbar' as const, action }))),
  { width: 640, via: 'shortcut', action: 'reset' },
  // 447 r2 (Hani F.): Layout folded into a closed "⋯" — the shortcut still reaches it.
  { width: 200, via: 'shortcut', action: 'reset' },
  { width: 640, via: 'right-click', action: 'reset' },
  { width: 640, via: 'right-click', action: 'arrange' },
]
type Out = Scenario & { build: string; folded: boolean; path: string[]; firstFocused: string; answered: string[]; errors: string[] }

describe.skipIf(!chromiumBinary)('447: Layout answers every click — inline, folded into "⋯", by ⇧⌘L and by right-click (Chromium, real input)', () => {
  it('public and founder builds: B keeps it inline at 1100 and 640 px, A makes it work folded (330 px), C and D reach it', async () => {
    const inputs: unknown[] = []
    for (const founder of [false, true]) {
      const js = await bundle(founder), css = await appCss(js)
      for (const s of SCENARIOS) inputs.push({ ...s, build: founder ? 'founder' : 'public', js, css })
    }
    const out = inChromium<Out>(inputs, `
      const errors = []; page.on('pageerror', e => errors.push(String(e).slice(0, 200)))
      await page.setViewportSize({ width: input.width, height: 800 })
      await page.setContent('<html><head><style>' + input.css + '</style></head><body style="margin:0"><div id="root" style="position:fixed;inset:0;display:flex;flex-direction:column"></div></body></html>')
      await page.addScriptTag({ content: input.js })
      await page.waitForTimeout(1200)
      const click = async (loc) => { const b = await loc.first().boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2) }
      // An empty spot on the map: no card, header, band or control under it.
      const empty = await page.evaluate(() => {
        const svg = document.querySelector('svg[aria-label="Workspace activity map"]'), r = svg.getBoundingClientRect()
        for (let y = r.bottom - 40; y > r.top + 40; y -= 23) for (let x = r.right - 30; x > r.left + 30; x -= 31) {
          const el = document.elementFromPoint(x, y)
          if (el && svg.contains(el) && !el.closest('[data-layout-key], [data-home-move], [data-home-control], button, foreignObject')) return { x, y }
        }
        return null
      })
      const inline = page.locator('.home-map-toolbar [data-toolbar-item="arrange"] button[aria-haspopup="menu"]')
      const folded = !(await inline.count()), path = []
      let firstFocused = ''
      let menu = '[role="menu"][aria-label="Layout"]'
      if (input.via === 'toolbar') {
        if (folded) { await click(page.locator('.home-toolbar-more-button')); path.push('⋯'); await page.waitForTimeout(80) }
        await click(folded ? page.locator('.home-toolbar-overflow button[aria-haspopup="menu"]') : inline); path.push('Layout'); await page.waitForTimeout(80)
      } else if (input.via === 'shortcut') {
        // No click first: the shortcut works while the map is on screen, wherever the focus is (not only in the map).
        await page.keyboard.press('Meta+Shift+L'); path.push('⇧⌘L'); await page.waitForTimeout(150)
        firstFocused = await page.evaluate(() => document.activeElement?.closest('[role="menu"][aria-label="Layout"]') ? document.activeElement.textContent : '')
      } else {
        if (empty) { await page.mouse.click(empty.x, empty.y, { button: 'right' }); path.push('right-click empty map') }
        await page.waitForTimeout(120)
        menu = '[role="menu"][aria-label="Map"] [role="group"][aria-label="Layout"]'
      }
      const box = await page.locator(menu + ' [data-layout-action="' + input.action + '"]').boundingBox()
      if (box) { await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); path.push(input.action); await page.waitForTimeout(300) }
      const answered = await page.evaluate(() => [...new Set([...document.querySelectorAll('.home-map-shell [role="status"], .home-arrange-notice, .home-undo-toast')].map(e => e.textContent).filter(Boolean))])
      return { width: input.width, via: input.via, action: input.action, build: input.build, folded, path, firstFocused, answered, errors }
    `)
    for (const r of out) {
      const at = `${r.build} build, ${r.width} px map, via ${r.via} (${r.folded ? 'Layout folded into ⋯' : 'Layout inline'}): ${r.path.join(' › ')}`
      expect.soft(r.errors, `${at}: page errors`).toEqual([])
      // B: Layout stays inline down to a 640 px map (his window less the sidebar and the dock); A covers the narrower map.
      if (r.width >= 640) expect.soft(r.folded, `${at}: Layout inline`).toBe(false)
      if (r.width === 330) expect.soft(r.folded, `${at}: Layout inline (A3: Layout folds last)`).toBe(false)
      if (r.width === 200) expect.soft(r.folded, `${at}: folded (the path A fixes; r2: and ⇧⌘L reaches)`).toBe(true)
      expect.soft(r.path.at(-1), `${at}: the item was there to click`).toBe(r.action)
      if (r.via === 'shortcut') expect.soft(r.firstFocused, `${at}: ⇧⌘L focused the first item`).toMatch(/^Arrange/)
      // A Layout item always answers: what it did (and Undo), or why nothing changed.
      expect.soft(r.answered, `${at}: the click was answered`).not.toEqual([])
    }
  }, 300_000)
})
