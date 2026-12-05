import { FEATURES } from '../shared/feature-flags'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SidebarTabRow } from './layouts/WorkspaceLayout'
import { RecentAgents } from './components/sidebar/RecentAgents'
import { WaitingBadge } from './components/shared/WaitingBadge'
import { SidebarTabMenu } from './components/sidebar/SidebarTabMenu'
import { BadgeListPopover } from './views/home/Badges'
import { TerminalTabs } from './components/terminal/TerminalTabs'
import { HomeDockHeader } from './layouts/HomeDockHeader'
import { NeedsYouItem } from './views/home/NeedsYouItem'
import { NeedsYouRow } from './components/workpanel/NeedsYouRow'
import { JudgeViewer } from './components/judge/JudgeViewer'
import { JudgeDecisions } from './components/judge/JudgeDecisions'
import { ToastContainer } from './components/shared/ToastContainer'
import { StatusBar } from './components/shared/StatusBar'
import { AgentCountPopover } from './components/shared/AgentCountPopover'
import { InterruptedChip } from './components/shared/InterruptedChip'
import { ActiveAgentsPill } from './components/shared/ActiveAgentsPill'
import { ConversationViewer } from './components/shared/ConversationViewer'
import { __resetAgentPaneStates, type AgentPaneRow } from './stores/agentPaneStates'
import { useTerminalStore, type TerminalTab } from './stores/terminalStore'
import { notificationCenter } from './stores/notificationCenter'
import { interruptedStore } from './stores/interruptedAgents'
import { useHome } from './lib/open-home'
import type { LeafNode, SplitNode } from './utils/splitTree'
import type { JudgeCard } from '../shared/judge'
import type { InterruptedAgent, InterruptedReport } from '../shared/restart-resume'
import type { WorkRow } from './views/home-work-model'

/**
 * 196 · provider marks, sections A–C of tmp/next191/196-provider-marks/SURFACES.md.
 * Every surface that shows an agent's name shows `[data-provider-mark]` with the RIGHT provider, for Claude and
 * Codex both. Where the provider comes from a pane id, the agent's title names the OTHER provider, so a mark
 * inferred from the title would be wrong. This file queries the DOM only (it never imports the mark), so on the
 * 195 base it fails for the right reason: the mark is absent.
 */

// B2's pane frame mounts TerminalPane (xterm); stub it as the existing split-tree tests do.
vi.mock('./components/terminal/TerminalPane', () => ({ TerminalPane: () => <div data-testid="terminal" /> }))
vi.mock('./lib/agent-availability', () => ({ useAgentAvailable: () => true }))
vi.mock('./lib/show-groups-in-strip', () => ({ useShowGroupsInTabStrip: () => false }))
const { TerminalSplitTree } = await import('./components/terminal/TerminalSplitTree')

type P = 'claude' | 'codex'
const PROVIDERS: P[] = ['claude', 'codex']
const other = (p: P): P => (p === 'claude' ? 'codex' : 'claude')
const NAME: Record<P, string> = { claude: 'Claude', codex: 'Codex' }
/** A title that names the other provider: a mark taken from the title would be wrong. */
const lying = (p: P) => `${NAME[other(p)]} helper`

let paneRows: Partial<AgentPaneRow>[] = []
const paneRow = (paneId: string, provider: P, title: string): Partial<AgentPaneRow> => ({
  sessionId: `s-${paneId}`, tabId: `t-${paneId}`, paneId, projectId: 'd1', projectName: 'BirdBite', title, state: 'working', provider,
})
const leaf = (id: string, paneKind: LeafNode['paneKind'], title?: string): LeafNode => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind, ...(title ? { title } : {}) } as LeafNode)
const tabOf = (id: string, tree: SplitNode, title: string): TerminalTab => ({ id, domainId: 'd1', cwd: '/w', title, tree, activePaneId: tree.kind === 'leaf' ? tree.id : 'x' })

/** Providers of the marks whose parent element's text contains `text`. */
const marksBeside = (text: string, root: ParentNode = document) =>
  [...root.querySelectorAll('[data-provider-mark]')].filter((m) => m.parentElement?.textContent?.includes(text)).map((m) => m.getAttribute('data-provider-mark'))
const marksIn = (el: ParentNode | null | undefined) => [...(el?.querySelectorAll('[data-provider-mark]') ?? [])].map((m) => m.getAttribute('data-provider-mark'))

beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  __resetAgentPaneStates()
  notificationCenter.reset()
  paneRows = []
  useTerminalStore.setState({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} })
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => paneRows),
    onToast: vi.fn(() => () => {}),
    settings: { get: vi.fn(async () => ({ notifications: { muteAll: false, minSeverity: 'info', nativeEnabled: true }, ui: {} })), setUi: vi.fn(async () => ({ ok: true })) },
    toastAction: vi.fn(async () => {}),
    tabs: { onChange: vi.fn(() => () => {}), archivePane: vi.fn(), unarchivePane: vi.fn(), setKeepAlive: vi.fn(), renamePane: vi.fn() },
    archive: { counts: vi.fn(async () => null) },
    onTerminalOutput: vi.fn(() => () => {}),
    readScrollback: vi.fn(async () => ({ data: '' })),
    conversation: { resolvePath: vi.fn(async () => null), read: vi.fn(async () => null) },
  }
})

describe('A · sidebar', () => {
  it.each(PROVIDERS)('A1 sidebar agent row: %s mark from the leaf kind; a terminal row has none', (p) => {
    const { container, rerender } = render(<SidebarTabRow tab={tabOf('t1', leaf('p1', p), lying(p))} active={false} onClick={() => {}} />)
    expect(marksIn(container.querySelector('[data-tab-row]'))).toEqual([p])
    rerender(<SidebarTabRow tab={tabOf('t2', leaf('p2', 'shell'), 'npm run dev')} active={false} onClick={() => {}} />)
    expect(marksIn(container)).toEqual([])
  })

  it.each(PROVIDERS)('A3 recent agents row: %s mark from the tab', async (p) => {
    useTerminalStore.setState({ tabs: { t1: tabOf('t1', leaf('p1', p), lying(p)) } })
    Object.assign(window.workspace, { recentAgentTabs: vi.fn(async () => [{ tabId: 't1', domainId: 'd1', title: lying(p), lastInteractionAt: 1000, sessionIds: ['s-p1'] }]) })
    render(<RecentAgents domains={[{ id: 'd1', name: 'BirdBite', icon: '📦', iconDataUrl: null } as never]} onOpen={() => {}} />)
    await waitFor(() => expect(marksBeside(lying(p))).toEqual([p]))
  })

  it.each(PROVIDERS)('A4 waiting badge: the waited-on agent wears its %s mark (from wait.onPaneId, not its name)', async (p) => {
    paneRows = [paneRow('p-owner', p, lying(p))]
    const { container } = render(<WaitingBadge wait={{ kind: 'question', on: lying(p), onPaneId: 'p-owner', who: 'owner', since: Date.now() } as never} />)
    await waitFor(() => expect(marksIn(container.querySelector('.waiting-badge'))).toEqual([p]))
  })

  it('A4 waiting badge: waiting on you carries no agent mark', () => {
    const { container } = render(<WaitingBadge wait={{ kind: 'question', on: 'you', who: 'founder', since: Date.now() }} />)
    expect(marksIn(container)).toEqual([])
  })
})

describe('A · sidebar menu and badges', () => {
  const menu = (t: TerminalTab) => render(<SidebarTabMenu x={10} y={10} tab={t} groupNames={[]} onSetGroup={() => {}} onCloseTab={() => {}} onClose={() => {}} />)

  it.each(PROVIDERS)('A5 tab menu header: %s mark', (p) => {
    menu(tabOf('t1', leaf('p1', p), lying(p)))
    expect(marksBeside(lying(p))).toEqual([p])
  })

  it.each(PROVIDERS)('A6 tab menu "not archived" list: the %s pane is marked, the shell pane is not', async (p) => {
    const tree: SplitNode = { kind: 'branch', id: 'b', direction: 'right', a: leaf('pa', p, 'agent pane'), b: leaf('ps', 'shell', 'shell pane') } as SplitNode
    Object.assign(window.workspace, { tabs: { ...(window.workspace as unknown as { tabs: object }).tabs, archivePane: vi.fn(async (_t: string, paneId: string) => ({ paneId, title: paneId === 'pa' ? 'agent pane' : 'shell pane', outcome: 'skipped', detail: 'kept', keeps: [{ code: 'working' }] })) } })
    menu(tabOf('t1', tree, 'split tab'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Archive$/ })) })
    await screen.findByRole('alert')
    expect(marksBeside('agent pane')).toEqual([p])
    expect(marksBeside('shell pane')).toEqual([])
  })

  it.each(PROVIDERS)('A7 badge pop-out wait row and "Go to": the %s mark of the agent waited on', async (p) => {
    paneRows = [paneRow('pB', p, lying(p))]
    const wait = { id: 'w1', kind: 'handoff' as const, paneId: 'pA', otherPaneId: 'pB', otherName: lying(p), text: `Waiting for ${lying(p)}: review`, projectKey: 'd1' }
    render(<BadgeListPopover which="agent" rect={new DOMRect(0, 0, 10, 10)} focusFirst={false} scope="BirdBite" human={[]} waits={[wait]} now={Date.now()} onClose={() => {}} onAgentWait={() => {}} />)
    await waitFor(() => expect(marksIn(document.querySelector('.home-badge-list-text'))).toEqual([p]))
    expect(marksIn(screen.getByRole('button', { name: /Go to/ }))).toEqual([p])
  })
})

describe('B · tab strip and pane chrome', () => {
  it.each(PROVIDERS)('B1 tab strip chip: %s mark from the leaf kind', (p) => {
    Element.prototype.scrollIntoView = vi.fn()
    const { container } = render(<TerminalTabs tabs={[tabOf('t1', leaf('p1', p), lying(p))]} activeId="t1" onSelect={vi.fn()} onClose={vi.fn()} />)
    expect(marksIn(container)).toEqual([p])
    expect(marksBeside(lying(p), container)).toEqual([p])
  })

  it.each(PROVIDERS)('B2 pane frame: %s mark replaces the kind glyph; a shell pane keeps ▸', (p) => {
    // 559: a hidden tab's pane header is an empty strip, so the marks are asserted on a shown tab's frame.
    const frame = (node: LeafNode) => <TerminalSplitTree node={node} tabId="t1" visibleTab activePaneId="p1" onActivatePane={() => {}} onClosePane={() => {}} onTitleChange={() => {}} />
    const { container, rerender } = render(frame(leaf('p1', p, lying(p))))
    expect(marksIn(container)).toEqual([p])
    rerender(frame(leaf('p1', 'shell', 'zsh')))
    expect(marksIn(container)).toEqual([])
    expect(container.textContent).toContain('▸')
  })

  // B3 (TerminalPane rename chip) is not mounted here: TerminalPane needs xterm + a live PTY. See the report.

  it.each(PROVIDERS)('B4 Home dock title bar: %s mark from the inspected leaf', (p) => {
    useTerminalStore.getState().hydrate({ tabs: { t1: tabOf('t1', leaf('p1', p, lying(p)), lying(p)) }, tabsByDomain: { d1: ['t1'] }, activeTabByDomain: { d1: 't1' } })
    useHome.setState({ open: true, terminal: { tabId: 't1', paneId: 'p1', title: lying(p) } })
    const { container } = render(<HomeDockHeader terminal={{ tabId: 't1', paneId: 'p1', title: lying(p) }} />)
    expect(marksIn(container.querySelector('header'))).toEqual([p])
    // 280: the dock spells the provider out beside the neutral glyph, from the leaf, never the (lying) title.
    const dock = container.querySelector('[data-dock-provider]')!
    if (FEATURES.officialProviderMarks) {
      expect(dock.querySelector('[data-provider-label]')).toBeNull()
      expect(dock.querySelector('[data-provider-mark]')).toHaveAttribute('data-official')
      expect(dock.querySelectorAll('img')).toHaveLength(p === 'claude' ? 1 : 2)
    } else {
      expect(dock.querySelector('[data-provider-mark]')).not.toHaveAttribute('data-official')
      expect(dock.querySelector('[data-provider-label]')?.textContent).toBe(p === 'claude' ? 'Claude' : 'Codex')
    }
  })
})

const card = (p: P, over: Partial<JudgeCard> = {}): JudgeCard => ({
  id: 'c1', key: 'export-menu', version: 2, supersedes: null, supersededBy: null,
  title: 'Export quick menu', question: 'Approve the new export menu?', artifacts: [],
  choices: { approve: true, reject: true, pick: [] }, commentRequired: false, blocking: true, expiresAt: null, createdAt: new Date(Date.now() - 60_000).toISOString(),
  provenance: { paneId: 'p1', sessionId: 's1', tabId: 't1', agentName: lying(p), provider: p, group: 'Frontend', projectId: 'bb', projectName: 'BirdBite', runId: null, nodeId: null, cwd: '/r', git: null },
  state: 'pending', decision: null, delivery: { state: 'none' }, viewedAt: null, audit: [], ...over,
} as JudgeCard)

describe('C · needs-you, judge, toasts, status strip', () => {
  it.each(PROVIDERS)('C1 needs-you item: %s mark before the agent named in the line', async (p) => {
    paneRows = [paneRow('pN', p, lying(p))]
    render(<NeedsYouItem item={{ id: 'i', kind: 'approval', paneId: 'pN', owner: lying(p), text: `${lying(p)} needs approval`, verb: 'Approve in pane', projectKey: 'd1' }} />)
    await waitFor(() => expect(marksIn(document.querySelector('.needs-you-text'))).toEqual([p]))
  })

  it('C1 needs-you item: a held run (no agent) has no mark', () => {
    render(<NeedsYouItem item={{ id: 'h', kind: 'hold', text: 'release is waiting for your sign-off at Ship', owner: 'release', verb: 'Open run', projectKey: 'd1' }} />)
    expect(marksIn(document)).toEqual([])
  })

  it.each(PROVIDERS)('C2 Work-panel Needs-you row: %s mark on the owner, question and decision rows', async (p) => {
    paneRows = [paneRow('pO', p, lying(p))]
    const row = { id: 'r1', source: 'prompt', task: 'which port?', group: 'Needs you', state: 'asks', glyph: 'waiting', owner: { sessionId: 's-pO', paneId: 'pO', title: lying(p) } } as unknown as WorkRow
    const { container, rerender } = render(<div><NeedsYouRow row={row} now={Date.now()} /></div>)
    await waitFor(() => expect(marksIn(container.querySelector('.work-panel-headline'))).toEqual([p]))
    rerender(<div><NeedsYouRow row={{ ...row, judgeCardId: 'c1' }} now={Date.now()} /></div>)
    await waitFor(() => expect(marksIn(container.querySelector('.home-work-owner'))).toEqual([p]))
  })

  it.each(PROVIDERS)('C3 judge viewer: %s mark from the card provenance (meta line and agent button)', (p) => {
    Object.assign(window.workspace, { judge: { decide: vi.fn(), viewed: vi.fn(async () => ({ card: null })), get: vi.fn(), list: vi.fn(async () => ({ cards: [] })), onUpdated: vi.fn(() => () => {}) } })
    render(<JudgeViewer card={card(p)} now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(marksIn(document.querySelector('.jd-meta'))).toEqual([p])
    expect(marksIn(document.querySelector('.jd-agent'))).toEqual([p])
  })

  it.each(PROVIDERS)('C4 decisions deck row: %s mark', (p) => {
    render(<JudgeDecisions cards={[card(p)]} projectName="BirdBite" now={Date.now()} onClose={() => {}} onOpenCard={() => {}} />)
    expect(marksIn(document.querySelector('.judge-row-meta'))).toEqual([p])
  })

  it.each(PROVIDERS)('C5 toast card: %s mark on the agent in the provenance row, from the notice pane', async (p) => {
    paneRows = [paneRow('pT', p, lying(p))]
    render(<ToastContainer currentTabId="elsewhere" />)
    const receive = vi.mocked(window.workspace.onToast).mock.calls.at(-1)![0] as (n: unknown) => void
    act(() => receive({ id: 'n1', severity: 'warn', ttlMs: 0, createdAt: Date.now(), title: 'Agent asks a question', agentNotice: { kind: 'question', paneId: 'pT', sessionId: 's-pT' }, source: { tabId: 't-pT', tabName: lying(p), domainId: 'd1', domainName: 'BirdBite' } }))
    await waitFor(() => expect(marksBeside(lying(p))).toEqual([p]))
  })

  // 275 r3 (PM): the bar line carries no agent notice at all (no agent names, no project names; those live in toasts and
  // Work), so no provider mark either; a needs-you item is the "N need you" chip, with no mark or name.
  it.each(PROVIDERS)('C6 275 r3: a transient %s agent notice is not on the status bar (no line, no mark, no name)', async (p) => {
    paneRows = [paneRow('pS', p, lying(p))]
    const { container } = render(<StatusBar />)
    act(() => notificationCenter.record({ id: 'n1', severity: 'info', title: `${lying(p)} finished`, createdAt: Date.now(), pending: false, agentNotice: { kind: 'routine', paneId: 'pS', sessionId: 's-pS' } } as never))
    await waitFor(() => expect(container.querySelector('[data-testid="statusbar-notice"]')).toBeNull())
    expect(marksIn(container.querySelector('footer'))).toEqual([])
    expect(container.textContent).not.toContain(lying(p))
  })
  it.each(PROVIDERS)('C6b 275: a %s needs-you notice puts no mark and no name on the bar, only the count', async (p) => {
    paneRows = [paneRow('pS', p, lying(p))]
    const { container } = render(<StatusBar />)
    act(() => notificationCenter.record({ id: 'n2', severity: 'warn', title: `${lying(p)} asks`, createdAt: Date.now(), pending: true, attentionKey: 'k2', intendedResponder: { kind: 'human', basis: 'question', reason: 'r' }, agentNotice: { kind: 'question', paneId: 'pS', sessionId: 's-pS' } } as never))
    await waitFor(() => expect(container.querySelector('[data-needs-you-chip]')?.textContent).toBe('1 need you'))
    expect(container.querySelector(`button[title^="${lying(p)} asks"]`)).toBeNull()
    expect(container.textContent).not.toContain(lying(p))
  })

  it.each(PROVIDERS)('C7 status tally pop-over row: %s mark from the row provider', (p) => {
    render(<AgentCountPopover state="working" rows={[paneRow('pC', p, lying(p)) as AgentPaneRow]} anchor={null} onOpen={() => {}} />)
    expect(marksBeside(lying(p))).toEqual([p])
  })

  it.each(PROVIDERS)('C9 interrupted card row: %s mark from the agent kind', async (p) => {
    let push: ((r: InterruptedReport) => void) | null = null
    Object.assign(window.workspace, { interrupted: { report: vi.fn(async () => ({ bootAt: 1, scannedAt: null, agents: [], runs: [] })), continue: vi.fn(), continueAll: vi.fn(), onUpdated: vi.fn((cb: (r: InterruptedReport) => void) => { push = cb; return () => {} }) } })
    interruptedStore.__set({ bootAt: 1, scannedAt: null, agents: [], runs: [] })
    render(<InterruptedChip />)
    await waitFor(() => expect(push).not.toBeNull())
    const agent: InterruptedAgent = { paneId: 'p1', sessionId: 's1', tabId: 't1', projectId: 'd1', group: null, kind: p, title: lying(p), conversationId: null, cutAt: 1, reason: 'cut off', detectedAt: 2, source: 'transcript' }
    act(() => push!({ bootAt: 1, scannedAt: 2, agents: [agent], runs: [] }))
    fireEvent.click(await screen.findByRole('button', { name: /1 interrupted/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Interrupted agents' })
    expect(marksIn(dialog.querySelector('.interrupted-row'))).toEqual([p])
  })

  const pill = (p: P, ext: string | undefined) => {
    paneRows = [paneRow('pW', p, lying(p))]
    Object.assign(window.workspace, {
      listDomains: vi.fn(async () => []), onDomainsUpdated: vi.fn(() => () => {}),
      agents: { active: vi.fn(async () => [{ tabId: 't-pW', paneId: 'pW', sessionId: 's-pW', claudeSessionId: null, domainId: null, cwd: '/w', title: null, tabTitle: lying(p), tabColorId: null, lastActivityMs: 1 }]), listRegistered: vi.fn(async () => []) },
      listActiveClaudeProcesses: vi.fn(async () => [{ agent: ext, pid: 4242, cwd: '/ext', ppid: null, sessionId: null, workspaceOwned: false }]),
    })
    render(<ActiveAgentsPill domains={[]} onSelectDomain={() => {}} openTrigger={1} />)
  }

  it.each(PROVIDERS)('C10 active-agents pill, workspace pane row: %s mark from the pane', async (p) => {
    pill(p, p)
    await waitFor(() => expect(marksBeside(lying(p))).toEqual([p]))
  })

  it.each(PROVIDERS)('C11 active-agents pill, external process row: %s mark from the process adapter', async (p) => {
    pill(p, p)
    await waitFor(() => expect(marksBeside('pid 4242')).toEqual([p]))
  })

  it('C11 active-agents pill, external process row: an unreported adapter is the unknown mark, never a guess', async () => {
    pill('claude', undefined)
    await waitFor(() => expect(marksBeside('pid 4242')).toEqual(['unknown']))
  })

  it.each(PROVIDERS)('C12 live output viewer header: %s mark from the pane', async (p) => {
    pill(p, p)
    await waitFor(() => expect(marksBeside(lying(p))).toEqual([p]))
    fireEvent.click(screen.getAllByRole('button', { name: 'Watch' })[0])
    const heading = await screen.findByRole('heading', { name: new RegExp(lying(p)) })
    await waitFor(() => expect(marksIn(heading)).toEqual([p]))
  })

  it('C13 conversation viewer header: Claude mark (the viewer reads Claude transcripts only)', () => {
    render(<ConversationViewer sessionId="s1" cwd="/w" title="Codex helper" onClose={() => {}} />)
    expect(marksIn(screen.getByRole('heading', { name: /Codex helper/ }))).toEqual(['claude'])
  })
})
