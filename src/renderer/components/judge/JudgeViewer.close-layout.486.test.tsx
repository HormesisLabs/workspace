import { cleanup, render } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hermeticEnv } from '../../../shared/hermetic-env'
import type { JudgeCard } from '../../../shared/judge'
import { JudgeViewer } from './JudgeViewer'

const card = (id = '474'): JudgeCard => ({
  id, key: id, version: 1, supersedes: null, supersededBy: null,
  title: 'Layouts', question: 'Which layout?', artifacts: ['One', 'Two'].map((label, i) => ({ kind: 'image', label, source: `/r/${i}.png`, snapshot: `/r/${i}.png` })),
  choices: { approve: false, reject: false, pick: ['One', 'Two'], defaultPick: 'Two', pickInfo: { One: { artifact: 0, note: 'First layout' }, Two: { artifact: 1, note: 'Second layout' } } },
  commentRequired: false, blocking: false, expiresAt: null, createdAt: new Date().toISOString(),
  provenance: { paneId: null, sessionId: null, tabId: null, agentName: null, provider: null, group: null, projectId: null, projectName: null, runId: null, nodeId: null, cwd: null, git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [],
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
const modes = ['deck', 'single', 'large', 'anchored'] as const
const fixtures = modes.flatMap(mode => [true, false].map(pictures => ({ mode, pictures })))
const cases = fixtures.flatMap(fixture => ['dark', 'light'].flatMap(theme => [360, 760, 1400].map(width => ({ ...fixture, theme, width }))))
describe.skipIf(!chromium)('Close button geometry in Chromium', () => {
  let results: Array<{ rightGap: number; centerDelta: number; visible: boolean; last: boolean }> = []
  beforeAll(async () => {
    Object.assign(window, { workspace: { judge: { viewed: vi.fn() } } })
    const markup = fixtures.map(({ mode, pictures }) => {
      const c = card(); if (!pictures) c.artifacts = []; c.question = 'Choose the layout for the project and agent cards with a long headline'
      render(<JudgeViewer card={c} now={Date.now()} onClose={() => {}} onOpenCard={() => {}}
        deck={mode === 'single' ? undefined : { index: 0, total: 3, onPrev: () => {}, onNext: () => {} }}
        size={mode === 'large' ? 'large' : 'default'}
        at={mode === 'anchored' ? { anchor: { x: 10, y: 10, width: 30, height: 30 } } : undefined} />)
      const html = document.querySelector('.jd-card')!.outerHTML
      cleanup(); return { mode, pictures, html }
    })
    const postcss = (await import('postcss')).default, tailwind = (await import('tailwindcss')).default
    const index = (await postcss([tailwind({ content: [{ raw: markup.map(m => m.html).join('') }] } as never)]).process(readFileSync('src/renderer/index.css', 'utf8'), { from: undefined })).css
    const css = cssFiles('src/renderer').map(f => readFileSync(f, 'utf8')).join('\n') + '\n' + index
    results = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { input: JSON.stringify({ markup, css, cases, executablePath: chromium }), encoding: 'utf8', timeout: 120000, env: hermeticEnv(process.env) }))
  }, 150000)
  for (const [i, c] of cases.entries()) it(`Close stays visible at top-right: ${c.mode} pictures=${c.pictures} ${c.theme} ${c.width}px`, () => {
    const r = results[i]
    expect(r.visible, JSON.stringify(r)).toBe(true)
    expect(r.last, JSON.stringify(r)).toBe(true)
    expect(r.rightGap, JSON.stringify(r)).toBeLessThanOrEqual(16)
    expect(Math.abs(r.centerDelta), JSON.stringify(r)).toBeLessThanOrEqual(2)
  })
})
// Real Chromium geometry of the mounted component, using the app's styles. Normalize only
// the enclosing card position/size: jsdom cannot measure CardPopover's anchor placement.
const script = `import { chromium } from '@playwright/test'
let input=''; for await (const c of process.stdin) input+=c
const { markup, css, cases, executablePath } = JSON.parse(input), results=[]
const browser=await chromium.launch({ executablePath: executablePath ?? undefined })
try {
 const page=await browser.newPage()
 for (const c of cases) {
  await page.setViewportSize({width:c.width,height:900})
  await page.setContent('<html data-theme="'+c.theme+'"><style>'+css+'</style><body>'+markup.find(m=>m.mode===c.mode&&m.pictures===c.pictures).html+'</body></html>')
  results.push(await page.evaluate(({mode,width})=>{
   const card=document.querySelector('.jd-card'); Object.assign(card.style,{position:'fixed',left:'0px',top:'0px',transform:'none',width:Math.min(width,mode==='large'?1400:mode==='single'?720:760)+'px',maxWidth:'100%',height:'800px'})
   const anchored=mode==='anchored', head=card.querySelector(anchored?'.card-popover-head':'.jd-head'), close=head.querySelector('[aria-label="Close"]')
   const r=close.getBoundingClientRect(), h=head.getBoundingClientRect(), peer=head.querySelector(anchored?'.card-popover-pin':'.jd-kind').getBoundingClientRect()
   return {rightGap:h.right-r.right,centerDelta:r.y+r.height/2-peer.y-peer.height/2,visible:r.width>0&&r.height>0&&r.right<=innerWidth&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest('[aria-label="Close"]')===close,last:[...head.children].filter(e=>e!==close&&getComputedStyle(e).display!=='none'&&!e.classList.contains('jd-why')).every(e=>e.getBoundingClientRect().right<=r.x)}
  },c))
 }
} finally {await browser.close()}
console.log(JSON.stringify(results))`
