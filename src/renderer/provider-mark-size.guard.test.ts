import { render } from '@testing-library/react'
import { createElement as h, type ReactElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { hermeticEnv } from '../shared/hermetic-env'
import { ProviderMark, officialMarks } from './components/shared/ProviderMark'
import { PacketLayer } from './views/home/PacketLayer'
import { ProviderTile } from './components/icons/HomeIcon'

// 280: every context is drawn in BOTH states of FEATURES.officialProviderMarks: the neutral glyphs (default) and the
// providers' official marks (images of the brand-kit files), so turning the switch on can never grow a mark either.
const marks = vi.hoisted(() => ({ official: false }))
vi.mock('../shared/feature-flags', async (orig) => {
  const real = (await orig()) as { FEATURES: Record<string, boolean> }
  return { FEATURES: new Proxy(real.FEATURES, { get: (t, k) => k === 'officialProviderMarks' ? marks.official : k === 'antigravity' ? true : t[k as string] }) }
})

/**
 * 227 guard: a provider mark is a glyph the size of its text — never more than 24 px, wherever it is drawn.
 *
 * Twice the ✦ grew to the size of its container: 223-r2 (a drawer rule made the mark's span `display: inline`, its 100 %
 * svg filled the row, 234 px) and founder-74 (the packet layer's off-screen edge marker drew an `inSvg` mark whose only
 * size was CSS, which Chromium ignores on an svg nested in an svg: a ✦ across the whole map). Both passed happy-dom,
 * which has no layout. So:
 *  1. every ProviderMark call site in the renderer is registered below with the context it is drawn in — a new call
 *     site fails here until someone says where it lives;
 *  2. every context is laid out in headless Chromium, with the app's CSS and with NO CSS (the mark's own intrinsic
 *     size), in ordinary hosts and in a hostile one (`display: inline` forced on the mark, the 223-r2 mechanism), and
 *     every mark's box must be 1–24 px.
 * The map's packet edge marker is the real PacketLayer, in a map-sized scene.
 */

type Context = 'text' | 'bare' | 'chip' | 'drawer' | 'svg-scene' | 'svg-packet-edge' | 'tile'

/** Every call site, per file, in source order: `<ProviderMark …` and `withProviderMark(…)`. */
const SITES: Record<string, Context[]> = {
  'components/icons/HomeIcon.tsx': ['tile', 'tile'], // 544 agy generic glyph; 280 official mark
  'components/judge/JudgeDecisions.tsx': ['text'],
  'components/judge/JudgeViewer.tsx': ['text', 'text'],
  'components/shared/AccountChips.tsx': ['chip'],
  'components/shared/AccountsFold.tsx': ['chip', 'text'], // 444: the fold chip, then each popover row
  'components/shared/AccountsSettings.tsx': ['text', 'text'],
  'components/shared/ActiveAgentsPill.tsx': ['text', 'text'],
  'components/shared/AgentCountPopover.tsx': ['text'],
  'components/shared/ArchivePreviewOverlay.tsx': ['text', 'text'],
  'components/shared/ClaudeSessionBrowser.tsx': ['text', 'text'],
  'components/shared/CodexUsageChip.tsx': ['chip'],
  'components/shared/ConversationViewer.tsx': ['text'],
  'components/shared/InterruptedChip.tsx': ['text'],
  'components/shared/ProviderMark.tsx': ['text'], // withProviderMark's own mark
  'components/shared/QueueList.tsx': ['text'], // Q2 (358): the queued tally's rows, in start order
  // 275 r3: the status bar's notice line carries no agent notice, so it draws no provider mark (sites removed).
  'components/shared/ToastContainer.tsx': ['text'],
  'components/shared/WaitingBadge.tsx': ['text'],
  'components/sidebar/RecentAgents.tsx': ['text'],
  'components/sidebar/SidebarTabMenu.tsx': ['text', 'text'],
  'components/supervision/ObligationPanel.tsx': ['text'],
  'components/surfaces/StatusBoard.tsx': ['text'],
  'components/surfaces/SurfacesPopOut.tsx': ['text'],
  'components/terminal/TerminalPane.tsx': ['bare'],
  'components/terminal/TerminalSplitTree.tsx': ['bare'],
  'components/terminal/TerminalTabs.tsx': ['bare'],
  'components/workpanel/NeedsYouRow.tsx': ['text'],
  'components/workpanel/WorkPanel.tsx': ['text', 'text'],
  'layouts/HomeDockHeader.tsx': ['bare'],
  'layouts/WorkspaceLayout.tsx': ['bare', 'text'], // the command palette's item icon; the tab strip
  'views/AgentGraph.tsx': ['text'],
  'views/AgentInteractions.tsx': ['text', 'svg-scene'], // the log's EndMark; the interaction map's agent box
  'views/GraphCanvas.tsx': ['text', 'text'],
  'views/HomeActivityMap.tsx': ['drawer'], // EndMark in the map's drawer rows
  'views/HomeOverview.tsx': ['text'],
  'views/Pulse.tsx': ['text'],
  'views/SurfaceView.tsx': ['text'],
  'views/home/Badges.tsx': ['text', 'text'],
  'views/home/EventFeed.tsx': ['text'],
  'views/home/Inspector.tsx': ['text'],
  'views/home/NeedsYouItem.tsx': ['text'],
  'views/home/PacketLayer.tsx': ['svg-packet-edge'],
}

const RENDERER = resolve('src/renderer')
const sources = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e =>
  e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [])
const CALL = /<ProviderMark\b|(?<!function )\bwithProviderMark\(/g

describe('provider mark call sites (227)', () => {
  it('every <ProviderMark> / withProviderMark() call site is registered with the context it is drawn in', () => {
    const found: Record<string, number> = {}
    for (const f of sources(RENDERER)) { const n = readFileSync(f, 'utf8').match(CALL)?.length ?? 0; if (n) found[relative(RENDERER, f)] = n }
    const registered = Object.fromEntries(Object.entries(SITES).map(([f, c]) => [f, c.length]))
    expect(found, 'a call site was added, moved or removed: register it in SITES with its context, so the size guard draws it').toEqual(registered)
  })
})

// ---- The contexts, rendered by the real components (happy-dom), then laid out in Chromium. ----

/** 359: the logo files are on the founder line only. Without them (the public source) the switch on draws the glyphs. */
const OFFICIAL_FILES = Object.values(officialMarks()).every(m => m.length > 0)
const markup = (el: ReactElement) => { const r = render(el); const html = r.container.innerHTML; r.unmount(); return html }
/** One context's markup in both switch states, each wrapped so the measurement knows which it is. */
const bothStates = (make: () => string) => ([false, true] as const).map(on => { marks.official = on; const html = make(); marks.official = false
  return `<div data-marks="${on ? 'official' : 'glyph'}">${html}</div>` }).join('')
const PROVIDERS = ['claude', 'codex', 'antigravity', 'unknown'] as const
const each = (f: (p: typeof PROVIDERS[number]) => ReactElement) => PROVIDERS.map(p => markup(f(p))).join('')

/** The real PacketLayer with one message to an agent that is off screen and has no route: its edge marker. */
const packetEdge = () => markup(h('svg', { width: 1000, height: 800, viewBox: '0 0 1000 800' }, h(PacketLayer, {
  events: [{ id: 'e1', from: 'p-lead', to: 'p-will', kind: 'message', at: Date.now() }],
  traceOf: () => undefined, boxOf: () => ({ left: 1400, top: 300, right: 1660, bottom: 380 }), nameOf: () => 'Will G. — Agent',
  providerOf: () => 'claude' as const, viewport: { left: 0, top: 0, right: 1000, bottom: 800 }, zoom: 0.99,
})))

const CONTEXTS: Record<Context, () => string> = {
  // A mark before a name, in the type sizes the call sites use (11 px rows … text-lg headings).
  text: () => ['text-[11px]', 'text-xs', 'text-sm', 'text-lg font-semibold'].map(cls =>
    `<p class="${cls}">${each(p => h(ProviderMark, { provider: p, className: 'pm-gap' }))}Lena T.</p>` +
    `<div class="flex items-center gap-1 ${cls}"><span class="truncate flex-1">${each(p => h(ProviderMark, { provider: p, className: 'pm-gap' }))}Lena T.</span></div>`).join(''),
  // No className: a tab strip / dock / palette icon, sized by its wrapper.
  bare: () => ['text-[10px] leading-none', 'text-sm leading-none', 'flex items-center'].map(cls => `<span class="${cls}">${each(p => h(ProviderMark, { provider: p }))}</span>`).join(''),
  chip: () => `<div class="account-chips"><span class="account-chip">${each(p => h(ProviderMark, { provider: p, className: 'account-chip-mark' }))}<span class="account-chip-name">alexmo@mail.test</span></span></div>`,
  drawer: () => `<div class="home-drawer"><div class="home-drawer-row"><div class="home-drawer-line"><span>Lena T.</span> → <span class="home-drawer-to">${each(p => h(ProviderMark, { provider: p, className: 'pm-gap' }))}Will G.</span></div></div></div>`,
  // AgentInteractions' agent box: the mark inside the interaction map's SVG.
  'svg-scene': () => markup(h('svg', { width: 600, height: 360 }, PROVIDERS.map((p, i) =>
    h('g', { key: p, transform: `translate(${12 + i * 40} 16)`, style: { fontSize: 14 } }, h(ProviderMark, { provider: p, inSvg: true }))))),
  'svg-packet-edge': packetEdge,
  // 280: the map card's provider tile (and the add-agent menu, the legend). A Cl/Cx tile, no mark, while the switch is off.
  tile: () => `<span class="home-lead-project">${(['claude', 'codex', 'antigravity'] as const).map(p => markup(h(ProviderTile, { provider: p }))).join('')}</span>`,
}
/** Contexts that draw a ProviderMark only with the official marks on. */
const OFFICIAL_ONLY: readonly string[] = ['tile']

const chromium = (() => {
  for (const root of [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]) {
    if (!root || !existsSync(root)) continue
    for (const dir of readdirSync(root).filter(d => d.startsWith('chromium_headless_shell-')).sort().reverse())
      for (const p of readdirSync(join(root, dir)).filter(d => d.startsWith('chrome-headless-shell'))) {
        const bin = join(root, dir, p, 'chrome-headless-shell'); if (existsSync(bin)) return bin
      }
  }
  return null
})()
const allCss = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? allCss(join(dir, e.name)) : e.name.endsWith('.css') && e.name !== 'index.css' ? [join(dir, e.name)] : [])

/** 223-r2's mechanism, applied to every HTML context: something turns the mark's box into an inline box. */
const HOSTILE = '.pm-hostile .provider-mark { display: inline !important; }'
const MAX_PX = 24

type Box = { context: string; css: string; host: string; state: 'glyph' | 'official'; provider: string; w: number; h: number }
/** The Blossom's file holds its clear space (the flower is 2/3 of it), so its box is 1.5em for a flower at 1em. */
const maxFor = (b: Box) => b.state === 'official' && b.provider === 'codex' ? MAX_PX * 1.5 : MAX_PX

describe.skipIf(!chromium)('provider mark size in every context (227, Chromium)', () => {
  it(`every mark is 1–${MAX_PX} px, with the app's CSS, with no CSS, and in a host that makes it inline`, async () => {
    const contexts = Object.entries(CONTEXTS).map(([context, make]) => ({ context, html: bothStates(make) }))
    for (const c of contexts) expect(c.html, `${c.context}: renders marks`).toContain('data-provider-mark')
    for (const c of contexts) expect(c.html.includes('data-official'), `${c.context}: renders the official marks with the switch on (when this tree has their files)`).toBe(OFFICIAL_FILES)
    const all = contexts.map(c => c.html).join('')
    const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
    const theme = (await postcss([tailwind({ content: [{ raw: all }] } as never)]).process(readFileSync('src/renderer/index.css', 'utf8'), { from: undefined })).css
    const own = allCss('src/renderer').map(f => readFileSync(f, 'utf8')).join('\n')
    const page = (css: string) => `<!doctype html><html data-theme="dark"><head><style>${css}</style><style>${HOSTILE}</style></head>` +
      `<body style="margin:0;font-family:-apple-system,system-ui,sans-serif">` +
      ['plain', 'pm-hostile'].map(host => contexts.map(c => `<section data-host="${host}" data-context="${c.context}" class="${host}" style="width:1200px">${c.html}</section>`).join('')).join('') +
      `</body></html>`
    const pages = [{ css: 'app', html: page(`${theme}\n${own}`) }, { css: 'none', html: page('') }]
    const script = `import { chromium } from '@playwright/test'
      let input = ''; for await (const c of process.stdin) input += c
      const { pages, exe } = JSON.parse(input), boxes = []
      const browser = await chromium.launch({ executablePath: exe })
      try {
        const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
        for (const { css, html } of pages) {
          await page.setContent(html)
          boxes.push(...await page.evaluate((css) => [...document.querySelectorAll('[data-provider-mark]')].flatMap(m => {
            // 280: an official mark draws an <img> (HTML) or <image> (in an SVG scene); a glyph draws an svg.
            const s = m.closest('section'), state = m.closest('[data-marks]').dataset.marks
            // The Blossom has one <img> per theme; the other theme's is display:none (no box), so measure the one drawn.
            const svg = m.tagName.toLowerCase() === 'svg' ? m : [...m.querySelectorAll('svg, img')].find(e => e.getClientRects().length) ?? m.querySelector('svg, img')
            // The drawing's box, always; and the mark's own box (the span can stay 1em while its svg overflows it) where it
            // keeps one: an inline span around a block svg reports the anonymous block it splits into, the line's width.
            const own = s.dataset.host === 'plain' && m !== svg ? [m] : []
            return [svg, ...own].map(e => { const r = e.getBoundingClientRect()
              return { context: s.dataset.context, host: s.dataset.host, css, state, provider: m.getAttribute('data-provider-mark'), w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 } })
          }), css))
        }
      } finally { await browser.close() }
      console.log(JSON.stringify(boxes))`
    const boxes = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      input: JSON.stringify({ pages, exe: chromium }), encoding: 'utf8', timeout: 120_000, env: hermeticEnv(process.env) })) as Box[]
    // Every context was drawn, in both CSS modes and both hosts.
    for (const context of Object.keys(CONTEXTS)) for (const css of ['app', 'none']) for (const host of ['plain', 'pm-hostile']) for (const state of ['glyph', 'official'])
      if (state === 'official' || !OFFICIAL_ONLY.includes(context)) expect(boxes.some(b => b.context === context && b.css === css && b.host === host && b.state === state), `${context} / ${css} css / ${host} / ${state}: measured`).toBe(true)
    // The largest box per context / CSS mode / host (kept in the log for the delivery note).
    const worst = new Map<string, Box>()
    for (const b of boxes) { const k = `${b.context} / ${b.css} css / ${b.host} / ${b.state}`, w = worst.get(k); if (!w || Math.max(b.w, b.h) > Math.max(w.w, w.h)) worst.set(k, b) }
    console.info('PM227 ' + JSON.stringify([...worst].map(([k, b]) => `${k}: ${b.w}x${b.h}`)))
    for (const b of boxes) {
      const at = `${b.context} (${b.provider}) / ${b.css} css / ${b.host} / ${b.state}: ${b.w}x${b.h} px`
      expect(b.w > 0 && b.h > 0, `${at}: drawn`).toBe(true)
      expect(Math.max(b.w, b.h), at).toBeLessThanOrEqual(maxFor(b))
    }
  }, 150_000)
})

/** 280 (judge v1: "not the same left/right alignment for both icons, e.g. in the left pane"): with the official marks on,
 *  the Spark and the Blossom take the same footprint, so a Claude name and a Codex name start at the same x, and the
 *  Blossom's flower keeps at least its file's own clear space (1/4 of the flower, 0.244 em) from the text after it. */
describe.skipIf(!chromium || !OFFICIAL_FILES)('official marks align with each other (280, Chromium)', () => {
  it('Claude and Codex names start at the same x in every text size and in the chips; the flower keeps its clear space', async () => {
    marks.official = true
    const rows = ['text-[11px]', 'text-xs', 'text-sm', 'text-lg font-semibold'].map(cls => (['claude', 'codex', 'antigravity'] as const).map(p =>
      `<div class="flex items-center ${cls}" data-row="${cls}" data-p="${p}">${markup(h(ProviderMark, { provider: p, className: 'pm-gap' }))}<span class="name">Lena T.</span></div>`).join('')).join('') +
      `<div class="account-chips">${(['claude', 'codex', 'antigravity'] as const).map(p => `<span class="account-chip" data-row="chip" data-p="${p}">${markup(h(ProviderMark, { provider: p, className: 'account-chip-mark' }))}<span class="name">moss</span></span>`).join('')}</div>`
    marks.official = false
    const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
    const theme = (await postcss([tailwind({ content: [{ raw: rows }] } as never)]).process(readFileSync('src/renderer/index.css', 'utf8'), { from: undefined })).css
    const own = allCss('src/renderer').map(f => readFileSync(f, 'utf8')).join('\n')
    const html = `<!doctype html><html data-theme="dark"><head><style>${theme}\n${own}</style></head><body style="margin:0;font-family:-apple-system,system-ui,sans-serif">${rows}</body></html>`
    const script = `import { chromium } from '@playwright/test'
      let input = ''; for await (const c of process.stdin) input += c
      const { html, exe } = JSON.parse(input)
      const browser = await chromium.launch({ executablePath: exe })
      try { const page = await browser.newPage(); await page.setContent(html)
        console.log(JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[data-row]')].map(r => {
          const m = r.querySelector('[data-provider-mark]'), img = [...m.querySelectorAll('img')].find(i => i.getClientRects().length)
          const b = img.getBoundingClientRect(), inset = r.dataset.p === 'codex' ? b.width / 6 : 0, x0 = r.getBoundingClientRect().left
          return { row: r.dataset.row, p: r.dataset.p, em: parseFloat(getComputedStyle(m).fontSize), flowerLeft: b.left + inset - x0, flowerRight: b.right - inset - x0, text: r.querySelector('.name').getBoundingClientRect().left - x0 } }))))
      } finally { await browser.close() }`
    const got = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify({ html, exe: chromium }), encoding: 'utf8', timeout: 60_000, env: hermeticEnv(process.env) })) as
      Array<{ row: string; p: string; em: number; flowerLeft: number; flowerRight: number; text: number }>
    console.info('ALIGN280 ' + JSON.stringify(got))
    for (const row of new Set(got.map(g => g.row))) {
      const [c, x] = ['claude', 'codex'].map(p => got.find(g => g.row === row && g.p === p)!)
      expect(Math.abs(x.text - c.text), `${row}: the Codex name starts ${x.text - c.text} px from the Claude name`).toBeLessThanOrEqual(0.5)
      expect(Math.abs(x.flowerLeft - c.flowerLeft), `${row}: the flower starts off the Spark's left edge`).toBeLessThanOrEqual(0.5)
      expect((x.text - x.flowerRight) / x.em, `${row}: the Blossom's clear space before the text`).toBeGreaterThanOrEqual(0.244)
    }
  }, 90_000)
})
