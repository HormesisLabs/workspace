import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import type { JudgeArtifact, JudgeCard } from '../../../shared/judge'
import { Pair } from '../surfaces/Media'
import { sliderContentSpan, sliderKeyPos, sliderSplitPx, SLIDER_START } from './judge-model'
import { JudgeViewer } from './JudgeViewer'

/**
 * 284 (founder, 1 Oct: "when I slide to after I expect to see after no?"). After was clipped from the left at the bar, so
 * pulling the bar toward the AFTER tag shrank After and revealed Before. BEFORE and AFTER are fixed at the two ends of the
 * slider's track, the position is the share of After on screen, it starts at the AFTER end, an end's label jumps there, and
 * the keys go the same way. Round 3 (PM, 2 Oct): the keys on the picture layer move the bar too and never flip the deck (F1),
 * nothing is written on the pictures (P1), the bar runs across the pictures and not the empty bands beside them (P2), and the
 * zoomed view opens where the card's bar is (P3). Checked in Chromium with the REAL viewer (bundled), a real mouse and keyboard:
 * Before painted blue, After orange.
 */

const pair = (over: Partial<Extract<JudgeArtifact, { kind: 'pair' }>> = {}): JudgeArtifact => ({ kind: 'pair', label: 'Needs you', before: { source: '/r/b.png', snapshot: '/ud/judge/c284/01-before-b.png' }, after: { source: '/r/a.png', snapshot: '/ud/judge/c284/01-after-a.png' }, ...over })
const card = (over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c284s', key: 'pair', version: 1, supersedes: null, supersededBy: null,
  title: 'Needs you rows', question: 'Approve the quieter Needs you?',
  artifacts: [pair()],
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date(Date.now() - 60_000).toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'Martin M.', provider: 'claude', group: 'Backend', projectId: 'hw', projectName: 'HormesisWorkspace', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})
const api = () => { (window as unknown as { workspace: unknown }).workspace = { judge: { viewed: vi.fn(async () => ({ card: null })), decide: vi.fn() } } }
beforeEach(api)
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const slider = () => screen.getAllByRole('slider', { name: /Before \/ after position/ })[0]
const end = (side: 'before' | 'after') => document.querySelector(`.judge-slider-end[data-side="${side}"]`) as HTMLButtonElement
const dragLayer = () => document.querySelector('.judge-slider-drag') as HTMLInputElement

describe('284: the slider goes toward the side it names', () => {
  it('starts at the AFTER end: the position is all After, the AFTER end is pressed', () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(SLIDER_START).toBe(100)
    expect(slider()).toHaveValue('100')
    expect(slider()).toHaveAttribute('aria-valuetext', '100 % After')
    expect(end('after')).toHaveAttribute('aria-pressed', 'true')
    expect(end('before')).toHaveAttribute('aria-pressed', 'false')
    expect(document.querySelector('.judge-slider')).toHaveAttribute('data-end', 'after')
  })

  it('BEFORE is the left end of the track and AFTER the right end', () => {
    render(<JudgeViewer card={card({ artifacts: [pair({ beforeLabel: 'release259', afterLabel: '284' })] })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    const track = document.querySelector('.judge-slider-track') as HTMLElement
    expect([...track.children].map(c => c.tagName === 'INPUT' ? 'track' : c.textContent)).toEqual(['Before · release259', 'track', 'After · 284'])
  })

  it('a click or tap on an end jumps fully to that side', () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.click(end('before'))
    expect(slider()).toHaveValue('0')
    expect(end('before')).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(end('after'))
    expect(slider()).toHaveValue('100')
  })

  it('arrow keys on the track follow it: → toward AFTER, ← toward BEFORE, Home / End to an end; they never flip the deck', () => {
    const onPrev = vi.fn(), onNext = vi.fn()
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} deck={{ index: 1, total: 3, onPrev, onNext }} />)
    fireEvent.keyDown(slider(), { key: 'ArrowLeft' })
    expect(slider()).toHaveValue('95')
    fireEvent.keyDown(slider(), { key: 'ArrowLeft' })
    expect(slider()).toHaveValue('90')
    fireEvent.keyDown(slider(), { key: 'ArrowRight' })
    expect(slider()).toHaveValue('95')
    fireEvent.keyDown(slider(), { key: 'Home' })
    expect(slider()).toHaveValue('0')
    fireEvent.keyDown(slider(), { key: 'End' })
    expect(slider()).toHaveValue('100')
    expect(onPrev).not.toHaveBeenCalled()
    expect(onNext).not.toHaveBeenCalled()
    // off the slider, ← / → still move through the deck
    fireEvent.keyDown(screen.getByRole('dialog', { name: /Decision/ }), { key: 'ArrowLeft' })
    expect(onPrev).toHaveBeenCalledTimes(1)
    expect([sliderKeyPos(100, 'ArrowRight'), sliderKeyPos(0, 'ArrowLeft'), sliderKeyPos(50, 'ArrowUp'), sliderKeyPos(50, 'ArrowDown'), sliderKeyPos(50, 'a')]).toEqual([100, 0, 55, 45, null])
  })

  it('F1: in a deck, ← / → on the picture layer (focused by a click or drag on the picture) move the bar and never flip the card', () => {
    const onPrev = vi.fn(), onNext = vi.fn()
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} deck={{ index: 1, total: 3, onPrev, onNext }} />)
    fireEvent.change(dragLayer(), { target: { value: '50' } })
    fireEvent.keyDown(dragLayer(), { key: 'ArrowLeft' })
    expect(slider()).toHaveValue('45')
    fireEvent.keyDown(dragLayer(), { key: 'ArrowRight' })
    fireEvent.keyDown(dragLayer(), { key: 'ArrowRight' })
    expect(slider()).toHaveValue('55')
    expect(onPrev).not.toHaveBeenCalled()
    expect(onNext).not.toHaveBeenCalled()
  })

  it('P3: the zoomed view opens where the card\'s bar is, and the card keeps where the zoom left it', () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.change(slider(), { target: { value: '30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Zoom' })) // 343-r2: a double-click now toggles 100 % ⇄ fit
    const zoom = screen.getByRole('dialog', { name: 'Zoomed picture' })
    const zoomed = zoom.querySelector('.judge-slider-track input') as HTMLInputElement
    expect(zoomed).toHaveValue('30')
    fireEvent.change(zoomed, { target: { value: '70' } })
    fireEvent.keyDown(screen.getByRole('dialog', { name: /Judge:/ }), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Zoomed picture' })).toBeNull()
    expect(slider()).toHaveValue('70')
  })

  it('the agent-surface pair starts at After too, and its ends jump', () => {
    render(<Pair before="/ud/b.png" after="/ud/a.png" label="Surface pair" />)
    expect(slider()).toHaveValue('100')
    fireEvent.click(end('before'))
    expect(slider()).toHaveValue('0')
  })

  it('side by side keeps BEFORE on the left and AFTER on the right', () => {
    render(<JudgeViewer card={card({ artifacts: [pair({ format: 'document', before: { source: '/r/b.png', snapshot: '/ud/b.png' }, after: { source: '/r/a.png', snapshot: '/ud/a.png' } })] })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect([...document.querySelectorAll('.jd-doc')].map(d => (d as HTMLElement).dataset.side)).toEqual(['before', 'after'])
  })

  it('P2: the bar runs across the pictures\' drawn span, not the box', () => {
    // 1:2 pictures in a 700×350 box are drawn 175 px wide, centred: 262.5 … 437.5
    expect(sliderContentSpan({ w: 700, h: 350 }, [{ w: 600, h: 1200 }, { w: 600, h: 1200 }])).toEqual({ left: 262.5, width: 175 })
    // a box-shaped picture fills it; a wide one with a tall one spans the wide one
    expect(sliderContentSpan({ w: 700, h: 350 }, [{ w: 1400, h: 700 }, null])).toEqual({ left: 0, width: 700 })
    expect(sliderContentSpan({ w: 700, h: 350 }, [{ w: 1200, h: 300 }, { w: 600, h: 1200 }])).toEqual({ left: 0, width: 700 })
    // nothing known yet: no span (the bar runs across the box)
    expect(sliderContentSpan({ w: 700, h: 350 }, [null, undefined])).toBeNull()
    expect(sliderContentSpan({ w: 0, h: 0 }, [{ w: 10, h: 10 }])).toBeNull()
    expect([0, 50, 100].map(p => sliderSplitPx({ left: 262.5, width: 175 }, p))).toEqual([262.5, 350, 437.5])
  })
})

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
type Px = { before: number; after: number }
type State = Px & { value: string; span: string; split: number | null }
type Box = { x: number; y?: number; width: number; height?: number }
type Run = {
  open: State; steps: State[]; tapBefore: State; tapAfter: State
  geo: { track: Box; beforeEnd: Box; afterEnd: Box; box: Box; drag: Box; pictures: Box }
  click: { value: string; handleX: number; clickX: number }
  clickKeys: { value: string; prev: number; next: number }
  textOnPictures: string
}
// The real viewer at a phone width, the deck card and the large view; pictures the shape of the box (2:1), tall (1:2, the
// letterboxed case of P2) and mixed (Before wide, After tall).
const CASES = [
  { id: 'card-wide', viewport: { width: 820, height: 900 }, large: false, before: [1200, 600], after: [1200, 600] },
  { id: 'card-tall', viewport: { width: 820, height: 900 }, large: false, before: [600, 1200], after: [600, 1200] },
  { id: 'card-mixed', viewport: { width: 820, height: 900 }, large: false, before: [1200, 600], after: [600, 1200] },
  { id: 'phone-wide', viewport: { width: 400, height: 800 }, large: false, before: [1200, 600], after: [1200, 600] },
  { id: 'large-wide', viewport: { width: 1500, height: 960 }, large: true, before: [1200, 600], after: [1200, 600] },
] as const
const STEPS = 20
let measured: Record<string, Run> = {}

describe.skipIf(!chromium)('284 slider in Chromium, the real viewer: pulling toward AFTER shows more After, every step shows a change', () => {
  beforeAll(async () => {
    api()
    // Tailwind's classes from the real markup (jsdom), the same pipeline as 249/271
    const r = render(<JudgeViewer card={card({ artifacts: [pair({ beforeLabel: 'release259', afterLabel: '284' })] })} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} deck={{ index: 1, total: 3, onPrev: () => {}, onNext: () => {} }} />)
    await act(async () => {})
    const markup = document.body.innerHTML
    r.unmount()
    const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
    const css = (await postcss([tailwind({ content: [{ raw: markup }] } as never)]).process(readFileSync('src/renderer/index.css', 'utf8'), { from: undefined })).css + '\n' + cssFiles('src/renderer').map(f => readFileSync(f, 'utf8')).join('\n')
    const output = process.env.HW284_OUTPUT
    if (output) mkdirSync(output, { recursive: true })
    // the real JudgeViewer, bundled for the page; a deck of 3 so ← / → leaking to the card would show in __prev / __next
    const entry = `import { createRoot } from 'react-dom/client'; import { JudgeViewer } from './JudgeViewer'
      window.__prev = 0; window.__next = 0
      window.workspace = { judge: { viewed: async () => ({ card: null }), decide: async () => ({}) } }
      window.__mount = (card, large) => createRoot(document.getElementById('root')).render(<JudgeViewer card={card} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} size={large ? 'large' : 'default'} deck={{ index: 1, total: 3, onPrev: () => { window.__prev++ }, onNext: () => { window.__next++ } }} />)`
    const script = `import { chromium } from '@playwright/test'
      import { build } from 'esbuild'
      let input=''; for await (const c of process.stdin) input+=c
      const { exe, cases, css, entry, dir, cardJson, steps, output }=JSON.parse(input), result={}
      const bundle=(await build({ stdin:{ contents:entry, resolveDir:dir, loader:'tsx' }, bundle:true, write:false, format:'iife', jsx:'automatic', loader:{'.css':'empty','.svg':'dataurl','.png':'dataurl'}, define:{'process.env.NODE_ENV':'"production"'}, logLevel:'silent' })).outputFiles[0].text
      const browser=await chromium.launch({ executablePath:exe })
      try {
        for (const c of cases) {
          const page=await browser.newPage({ viewport:c.viewport, deviceScaleFactor:1 })
          await page.setContent('<html data-theme="dark"><head><style>'+css+'</style></head><body style="margin:0;background:rgb(var(--bg));font-family:system-ui"><div id="root"></div></body></html>')
          await page.addScriptTag({ content:bundle })
          await page.evaluate(([card,large])=>window.__mount(card,large),[cardJson,c.large])
          await page.waitForSelector('.judge-slider img[alt="After"]')
          await page.waitForTimeout(300) // the large view's scale-in
          // the snapshots are hw-file:// in the app; here the same <img> elements get the pictures, and their real load events fire
          await page.evaluate(([b,a])=>Promise.all([['Before','#005aff','BEFORE',b],['After','#ff7800','AFTER',a]].map(([alt,fill,word,[w,h]])=>new Promise(res=>{const cv=document.createElement('canvas');cv.width=w;cv.height=h;const g=cv.getContext('2d');g.fillStyle=fill;g.fillRect(0,0,w,h);g.fillStyle='#fff';g.font='bold '+Math.round(Math.min(w,h)/5)+'px system-ui';g.textAlign='center';g.fillText(word,w/2,h/2+Math.min(w,h)/14);const i=document.querySelector('.judge-slider img[alt="'+alt+'"]');i.onload=()=>res();i.src=cv.toDataURL()}))),[c.before,c.after])
          await page.waitForTimeout(80)
          const box=await page.evaluate(()=>{const b=document.querySelector('.judge-slider').getBoundingClientRect();return {x:b.x+1,y:b.y+1,width:b.width-2,height:b.height-2}})
          await page.addStyleTag({ content:'.px-measure .judge-slider-handle{visibility:hidden}' })
          // the pictures only (bar and knob hidden while counting): Before blue, After orange
          const count=async()=>{
            await page.evaluate(()=>document.documentElement.classList.add('px-measure'))
            const shot=(await page.screenshot({clip:box})).toString('base64')
            await page.evaluate(()=>document.documentElement.classList.remove('px-measure'))
            return page.evaluate(async b64=>{const img=new Image();img.src='data:image/png;base64,'+b64;await img.decode();const cv=document.createElement('canvas');cv.width=img.width;cv.height=img.height;const g=cv.getContext('2d');g.drawImage(img,0,0);const d=g.getImageData(0,0,cv.width,cv.height).data;let before=0,after=0;for(let i=0;i<d.length;i+=4){if(d[i+2]>200&&d[i]<40)before++;if(d[i]>230&&d[i+2]<40)after++}return {before,after}},shot)
          }
          const state=async()=>({ ...(await count()), ...(await page.evaluate(()=>{const s=document.querySelector('.judge-slider');const v=s.style.getPropertyValue('--split');return {value:document.querySelector('.judge-slider-track input').value,span:s.dataset.span,split:v?parseFloat(v):null}})) })
          const shot=async name=>{ if(output) await page.screenshot({path:output+'/'+c.id+'-'+name+'.png',clip:{x:Math.max(0,box.x-14),y:Math.max(0,box.y-14),width:box.width+28,height:box.height+28+52}}) }
          const r={}
          r.open=await state(); await shot('open')
          // the keyboard on the track, from the AFTER end toward BEFORE, one step at a time
          await page.focus('.judge-slider-track input')
          r.steps=[]
          for (let i=0;i<steps;i++) { await page.keyboard.press('ArrowLeft'); r.steps.push(await state()); if(i===9) await shot('keys-50') }
          await page.click('.judge-slider-end[data-side="before"]'); r.tapBefore=await state(); await shot('tap-before')
          await page.click('.judge-slider-end[data-side="after"]'); r.tapAfter=await state()
          r.geo=await page.evaluate(()=>{const q=s=>{const b=document.querySelector(s).getBoundingClientRect();return {x:b.x,y:b.y,width:b.width,height:b.height}};const s=document.querySelector('.judge-slider'),bx=s.getBoundingClientRect(),l=parseFloat(s.style.getPropertyValue('--span-l')),w=parseFloat(s.style.getPropertyValue('--span-w'));return {track:q('.judge-slider-track'),beforeEnd:q('.judge-slider-end[data-side="before"]'),afterEnd:q('.judge-slider-end[data-side="after"]'),box:q('.judge-slider'),drag:q('.judge-slider-drag'),pictures:{x:bx.x+s.clientLeft+l,width:w}}})
          // a real click on the picture a quarter of the way across it, then ← on what the click focused (F1, in a deck)
          const clickX=r.geo.drag.x+r.geo.drag.width*0.25
          // 343-r2: a tall pair takes the readable width fit and scrolls in its view (.jd-zv), so the click goes to the middle
          // of the part of the picture on screen, not of the whole (scrolled) box
          const clickY=await page.evaluate(()=>{const s=document.querySelector('.judge-slider').getBoundingClientRect();const v=(document.querySelector('.judge-slider').closest('.jd-zv')??document.querySelector('.judge-slider')).getBoundingClientRect();const top=Math.max(s.top,v.top),bottom=Math.min(s.bottom,v.bottom);return (top+bottom)/2})
          await page.mouse.click(clickX, clickY)
          r.click={ value:await page.evaluate(()=>document.querySelector('.judge-slider-track input').value), handleX:await page.evaluate(()=>{const b=document.querySelector('.judge-slider-handle').getBoundingClientRect();return b.x+b.width/2}), clickX }
          await shot('click-25')
          await page.keyboard.press('ArrowLeft')
          r.clickKeys={ value:await page.evaluate(()=>document.querySelector('.judge-slider-track input').value), prev:await page.evaluate(()=>window.__prev), next:await page.evaluate(()=>window.__next) }
          r.textOnPictures=await page.evaluate(()=>document.querySelector('.judge-slider').innerText)
          result[c.id]=r
          await page.close()
        }
      } finally { await browser.close() }
      console.log(JSON.stringify(result))`
    const cardJson = card({ artifacts: [pair({ beforeLabel: 'release259', afterLabel: '284' })] })
    measured = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify({ exe: chromium, cases: CASES, css, entry, dir: resolve('src/renderer/components/judge'), cardJson, steps: STEPS, output }), encoding: 'utf8', timeout: 240000, maxBuffer: 64 << 20, env: hermeticEnv(process.env) }))
    if (output) writeFileSync(join(output, 'measured.json'), JSON.stringify(measured, null, 2))
  }, 300000)

  const ids = CASES.map(c => [c.id] as const)
  const share = (s: Px) => s.after / (s.after + s.before)

  it.each(ids)('%s: the card opens all After; tapping BEFORE shows all Before, tapping AFTER all After', (id) => {
    const m = measured[id]
    expect([m.open.value, m.open.span], JSON.stringify(m.open)).toEqual(['100', 'pictures'])
    expect(m.open.before, `Before on screen when the card opens: ${JSON.stringify(m.open)}`).toBe(0)
    expect(m.open.after).toBeGreaterThan(0)
    expect([m.tapBefore.value, m.tapBefore.after, m.tapBefore.before > 0], JSON.stringify(m.tapBefore)).toEqual(['0', 0, true])
    expect([m.tapAfter.value, m.tapAfter.before, m.tapAfter.after > 0], JSON.stringify(m.tapAfter)).toEqual(['100', 0, true])
  })

  it.each(ids)('%s: every ← step on the track shows less After and more Before (P2: no step lands in an empty band)', (id) => {
    const m = measured[id]
    const path = [m.open, ...m.steps]
    expect(path.map(s => Number(s.value))).toEqual(Array.from({ length: STEPS + 1 }, (_, i) => 100 - 5 * i))
    const seen = path.map(s => `${s.value}:${s.before}/${s.after}`).join(' ')
    for (let i = 1; i < path.length; i++) {
      expect(path[i].before, seen).toBeGreaterThanOrEqual(path[i - 1].before)
      expect(path[i].after, seen).toBeLessThanOrEqual(path[i - 1].after)
      // a visible change at EVERY step (5 % of the pictures' span), and in the right direction
      expect(path[i].before > path[i - 1].before || path[i].after < path[i - 1].after, `step ${i} changed nothing on screen: ${seen}`).toBe(true)
    }
    if (id !== 'card-mixed') for (let i = 1; i < path.length; i++) expect(share(path[i]), seen).toBeLessThan(share(path[i - 1]))
  })

  it.each(ids)('%s: the bar and the drag layer span the pictures; a click a quarter across the picture puts the bar under the pointer', (id) => {
    const m = measured[id], g = m.geo
    expect(Math.abs(g.drag.x - g.pictures.x), JSON.stringify(g)).toBeLessThan(1)
    expect(Math.abs(g.drag.width - g.pictures.width), JSON.stringify(g)).toBeLessThan(1)
    expect(Math.abs(Number(m.click.value) - 25), JSON.stringify(m.click)).toBeLessThanOrEqual(2)
    expect(Math.abs(m.click.handleX - m.click.clickX), JSON.stringify(m.click)).toBeLessThanOrEqual(g.pictures.width * 0.02 + 1)
  })

  it.each(ids)('%s: F1, after a click on the picture, ← moves the bar and the deck stays on its card', (id) => {
    const m = measured[id]
    expect(m.clickKeys, JSON.stringify(m)).toEqual({ value: String(Number(m.click.value) - 5), prev: 0, next: 0 })
  })

  it.each(ids)('%s: BEFORE at the left end of the track, AFTER at its right, under the pictures; nothing written on the pictures', (id) => {
    const { geo: g, textOnPictures } = measured[id]
    expect(g.beforeEnd.x - g.track.x).toBeLessThan(1)
    expect(g.track.x + g.track.width - (g.afterEnd.x + g.afterEnd.width)).toBeLessThan(1)
    expect(g.beforeEnd.x + g.beforeEnd.width).toBeLessThan(g.afterEnd.x)
    expect(textOnPictures.trim()).toBe('')
  })
})
