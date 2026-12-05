/** 732 · the sidebar's Asleep row takes the past agents his BirdBite groups still listed (founder 1 Dec, on 354). Measured:
 *  140 rows in BirdBite's groups, 9 of them with a process; 67 were panes suspended until shown (no process, not archived:
 *  the age rule only ever looked at archived tabs, so they never left their group; 57 idle over a week), and 37 were
 *  archived panes a lane kept though it had not moved for days. Both now go to the collapsed Asleep row by the one age rule
 *  (lib/asleep-age.ts). Nothing closes: a row there opens, and wakes, as anywhere. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ProjectTabTree } from './WorkspaceLayout'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { __resetAgentPaneStates } from '../stores/agentPaneStates'
import { lanesStore } from '../stores/lanes'
import { useHome } from '../lib/open-home'
import type { LeafNode } from '../../shared/splitTree'
import type { Domain } from '../../shared/types'
import type { LaneRecord } from '../../shared/lanes'
import { laneWorkRows } from '../views/home/lane-rows'

const H = 3_600_000, D = 24 * H
const leaf = (id: string, over: Partial<LeafNode> = {}): LeafNode => ({ kind: 'leaf', id, sessionId: `s-${id}`, paneKind: 'claude', ...over }) as LeafNode
const tab = (id: string, l: LeafNode, group: string | undefined, over: Partial<TerminalTab> = {}): TerminalTab => ({ id, domainId: 'd1', cwd: '/w', title: id, tree: l, activePaneId: l.id, ...(group ? { group } : {}), ...over })
const who = (role: string, source: 'user' | 'automatic' = 'automatic') => ({ name: `X — ${role}`, role, source })
const domain = { id: 'd1', name: 'BirdBite', isActive: true } as Domain
const row = (id: string, suspended: boolean) => ({ sessionId: `s-${id}`, paneId: id, tabId: id, projectId: 'd1', projectName: 'BirdBite', title: id, ...(suspended ? { state: 'unknown', availability: 'suspended' } : { state: 'idle' }) })

function hydrate(tabs: TerminalTab[]) {
  useTerminalStore.getState().hydrate({ tabs: Object.fromEntries(tabs.map((t) => [t.id, t])), tabsByDomain: { d1: tabs.map((t) => t.id) }, activeTabByDomain: { d1: null } })
}
const listed = (container: HTMLElement, id: string) => !!container.querySelector(`[data-tab-row="${id}"]`)
const inAsleepRow = (container: HTMLElement, id: string) => !!container.querySelector(`[data-asleep-row] [data-tab-row="${id}"]`)
const openAsleep = (n: number) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`Asleep\\s*${n}$`) }))

let rows: ReturnType<typeof row>[] = []
beforeEach(() => {
  try { localStorage.clear() } catch { /* private mode */ }
  __resetAgentPaneStates()
  lanesStore.__set([])
  useHome.setState({ open: false, terminal: undefined })
  rows = []
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => rows), archive: { counts: vi.fn(async () => null) }, tabs: { onChange: () => () => {} },
    settings: { get: vi.fn(async () => ({ ui: {} })), setUi: vi.fn() },
  }
})
afterEach(() => cleanup())

describe('732 · suspended panes (no process) join the Asleep row by age', () => {
  it('suspended and idle a day or more: in the Asleep row; under a day, no stamp, touched by the human, or with a process: in its group', async () => {
    const now = Date.now()
    hydrate([
      tab('big', leaf('big'), 'Lead'),
      tab('old', leaf('old', { agentIdentity: who('Builder'), spawnedByPaneId: 'big', lastWorkAt: now - 9 * D }), 'Backend'),
      tab('recent', leaf('recent', { agentIdentity: who('Builder'), spawnedByPaneId: 'big', lastWorkAt: now - 2 * H }), 'Backend'),
      tab('nostamp', leaf('nostamp', { agentIdentity: who('Builder'), spawnedByPaneId: 'big' }), 'Backend'),
      tab('touched', leaf('touched', { agentIdentity: who('Reviewer'), spawnedByPaneId: 'big', lastWorkAt: now - 9 * D }), 'Testing', { lastInteractionAt: now - H }),
      tab('running', leaf('running', { agentIdentity: who('Reviewer'), spawnedByPaneId: 'big', lastWorkAt: now - 9 * D }), 'Testing'),
    ])
    rows = [row('big', false), row('old', true), row('recent', true), row('nostamp', true), row('touched', true), row('running', false)]
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    await waitFor(() => expect(listed(container, 'old')).toBe(false))
    for (const id of ['big', 'recent', 'nostamp', 'touched', 'running']) expect(listed(container, id), id).toBe(true)
    openAsleep(1)
    expect(inAsleepRow(container, 'old')).toBe(true)
  })

  it('a suspended real lead stays in place under a week (674); a pane pinned on Home ("Keep visible") never folds', async () => {
    const now = Date.now()
    localStorage.setItem('home-pinned-agents', JSON.stringify(['pinned']))
    hydrate([
      tab('big', leaf('big'), 'Lead'),
      tab('ui', leaf('ui', { agentIdentity: who('UI Lead', 'user'), spawnedByPaneId: 'big', lastWorkAt: now - 3 * D }), 'Lead'),
      tab('pinned', leaf('pinned', { agentIdentity: who('Consultant'), lastWorkAt: now - 60 * D }), 'Consultants'),
      tab('old', leaf('old', { agentIdentity: who('Builder'), spawnedByPaneId: 'big', lastWorkAt: now - 9 * D }), 'Backend'),
    ])
    rows = [row('big', false), row('ui', true), row('pinned', true), row('old', true)]
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    await waitFor(() => expect(listed(container, 'old')).toBe(false))
    expect(listed(container, 'ui')).toBe(true)
    expect(listed(container, 'pinned')).toBe(true)
  })
})

describe('732 · a lane that has not moved for a day keeps nobody out of the Asleep row', () => {
  // 733d (PM ruling on founder.356's gate, founder card 143e9f56): an ESCALATED lane waits on the founder, so its owner
  // stays exactly while its Needs-you row shows (`laneNeedsYouOwner`); its reviewer folds. A stale lane in any other
  // in-flight state (here `reviewing`) folds both parties, as 732 had it.
  it('a lane idle 8 days: a reviewing one folds both parties; an escalated one keeps only its owner (its Needs-you row); a lane that moved 2 h ago keeps both', () => {
    const now = Date.now(), asleep = (ago: number) => ({ at: now - ago, reason: 'suspend' as const })
    const lane = (id: string, state: string, owner: string, reviewer: string, movedAgo: number) => ({ id, state, owner: { paneId: owner }, reviewer: { paneId: reviewer }, stateSince: now - movedAgo, updatedAt: now - movedAgo }) as unknown as LaneRecord
    lanesStore.__set([lane('stale', 'reviewing', 'builder', 'reviewer', 8 * D), lane('esc', 'escalated', 'builder3', 'reviewer3', 8 * D), lane('fresh', 'escalated', 'builder2', 'reviewer2', 2 * H)])
    hydrate([
      tab('big', leaf('big'), 'Lead'),
      tab('builder', leaf('builder', { agentIdentity: who('Builder'), spawnedByPaneId: 'big', archived: asleep(8 * D) }), 'Frontend'),
      tab('reviewer', leaf('reviewer', { agentIdentity: who('Reviewer'), spawnedByPaneId: 'big', archived: asleep(6 * D) }), 'Testing'),
      tab('builder3', leaf('builder3', { agentIdentity: who('Builder'), spawnedByPaneId: 'big', archived: asleep(8 * D) }), 'Frontend'),
      tab('reviewer3', leaf('reviewer3', { agentIdentity: who('Reviewer'), spawnedByPaneId: 'big', archived: asleep(6 * D) }), 'Testing'),
      tab('builder2', leaf('builder2', { agentIdentity: who('Builder'), spawnedByPaneId: 'big', archived: asleep(2 * D) }), 'Frontend'),
      tab('reviewer2', leaf('reviewer2', { agentIdentity: who('Reviewer'), spawnedByPaneId: 'big', archived: asleep(2 * D) }), 'Testing'),
    ])
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    expect(listed(container, 'builder')).toBe(false)
    expect(listed(container, 'reviewer')).toBe(false)
    expect(listed(container, 'builder3')).toBe(true)
    expect(listed(container, 'reviewer3')).toBe(false)
    expect(listed(container, 'builder2')).toBe(true)
    expect(listed(container, 'reviewer2')).toBe(true)
    openAsleep(3)
    for (const id of ['builder', 'reviewer', 'reviewer3']) expect(inAsleepRow(container, id), id).toBe(true)
  })

  // 733d: the owner is kept by the SAME rule that shows the row (`laneNeedsYou`, used by `laneWorkRows` and the Needs-you
  // count), so it folds at the next refresh once the row goes: the founder answers (the lead resolves or reopens it), the
  // lead takes the ask (`ask.heldBy`), or the lane is dropped.
  it.each([
    ['answered: the lead resolved it (passed)', { state: 'passed' }],
    ['its lead holds the ask', { ask: { heldBy: { paneId: 'big', name: 'Lead' } } }],
    ['dropped', { state: 'dropped' }],
  ])('the escalated owner folds at the next refresh once its Needs-you row goes (%s)', async (_label, change) => {
    const now = Date.now(), at = now - 8 * D
    const esc = { id: 'esc', state: 'escalated', title: 'Lane esc', brief: '/b', round: 3, required: [], artifacts: {}, owner: { paneId: 'builder3', sessionId: 's' }, reviewer: { paneId: 'reviewer3', sessionId: 's' }, stateSince: at, updatedAt: at } as unknown as LaneRecord
    lanesStore.__set([esc])
    hydrate([
      tab('big', leaf('big'), 'Lead'),
      tab('builder3', leaf('builder3', { agentIdentity: who('Builder'), spawnedByPaneId: 'big', archived: { at, reason: 'suspend' } }), 'Frontend'),
    ])
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    expect(laneWorkRows([esc], now).filter((r) => r.group === 'Needs you').map((r) => r.owner?.paneId)).toEqual(['builder3'])
    expect(listed(container, 'builder3')).toBe(true)
    // 733d review: the change as main writes it (`LaneService.setAsk` stamps updatedAt now; a resolve or drop does too).
    const next = { ...esc, ...change, updatedAt: Date.now() } as LaneRecord
    act(() => lanesStore.__set([next]))
    expect(laneWorkRows([next], now).filter((r) => r.group === 'Needs you')).toEqual([])
    await waitFor(() => expect(listed(container, 'builder3')).toBe(false))
  })
})

describe('732 r2 (review, Oscar X.) · what the suspended path must keep', () => {
  it('a split tab with a running Antigravity pane beside a suspended Claude pane idle nine days stays in its group', async () => {
    const sleeper = leaf('old', { lastWorkAt: Date.now() - 9 * D })
    const live = leaf('agi', { paneKind: 'antigravity' } as Partial<LeafNode>)
    hydrate([
      tab('split', sleeper, 'Backend', { tree: { kind: 'branch', id: 'split-b', direction: 'right', ratio: 0.5, a: sleeper, b: live } as unknown as TerminalTab['tree'] }),
      tab('control', leaf('control', { lastWorkAt: Date.now() - 9 * D }), 'Backend'),
    ])
    rows = [row('old', true), row('agi', false), row('control', true)]
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    // The control (suspended alone, nine days) proves the poll arrived and the rule ran.
    await waitFor(() => expect(listed(container, 'control')).toBe(false))
    expect(listed(container, 'split')).toBe(true)
  })

  it('a suspended real lead (a user-designated UI Lead) idle nine days stays in place: leads always stay visible (brief 732)', async () => {
    hydrate([
      tab('big', leaf('big'), 'Lead'),
      tab('ui', leaf('ui', { agentIdentity: who('UI Lead', 'user'), spawnedByPaneId: 'big', lastWorkAt: Date.now() - 9 * D }), 'Lead'),
      tab('control', leaf('control', { lastWorkAt: Date.now() - 9 * D }), 'Backend'),
    ])
    rows = [row('big', false), row('ui', true), row('control', true)]
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    await waitFor(() => expect(listed(container, 'control')).toBe(false))
    expect(listed(container, 'ui')).toBe(true)
  })
})

describe('732 r3 (review r2, Oscar X.; PM: any provider) · a running agent pane keeps an archived split in place', () => {
  it.each(['antigravity', 'codex', 'claude'] as const)('an archived Claude owner of a stale lane beside a running %s pane: the split stays in its group (PM r3: any provider)', async (kind) => {
    const at = Date.now() - 3 * D
    const archived = leaf('owner', { archived: { at, reason: 'suspend' }, spawnedByPaneId: 'parent' })
    const live = leaf('live', { paneKind: kind } as Partial<LeafNode>)
    lanesStore.__set([{ id: 'old-lane', state: 'working', owner: { paneId: 'owner' }, stateSince: at, updatedAt: at } as unknown as LaneRecord])
    hydrate([
      tab('split', archived, 'Backend', { tree: { kind: 'branch', id: 'b', direction: 'right', ratio: 0.5, a: archived, b: live } as unknown as TerminalTab['tree'] }),
      tab('control', leaf('control', { archived: { at, reason: 'suspend' } }), 'Backend'),
    ])
    rows = [row('live', false)]
    const { container } = render(<ProjectTabTree domain={domain} isActiveProject onSelectProject={() => {}} />)
    // The control (archived alone three days, nothing keeping it) is in the Asleep row: the rule ran.
    expect(listed(container, 'control')).toBe(false)
    expect(listed(container, 'split')).toBe(true)
  })
})
