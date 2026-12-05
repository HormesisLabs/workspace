import { beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { hermeticEnv } from '../../../shared/hermetic-env'

/**
 * 343 r5 (Codex verifier the agent, r4 VERDICT: "the registered attachment view is not the scrolling element"). A document
 * attachment's text sits in its own zoom view, but `.jd-attachment` had no height bound: the view grew to the whole document
 * (3318 px) and the Details body scrolled instead, outside the view's controller, so ↓ and a zoomed drag did nothing.
 *
 * This is his real-layout regression, as a test: the REAL JudgeHost → JudgeViewer (large card) bundled with esbuild and run
 * by React in headless Chromium with the app's CSS (component sheets, then index.css through Tailwind: main.tsx's order).
 * Real layout, ResizeObserver, keyboard and pointer: mocked clientHeight / scrollHeight hid this defect (jsdom tests passed).
 * Skipped without a Playwright Chromium.
 */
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
const R = resolve('src/renderer')
const cssFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? cssFiles(join(dir, e.name)) : e.name.endsWith('.css') && e.name !== 'index.css' ? [join(dir, e.name)] : [])

// The page's own entry: JudgeHost with a stub `window.workspace`; judge.onOpen is driven as main does (size: 'large').
const ENTRY = `
import { createRoot } from 'react-dom/client'
import { JudgeHost } from './components/judge/JudgeHost'
let opener = null
const judge = {
  get: async (id) => ({ card: window.__cards[id] ?? null }), list: async () => ({ cards: [] }), viewed: async () => ({ card: null }),
  decide: async () => ({ ok: false, error: 'test: not stored' }), onUpdated: () => () => {}, onOpen: (cb) => { opener = cb; return () => {} },
}
const base = { judge, readTextFile: async (p) => ({ ok: true, text: window.__docs[p] ?? '# missing', size: 1 }), revealInFinder: async () => ({ ok: true }), listDomains: async () => [] }
window.workspace = new Proxy(base, { get: (t, k) => (k in t ? t[k] : new Proxy(() => Promise.resolve({}), { get: () => () => Promise.resolve({}) })) })
window.__open = async (cardId) => { const t0 = Date.now(); while (!opener) { if (Date.now() - t0 > 20000) throw new Error('JudgeHost never registered judge.onOpen'); await new Promise(r => setTimeout(r, 20)) } opener({ cardId, size: 'large' }) }
createRoot(document.getElementById('root')).render(<JudgeHost />)
`
const doc = (title: string, n: number) => `# ${title}\n\n` + Array.from({ length: n }, (_, i) => `- Step ${i + 1}: publish the gallery layout page, link it from the hub, measure.`).join('\n')
const card = (id: string, artifacts: unknown[]) => ({
  id, key: id, version: 1, supersedes: null, supersededBy: null, title: 'Gallery page', question: 'Ship the Gallery page?', artifacts,
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date().toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'PM', provider: 'claude', group: 'Lead', projectId: 'rb', projectName: 'Roboshop', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [],
})
const md = (path: string, label: string) => ({ kind: 'markdown', source: '/r' + path, snapshot: path, label })
const CARDS = {
  // the verifier's case: a picture card with a 120-line attachment, plus a second, short attachment
  mixed: card('mixed', [{ kind: 'image', source: '/r/board.png', snapshot: '/ud/board.png', label: 'board.png' }, md('/ud/PLAN.md', 'PLAN.md'), md('/ud/NOTE.md', 'NOTE.md')]),
}
const DOCS = { '/ud/PLAN.md': doc('Event SEO plan', 120), '/ud/NOTE.md': doc('Note', 3) }

type Geo = { clientHeight: number; scrollHeight: number; top: number } | null
type Probe = {
  views: number; before: { view: Geo; details: Geo }; afterArrow: { view: Geo; details: Geo }; afterDrag: { view: Geo; details: Geo }
  fitDrag: { top: number; selected: string }; barVisible: boolean; second: { clientHeight: number; scrollHeight: number; barVisible: boolean } | null
  pictureLevel: string | null; errors: string[]
}
let probe: Probe

describe.skipIf(!chromium)('343 r5 in Chromium: a document attachment owns its scroll', () => {
  beforeAll(() => {
    // bundling (esbuild, Tailwind) and Chromium run in a child node process, as in the 343 layout test: the test itself stays
    // in the suite's jsdom environment
    probe = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', SCRIPT], {
      input: JSON.stringify({ exe: chromium, renderer: R, entry: ENTRY, cssFiles: cssFiles(R), cards: CARDS, docs: DOCS }), encoding: 'utf8', timeout: 150000, env: hermeticEnv(process.env), maxBuffer: 16 << 20,
    })) as Probe
  }, 180000)

  it('the attachment\'s registered zoom view is the bounded scroll box (the Details body no longer scrolls the document)', () => {
    const { before } = probe
    expect(probe.errors, JSON.stringify(probe)).toEqual([])
    expect(before.view!.scrollHeight, JSON.stringify(probe)).toBeGreaterThan(before.view!.clientHeight + 100)
    expect(before.view!.clientHeight, JSON.stringify(probe)).toBeLessThan(520)
  })
  it('zoomed: ↓ pans the attachment, and a drag pans it further (the picture stays at its fit)', () => {
    const { before, afterArrow, afterDrag } = probe
    expect(afterArrow.view!.top, JSON.stringify(probe)).toBeGreaterThan(before.view!.top)
    expect(afterDrag.view!.top, JSON.stringify(probe)).toBeGreaterThan(afterArrow.view!.top)
    expect(probe.pictureLevel, JSON.stringify(probe)).toBe('100 %')
  })
  it('at the fit a drag selects text (it never pans), and the attachment\'s bar stays in reach', () => {
    expect(probe.fitDrag.top, JSON.stringify(probe)).toBe(0)
    expect(probe.fitDrag.selected.length, JSON.stringify(probe)).toBeGreaterThan(0)
    expect(probe.barVisible, JSON.stringify(probe)).toBe(true)
  })
  it('a second, short attachment is its own box: no empty height, its bar in reach', () => {
    expect(probe.views, JSON.stringify(probe)).toBe(2)
    expect(probe.second!.scrollHeight, JSON.stringify(probe)).toBeLessThanOrEqual(probe.second!.clientHeight + 1)
    expect(probe.second!.clientHeight, JSON.stringify(probe)).toBeLessThan(probe.before.view!.clientHeight)
    expect(probe.second!.barVisible, JSON.stringify(probe)).toBe(true)
  })
})

const SCRIPT = `import { chromium } from '@playwright/test'
  import * as esbuild from 'esbuild'
  import postcss from 'postcss'
  import tailwind from 'tailwindcss'
  import { readFileSync } from 'node:fs'
  import { join } from 'node:path'
  let input=''; for await (const c of process.stdin) input+=c
  const { exe, renderer, entry, cssFiles, cards, docs }=JSON.parse(input)
  // stdin with resolveDir in the renderer: react / react-dom resolve from this tree, never from a node_modules above it
  const built=await esbuild.build({ stdin:{ contents:entry, resolveDir:renderer, sourcefile:'attachment-scroll-entry.tsx', loader:'tsx' }, bundle:true, write:false, format:'iife',
    jsx:'automatic', target:'chrome120', loader:{ '.css':'empty', '.png':'dataurl', '.svg':'dataurl', '.woff2':'dataurl' }, define:{ 'process.env.NODE_ENV':'"production"', global:'window' }, logLevel:'error' })
  const js=built.outputFiles[0].text
  const index=(await postcss([tailwind({ content:[{ raw:js }] })]).process(readFileSync(join(renderer,'index.css'),'utf8'),{ from:undefined })).css
  const css=cssFiles.map(f=>readFileSync(f,'utf8')).join('\\n')+'\\n'+index
  const browser=await chromium.launch({ executablePath:exe })
  const errors=[]
  try {
    const page=await browser.newPage({ viewport:{ width:1600, height:1000 }, deviceScaleFactor:1 })
    page.setDefaultTimeout(30000)
    page.on('pageerror',e=>errors.push(String(e)))
    await page.setContent('<html data-theme="dark"><head><style>'+css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui"><div id="root"></div></body></html>')
    await page.evaluate(([cards,docs])=>{window.__cards=cards;window.__docs=docs},[cards,docs])
    await page.addScriptTag({ content: js })
    await page.evaluate(()=>window.__open('mixed'))
    await page.waitForSelector('.jd-card')
    await page.locator('.jd-details > summary').click()
    await page.waitForSelector('.jd-attachment .jd-zv')
    await page.waitForFunction(()=>document.querySelectorAll('.jd-attachment .judge-md-body li').length>=120)
    const att=page.locator('.jd-attachment').first(), view=att.locator('.jd-zv'), card=page.locator('.jd-card')
    const geo=()=>page.evaluate(()=>{const d=e=>e&&{clientHeight:e.clientHeight,scrollHeight:e.scrollHeight,top:Math.round(e.scrollTop)};return {view:d(document.querySelector('.jd-attachment .jd-zv')),details:d(document.querySelector('.jd-details-body'))}})
    // at the fit: a drag in the text selects it and never pans
    await att.scrollIntoViewIfNeeded()
    let b=await view.boundingBox()
    await page.mouse.move(b.x+40,b.y+40); await page.mouse.down(); await page.mouse.move(b.x+400,b.y+120,{steps:6}); await page.mouse.up()
    const fitDrag={ top: await view.evaluate(e=>Math.round(e.scrollTop)), selected: await page.evaluate(()=>String(getSelection()))}
    await page.evaluate(()=>getSelection().removeAllRanges())
    // point at the attachment (the zoom keys follow it), zoom its text once, then ↓ and a drag
    await att.dispatchEvent('pointerenter')
    await card.focus(); await page.keyboard.press('Meta+Equal'); await page.waitForTimeout(150)
    const before=await geo()
    await card.focus(); await page.keyboard.press('ArrowDown'); await page.waitForTimeout(150)
    const afterArrow=await geo()
    b=await view.boundingBox()
    const x=b.x+80, y=b.y+Math.min(150,b.height-20)
    await page.mouse.move(x,y); await page.mouse.down(); await page.mouse.move(x,y-80,{steps:5}); await page.mouse.up(); await page.waitForTimeout(150)
    const afterDrag=await geo()
    const inView=async(loc)=>{const r=await loc.boundingBox(); const body=await page.locator('.jd-details-body').boundingBox(); if(!r||!body) return false; await loc.scrollIntoViewIfNeeded(); const r2=await loc.boundingBox(); return !!r2 && r2.y>=0 && r2.y+r2.height<=1000}
    const barVisible=await inView(att.locator('.jd-attachment-bar'))
    const second=page.locator('.jd-attachment').nth(1)
    const sv=await second.locator('.jd-zv').evaluate(e=>({clientHeight:e.clientHeight,scrollHeight:e.scrollHeight}))
    const out={ views: await page.locator('.jd-attachment .jd-zv').count(), before, afterArrow, afterDrag, fitDrag, barVisible,
      second:{...sv, barVisible: await inView(second.locator('.jd-attachment-bar'))}, pictureLevel: await page.locator('.jd-media .jd-zlevel').textContent(), errors }
    process.stdout.write(JSON.stringify(out))
  } finally { await browser.close() }
`
