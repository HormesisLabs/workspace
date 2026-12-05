import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ComponentType } from 'react'
import { hermeticEnv } from '../../../shared/hermetic-env'
import type { JudgeArtifact, JudgeCard } from '../../../shared/judge'
import { JudgeViewer } from './JudgeViewer'

/**
 * 343 in Chromium (jsdom has no layout; r2: the full card, run by React in Chromium, is the lane's card-harness.mjs): the founder's tall board.png in the large card's media area is drawn at the area's
 * WIDTH and scrolls vertically (it was 1:7 inside the height); a wide picture fits whole; a zoomed slider pair is one box
 * larger than its view, both pictures inside it. The card's markup is rendered by React (jsdom, with the view's measured
 * size and the pictures' natural sizes given), then laid out and painted in Chromium with real pictures.
 * HW343_OUTPUT=<dir> also writes the screenshots (the lane's strips); HW343_BASE=<module> renders another viewer (the base).
 */

const card = (artifacts: JudgeArtifact[]): JudgeCard => ({
  id: 'c343', key: 'board', version: 2, supersedes: null, supersededBy: null,
  title: 'Gallery page', question: 'Build and ship the gallery layout page this week?', artifacts,
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date(Date.now() - 60_000).toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'PM Roboshop', provider: 'claude', group: 'Lead', projectId: 'rb', projectName: 'Roboshop', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [],
})
type Case = { name: string; artifacts: JudgeArtifact[]; pictures: Record<string, [number, number]>; zoomIn?: number }
const CASES: Case[] = [
  { name: 'tall', artifacts: [{ kind: 'image', source: '/r/board.png', snapshot: '/ud/board.png', label: 'board.png' }], pictures: { 'board.png': [1440, 9800] } },
  { name: 'wide', artifacts: [{ kind: 'image', source: '/r/wide.png', snapshot: '/ud/wide.png', label: 'wide.png' }], pictures: { 'wide.png': [4000, 500] } },
  { name: 'pair', artifacts: [{ kind: 'pair', label: 'Header', before: { source: '/r/b.png', snapshot: '/ud/b.png' }, after: { source: '/r/a.png', snapshot: '/ud/a.png' } }], pictures: { Before: [1280, 800], After: [1280, 800] } },
  { name: 'pair-zoomed', artifacts: [{ kind: 'pair', label: 'Header', before: { source: '/r/b.png', snapshot: '/ud/b.png' }, after: { source: '/r/a.png', snapshot: '/ud/a.png' } }], pictures: { Before: [1280, 800], After: [1280, 800] }, zoomIn: 3 },
]
// the large card's media area (1480 px card: P-V5), as 271 measures it
const AREA = { width: 1450, height: 640 }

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
const cssFiles = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? cssFiles(join(dir, e.name)) : e.name.endsWith('.css') && e.name !== 'index.css' ? [join(dir, e.name)] : [])

/** jsdom: give every zoom view the size Chromium measured (its scroll size follows its content). */
function stubView(view: { w: number; h: number } | null): () => void {
  if (!view) return () => {}
  const proto = HTMLElement.prototype, saved: Array<[string, PropertyDescriptor | undefined]> = []
  for (const [name, val] of [['clientWidth', view.w], ['clientHeight', view.h]] as const) {
    const d = Object.getOwnPropertyDescriptor(proto, name) ?? Object.getOwnPropertyDescriptor(Element.prototype, name)
    saved.push([name, Object.getOwnPropertyDescriptor(proto, name)])
    Object.defineProperty(proto, name, { configurable: true, get(this: HTMLElement) { return this.classList?.contains('jd-zv') ? val : d?.get ? d.get.call(this) : 0 } })
  }
  return () => { for (const [name, d] of saved) { if (d) Object.defineProperty(proto, name, d); else delete (proto as unknown as Record<string, unknown>)[name] } }
}
function markup(Viewer: ComponentType<Parameters<typeof JudgeViewer>[0]>, c: Case, view: { w: number; h: number } | null): string {
  ;(window as unknown as { workspace: unknown }).workspace = { judge: { viewed: vi.fn(async () => ({ card: null })), decide: vi.fn() }, revealInFinder: vi.fn() }
  const unstub = stubView(view)
  try {
    const r = render(<Viewer card={card(c.artifacts)} now={Date.now()} size="large" onClose={() => {}} onOpenCard={() => {}} />)
    for (const img of r.container.ownerDocument.querySelectorAll('.jd-media img')) {
      const n = c.pictures[img.getAttribute('alt') ?? '']
      if (!n) continue
      Object.defineProperty(img, 'naturalWidth', { configurable: true, value: n[0] })
      Object.defineProperty(img, 'naturalHeight', { configurable: true, value: n[1] })
      fireEvent.load(img)
    }
    const dialog = r.container.ownerDocument.querySelector('[role="dialog"]') as HTMLElement
    for (let i = 0; i < (c.zoomIn ?? 0); i++) act(() => { fireEvent.keyDown(dialog, { key: '=', metaKey: true }) })
    return (r.container.ownerDocument.querySelector('.jd-media') as HTMLElement).outerHTML
  } finally { unstub(); cleanup() }
}

type Shot = { name: string; view: { w: number; h: number }; img: Array<{ alt: string; w: number; h: number }>; box: { w: number; h: number } | null; scroll: { w: number; h: number } | null }
let shots: Shot[] = []

describe.skipIf(!chromium)('343 in Chromium: pictures open readable and zoom as one', () => {
  beforeAll(async () => {
    const Viewer = (process.env.HW343_BASE ? (await import(/* @vite-ignore */ process.env.HW343_BASE)).JudgeViewer : JudgeViewer) as ComponentType<Parameters<typeof JudgeViewer>[0]>
    const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
    const all = CASES.map(c => markup(Viewer, c, null)).join('')
    // the app's order (main.tsx): every component stylesheet, then index.css (Tailwind), whose rules win same-specificity ties
    const index = (await postcss([tailwind({ content: [{ raw: all }] } as never)]).process(readFileSync('src/renderer/index.css', 'utf8'), { from: undefined })).css
    const css = (process.env.HW343_CSS ? readFileSync(process.env.HW343_CSS, 'utf8') : cssFiles('src/renderer').map(f => readFileSync(f, 'utf8')).join('\n')) + '\n' + index
    const output = process.env.HW343_OUTPUT
    if (output) mkdirSync(output, { recursive: true })
    const run = (cases: Array<{ name: string; html: string; pictures: Record<string, [number, number]> }>, shoot: boolean) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify({ exe: chromium, cases, css, area: AREA, output: shoot ? output : null }), encoding: 'utf8', timeout: 120000, env: hermeticEnv(process.env) })) as Shot[]
    // pass 1: the view's laid-out size (pictures unsized); pass 2: React's markup for that view, painted with real pictures
    const sizes = run(CASES.map(c => ({ name: c.name, html: markup(Viewer, c, null), pictures: c.pictures })), false)
    shots = run(CASES.map(c => ({ name: c.name, html: markup(Viewer, c, sizes.find(s => s.name === c.name)!.view), pictures: c.pictures })), true)
    if (output) writeFileSync(join(output, 'layout.json'), JSON.stringify(shots, null, 2))
  }, 150000)

  it('the tall board is drawn at the view\'s width and scrolls vertically', () => {
    const s = shots.find(x => x.name === 'tall')!
    const [img] = s.img
    expect(img.w, JSON.stringify(s)).toBeGreaterThanOrEqual(s.view.w - 2)
    expect(img.h / img.w, JSON.stringify(s)).toBeCloseTo(9800 / 1440, 1)
    expect(s.scroll!.h, JSON.stringify(s)).toBeGreaterThan(s.view.h * 5)
  })
  it('the wide picture fits whole: the view\'s width, no scrolling', () => {
    const s = shots.find(x => x.name === 'wide')!
    expect(s.img[0].w, JSON.stringify(s)).toBeGreaterThanOrEqual(s.view.w - 2)
    expect(s.img[0].h, JSON.stringify(s)).toBeLessThanOrEqual(s.view.h)
    expect(s.scroll, JSON.stringify(s)).toEqual(s.view)
  })
  it('the slider pair at its fit is the media area\'s box (271); zoomed it is one box larger than the view, both pictures in it', () => {
    const fit = shots.find(x => x.name === 'pair')!, zoomed = shots.find(x => x.name === 'pair-zoomed')!
    expect(fit.scroll, JSON.stringify(fit)).toEqual(fit.view)
    expect(zoomed.box!.w, JSON.stringify(zoomed)).toBeGreaterThan(zoomed.view.w)
    expect(zoomed.scroll!.w, JSON.stringify(zoomed)).toBeGreaterThan(zoomed.view.w)
    const [before, after] = zoomed.img
    expect(before, JSON.stringify(zoomed)).toEqual({ ...after, alt: 'Before' })
    expect(before.w, JSON.stringify(zoomed)).toBeGreaterThan(zoomed.view.w)
  })
})

/** Draws a board-like picture (a full page of headed text sections) or a labelled colour field, at the natural size. */
const script = `import { chromium } from '@playwright/test'
  let input=''; for await (const c of process.stdin) input+=c
  const { exe, cases, css, area, output }=JSON.parse(input), result=[]
  const browser=await chromium.launch({ executablePath:exe })
  try {
    const page=await browser.newPage({ viewport:{width:area.width+32,height:area.height+32}, deviceScaleFactor:1 })
    for (const c of cases) {
      await page.setContent('<html data-theme="dark"><head><style>'+css+'</style></head><body style="margin:0;padding:16px;background:rgb(var(--bg));font-family:system-ui"><section style="width:'+area.width+'px;height:'+area.height+'px;display:flex;flex-direction:column">'+c.html.replace(/ src="[^"]*"/g,'')+'</section></body></html>')
      const pic=(alt,[w,h])=>page.evaluate(([alt,w,h])=>{const c=document.createElement('canvas');c.width=w;c.height=h;const g=c.getContext('2d')
        const tone=alt==='Before'?'#3a1420':alt==='After'?'#10283f':'#120f1f';g.fillStyle=tone;g.fillRect(0,0,w,h)
        g.fillStyle='#f5b942';g.fillRect(0,0,w,Math.min(90,h/6));g.fillStyle='#111';g.font='bold 40px system-ui';g.fillText(alt+' · '+w+' × '+h,24,Math.min(60,h/8))
        g.font='22px system-ui';for(let y=140,i=1;y<h-20;y+=34,i++){g.fillStyle=i%12===1?'#f5b942':'#d8d4e8';g.fillText(i%12===1?('Section '+Math.ceil(i/12)+' — gallery layout: dates, signs and what to do'):('Line '+i+': readable body text at 22 px, the founder reads this at 100 %'),40,y)}
        return c.toDataURL()},[alt,w,h])
      for (const [alt,n] of Object.entries(c.pictures)) { const url=await pic(alt,n); await page.evaluate(([alt,url])=>new Promise(res=>{const i=document.querySelector('.jd-media img[alt="'+alt+'"]');if(!i)return res();i.onload=()=>res();i.src=url}),[alt,url]) }
      await page.waitForTimeout(50)
      result.push({ name:c.name, ...(await page.evaluate(()=>{
        const v=document.querySelector('.jd-zv')||document.querySelector('.jd-figure'), r=e=>{const b=e.getBoundingClientRect();return {w:Math.round(b.width),h:Math.round(b.height)}}
        const box=document.querySelector('.jd-zv-content[data-sized]')
        return { view:{w:v.clientWidth,h:v.clientHeight}, scroll:{w:v.scrollWidth,h:v.scrollHeight}, box:box?r(box):null, img:[...v.querySelectorAll('img')].map(i=>({alt:i.alt,...r(i)})) }
      })) })
      if (output) await page.locator('section').screenshot({path:output+'/'+c.name+'.png'})
    }
  } finally {await browser.close()}
  console.log(JSON.stringify(result))`
