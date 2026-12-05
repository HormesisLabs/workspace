import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import type { JudgeCard } from '../../../shared/judge'
import { Pair } from '../surfaces/Media'
import { JudgeViewer } from './JudgeViewer'

/**
 * 271 (founder, 1 Oct: "I like the bar to pull, the issue is that both before and after somehow drew on top of each other"):
 * the before/after slider shows ONLY After left of the bar and ONLY Before right of it (284-r2: the bar's position is the share
 * of After, BEFORE at the track's left end and AFTER at its right) — at any card width, any picture shape, wherever the bar is,
 * and whichever picture loads first. Checked on real pixels in Chromium (jsdom has no layout), Before painted red and After
 * blue, as in 249.
 */

const card = (over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c271', key: 'pair', version: 1, supersedes: null, supersededBy: null,
  title: 'Grouped move notices', question: 'Approve the grouped move notices?',
  artifacts: [{ kind: 'pair', label: 'Move all', before: { source: '/r/b.png', snapshot: '/ud/judge/c271/01-before.png' }, after: { source: '/r/a.png', snapshot: '/ud/judge/c271/01-after.png' } }],
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date(Date.now() - 60_000).toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: 'Mila F.', provider: 'claude', group: 'Backend', projectId: 'hw', projectName: 'HormesisWorkspace', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
})
const api = () => { (window as unknown as { workspace: unknown }).workspace = { judge: { viewed: vi.fn(async () => ({ card: null })), decide: vi.fn() } } }
beforeEach(api)
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('271: the pair keeps its pull bar', () => {
  it('Before and After are one slider with its bar and both track ends', () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(screen.getByRole('slider', { name: /Before \/ after position/ })).toBeInTheDocument()
    expect(screen.getByAltText('Before')).toHaveAttribute('src', 'hw-file://local/ud/judge/c271/01-before.png')
    expect(screen.getByAltText('After')).toHaveAttribute('src', 'hw-file://local/ud/judge/c271/01-after.png')
    expect(screen.getByText('Before', { selector: '.judge-slider-end .judge-side-word' })).toBeInTheDocument()
    expect(screen.getByText('After', { selector: '.judge-slider-end .judge-side-word' })).toBeInTheDocument()
    expect(document.querySelector('.judge-slider-tag')).toBeNull()
  })

  // 343-r2 (founder brief, 5 Oct): a double-click on a picture toggles 100 % ⇄ fit, the slider too; Z (or the button) enlarges.
  it('Z enlarges the pair (a click drags the bar); Esc closes it', () => {
    render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    fireEvent.keyDown(screen.getByRole('dialog', { name: /Judge:/ }), { key: 'z' })
    const zoom = screen.getByRole('dialog', { name: 'Zoomed picture' })
    expect(within(zoom).getByRole('slider', { name: /Before \/ after position/ })).toBeInTheDocument()
    fireEvent.keyDown(screen.getByRole('dialog', { name: /Judge:/ }), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Zoomed picture' })).toBeNull()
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
type Rect = { x: number; y: number; width: number; height: number }
/** Pixel counts in the slider box: red = Before, blue = After, each side of the bar (a 4 px strip around the bar is skipped). */
type Pixels = { leftRed: number; leftBlue: number; rightRed: number; rightBlue: number }
type Stage = { slider: Rect; before: Rect; after: Rect; media: Rect | null }
type Measurement = { surface: string; width: number; pair: string; unloaded: Stage; afterOnly: Stage; loaded: Stage; pixels: Record<string, Pixels> }

// The media area a card gives the pair: dock-narrow (420 px window), the deck card (760 px) and the large view;
// the agent surface's Pair is checked at a pane width.
const WIDTHS = [{ width: 370, height: 420 }, { width: 758, height: 460 }, { width: 1450, height: 640 }]
const PAIRS: Record<string, { before: [number, number]; after: [number, number] }> = {
  screenshots: { before: [1280, 800], after: [1280, 800] },
  tall: { before: [600, 2400], after: [600, 2400] },
  wide: { before: [2400, 400], after: [2400, 400] },
  mixed: { before: [2400, 400], after: [600, 2400] },
}
const POSITIONS = [30, 50, 70]
let measured: Measurement[] = []

describe.skipIf(!chromium)('271 slider in Chromium: only After left of the bar, only Before right of it', () => {
  beforeAll(async () => {
    api()
    const r = render(<JudgeViewer card={card()} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    await act(async () => {})
    const card271 = (r.container.querySelector('.jd-media') as HTMLElement).outerHTML
    r.unmount()
    const s = render(<Pair before="/ud/b.png" after="/ud/a.png" label="Surface pair" />)
    const surface = s.container.innerHTML
    s.unmount()
    const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
    const css = (await postcss([tailwind({ content: [{ raw: card271 + surface }] } as never)]).process(readFileSync('src/renderer/index.css', 'utf8'), { from: undefined })).css + '\n' + cssFiles('src/renderer').map(f => readFileSync(f, 'utf8')).join('\n')
    const output = process.env.HW271_OUTPUT
    if (output) mkdirSync(output, { recursive: true })
    const cases = [
      ...Object.keys(PAIRS).flatMap(pair => WIDTHS.map(w => ({ surface: 'card', html: card271, pair, ...w }))),
      ...Object.keys(PAIRS).map(pair => ({ surface: 'agent-surface', html: surface, pair, width: 640, height: 900 })),
    ]
    const script = `import { chromium } from '@playwright/test'
      let input=''; for await (const c of process.stdin) input+=c
      const { exe, cases, css, pairs, positions, output }=JSON.parse(input), result=[]
      const browser=await chromium.launch({ executablePath:exe })
      try {
        const page=await browser.newPage({ viewport:{width:1500,height:960}, deviceScaleFactor:1 })
        for (const c of cases) {
          const natural=pairs[c.pair]
          // the real markup with its pictures NOT loaded yet (src removed): the first paint knows no image size
          await page.setContent('<html data-theme="dark"><head><style>'+css+'</style></head><body style="margin:0;padding:16px;background:rgb(var(--bg));font-family:system-ui"><section style="width:'+c.width+'px;height:'+c.height+'px;display:flex;flex-direction:column">'+c.html.replace(/ src="[^"]*"/g,'')+'</section></body></html>')
          const stage=()=>page.evaluate(()=>{
            const rect=e=>{if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}}
            return {slider:rect(document.querySelector('.judge-slider')),before:rect(document.querySelector('img[alt="Before"]')),after:rect(document.querySelector('img[alt="After"]')),media:rect(document.querySelector('.jd-media'))}
          })
          const png=([w,h],fill)=>page.evaluate(([w,h,fill])=>{const c=document.createElement('canvas');c.width=w;c.height=h;const g=c.getContext('2d');g.fillStyle=fill;g.fillRect(0,0,w,h);return c.toDataURL()},[w,h,fill])
          const load=async(alt,url)=>{await page.evaluate(([alt,url])=>new Promise(res=>{const i=document.querySelector('img[alt="'+alt+'"]');i.onload=()=>res();i.src=url}),[alt,url]);await page.waitForTimeout(50)}
          const unloaded=await stage()
          await load('After', await png(natural.after,'#0000ff'))      // After arrives first …
          const afterOnly=await stage()
          await load('Before', await png(natural.before,'#ff0000'))    // … then Before
          const loaded=await stage()
          const pixels={}
          for (const pos of positions) {
            await page.evaluate(pos=>document.querySelector('.judge-slider').style.setProperty('--pos',pos+'%'),pos)
            // hide the chrome drawn over the pictures (bar, knob, tags): only the two picture layers are counted
            await page.addStyleTag({content:'.judge-slider-handle,.judge-slider-tag{visibility:hidden}'})
            const box=loaded.slider, shot=(await page.screenshot({clip:box})).toString('base64')
            pixels[pos]=await page.evaluate(async([b64,pos])=>{
              const img=new Image(); img.src='data:image/png;base64,'+b64; await img.decode()
              const c=document.createElement('canvas'); c.width=img.width; c.height=img.height; const g=c.getContext('2d'); g.drawImage(img,0,0)
              const d=g.getImageData(0,0,c.width,c.height).data, bar=c.width*pos/100, n={leftRed:0,leftBlue:0,rightRed:0,rightBlue:0}
              for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++){
                if(Math.abs(x-bar)<4)continue
                const i=(y*c.width+x)*4,r=d[i],gr=d[i+1],bl=d[i+2]
                const red=r>200&&gr<60&&bl<60, blue=bl>200&&r<60&&gr<60, side=x<bar?'left':'right'
                if(red)n[side+'Red']++; if(blue)n[side+'Blue']++
              }
              return n
            },[shot,pos])
            if(output&&pos===50) await page.locator('section').screenshot({path:output+'/'+c.surface+'-'+c.pair+'-'+c.width+'.png'})
          }
          result.push({ surface:c.surface, width:c.width, pair:c.pair, unloaded, afterOnly, loaded, pixels })
        }
      } finally {await browser.close()}
      console.log(JSON.stringify(result))`
    measured = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify({ exe: chromium, cases, css, pairs: PAIRS, positions: POSITIONS, output }), encoding: 'utf8', timeout: 120000, env: hermeticEnv(process.env) }))
    if (output) writeFileSync(join(output, 'pixels.json'), JSON.stringify(measured, null, 2))
  }, 150000)

  const cardCases = Object.keys(PAIRS).flatMap(pair => WIDTHS.map(w => ['card', pair, w.width] as const))
  const surfaceCases = Object.keys(PAIRS).map(pair => ['agent-surface', pair, 640] as const)
  it.each([...cardCases, ...surfaceCases])('%s · %s at %spx: left of the bar only After, right of it only Before (bar at 30, 50 and 70 percent)', (surface, pair, width) => {
    const m = measured.find(x => x.surface === surface && x.pair === pair && x.width === width)!
    for (const pos of POSITIONS) {
      const p = m.pixels[pos]
      expect(p.leftRed, `Before shows left of the bar at ${pos}%: ${JSON.stringify(p)}`).toBe(0)
      expect(p.rightBlue, `After shows right of the bar at ${pos}%: ${JSON.stringify(p)}`).toBe(0)
      // a centred tall picture can sit wholly on one side of a bar at 30/70 %; at 50 % the bar crosses every picture
      if (pos === 50) { expect(p.leftBlue, 'After missing at 50%').toBeGreaterThan(0); expect(p.rightRed, 'Before missing at 50%').toBeGreaterThan(0) }
    }
  })
  it.each(cardCases)('%s · %s at %spx: both pictures share one box inside the card, the same before and after they load', (_s, pair, width) => {
    const m = measured.find(x => x.surface === 'card' && x.pair === pair && x.width === width)!
    const inside = (a: Rect, b: Rect) => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.x + a.width <= b.x + b.width + 0.5 && a.y + a.height <= b.y + b.height + 0.5
    expect(m.loaded.before, JSON.stringify(m.loaded)).toEqual(m.loaded.after)
    expect(inside(m.loaded.before, m.loaded.slider), JSON.stringify(m.loaded)).toBe(true)
    expect(inside(m.loaded.slider, m.loaded.media!), JSON.stringify(m.loaded)).toBe(true)
    expect(m.unloaded.slider, JSON.stringify(m)).toEqual(m.loaded.slider)
    expect(m.afterOnly.slider, JSON.stringify(m)).toEqual(m.loaded.slider)
  })
})
