import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { ProjectTabTree } from './WorkspaceLayout'
import { RecentAgents } from '../components/sidebar/RecentAgents'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useGraphSelection } from '../stores/graphSelection'
import { useHome } from '../lib/open-home'
import type { Domain } from '../../shared/types'

/**
 * TASK AJ — two tiers of "selected", and the gap between them is the point.
 *
 *   TIER 1  the globally active tab — the pane on screen right now.
 *           Full-height accent RAIL + heavier full-strength text, NO fill
 *           (TASK AX retired the Tier-1 fill: bar = "you are here", wash =
 *           "you'd return here", so the two cues stop competing). Exactly one
 *           TAB wears it; it may appear in more than one row (tree + Recent) —
 *           see TASK AU below.
 *   TIER 2  each project's last-active tab — where you would land if you came
 *           back here. The pale fill and NOTHING else.
 *
 * The bug: selection was derived per-project, so every expanded project had a
 * row wearing Tier 1. There were as many "selections" as expanded projects, and
 * the treatment stopped meaning anything.
 *
 * This has to be a MULTI-PROJECT tree. With one project mounted the old code
 * was indistinguishable from the fixed code — its single row was both the
 * project's last-active tab and the globally active one, so the test passed
 * while the bug was fully visible on screen.
 */

const TIER1_FILL = 'bg-[rgb(var(--bg-selected))]'
const TIER2_FILL = 'bg-[rgb(var(--bg-selected-weak))]'
const ACCENT_EDGE = 'bg-[rgb(var(--selection))]' // 424: the rail is the map ring's colour
const HEAVIER = 'font-semibold'

function domain(id: string, name: string): Domain {
  return { id, name, isActive: true } as Domain
}

function tab(id: string, domainId: string, title: string): TerminalTab {
  return {
    id,
    domainId,
    cwd: '/w',
    title,
    tree: { kind: 'leaf', id: `${id}-p`, sessionId: `${id}-s` } as TerminalTab['tree'],
    activePaneId: `${id}-p`,
  }
}

const ON_SCREEN = 'billy-2'

beforeEach(() => {
  useGraphSelection.setState({ panes: {} })
  // These tiers are about a project on screen; the app starts on Home.
  useHome.setState({ open: false, terminal: undefined })
  useTerminalStore.getState().hydrate({
    tabs: {
      'billy-1': tab('billy-1', 'd-billy', 'ingest'),
      'billy-2': tab('billy-2', 'd-billy', 'dedupe'),
      'robo-1': tab('robo-1', 'd-robo', 'scraper'),
      'robo-2': tab('robo-2', 'd-robo', 'reels'),
      'pnp-1': tab('pnp-1', 'd-pnp', 'collatz'),
    },
    tabsByDomain: {
      'd-billy': ['billy-1', 'billy-2'],
      'd-robo': ['robo-1', 'robo-2'],
      'd-pnp': ['pnp-1'],
    },
    // Each project remembers where you were in it. Only d-billy is on screen.
    activeTabByDomain: { 'd-billy': ON_SCREEN, 'd-robo': 'robo-2', 'd-pnp': 'pnp-1' },
  })
})

afterEach(() => cleanup())



it('opens the exact run in an existing graph pane when its sidebar heading is clicked', async () => {
  const worker = { ...tab('worker', 'd-billy', 'Implement'), graphRun: { id: 'run-one', name: 'Feature', nodeId: 'work' } }
  const viewer = tab('graphs', 'd-billy', 'Graphs')
  viewer.tree = { kind: 'leaf', id: 'graph-pane', sessionId: '', paneKind: 'view', viewKind: 'agent-graph' }
  useTerminalStore.setState({ tabs: { worker, graphs: viewer }, tabsByDomain: { 'd-billy': ['worker', 'graphs'] } })
  const update = vi.fn(async () => {})
  const activate = vi.fn(async () => {})
  Object.assign(window.workspace, { tabs: { updateViewState: update, setActivePane: activate } })
  render(<ProjectTabTree domain={domain('d-billy', 'BirdBite')} isActiveProject onSelectProject={() => {}} />)
  fireEvent.click(screen.getByTitle('Graph run run-one'))
  await waitFor(() => expect(activate).toHaveBeenCalledWith('graphs', 'graph-pane'))
  expect(update).toHaveBeenCalledWith('graphs', 'graph-pane', expect.objectContaining({ runId: 'run-one' }))
})

/** Three projects expanded at once — the shape the bug needed to show itself. */
function renderTree() {
  return render(
    <>
      <ProjectTabTree domain={domain('d-billy', 'BirdBite')} isActiveProject onSelectProject={() => {}} />
      <ProjectTabTree domain={domain('d-robo', 'Roboshop')} isActiveProject={false} onSelectProject={() => {}} />
      <ProjectTabTree domain={domain('d-pnp', 'MathProof')} isActiveProject={false} onSelectProject={() => {}} />
    </>,
  )
}

function rows(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll('button')).filter((b) =>
    b.className.includes('rounded text-xs'),
  ) as HTMLButtonElement[]
}

const labelOf = (b: HTMLElement) => b.querySelector('.truncate')?.textContent ?? ''
const hasAccentEdge = (b: HTMLElement) =>
  Array.from(b.querySelectorAll('span')).some(
    (s) => s.className.includes('w-[3px]') && s.className.includes(ACCENT_EDGE),
  )

describe('sidebar selection tiers (TASK AJ)', () => {
  it('gives TIER 1 to exactly one TAB in the whole sidebar', () => {
    const { container } = renderTree()
    const all = rows(container)
    expect(all.length).toBe(5) // every project expanded — the bug's habitat

    const tier1 = all.filter(hasAccentEdge)
    expect(tier1.map(labelOf)).toEqual(['dedupe'])
  })

  it('gives the full treatment — rail, fill AND weight — to that one row and no other', () => {
    const { container } = renderTree()
    const all = rows(container)
    // All three cues travel together and land on the same single row.
    expect(all.filter(hasAccentEdge).map(labelOf)).toEqual(['dedupe'])
    expect(all.filter((b) => b.className.includes(HEAVIER)).map(labelOf)).toEqual(['dedupe'])
    const selected = all.find((b) => labelOf(b) === 'dedupe')!
    // The Tier-1 fill, restored: a rail alone never made the ROW look picked.
    // It must be the DEEP fill, not Tier 2's wash — the distinction is what
    // orders the two tiers.
    expect(selected.className).toContain(TIER1_FILL)
    expect(selected.className).not.toContain(TIER2_FILL)
  })

  it('stretches the rail the full row height, not a 16px tick', () => {
    // The rail is found by scanning one narrow column; a column of short stubs
    // at varying y is a worse scan than an edge-to-edge bar. self-stretch plus
    // the padding-mirroring negative margin is what makes it full-bleed.
    const { container } = renderTree()
    const selected = rows(container).find((b) => labelOf(b) === 'dedupe')!
    const rail = Array.from(selected.querySelectorAll('span')).find((s) =>
      s.className.includes(ACCENT_EDGE),
    )!
    expect(rail.className).toContain('self-stretch')
    expect(rail.className).toContain('-my-[6px]')
    expect(rail.className).not.toContain('h-4')
  })

  it('marks each project\'s last-active tab with the PALE fill', () => {
    // The hint survives — the human asked for it back. It just stops shouting.
    const { container } = renderTree()
    const tier2 = rows(container).filter((b) => b.className.includes(TIER2_FILL))
    expect(tier2.map(labelOf).sort()).toEqual(['collatz', 'reels'])
  })

  it('never gives a TIER 2 row an accent edge or heavier text', () => {
    // This is the whole revision: keep the hint, strip everything that made it
    // read as a second selection.
    const { container } = renderTree()
    for (const b of rows(container).filter((x) => x.className.includes(TIER2_FILL))) {
      expect(hasAccentEdge(b), `${labelOf(b)} must not carry the accent edge`).toBe(false)
      expect(b.className, `${labelOf(b)} must not be bolder`).not.toContain(HEAVIER)
    }
  })

  it('keeps the wash OFF the selected row — Tier 1 wins outright', () => {
    // The active tab is also its project's last-active tab, but the rail row
    // never layers the return-hint wash under itself: bar and wash mean
    // different things, and stacking them would blur both.
    const { container } = renderTree()
    const onScreen = rows(container).find((b) => labelOf(b) === 'dedupe')!
    expect(onScreen.className).not.toContain(TIER2_FILL)
  })

  it('leaves every row except the Tier-2 hints with no fill at all', () => {
    // TASK AX: the selected row is in this set now — its mark is the rail, not
    // a background.
    const { container } = renderTree()
    const unfilled = rows(container).filter((b) => !b.className.includes(TIER2_FILL))
    expect(unfilled.map(labelOf).sort()).toEqual(['dedupe', 'ingest', 'scraper'])
  })

  it('moves TIER 1 with the project you switch to, and leaves a hint behind', () => {
    // Switching to Roboshop: its last-active tab becomes THE selection, and
    // BirdBite's keeps only the pale hint.
    const { container } = render(
      <>
        <ProjectTabTree domain={domain('d-billy', 'BirdBite')} isActiveProject={false} onSelectProject={() => {}} />
        <ProjectTabTree domain={domain('d-robo', 'Roboshop')} isActiveProject onSelectProject={() => {}} />
      </>,
    )
    const all = rows(container)
    expect(all.filter(hasAccentEdge).map(labelOf)).toEqual(['reels'])
    expect(all.filter((b) => b.className.includes(HEAVIER)).map(labelOf)).toEqual(['reels'])
    expect(all.filter((b) => b.className.includes(TIER2_FILL)).map(labelOf)).toEqual(['dedupe'])
  })
})

/**
 * TASK AU — the invariant is about TABS, not rows.
 *
 * The active pane appears in Recent AND in the tree, and both mark it: one
 * thing shown twice. The rule that must hold is that no SECOND tab id ever
 * wears Tier 1 — which is what AJ actually broke.
 *
 * This mounts the tree and Recent together, because the rule spans them and
 * neither alone can violate it in the interesting way.
 */
describe('one selected TAB across the whole sidebar (TASK AU)', () => {
  const RECENT_ROWS = [
    { tabId: ON_SCREEN, domainId: 'd-billy', projectName: 'BirdBite', title: 'dedupe', lastInteractionAt: 30, sessionIds: ['s1'] },
    { tabId: 'robo-2', domainId: 'd-robo', projectName: 'Roboshop', title: 'reels', lastInteractionAt: 20, sessionIds: ['s2'] },
    { tabId: 'pnp-1', domainId: 'd-pnp', projectName: 'MathProof', title: 'collatz', lastInteractionAt: 10, sessionIds: ['s3'] },
  ]

  beforeEach(() => {
    const w = window.workspace as unknown as Record<string, unknown>
    w.recentAgentTabs = vi.fn(async () => RECENT_ROWS)
    w.agentPanes = vi.fn(async () => [])
    w.tabs = { onChange: vi.fn(() => () => {}) }
    w.settings = { get: vi.fn(async () => ({ ui: {} })), setUi: vi.fn(async () => ({ ok: true })) }
    try {
      localStorage.clear()
    } catch {
      /* private mode */
    }
  })

  /** Every Tier 1 row anywhere in the sidebar, resolved to the TAB it shows.
   *  Tier 1 is detected by its RAIL (TASK AX) — the fill is retired. */
  async function tier1TabIds(container: HTMLElement): Promise<string[]> {
    await screen.findByText('dedupe')
    const out: string[] = []
    for (const el of container.querySelectorAll<HTMLElement>('button')) {
      if (!hasAccentEdge(el)) continue
      const recentId = el.getAttribute('data-recent-row')
      const treeId = el.getAttribute('data-tab-row')
      out.push(recentId ?? treeId ?? '(unknown)')
    }
    return out
  }

  function renderBoth() {
    return render(
      <>
        <RecentAgents domains={[] as Domain[]} activeTabId={ON_SCREEN} onOpen={() => {}} />
        <ProjectTabTree domain={domain('d-billy', 'BirdBite')} isActiveProject onSelectProject={() => {}} />
        <ProjectTabTree domain={domain('d-robo', 'Roboshop')} isActiveProject={false} onSelectProject={() => {}} />
        <ProjectTabTree domain={domain('d-pnp', 'MathProof')} isActiveProject={false} onSelectProject={() => {}} />
      </>,
    )
  }

  it('marks the active tab in BOTH lists — one thing shown twice', async () => {
    const { container } = renderBoth()
    const marked = await tier1TabIds(container)
    // Two rows, and they are the SAME tab.
    expect(marked).toHaveLength(2)
    expect(new Set(marked)).toEqual(new Set([ON_SCREEN]))
  })

  it('never lets a SECOND tab id wear Tier 1 — the AJ bug', async () => {
    const { container } = renderBoth()
    const marked = await tier1TabIds(container)
    expect(new Set(marked).size).toBe(1)
    // The other projects' last-active tabs are present and must not claim it.
    expect(marked).not.toContain('robo-2')
    expect(marked).not.toContain('pnp-1')
  })

  it('marks it IDENTICALLY in both — not a weaker echo in Recent', async () => {
    // A different treatment in each list would make the human wonder whether
    // they mean different things.
    const { container } = renderBoth()
    await screen.findByText('dedupe')
    const marked = [...container.querySelectorAll<HTMLElement>('button')].filter((b) =>
      hasAccentEdge(b),
    )
    expect(marked.length).toBeGreaterThan(0)
    for (const el of marked) {
      expect(el.className).toContain(HEAVIER)
      // And in BOTH lists the selection carries the same deep fill — the whole
      // point of the shared constant is that neither list can drift into a
      // quieter variant of the other's mark.
      expect(el.className).toContain(TIER1_FILL)
    }
  })

  it('keeps TIER 2 in the tree only', async () => {
    const { container } = renderBoth()
    await screen.findByText('dedupe')
    for (const el of container.querySelectorAll<HTMLElement>('[data-recent-row]')) {
      expect(el.className).not.toContain(TIER2_FILL)
    }
    // …while the tree still shows it for the other projects' last tabs.
    const treeTier2 = [...container.querySelectorAll<HTMLElement>('[data-tab-row]')].filter((b) =>
      b.className.includes(TIER2_FILL),
    )
    expect(treeTier2.map(labelOf).sort()).toEqual(['collatz', 'reels'])
  })
})

it('keeps same-name graph runs distinct and nests their agents despite custom groups', () => {
  const a = { ...tab('worker-a', 'd-billy', 'Implement'), group: 'Backend', graphRun: { id: 'run-one', name: 'Feature', nodeId: 'work' } }
  const b = { ...tab('worker-b', 'd-billy', 'Review'), group: 'Testing', graphRun: { id: 'run-two', name: 'Feature', nodeId: 'review' } }
  useTerminalStore.setState({ tabs: { [a.id]: a, [b.id]: b }, tabsByDomain: { 'd-billy': [a.id, b.id] } })
  render(<ProjectTabTree domain={domain('d-billy', 'BirdBite')} isActiveProject onSelectProject={() => {}} />)
  const first = screen.getByTitle('Graph run run-one')
  const second = screen.getByTitle('Graph run run-two')
  expect(first).not.toBe(second)
  expect(first.parentElement?.querySelector('[data-tab-row="worker-a"]')).toBeTruthy()
  expect(second.parentElement?.querySelector('[data-tab-row="worker-b"]')).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: 'Collapse agents for Feature' })[0])
  expect(first.parentElement?.querySelector('[data-tab-row="worker-a"]')).toBeNull()
  expect(second.parentElement?.querySelector('[data-tab-row="worker-b"]')).toBeTruthy()
})


// hr-live-2 §9 addendum: the graph hub is the Graphs section header, never a row of its own.
it('never lists the graph hub view tab as a row; a terminal row carries no state dot', () => {
  const hub = tab('hub', 'd-billy', 'Agent graphs')
  hub.tree = { kind: 'leaf', id: 'hub-view', sessionId: '', paneKind: 'view', viewKind: 'agent-graph' }
  const shell = tab('sh', 'd-billy', 'alexmorgan@Morgans-MBP:~/billy')
  shell.tree = { kind: 'leaf', id: 'sh-p', sessionId: 'sh-s', paneKind: 'shell', cwd: '/billy' } as TerminalTab['tree']
  const st = useTerminalStore.getState()
  st.hydrate({ tabs: { ...st.tabs, [hub.id]: hub, [shell.id]: shell }, tabsByDomain: { ...st.tabsByDomain, 'd-billy': [...(st.tabsByDomain['d-billy'] ?? []), 'hub', 'sh'] }, activeTabByDomain: st.activeTabByDomain })
  render(<ProjectTabTree domain={{ ...domain('d-billy', 'BirdBite'), projectPath: '/billy' }} isActiveProject onSelectProject={() => {}} />)
  expect(document.querySelector('[data-tab-row="hub"]')).toBeNull()
  const row = document.querySelector('[data-tab-row="sh"]')!
  expect(row).toBeTruthy()
  expect(row.querySelector('.sidebar-state-glyph, .rounded-full.w-2')).toBeNull()
  expect(row.querySelector('[data-terminal-glyph]')).not.toBeNull()
})

// hr-live-2 §15 addendum: built-in view rows use the row grid with their own glyph (Issues ⚠-circle), never an empty slot.
it('an Issues view row wears its glyph in the icon slot and no state dot', () => {
  const issues = tab('iss', 'd-billy', 'Issues')
  issues.tree = { kind: 'leaf', id: 'iss-view', sessionId: '', paneKind: 'view', viewKind: 'issues' }
  const st = useTerminalStore.getState()
  st.hydrate({ tabs: { ...st.tabs, [issues.id]: issues }, tabsByDomain: { ...st.tabsByDomain, 'd-billy': [...(st.tabsByDomain['d-billy'] ?? []), 'iss'] }, activeTabByDomain: st.activeTabByDomain })
  render(<ProjectTabTree domain={domain('d-billy', 'BirdBite')} isActiveProject onSelectProject={() => {}} />)
  const row = document.querySelector('[data-tab-row="iss"]')!
  expect(row.querySelector('.sb-icon [data-view-glyph="issues"] svg')).not.toBeNull()
  expect(row.querySelector('.sidebar-state-glyph')).toBeNull()
})
