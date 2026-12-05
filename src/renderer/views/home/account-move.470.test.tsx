import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import type { HomeAgent } from '../home-map-model'
import { foldAsleep } from './fold-rule'
import { visibleAgentStatus } from '../../../shared/agent-visible-status'
import { appCss, inChromium } from './chromium-page.testutil'
import { writeFileSync } from 'node:fs'
import { FEATURES } from '../../../shared/feature-flags'
import { HOME_LAYOUT_KEY } from '../home-layout'

vi.mock('../../../shared/feature-flags', async original => ({ FEATURES: { ...(await original<typeof import('../../../shared/feature-flags')>()).FEATURES, founderTools: true, agentGraphs: true } }))

const lead: HomeAgent = { paneId: 'lena', sessionId: 'pty-before', tabId: 'lena-tab', title: 'Lena T.', displayName: 'Lena T.', projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Lead', state: 'working', agentIdentity: null }
const worker: HomeAgent = { paneId: 'worker', sessionId: 'worker-pty', tabId: 'worker-tab', title: 'Worker', projectId: 'hw', projectName: 'HormesisWorkspace', group: 'Testing', state: 'working' }
const props = { runs: [], receipts: [], query: '', now: Date.now(), onAgent: vi.fn(), onRun: vi.fn(), onInspect: vi.fn() }
const observers: Array<(e: Array<{ contentRect: { width: number; height: number } }>) => void> = []
beforeEach(() => {
  localStorage.clear(); observers.length = 0
  vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
})

it.each([false, true])('restart and late lead arrival in masonry frames (saved key contains obsolete PTY id: %s)', obsoleteKey => {
  const fleet: HomeAgent[] = Array.from({ length: 12 }, (_, p) => Array.from({ length: 4 }, (_, i) => ({ ...worker, paneId: `p${p}-${i}`, sessionId: `s${p}-${i}`, tabId: `t${p}-${i}`, projectId: p ? `project-${p}` : 'hw', projectName: p ? `Project ${p}` : 'HormesisWorkspace', group: i ? 'Testing' : 'Lead' }))).flat()
  const first = render(<HomeActivityMap {...props} agents={[lead, ...fleet]} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: 1512, height: 900 } }]) })
  fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
  const before = cards()['node:["pane","lena"]']
  first.unmount()
  const saved = localStorage.getItem(HOME_LAYOUT_KEY)!
  expect(saved).toContain('lena')
  if (obsoleteKey) localStorage.setItem(HOME_LAYOUT_KEY, saved.replaceAll('lena', 'pty-before'))
  observers.length = 0
  const restarted = render(<HomeActivityMap {...props} agents={fleet} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: 1512, height: 900 } }]) })
  // A late row after the first frame, with all PTYs re-minted and no account-derived identity.
  restarted.rerender(<HomeActivityMap {...props} agents={[{ ...lead, sessionId: 'pty-after-restart' }, ...fleet.map(a => ({ ...a, sessionId: `new-${a.sessionId}` }))]} />)
  const at = cards()['node:["pane","lena"]']
  expect(at).toBeDefined()
  if (!obsoleteKey) expect(at).toEqual(before)
  const frame = [...document.querySelectorAll('[data-container-kind="project"].home-container-boundary')].find(e => e.getAttribute('data-container-key') === 'header:["project","hw"]')!
  expect(frame).toBeDefined()
  const x = Number(at[0]), y = Number(at[1]), left = Number(frame.getAttribute('x')), top = Number(frame.getAttribute('y'))
  expect(x).toBeGreaterThan(left); expect(x).toBeLessThan(left + Number(frame.getAttribute('width')))
  expect(y).toBeGreaterThan(top); expect(y).toBeLessThan(top + Number(frame.getAttribute('height')))
})

it('60/60 budget: a role-null Lead survives two queued relaunches and starts without Arrange', async () => {
  expect(FEATURES.founderTools).toBe(true)
  const peers = Array.from({ length: 60 }, (_, i) => ({ ...worker, paneId: `worker-${i}`, sessionId: `worker-pty-${i}`, tabId: `worker-tab-${i}`, title: `Worker ${i}`, group: i < 30 ? 'Testing' : 'Frontend' }))
  const shown = (a: HomeAgent) => foldAsleep([a, ...peers], { now: props.now, windowMs: 7200000, recent: {}, open: new Set() }).shown
  const view = render(<HomeActivityMap {...props} agents={shown(lead)} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: 1512, height: 900 } }]) })
  fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
  const before = cards()
  expect(before['node:["pane","lena"]']).toBeDefined()
  const shots = [{ label: 'before-move', html: document.body.innerHTML }]
  for (const accountProfileId of ['acct_h6t3r9bk', 'acct_ndv5k5nc']) {
    for (const status of [
      visibleAgentStatus('unknown', false, { launchDeferred: true, pendingAutoCommand: 'claude --resume conversation', budgetHeld: { live: 60, budget: 60 } }),
      visibleAgentStatus('unknown', false, { suspendedUntilReveal: true }),
      visibleAgentStatus('unknown', false, { launchPending: true }),
      visibleAgentStatus('working'), visibleAgentStatus('monitoring'),
    ]) {
      const moved = { ...lead, sessionId: `pty-${accountProfileId}`, nativeSessionId: 'conversation', accountProfileId, ...status }
      view.rerender(<HomeActivityMap {...props} agents={shown(moved)} />)
      expect(cards(), JSON.stringify(status)).toEqual(before)
      if (status.state === 'queued' || status.state === 'working') shots.push({ label: `${accountProfileId}-${status.state}`, html: document.body.innerHTML })
    }
  }
  if (process.env.LANE470_CAPTURE) {
    const css = await appCss(shots.map(s => s.html).join('\n'))
    const measured = inChromium(shots.map(s => ({ ...s, css, width: 1512, height: 900, out: process.env.LANE470_CAPTURE })), `
      await page.setContent('<html data-theme="dark"><head><style>'+input.css+'</style><style>*,*::before,*::after{animation:none!important;transition:none!important} #fixture,#fixture>div{display:flex;flex-direction:column;height:900px;min-height:0}</style></head><body style="margin:0;background:rgb(var(--bg))"><div id="fixture" style="width:1512px;height:900px;position:relative">'+input.html+'</div></body></html>')
      await page.evaluate(() => document.fonts.ready)
      const result = await page.evaluate(() => {
        const e = [...document.querySelectorAll('[data-home-agent]')].find(e => e.getAttribute('data-layout-key') === 'node:["pane","lena"]')
        if (!e) return { present: false }
        const r=e.getBoundingClientRect(), s=getComputedStyle(e)
        const x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y)
        const hitCard=!!hit&&(e===hit||e.contains(hit))
        return { present:true, hitCard, x:r.x,y:r.y,width:r.width,height:r.height,display:s.display,visibility:s.visibility,opacity:s.opacity,inViewport:r.right>0&&r.bottom>0&&r.left<1512&&r.top<900 }
      })
      await page.screenshot({path:input.out+'/'+input.label+'.png'})
      return {label:input.label,...result}
    `)
    writeFileSync(`${process.env.LANE470_CAPTURE}/browser-measurements.json`, JSON.stringify(measured, null, 2))
    expect(measured).toHaveLength(5)
    for (const m of measured as Array<{present:boolean;inViewport:boolean;hitCard:boolean}>) { expect(m.present).toBe(true); expect(m.inViewport).toBe(true); expect(m.hitCard).toBe(true) }
  }
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const cards = () => Object.fromEntries([...document.querySelectorAll('[data-home-agent]')].map(e => [e.getAttribute('data-layout-key'), [e.getAttribute('data-world-x'), e.getAttribute('data-world-y')]]))
it('founder guard reports an omitted live lead from the authoritative roster after the map settles', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList)
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  render(<HomeActivityMap {...props} agents={[worker]} visibilityAgents={[lead, worker]} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: 1512, height: 900 } }]) })
  await act(async () => { await vi.advanceTimersByTimeAsync(600) })
  const evidence = log.mock.calls.map(c => c[0]).filter(line => typeof line === 'string' && line.startsWith('[home-card-visibility]'))
  expect(evidence.some(line => line.includes('"paneId":"lena"') && line.includes('"reason":"missing-model"'))).toBe(true)
  vi.useRealTimers()
})
it.each(['account move', 'in-pane login', 'absence'] as const)('%s preserves the lead card without Arrange', path => {
  const view = render(<HomeActivityMap {...props} agents={[lead, worker]} />)
  act(() => { for (const cb of observers) cb([{ contentRect: { width: 1512, height: 900 } }]) })
  fireEvent.click(screen.getByRole('button', { name: /^Layout/ })); fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
  const before = cards()
  expect(before['node:["pane","lena"]']).toBeDefined()
  if (path === 'absence') view.rerender(<HomeActivityMap {...props} agents={[worker]} />)
  const moved = { ...lead, sessionId: path === 'in-pane login' ? lead.sessionId : 'pty-after', nativeSessionId: 'conversation-after', accountProfileId: 'account-after', state: 'starting' }
  view.rerender(<HomeActivityMap {...props} agents={[moved, worker]} />)
  expect(cards()).toEqual(before)
  view.rerender(<HomeActivityMap {...props} agents={[{ ...moved, state: 'working' }, worker]} />)
  expect(cards()).toEqual(before)
})
