import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentInteractions } from '../AgentInteractions'
import { StatusBar } from '../../components/shared/StatusBar'
import { SidebarStateGlyph } from '../../components/sidebar/SidebarStateGlyph'
import { SidebarGroupStatus, SidebarProjectBadges } from '../../components/sidebar/SidebarBadges'
import { RecentAgents } from '../../components/sidebar/RecentAgents'
import { SidebarTabRow } from '../../layouts/WorkspaceLayout'
import { notificationCenter } from '../../stores/notificationCenter'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'
import { useDomainStore } from '../../stores/domainStore'
import { useTerminalStore } from '../../stores/terminalStore'
import { packAgentPanes } from '../../../shared/agent-panes-wire'
import { DISPLAY_STATES, displayStateOf, type DisplayState } from '../../lib/display-state'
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
type Fx = { id: string; title: string; state: string; group: string; provider?: 'claude' | 'codex'; availability?: string; waitingOn?: Record<string, unknown>; handoffWait?: Record<string, unknown> }
const FIXTURE: Fx[] = [
  // His 10:10 case: leads at their prompt with a watcher running.
  { id: 'lead', title: 'Lena T. — Lead', state: 'monitoring', group: 'Lead' },
  { id: 'lead2', title: 'Orbit Lead', state: 'monitoring', group: 'Lead' },
  { id: 'w-work', title: 'Norah S. — Agent', state: 'working', group: 'Lanes' },
  { id: 'w-codex', title: 'Cody A. — Agent', state: 'working', group: 'Lanes', provider: 'codex' },
  { id: 'w-start', title: 'Timo Y. — Agent', state: 'starting', group: 'Lanes' },
  { id: 'w-idle', title: 'Alex C. — Agent', state: 'idle', group: 'Lanes' },
  // 434 B: at its prompt, its review to Norah S. still out: waiting, not idle, on every surface.
  { id: 'w-handoff', title: 'Zed A. — Agent', state: 'idle', group: 'Lanes', handoffWait: { on: 'Norah S. — Agent', onPaneId: 'w-work', since: NOW - 120_000, undelivered: false, more: 0 } },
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
const rows = FIXTURE.map(f => ({ sessionId: `s-${f.id}`, tabId: `t-${f.id}`, paneId: f.id, projectId: 'hw', projectName: 'HormesisWorkspace', title: f.title, displayName: f.title,
  state: f.state, group: f.group, provider: f.provider ?? 'claude', ...(f.availability ? { availability: f.availability } : {}), ...(f.waitingOn ? { waitingOn: f.waitingOn } : {}), ...(f.handoffWait ? { handoffWait: f.handoffWait } : {}) }))

const panesWith = (items: typeof ITEMS) => new Set(items.map(i => i.pane).filter(Boolean) as string[])
/** The expected display state, from the production mapping and the fixture's items. */
const expected = (items: typeof ITEMS) => new Map(FIXTURE.map(f => [f.id, displayStateOf({ state: f.state as never, availability: f.availability as never, handoffWait: f.handoffWait as never }, panesWith(items).has(f.id))]))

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
const tally = (label: string) => { const e = within(bar()).queryByText(label); return e ? Number(e.parentElement!.textContent!.replace(/\D+/g, '')) : 0 }
const chip = () => Number(document.querySelector('[data-needs-you-chip]')?.textContent?.replace(/\D+/g, '') ?? 0)
const fleet = (word: string) => Number(document.querySelector('.fleet-chip')!.textContent!.match(new RegExp(`(\\d+)\\s*${word}`))?.[1] ?? 0)
const toolbar = (word: string) => Number(document.querySelector('.home-totals')!.textContent!.match(new RegExp(`(\\d+)\\s*${word}`))?.[1] ?? 0)
const glyph = (id: string) => document.querySelector(`[data-guard-sidebar] [data-pane="${id}"] .sidebar-state-glyph`)!
const sentence = (el: Element | null, word: string) => Number(el?.querySelector('[aria-label]')?.getAttribute('aria-label')?.match(new RegExp(`(\\d+) ${word}`))?.[1] ?? 0)
/** What a card says it is: its glyph; the shared glyph of starting is told by its word. */
const cardState = (card: Element): string => { const w = card.getAttribute('data-work'); return w === 'unknown' && /Starting/.test(card.textContent ?? '') ? 'starting' : w ?? '' }
const card = (id: string) => [...document.querySelectorAll('[data-home-agent]')].find(c => c.getAttribute('data-layout-key')?.includes(JSON.stringify(['pane', id])))

function expectSurfaces(items: typeof ITEMS, home: boolean) {
  const want = expected(items), n = (s: DisplayState) => [...want.values()].filter(v => v === s).length
  // Counts of what needs him: ITEMS, the same number everywhere (two questions from one pane are 2).
  expect({ chip: chip(), bar: tally('blocked') + tally('asked'), fleet: fleet('need you'), hands: useDependencyBadges.getState().hands.length, project: useDependencyBadges.getState().human.get('project:hw')?.length ?? 0 })
    .toEqual({ chip: items.length, bar: items.length, fleet: items.length, hands: items.length, project: items.length })
  expect(tally('blocked')).toBe(items.filter(i => FIXTURE.find(f => f.id === i.pane)?.state === 'blocked').length)
  // Counts of agents: one display state per pane, the bar's tallies and the fleet chip.
  expect({ working: tally('working'), monitoring: tally('monitoring'), starting: tally('starting'), idle: tally('idle'), held: tally('waiting'), queued: tally('queued'), asleep: tally('asleep'), unknown: tally('unknown'), gone: tally('exited') })
    .toEqual({ working: n('working'), monitoring: n('monitoring'), starting: n('starting'), idle: n('idle'), held: n('waiting'), queued: n('queued'), asleep: n('asleep'), unknown: n('unknown'), gone: n('gone') })
  expect({ working: fleet('working'), monitoring: fleet('monitoring') }).toEqual({ working: n('working'), monitoring: n('monitoring') })
  // The sidebar glyph of every pane: "!" exactly where an item is, the quiet hourglass where a stop has none.
  for (const f of FIXTURE) expect([f.id, !!glyph(f.id).querySelector('[data-icon="waits-human"]'), glyph(f.id).getAttribute('data-state') === 'held'])
    .toEqual([f.id, want.get(f.id) === 'needs-you', want.get(f.id) === 'waiting'])
  // The sidebar group rows: an item outranks working / monitoring / idle; asleep counts apart.
  for (const g of ['Lead', 'Lanes']) {
    const members = FIXTURE.filter(f => f.group === g), m = (s: DisplayState) => members.filter(f => want.get(f.id) === s).length
    const row = document.querySelector(`[data-guard-sidebar] [data-group="${g}"]`)
    expect([g, sentence(row, 'working'), sentence(row, 'monitoring'), sentence(row, 'starting'), sentence(row, 'idle')]).toEqual([g, m('working'), m('monitoring'), m('starting'), m('idle')])
  }
  if (!home) return
  // The Home toolbar: items for "need you", one display state for the agent counts.
  expect({ needs: toolbar('need you'), working: toolbar('working'), monitoring: toolbar('monitoring') }).toEqual({ needs: items.length, working: n('working'), monitoring: n('monitoring') })
  // Every card the map draws says the display state its pane has.
  const drawn = FIXTURE.filter(f => card(f.id))
  expect(drawn.length).toBeGreaterThan(10)
  // (A queued or exited card shares another glyph; it must at least never read as needs-you or as live work.)
  for (const f of drawn) {
    const w = want.get(f.id)!, c = cardState(card(f.id)!)
    if (w === 'queued' || w === 'gone') expect([f.id, ['needs-you', 'working', 'monitoring'].includes(c)]).toEqual([f.id, false])
    else expect([f.id, c]).toEqual([f.id, w])
  }
  // The map's group headers (the "Leads ● 2 working" he saw) count the drawn members in the same states.
  const headers = [...document.querySelectorAll('.home-map-group-counts [aria-label]')].map(e => e.getAttribute('aria-label') ?? '').filter(h => !h.startsWith('Select '))
  const inHeaders = (word: string) => headers.reduce((sum, h) => sum + Number(h.match(new RegExp(`(\\d+) ${word}`))?.[1] ?? 0), 0)
  const d = (s: DisplayState) => drawn.filter(f => want.get(f.id) === s).length
  // 357: Needs you in a group header is its hand chip alone (ITEMS, like every other count of what needs him); the agent
  // counts beside it no longer repeat it as a second mark (the founder's crop: a red "!" 1 beside the hand's 1).
  const groupHands = [...document.querySelectorAll('.home-map-group-header .home-dep-pill[data-which="human"]')].reduce((sum, e) => sum + Number(e.textContent?.replace(/\D+/g, '') || 0), 0)
  expect({ needs: inHeaders('need you'), hands: groupHands > 0 || d('needs-you') === 0, working: inHeaders('working'), monitoring: inHeaders('monitoring'), starting: inHeaders('starting') }).toEqual({ needs: 0, hands: true, working: d('working'), monitoring: d('monitoring'), starting: d('starting') })
}

describe('416: the all-surfaces guard (real toolbar, map, status bar, fleet chip, sidebar glyph, group and project rows)', () => {
  it('the fixture covers every production display state, a Codex pane, two items on one pane and an item with no pane', () => {
    const states = new Set(expected(ITEMS).values())
    expect(DISPLAY_STATES.filter(s => !states.has(s))).toEqual([])
    expect(FIXTURE.some(f => f.provider === 'codex')).toBe(true)
    expect(ITEMS.filter(i => i.pane === 'w-two')).toHaveLength(2)
    expect(ITEMS.some(i => !i.pane)).toBe(true)
    // 434 B: the idle pane whose hand-off is out is waiting, not idle.
    expect(expected(ITEMS).get('w-handoff')).toBe('waiting')
  })

  it('one set and one display state on every surface: before Home mounts, with Home, after it unmounts, and back', async () => {
    record(ITEMS)
    // 1. Home not mounted yet: the bar, chip and sidebar already have every item (the set lives outside Home).
    const before = render(<><StatusBar /><Sidebar /></>)
    await waitFor(() => expect(tally('working')).toBe(2))
    await waitFor(() => expect(chip()).toBe(ITEMS.length))
    await waitFor(() => expectSurfaces(ITEMS, false))
    before.unmount()

    // 2. With Home: the same numbers on the toolbar, the cards and the map's headers.
    render(<><AgentInteractions tabId="home" paneId="home" visible state={{}} /><StatusBar /><Sidebar /></>)
    await waitFor(() => expect(card('w-ask')).toBeTruthy())
    await waitFor(() => expectSurfaces(ITEMS, true))
    // 434 B: its card names whom it waits on.
    // 434 B: a quiet idle card folds away (w-idle); one still waiting on its hand-off stays and names whom it waits on.
    expect(card('w-idle')).toBeUndefined()
    expect(cardState(card('w-handoff')!)).toBe('waiting')
    expect(card('w-handoff')!.textContent).toContain('Norah S.')

    // 3. Home unmounted (the Message log), then an item is answered: every count follows at once, nothing stays stale.
    fireEvent.click(await screen.findByRole('button', { name: 'Message log' }))
    expect(screen.queryByLabelText('Workspace activity map')).toBeNull()
    await act(async () => { notificationCenter.resolveWaiting('q-ask') })
    const left = ITEMS.filter(i => i.id !== 'q-ask')
    await waitFor(() => expectSurfaces(left, false))

    // 4. Back to the map: it shows the set as it is now.
    fireEvent.click(screen.getByRole('button', { name: '← Back to map' }))
    await waitFor(() => expect(card('w-ask')).toBeTruthy())
    await waitFor(() => expectSurfaces(left, true))
    expect(cardState(card('w-ask')!)).toBe('waiting')
  })

  // r3 (Nils V., r2 review): the naked glyph above bypassed the two CALLERS, each of which chose the moon for an asleep
  // row before asking about open items. The real project-tree row and the real Recent row, for every fixture pane.
  it('r3: the real project-tree row and the real Recent row wear the display state too (suspended + an open item = needs-you; archived = asleep)', async () => {
    record(ITEMS)
    const leaf = (f: Fx, over: Record<string, unknown> = {}) => ({ kind: 'leaf', id: f.id, sessionId: `s-${f.id}`, paneKind: f.provider ?? 'claude', ...over })
    const tabOf = (f: Fx, over: Record<string, unknown> = {}) => ({ id: `t-${f.id}`, domainId: 'hw', cwd: '/w', title: f.title, tree: leaf(f, over), activePaneId: f.id })
    useTerminalStore.getState().hydrate({ tabs: Object.fromEntries(FIXTURE.map(f => [`t-${f.id}`, tabOf(f)])), tabsByDomain: { hw: FIXTURE.map(f => `t-${f.id}`) }, activeTabByDomain: {} } as never)
    Object.assign(window.workspace, { recentAgentTabs: vi.fn(async () => FIXTURE.map((f, i) => ({ tabId: `t-${f.id}`, domainId: 'hw', projectName: 'HormesisWorkspace', title: f.title, lastInteractionAt: NOW - i, sessionIds: [`s-${f.id}`] }))) })
    const ask = FIXTURE.find(f => f.id === 'w-ask')!
    render(<><StatusBar />
      <aside data-guard-tree>{FIXTURE.map(f => <div key={f.id} data-pane={f.id}><SidebarTabRow tab={tabOf(f) as never} active={false} onClick={() => {}} /></div>)}
        {/* An ARCHIVED agent with an open item stays the moon (the 17:08 ruling). */}
        <div data-pane="archived-ask"><SidebarTabRow tab={{ ...tabOf(ask, { archived: { at: NOW - 3_600_000, reason: 'idle' } }), id: 't-archived-ask' } as never} active={false} onClick={() => {}} /></div>
      </aside>
      <RecentAgents domains={[{ id: 'hw', name: 'HormesisWorkspace' }] as never} onOpen={() => {}} /></>)
    await waitFor(() => expect(chip()).toBe(ITEMS.length))
    await waitFor(() => expect(document.querySelectorAll('[data-recent-row]').length).toBe(FIXTURE.length))
    const want = expected(ITEMS)
    const read = (row: Element | null) => { const g = row?.querySelector('.sidebar-state-glyph'); return { needs: !!g?.querySelector('[data-icon="waits-human"]'), asleep: g?.getAttribute('data-state') === 'asleep', held: g?.getAttribute('data-state') === 'held' } }
    const wanted = (f: Fx) => ({ needs: want.get(f.id) === 'needs-you', asleep: want.get(f.id) === 'asleep', held: want.get(f.id) === 'waiting' })
    await waitFor(() => {
      for (const f of FIXTURE) {
        expect(['tree', f.id, read(document.querySelector(`[data-guard-tree] [data-pane="${f.id}"]`))]).toEqual(['tree', f.id, wanted(f)])
        expect(['recent', f.id, read(document.querySelector(`[data-recent-row="t-${f.id}"]`))]).toEqual(['recent', f.id, wanted(f)])
      }
    })
    // The fixture has both halves of the rule: a suspended pane WITH an item, and one without.
    expect([want.get('w-sleep-ask'), want.get('w-asleep')]).toEqual(['needs-you', 'asleep'])
    expect(read(document.querySelector('[data-guard-tree] [data-pane="archived-ask"]'))).toEqual({ needs: false, asleep: true, held: false })
    // The ROW around the glyph (the agent, 13 Oct): what waits for him is not dimmed and its hover says both facts in
    // fixed words, needs-you first; a suspended row with no item and an archived row stay dimmed.
    const look = (row: Element | null) => { const b = row?.matches('button') ? row : row?.querySelector('button'); return { dimmed: !!b?.className.includes('sidebar-row-archived'), needsHover: /— Needs you · asleep, click to open$/.test(b?.getAttribute('title') ?? ''), asleep: b?.hasAttribute('data-asleep') } }
    for (const where of ['tree', 'recent'] as const) {
      const row = (id: string) => where === 'tree' ? document.querySelector(`[data-guard-tree] [data-pane="${id}"]`) : document.querySelector(`[data-recent-row="t-${id}"]`)
      expect([where, look(row('w-sleep-ask'))]).toEqual([where, { dimmed: false, needsHover: true, asleep: true }])
      expect([where, look(row('w-asleep'))]).toEqual([where, { dimmed: true, needsHover: false, asleep: true }])
      expect([where, look(row('w-ask'))]).toEqual([where, { dimmed: false, needsHover: false, asleep: false }])
    }
    expect(look(document.querySelector('[data-guard-tree] [data-pane="archived-ask"]'))).toEqual({ dimmed: true, needsHover: false, asleep: true })
  })
})
