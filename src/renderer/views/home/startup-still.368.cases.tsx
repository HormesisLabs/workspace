/** 368 item 6 (founder, 8 Oct: "I don't see why we're changing shit in the map during start up"). A cold launch shows the
 *  saved layout as it is: every card in its saved cell, every container at its saved box, from the first frame to steady
 *  state, while the agents restore (skeleton → booting → idle/working), sleepers fold and the map goes live.
 *
 *  App path: Home (AgentInteractions: tabs store, pane-rows store, fold, readiness, pending skeletons) → HomeActivityMap →
 *  useHomeLayout, on a measured surface. Session 1 lays the map out and Arranges it (as the founder's map is); session 2 is
 *  a cold launch from that saved layout: no agent at first, then the panes report in batches. Every drawn position is
 *  sampled after every step and compared with session 1's steady state. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentInteractions } from '../AgentInteractions'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { useArchiveTierStore } from '../../stores/archiveTierStore'
import { useDomainStore } from '../../stores/domainStore'
import { __resetAgentPaneStates, requestAgentPanesPoll } from '../../stores/agentPaneStates'
import { useAsleepPrefs } from './asleep-prefs'
import { useHome } from '../../lib/open-home'
import { HOME_LAYOUT_KEY } from '../home-layout'
import { setLayoutJournalSink } from './project-position'

// Scoped: this file runs inside nothing-moves.368.guard.test.ts with the other cases (its hooks must not reach theirs).
describe('368 item 6 · startup', () => {

  const NOW = Date.now(), H = 3_600_000
  type Spec = { id: string; project: string; group: string; state?: string; asleep?: boolean; role?: string; codex?: boolean; pairOf?: string; mainLead?: boolean }
  /** Founder-shaped: four projects, leads (one asleep), a Codex pair beside its lead, busy groups, a group with sleepers and
   *  groups whose agents all sleep. */
  const SPECS: Spec[] = [
    { id: 'hw-lead', project: 'hw', group: 'Lead', role: 'Lead', mainLead: true }, { id: 'hw-pair', project: 'hw', group: 'Lead', role: 'Codex pair', codex: true, pairOf: 'hw-lead' },
    ...[0, 1, 2, 3, 4].map(i => ({ id: `hw-dev-${i}`, project: 'hw', group: 'Dev', state: i % 2 ? 'idle' : 'working' })),
    ...[0, 1, 2].map(i => ({ id: `hw-test-${i}`, project: 'hw', group: 'Testing', state: 'idle' })),
    ...[0, 1, 2, 3, 4, 5].map(i => ({ id: `hw-test-z${i}`, project: 'hw', group: 'Testing', asleep: true })),
    ...[0, 1, 2, 3].map(i => ({ id: `hw-rev-z${i}`, project: 'hw', group: 'Review', asleep: true })),
    { id: 'bb-lead', project: 'bb', group: 'Lead', role: 'Lead', mainLead: true },
    ...[0, 1, 2].map(i => ({ id: `bb-content-${i}`, project: 'bb', group: 'Content', state: i ? 'idle' : 'working' })),
    ...[0, 1, 2, 3, 4, 5, 6, 7].map(i => ({ id: `bb-mkt-${i}`, project: 'bb', group: 'Marketing', ...(i >= 6 ? { asleep: true } : { state: 'idle' }) })),
    { id: 'rs-lead', project: 'rs', group: 'Lead', role: 'Lead', mainLead: true, asleep: true },
    ...[0, 1].map(i => ({ id: `rs-dev-${i}`, project: 'rs', group: 'Dev', state: 'idle' })),
    ...[0, 1].map(i => ({ id: `lr-dev-${i}`, project: 'lr', group: 'Dev', state: i ? 'idle' : 'working' })),
    ...[0, 1, 2].map(i => ({ id: `lr-ops-z${i}`, project: 'lr', group: 'Ops', asleep: true })),
  ]
  const NAMES: Record<string, string> = { hw: 'HormesisWorkspace', bb: 'BirdBite', rs: 'Roboshop', lr: 'LogRaven' }
  const identity = (s: Spec) => s.role ? { name: s.id, role: s.role, source: s.role === 'Lead' ? 'user' : 'automatic' } : undefined
  function tabs(): Record<string, TerminalTab> {
    return Object.fromEntries(SPECS.map(s => [`t-${s.id}`, { id: `t-${s.id}`, domainId: s.project, title: s.id, cwd: '/w', group: s.group, activePaneId: s.id,
      tree: { id: s.id, kind: 'leaf', sessionId: `pty-${s.id}`, paneKind: s.codex ? 'codex' : 'claude', cwd: '/w', userTitle: s.id, ...(identity(s) ? { agentIdentity: identity(s) } : {}), ...(s.pairOf ? { spawnedByPaneId: s.pairOf } : {}), ...(s.asleep ? { archived: { at: NOW - 30 * H, reason: 'suspend' } } : {}) } } as unknown as TerminalTab]))
  }
  const row = (s: Spec, state = s.state ?? 'idle') => ({ sessionId: `pty-${s.id}`, paneId: s.id, tabId: `t-${s.id}`, projectId: s.project, projectName: NAMES[s.project], title: s.id, group: s.group, state, ...(identity(s) ? { agentIdentity: identity(s) } : {}), ...(s.pairOf ? { spawnedBy: s.pairOf } : {}), provider: s.codex ? 'codex' : 'claude' })
  const live = SPECS.filter(s => !s.asleep)
  let rows: unknown[] = []

  const original = window.workspace
  const observers: Array<(entries: Array<{ contentRect: { width: number; height: number } }>) => void> = []
  beforeEach(() => {
    observers.length = 0; localStorage.clear(); __resetAgentPaneStates(); rows = []
    vi.stubGlobal('PointerEvent', MouseEvent)
    vi.stubGlobal('ResizeObserver', class { constructor(cb: typeof observers[number]) { observers.push(cb) } observe() {} disconnect() {} })
    vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
    const zero = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('home-map-surface') ? ({ x: 0, y: 0, left: 0, top: 0, width: 1440, height: 900, right: 1440, bottom: 900, toJSON() {} } as DOMRect) : zero.call(this)
    })
    useAsleepPrefs.setState({ onMap: false, groups: {} })
    useDomainStore.setState({ domains: Object.entries(NAMES).map(([id, name]) => ({ id, name })) as never })
    useTerminalStore.setState({ tabs: tabs() })
    // 514: main's main-lead pick reaches the renderer on the tiers channel (archiveTierStore), not on the leaf.
    useArchiveTierStore.setState({ tierAt: {}, mainLead: Object.fromEntries(SPECS.filter(s => s.mainLead).map(s => [s.id, true as const])) })
    Object.assign(window, { workspace: { ...original,
      agentInteractions: vi.fn().mockResolvedValue([]), agentPanes: vi.fn(async () => rows), agentPanesPoll: undefined,
      graph: { status: vi.fn().mockResolvedValue({ runs: [] }) }, archive: { counts: async () => ({ total: SPECS.filter(s => s.asleep).length }) },
      recentAgentTabs: vi.fn().mockResolvedValue(live.map(s => ({ tabId: `t-${s.id}`, lastInteractionAt: NOW - H }))),
      judge: { list: vi.fn().mockResolvedValue({ cards: [] }), onUpdated: vi.fn(() => () => {}) },
    } })
  })
  afterEach(() => { useHome.getState().inspect(undefined); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.assign(window, { workspace: original }); __resetAgentPaneStates() })

  const wait = (ms: number) => act(() => new Promise<void>(r => setTimeout(r, ms)))
  const measure = () => act(() => { for (const cb of observers) cb([{ contentRect: { width: 1440, height: 900 } }]) })
  /** Every drawn position: cards (and skeleton slots) by layout key, containers by key (box). */
  function drawn(): Map<string, string> {
    const out = new Map<string, string>()
    for (const el of document.querySelectorAll('[data-home-agent], .home-skeleton-slot')) { const k = el.getAttribute('data-layout-key'); if (k) out.set(`card ${k}`, `${Math.round(+el.getAttribute('data-world-x')!)},${Math.round(+el.getAttribute('data-world-y')!)}`) }
    for (const el of document.querySelectorAll('rect.home-container-boundary[data-container-key]')) out.set(`box ${el.getAttribute('data-container-key')}`, ['x', 'y', 'width', 'height'].map(a => Math.round(+el.getAttribute(a)!)).join(','))
    for (const el of document.querySelectorAll('foreignObject[data-layout-group]')) out.set(`head ${el.getAttribute('data-layout-key')}`, ['x', 'y', 'width', 'height'].map(a => Math.round(+el.getAttribute(a)!)).join(','))
    return out
  }
  type Change = { step: string; key: string; was: string; now: string }
  /** Changes against the steady state: a moved position, something drawn that the steady state does not draw (a card that
   *  pops in and out: `was` '—'), or (r4, the agent, REVIEW-codex r3 P2) something the steady state draws that is MISSING now
   *  (`now` '—': a group's header gone until the fold is decided). It iterated only what is drawn, so an absent header
   *  could not fail it. */
  function compare(steady: Map<string, string>, now: Map<string, string>, step: string): Change[] {
    const out: Change[] = []
    for (const [k, v] of now) { const s = steady.get(k); if (s !== v) out.push({ step, key: k, was: s ?? '—', now: v }) }
    for (const [k, v] of steady) if (!now.has(k)) out.push({ step, key: k, was: v, now: '—' })
    return out
  }

  /** Session 1: the map comes up, is Arranged, and saves. Returns its steady drawn positions. */
  async function previousSession(): Promise<Map<string, string>> {
    rows = live.map(s => row(s))
    const view = render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
    measure()
    await screen.findByRole('button', { name: /hw-dev-0/ })
    await wait(1800)
    fireEvent.click(screen.getByRole('button', { name: /^Layout/ }))
    fireEvent.click(document.querySelector('[data-layout-action="arrange"]')!)
    await wait(900)
    const steady = drawn()
    ;(globalThis as Record<string, unknown>).__lrHead1 = document.querySelector('foreignObject[data-layout-key=\'header:["project","lr"]\']')?.outerHTML
    view.unmount()
    return steady
  }

  describe('368 · a cold launch draws the saved layout as it is', () => {
    // r4: also with the judge owners answering 2 s late (the fold cannot be decided until then: `foldReady`). The groups
    // whose agents all sleep lost their headers for that long, and their projects drew a spare cell instead.
    it.each([[0, 'nothing drawn moves, appears or goes missing from the first frame to steady state'], [2000, 'the same while the judge owners answer 2 s late']])('%i ms: %s', async delay => {
      const steady = await previousSession()
      ;(window.workspace.judge.list as ReturnType<typeof vi.fn>).mockImplementation(async () => { await new Promise(r => setTimeout(r, delay)); return { cards: [] } })
      const savedBytes = localStorage.getItem(HOME_LAYOUT_KEY)
      expect(savedBytes, 'session 1 saved a layout').toBeTruthy()
      __resetAgentPaneStates(); rows = []
      const changes: Change[] = [], journal: string[] = []
      const restoreSink = setLayoutJournalSink(line => journal.push(line))
      render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
      changes.push(...compare(steady, drawn(), 'first frame (unmeasured)'))
      measure()
      changes.push(...compare(steady, drawn(), 'measured, no agent yet'))
      await wait(350)
      changes.push(...compare(steady, drawn(), '350 ms, first snapshot'))
      // The panes report in three batches (leads first), booting, then their real states.
      const batches = [live.filter(s => s.role), live.filter(s => !s.role).slice(0, 8), live.filter(s => !s.role).slice(8)]
      let arrived: Spec[] = []
      for (const [i, batch] of batches.entries()) {
        arrived = [...arrived, ...batch]
        rows = arrived.map(s => row(s, batch.includes(s) ? 'unknown' : undefined))
        act(() => requestAgentPanesPoll()); await wait(450)
        changes.push(...compare(steady, drawn(), `batch ${i + 1} booting`))
        rows = arrived.map(s => row(s))
        act(() => requestAgentPanesPoll()); await wait(450)
        changes.push(...compare(steady, drawn(), `batch ${i + 1} ready`))
      }
      await wait(1800)
      changes.push(...compare(steady, drawn(), 'steady (live + 1.8 s)'))
      // A new agent after startup takes a free cell; nothing else moves.
      const newcomer: Spec = { id: 'hw-dev-new', project: 'hw', group: 'Dev', state: 'working' }
      act(() => useTerminalStore.setState({ tabs: { ...tabs(), [`t-${newcomer.id}`]: { id: `t-${newcomer.id}`, domainId: 'hw', title: newcomer.id, cwd: '/w', group: 'Dev', activePaneId: newcomer.id, tree: { id: newcomer.id, kind: 'leaf', sessionId: `pty-${newcomer.id}`, paneKind: 'claude', cwd: '/w', userTitle: newcomer.id } } as unknown as TerminalTab } }))
      rows = [...live, newcomer].map(s => row(s))
      act(() => requestAgentPanesPoll()); await wait(700)
      const after = drawn()
      expect(after.get('card node:["pane","hw-dev-new"]'), 'the newcomer is drawn').toBeTruthy()
      changes.push(...compare(steady, after, 'a new agent arrives').filter(c => !c.key.includes('hw-dev-new')))
      if (process.env.VD_OUT) require('fs').writeFileSync(process.env.VD_OUT, JSON.stringify({ steady: Object.fromEntries(steady), final: Object.fromEntries(drawn()), saved1: savedBytes, saved2: localStorage.getItem(HOME_LAYOUT_KEY), journal, lrHead1: (globalThis as Record<string, unknown>).__lrHead1, lrHead2: document.querySelector('foreignObject[data-layout-key=\'header:["project","lr"]\']')?.outerHTML, changes }, null, 1))
      setLayoutJournalSink(restoreSink)
      expect(changes.map(c => `${c.step} · ${c.key}: ${c.was} → ${c.now}`)).toEqual([])
    }, 60_000)
  })
})
