import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentInteractions } from '../AgentInteractions'
import { StatusBar } from '../../components/shared/StatusBar'
import { SidebarStateGlyph } from '../../components/sidebar/SidebarStateGlyph'
import { SidebarGroupStatus, SidebarProjectBadges } from '../../components/sidebar/SidebarBadges'
import { notificationCenter } from '../../stores/notificationCenter'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'
import { useDomainStore } from '../../stores/domainStore'
import { useTerminalStore } from '../../stores/terminalStore'
import { packAgentPanes } from '../../../shared/agent-panes-wire'
import { useDependencyBadges } from './dependency-badges-store'

/**
 * 416: ONE set behind every hand and every count of what needs him; ONE display state behind every count of agents.
 *
 * The founder (11 Oct, 08:05): "some agents display a hand symbol next to them in the left pane as though they're
 * waiting for an answer despite not waiting and despite it not showing up in work"; 10:10: "I see leads marked as working
 * yet in status bar 0 working". r2 (Nils V., r1 REJECT): the set must not depend on Home being mounted; an open item
 * outranks the live state on EVERY surface; what needs him is counted in ITEMS; and this guard renders the real surfaces.
 *
 * One input — the pane rows main reports, the notices main records, the judge store's cards — through the real Home
 * toolbar and map (AgentInteractions), the real status bar and fleet chip, the real sidebar glyph, group row and project
 * badge. The expected display state of each pane comes from the PRODUCTION mapping (lib/display-state.ts) and the fixture's
 * own list of open items, never from the code under test's hand set; every production display state must be present.
 */
const NOW = 1_800_000_000_000
type Fx = { id: string; title: string; state: string; group: string; provider?: 'claude' | 'codex'; availability?: string; waitingOn?: Record<string, unknown> }
const FIXTURE: Fx[] = [
  // His 10:10 case: leads at their prompt with a watcher running.
  { id: 'lead', title: 'Lena T. — Lead', state: 'monitoring', group: 'Lead' },
  { id: 'lead2', title: 'Orbit Lead', state: 'monitoring', group: 'Lead' },
  { id: 'w-work', title: 'Norah S. — Agent', state: 'working', group: 'Lanes' },
  { id: 'w-codex', title: 'Cody A. — Agent', state: 'working', group: 'Lanes', provider: 'codex' },
  { id: 'w-start', title: 'Timo Y. — Agent', state: 'starting', group: 'Lanes' },
  { id: 'w-idle', title: 'Alex C. — Agent', state: 'idle', group: 'Lanes' },
  { id: 'w-unknown', title: 'Una A. — Agent', state: 'unknown', group: 'Lanes' },
  { id: 'w-gone', title: 'Gil A. — Agent', state: 'gone', group: 'Lanes' },
  { id: 'w-asleep', title: 'Sol A. — Agent', state: 'idle', group: 'Lanes', availability: 'suspended' },
  { id: 'w-queued', title: 'Quin A. — Agent', state: 'starting', group: 'Lanes', availability: 'launch-deferred' },
  // Open items he can answer now: questions (two on one pane), a permission, a judge card on an idle pane, a question from
  // a pane that is monitoring, and one from a pane that is asleep. Each outranks the live state everywhere.
  { id: 'w-ask', title: 'Uma E. — Agent', state: 'awaiting', group: 'Lanes' },
  { id: 'w-two', title: 'Tove A. — Agent', state: 'awaiting', group: 'Lanes' },
  { id: 'w-perm', title: 'Kip B. — Agent', state: 'blocked', group: 'Lanes' },
  { id: 'w-judge', title: 'Jo C. — Agent', state: 'idle', group: 'Lanes' },
  { id: 'w-mon-ask', title: 'Mo A. — Lead', state: 'monitoring', group: 'Lead' },
  { id: 'w-sleep-ask', title: 'Sia A. — Agent', state: 'idle', group: 'Lanes', availability: 'suspended' },
  // His 08:05 cases: stopped on an ask with no item of his.
  { id: 'w-lead', title: 'Martin B. — Agent', state: 'awaiting', group: 'Lanes', waitingOn: { kind: 'question', on: 'Lena T.', onPaneId: 'lead', who: 'owner', since: NOW - 60_000 } },
  { id: 'w-held', title: 'Ida B. — Agent', state: 'blocked', group: 'Lanes' },
]
/** The open items, by pane (a paneless judge card too): what Needs you lists. */
const ITEMS: Array<{ id: string; pane?: string; kind: 'question' | 'permission' | 'judge' }> = [
  { id: 'q-ask', pane: 'w-ask', kind: 'question' }, { id: 'q-two-a', pane: 'w-two', kind: 'question' }, { id: 'q-two-b', pane: 'w-two', kind: 'question' },
  { id: 'p-perm', pane: 'w-perm', kind: 'permission' }, { id: 'j-judge', pane: 'w-judge', kind: 'judge' }, { id: 'q-mon', pane: 'w-mon-ask', kind: 'question' },
  { id: 'q-sleep', pane: 'w-sleep-ask', kind: 'question' }, { id: 'j-nopane', kind: 'judge' },
]
/** 422: what the two monitoring leads wait on (main's fixed vocabulary). */
const WAITS: Record<string, string> = { lead: 'scheduled-check', lead2: 'background-task' }
const rows = FIXTURE.map(f => ({ sessionId: `s-${f.id}`, tabId: `t-${f.id}`, paneId: f.id, projectId: 'hw', projectName: 'HormesisWorkspace', title: f.title, displayName: f.title,
  state: f.state, group: f.group, provider: f.provider ?? 'claude', ...(WAITS[f.id] ? { monitoringOn: WAITS[f.id] } : {}), ...(f.availability ? { availability: f.availability } : {}), ...(f.waitingOn ? { waitingOn: f.waitingOn } : {}) }))

function record(items: typeof ITEMS) {
  for (const i of items.filter(i => i.kind !== 'judge')) notificationCenter.record({
    id: i.id, attentionKey: i.id, severity: 'warn', createdAt: NOW - 30_000, pending: true, title: i.kind === 'permission' ? 'Approve: npm test' : `Which shop is ${i.id} for?`, detail: i.kind === 'permission' ? 'npm test' : `Which shop is ${i.id} for?`,
    source: { paneId: i.pane, tabId: `t-${i.pane}`, domainId: 'hw' }, intendedResponder: { kind: 'human', basis: i.kind, reason: 'asked the founder' },
    agentNotice: { kind: i.kind, paneId: i.pane, sessionId: `s-${i.pane}` },
  } as never)
}
const judgeCards = (items: typeof ITEMS) => items.filter(i => i.kind === 'judge').map(i => ({ id: i.id, key: null, version: 1, title: `Pick ${i.id}`, question: 'Which one?', choices: ['Approve', 'Reject'], state: 'pending', artifacts: [],
  createdAt: new Date(NOW - 20_000).toISOString(), provenance: i.pane ? { paneId: i.pane, sessionId: `s-${i.pane}`, tabId: `t-${i.pane}`, projectId: 'hw', agentName: i.pane } : { projectId: 'hw' } }))

const realApi = window.workspace
beforeEach(() => {
  localStorage.clear(); vi.spyOn(Date, 'now').mockReturnValue(NOW)
  notificationCenter.reset(); __resetAgentPaneStates(); useDependencyBadges.setState({ human: new Map(), hands: [], waits: new Map(), at: 0 })
  useDomainStore.setState({ domains: [] }); useTerminalStore.setState({ tabs: {} })
  window.workspace = { ...realApi, agentPanes: vi.fn(async () => rows), agentPanesPoll: vi.fn(async () => packAgentPanes(rows as never)), agentInteractions: vi.fn(async () => []),
    graph: { status: vi.fn(async () => ({ runs: [] })) }, judge: { list: vi.fn(async () => ({ cards: judgeCards(ITEMS) })), onUpdated: () => () => {} } } as never
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); notificationCenter.reset(); __resetAgentPaneStates(); window.workspace = realApi })

function Sidebar() {
  return <aside data-guard-sidebar>
    {FIXTURE.map(f => <div key={f.id} data-pane={f.id}><SidebarStateGlyph state={f.state as never} slotClassName="slot" paneIds={[f.id]} /></div>)}
    {['Lead', 'Lanes'].map(g => <div key={g} data-group={g}><SidebarGroupStatus group={g} sessionIds={FIXTURE.filter(f => f.group === g).map(f => `s-${f.id}`)} /></div>)}
    <SidebarProjectBadges projectKey="hw" name="HormesisWorkspace" />
  </aside>
}

const bar = () => screen.getByRole('group', { name: 'Agent status counts' })
/** What a card says it is: its glyph; the shared glyph of starting is told by its word. */
const cardState = (card: Element): string => { const w = card.getAttribute('data-work'); return w === 'unknown' && /Starting/.test(card.textContent ?? '') ? 'starting' : w ?? '' }
const card = (id: string) => [...document.querySelectorAll('[data-home-agent]')].find(c => c.getAttribute('data-layout-key')?.includes(JSON.stringify(['pane', id])))

/**
 * 422: the tooltips 416 r2 could not check. Every `title`, `aria-label` and svg <title> the real surfaces render for
 * this fleet is read: none that names a monitoring pane says it is working, and the Monitoring cards say what they wait
 * on in the two fixed phrases. The full list is written to HW_422_TOOLTIPS (evidence for FACTS.md).
 */
const MONITORING = FIXTURE.filter(f => f.state === 'monitoring' && !ITEMS.some(i => i.pane === f.id))
const tooltips = (): string[] => [...new Set([
  ...[...document.querySelectorAll('[title]')].map(e => e.getAttribute('title') ?? ''),
  ...[...document.querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label') ?? ''),
  ...[...document.querySelectorAll('svg title')].map(e => e.textContent ?? ''),
].map(s => s.trim()).filter(Boolean))]

describe('422: tooltips and Monitoring wording on the real surfaces', () => {
  it('no tooltip that names a monitoring pane says working; its card says what it waits on', async () => {
    record(ITEMS)
    render(<><AgentInteractions tabId="home" paneId="home" visible state={{}} /><StatusBar /><Sidebar /></>)
    await waitFor(() => expect(card('w-ask')).toBeTruthy())
    await waitFor(() => expect(cardState(card('lead')!)).toBe('monitoring'))
    const first = tooltips()
    // The status bar's counts open a list of the panes behind them: read those too.
    const opened: Record<string, string> = {}
    for (const label of ['working', 'monitoring']) {
      const n = within(bar()).queryByText(label)
      const button = n?.closest('button')
      if (!button) continue
      fireEvent.click(button)
      await act(async () => { await Promise.resolve() })
      opened[label] = document.body.textContent ?? ''
      fireEvent.keyDown(document.body, { key: 'Escape' })
      fireEvent.click(button)
    }
    const all = [...new Set([...first, ...tooltips()])]
    if (process.env.HW_422_TOOLTIPS) require('fs').writeFileSync(process.env.HW_422_TOOLTIPS, JSON.stringify({ tooltips: all, cards: Object.fromEntries(FIXTURE.map(f => [f.id, card(f.id)?.textContent ?? null])) }, null, 1))
    expect(MONITORING.map(f => f.id)).toEqual(['lead', 'lead2'])
    for (const f of MONITORING) {
      const name = f.title.split(' — ')[0]
      const naming = all.filter(t => t.includes(name))
      expect(naming.length, `${name}: some tooltip names it`).toBeGreaterThan(0)
      for (const t of naming) expect(t, `${name}: "${t}"`).not.toMatch(/\bworking\b/i)
    }
    expect(card('lead')!.textContent).toMatch(/Monitoring\s*·?\s*scheduled check/)
    expect(card('lead2')!.textContent).toMatch(/Monitoring\s*·?\s*background task/)
    // A monitoring pane that asked him wears Needs you (416), not what it waits on.
    expect(card('w-mon-ask')!.textContent).not.toMatch(/scheduled check|background task/)
    expect(Object.keys(opened).length, 'the bar\'s counts were opened').toBeGreaterThan(0)
  })
})
