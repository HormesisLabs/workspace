import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import { JudgeViewer } from '../judge/JudgeViewer'
import type { JudgeCard } from '../../../shared/judge'
import type { LeafNode } from '../../utils/splitTree'

// The PTY is outside this chrome regression. Keep the real pane frame; never start a session.
vi.mock('./TerminalPane', () => ({ TerminalPane: () => <div>Terminal session</div> }))
const { TerminalSplitTree } = await import('./TerminalSplitTree')
const close = vi.fn()
const tree = (kind: string) => <TerminalSplitTree node={{ kind: 'leaf', id: 'p249', sessionId: 's249', paneKind: kind === 'terminal' ? 'shell' : 'view', viewKind: kind, title: kind === 'preview' ? 'Release notes' : kind, viewState: kind === 'preview' ? { path: '/project/RELEASE.md' } : { surfaceId: 'surface249' } } as LeafNode} tabId="t249" visibleTab activePaneId="p249" inSplit onActivatePane={() => {}} onClosePane={close} onTitleChange={() => {}} />
function api() {
  Object.assign(window, { workspace: {
    archive: { counts: async () => null },
    judge: { viewed: async () => ({ card: null }) },
    previewStat: async () => ({ mtimeMs: 1, size: 100 }),
    readTextFile: async () => ({ ok: true, text: '# Release notes\n\nThe preview remains readable while pane options are available.\n\n- Open the file in your editor\n- Review changes here', size: 100 }),
    openPath: vi.fn(async () => {}),
    listEditors: async () => ({ editors: [{ id: 'vscode', name: 'Visual Studio Code' }, { id: 'textedit', name: 'TextEdit' }] }),
    openInEditor: vi.fn(async () => {}),
    tabs: { renamePane: vi.fn(async () => {}), setPaneColor: vi.fn(async () => {}) },
    surfaces: { get: async () => ({ surface: { id: 'surface249', title: 'Release notes', viewer: 'markdown', version: 1, content: { kind: 'markdown', text: 'Ready to review' }, provenance: { agentName: 'Alex Z.', provider: 'codex' } } }), viewers: async () => ({ viewers: [] }), onUpdated: () => () => {} },
  } })
}
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('keeps the menu actions and terminal chrome working', async () => {
  api()
  const r = render(tree('preview'))
  await act(async () => {})
  fireEvent.click(screen.getByRole('button', { name: 'Pane menu' }))
  fireEvent.click(screen.getByText('Close pane'))
  expect(close).toHaveBeenCalledOnce()
  r.unmount()
  render(tree('terminal'))
  expect(screen.queryByRole('button', { name: 'Pane menu' })).toBeNull()
  expect(screen.getByTitle(/Close pane/)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Eject pane to new tab' })).toBeTruthy()
})

it('JudgeViewer owns its dialog controls and receives no pane-menu overlay', () => {
  api()
  const card = { id: 'j249', key: 'j249', version: 1, title: 'Release notes', question: 'Approve the release notes?', artifacts: [], choices: { approve: true, reject: true, pick: [] }, state: 'pending', createdAt: '2026-09-28T08:00:00Z', provenance: {}, delivery: { state: 'none' }, audit: [] } as unknown as JudgeCard
  render(<JudgeViewer card={card} now={Date.parse(card.createdAt)} onClose={() => {}} onOpenCard={() => {}} />)
  expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Pane menu' })).toBeNull()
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
type Measurement = { kind: string; width: number; menu: Rect; control: Rect; pane: Rect; before: Rect[]; after: Rect[]; hit: boolean; menuHit: boolean; quiet: string; hovered: string; focused: string; others: Rect[]; obscured: string[] }
const intersects = (a: Rect, b: Rect) => Math.min(a.x + a.width, b.x + b.width) > Math.max(a.x, b.x) && Math.min(a.y + a.height, b.y + b.height) > Math.max(a.y, b.y)
let measured: Measurement[] = []

describe.skipIf(!chromium)('249 pane menu and toolbar boxes in Chromium', () => {
  beforeAll(async () => {
    api()
    const cases: Array<{ kind: string; html: string }> = []
    for (const kind of ['preview', 'preview-editor', 'surface']) {
      const r = render(tree(kind === 'preview-editor' ? 'preview' : kind)); await act(async () => {})
      if (kind === 'preview-editor') await act(async () => { fireEvent.click(screen.getByTitle('Open in editor…')) })
      cases.push({ kind, html: r.container.innerHTML }); r.unmount()
    }
    const all = cases.map(c => c.html).join('')
    const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
    const css = (await postcss([tailwind({ content: [{ raw: all }] } as never)]).process(readFileSync('src/renderer/index.css', 'utf8'), { from: undefined })).css + '\n' + cssFiles('src/renderer').map(f => readFileSync(f, 'utf8')).join('\n')
    const output = process.env.HW249_OUTPUT
    if (output) mkdirSync(output, { recursive: true })
    const script = `import { chromium } from '@playwright/test'
      let input=''; for await (const c of process.stdin) input+=c
      const { exe, cases, css, output }=JSON.parse(input), result=[]
      const browser=await chromium.launch({ executablePath:exe })
      try {
        const page=await browser.newPage({ viewport:{width:1040,height:500},deviceScaleFactor:2 })
        for (const c of cases) for (const width of [280,320,480,960]) {
          await page.setContent('<html data-theme="dark"><head><style>'+css+'</style></head><body style="margin:0;padding:24px;background:rgb(var(--bg));font-family:system-ui"><section style="width:'+width+'px;height:360px">'+c.html+'</section></body></html>')
          await page.mouse.move(1020,480)
          await page.waitForTimeout(200)
          const control=c.kind.startsWith('preview')?'[title="Open in default app"]':'.surface-pane-head span'
          const boxes=()=>page.locator('section input, section button, .surface-pane-head').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}}))
          const before=await boxes()
          const quiet=await page.getByRole('button',{name:'Pane menu',exact:true}).evaluate(e=>getComputedStyle(e).opacity)
          await page.getByRole('button',{name:'Pane menu',exact:true}).hover({force:true})
          await page.waitForTimeout(200)
          const data=await page.evaluate(control=>{
            const m=document.querySelector('[aria-label="Pane menu"]'), c=document.querySelector(control), p=document.querySelector('section')
            const rect=e=>{const r=e.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}}
            const hit=e=>{const r=e.getBoundingClientRect(),at=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return e===at||e.contains(at)}
            return {menu:rect(m),control:rect(c),pane:rect(p),hit:hit(c),menuHit:hit(m),hovered:getComputedStyle(m).opacity,others:[...p.querySelectorAll('button,input')].filter(e=>e!==m).map(rect),obscured:[...p.querySelectorAll('button')].filter(e=>e!==m).filter(e=>{const r=e.getBoundingClientRect();return [.25,.5,.75].some(x=>[.25,.5,.75].some(y=>{const at=document.elementFromPoint(r.x+r.width*x,r.y+r.height*y);return e!==at&&!e.contains(at)}))}).map(e=>e.title||e.textContent)}
          },control)
          await page.mouse.move(1020,480)
          await page.getByRole('button',{name:'Pane menu',exact:true}).focus()
          await page.waitForTimeout(200)
          const focused=await page.getByRole('button',{name:'Pane menu',exact:true}).evaluate(e=>getComputedStyle(e).opacity)
          result.push({kind:c.kind,width,...data,quiet,focused,before,after:await boxes()})
          await page.getByRole('button',{name:'Pane menu',exact:true}).hover({force:true})
          await page.getByRole('button',{name:'Pane menu',exact:true}).evaluate(e=>e.blur())
          if(output) await page.locator('section').screenshot({path:output+'/'+c.kind+'-'+width+'.png'})
        }
      } finally {await browser.close()}
      console.log(JSON.stringify(result))`
    measured = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify({ exe: chromium, cases, css, output }), encoding: 'utf8', timeout: 120000, env: hermeticEnv(process.env) }))
    if (output) writeFileSync(join(output, 'boxes.json'), JSON.stringify(measured, null, 2))
  }, 150000)
  it.each([280,320,480,960])('hovered Preview toolbar stays clear at %spx, without a layout jump', width => {
    const m = measured.find(m => m.kind === 'preview' && m.width === width)!
    expect(m.menu.width).toBeGreaterThan(0)
    expect(intersects(m.menu, m.control), JSON.stringify(m)).toBe(false)
    expect(m.control.x + m.control.width).toBeLessThanOrEqual(m.pane.x + m.pane.width)
    expect(m.hit).toBe(true)
    expect(m.obscured).toEqual([])
    expect(m.menuHit).toBe(true)
    expect(m.others.every(r => !intersects(m.menu, r))).toBe(true)
    expect(m.quiet).toBe('0')
    expect(m.hovered).toBe('1')
    expect(m.focused).toBe('1')
    expect(m.after).toEqual(m.before)
  })
  it.each([280,320,480,960])('Surface header stays clear at %spx, without a layout jump', width => {
    const m = measured.find(m => m.kind === 'surface' && m.width === width)!
    expect(intersects(m.menu, m.control), JSON.stringify(m)).toBe(false)
    expect(m.menuHit).toBe(true)
    expect(m.others.every(r => !intersects(m.menu, r))).toBe(true)
    expect(m.quiet).toBe('0')
    expect(m.hovered).toBe('1')
    expect(m.focused).toBe('1')
    expect(m.after).toEqual(m.before)
  })
  it.each([280,320,480,960])('Open in buttons and the editor dropdown are fully clickable at %spx', width => {
    const m = measured.find(m => m.kind === 'preview-editor' && m.width === width)!
    expect(m.obscured).toEqual([])
    expect(m.hit).toBe(true)
    expect(m.others.every(r => !intersects(m.menu, r))).toBe(true)
    expect(m.after).toEqual(m.before)
  })

})
