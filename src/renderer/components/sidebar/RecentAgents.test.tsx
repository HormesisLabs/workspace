import { render, screen, waitFor, act, fireEvent } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  RecentAgents,
  VISIBLE_ROWS,
  MIN_ROWS,
  MAX_ROWS,
  ROW_HEIGHT_PX,
  clampVisibleRows,
  type RecentAgentRow,
} from './RecentAgents'
import { mostSalientState, __resetAgentPaneStates } from '../../stores/agentPaneStates'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { ACCENT_SLOT } from '../../layouts/sidebarSlots'
import { SECTION_LABEL_CLASSES } from './SectionHeader'
import type { Domain } from '../../../shared/types'

/**
 * Recent is for hopping back to an agent you were just working in, across ~35
 * panes. The two things that would make it useless: ordering by output (a
 * chatty background agent evicts the pane you used) and showing a bare tab
 * title (several agents share one).
 */

const DOMAINS = [
  { id: 'd1', name: 'BirdBite', icon: '📦', iconDataUrl: null },
  { id: 'd2', name: 'VoiceLedger', icon: '🎙', iconDataUrl: null },
] as Domain[]

let rows: RecentAgentRow[] = []
/** Stands in for the persisted ui.recentVisibleRows. */
let savedRows = VISIBLE_ROWS
let states: Record<string, string> = {}
/** 192: what main says a parked pane waits on, by session. */
let waits: Record<string, unknown> = {}

beforeEach(() => {
  // Collapse state persists in localStorage, so a test that collapses the list
  // would otherwise leave every later test rendering nothing.
  try {
    localStorage.clear()
  } catch {
    /* private mode */
  }
  __resetAgentPaneStates()
  rows = []
  savedRows = VISIBLE_ROWS
  states = {}
  waits = {}
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    recentAgentTabs: vi.fn(async (limit: number) => rows.slice(0, limit)),
    // The store polls ROWS now (one source for counts and lists alike) and
    // derives the sessionId → state map from them.
    agentPanes: vi.fn(async () =>
      Object.entries(states).map(([sessionId, state]) => ({
        sessionId,
        tabId: `tab-${sessionId}`,
        paneId: `pane-${sessionId}`,
        projectId: 'd1',
        projectName: 'BirdBite',
        title: 'agent',
        state,
        ...(waits[sessionId] ? { waitingOn: waits[sessionId] } : {}),
      })),
    ),
    tabs: { onChange: vi.fn(() => () => {}) },
    settings: {
      get: vi.fn(async () => ({ ui: { recentVisibleRows: savedRows } })),
      setUi: vi.fn(async (patch: { recentVisibleRows?: number }) => {
        if (typeof patch.recentVisibleRows === 'number') savedRows = patch.recentVisibleRows
        return { ok: true as const }
      }),
    },
  }
})

function row(over: Partial<RecentAgentRow>): RecentAgentRow {
  return {
    tabId: 't1',
    domainId: 'd1',
    title: 'landing CRO',
    lastInteractionAt: 1000,
    sessionIds: ['s1'],
    ...over,
  }
}

describe('RecentAgents', () => {
  it('renders nothing before anything has been interacted with', async () => {
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await waitFor(() => expect(window.workspace.recentAgentTabs).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })

  it('shows project AND tab label so same-named agents are distinguishable', async () => {
    rows = [
      row({ tabId: 't1', domainId: 'd1', title: 'Claude Code' }),
      row({ tabId: 't2', domainId: 'd2', title: 'Claude Code' }),
    ]
    render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('BirdBite')
    expect(screen.getByText('VoiceLedger')).toBeInTheDocument()
    expect(screen.getAllByText('Claude Code')).toHaveLength(2)
  })

  it('renders exactly the order main gave it — the renderer never re-sorts', async () => {
    // Order is decided in main (project, then title) and is deliberately NOT
    // recency: an MRU list reshuffles under the cursor. If the renderer sorted
    // too, the two rules could drift.
    rows = [
      row({ tabId: 'recent', title: 'the one I just used', lastInteractionAt: 9000 }),
      row({ tabId: 'older', title: 'chatty background agent', lastInteractionAt: 10 }),
    ]
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('the one I just used')
    // Scope to the LIST — the section header is a button too (it collapses).
    const labels = [
      ...container.querySelectorAll('[data-recent-list] button'),
    ].map((b) => b.textContent)
    expect(labels[0]).toContain('the one I just used')
    expect(labels[1]).toContain('chatty background agent')
  })

  it('marks only the ACTIVE tab with the accent bar — recency is not selection', async () => {
    rows = [row({ tabId: 'active-tab' }), row({ tabId: 'other-tab', title: 'other' })]
    const { container } = render(
      <RecentAgents domains={DOMAINS} activeTabId="active-tab" onOpen={() => {}} />,
    )
    await screen.findByText('landing CRO')
    const buttons = [...container.querySelectorAll('[data-recent-list] button')]
    const accents = buttons.map((b) => b.querySelector(`[class*="w-[3px]"]`)!)
    // Both rows RESERVE the slot; only the active one paints it.
    expect(accents[0].className).toContain('bg-[rgb(var(--selection))]') // 424: the map ring's colour
    expect(accents[1].className).not.toContain('bg-[rgb(var(--selection))]')
    // …and no row gets the fill treatment the project tree's active row uses.
    for (const b of buttons) expect(b.className).not.toContain('bg-[rgb(var(--accent))]/12')
  })

  it('uses the shared reserved slots so labels line up with the tree', async () => {
    rows = [row({})]
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    const accent = container.querySelector(`[class*="w-[3px]"]`)!
    for (const cls of ACCENT_SLOT.split(' ')) expect(accent.className).toContain(cls)
  })

  it('opens through the shared navigate path', async () => {
    rows = [row({ tabId: 'jump-here', domainId: 'd2' })]
    const onOpen = vi.fn()
    render(<RecentAgents domains={DOMAINS} onOpen={onOpen} />)
    const btn = await screen.findByTitle(/VoiceLedger · landing CRO/)
    act(() => btn.click())
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ tabId: 'jump-here' }))
  })

  it('shows a live state dot per row, defaulting to not-running when the PTY is gone', async () => {
    rows = [row({ tabId: 't1', sessionIds: ['s1'] })]
    states = { s1: 'blocked' }
    render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    // 416: "needs you" only with a Needs-you row (one-set.416.test.tsx); a stopped pane with none gets the quiet mark.
    await waitFor(() => expect(screen.getByLabelText('waiting: nothing for you to answer here')).toBeInTheDocument())
    expect(screen.queryByLabelText('needs you')).toBeNull()
  })
})

describe('192: a parked pane says whom it waits on', () => {
  it('shows "waiting on <who> · <age>" on the row, with the reason on hover', async () => {
    rows = [row({ tabId: 't1', sessionIds: ['s1'] }), row({ tabId: 't2', title: 'busy one', sessionIds: ['s2'] })]
    states = { s1: 'awaiting', s2: 'working' }
    waits = { s1: { kind: 'go-ahead', on: 'Lena T.', who: 'owner', since: Date.now() - 12 * 60_000, why: 'asked its owner' } }
    render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    const badge = await screen.findByText('waiting on Lena T. · 12m')
    expect(badge).toHaveAttribute('title', 'Waiting for a go-ahead — asked its owner')
    expect(document.querySelectorAll('.waiting-badge')).toHaveLength(1) // the working pane carries none
  })
})

describe('mostSalientState', () => {
  it('surfaces the pane that needs a human over one merely working', () => {
    expect(mostSalientState(['a', 'b'], { a: 'working', b: 'blocked' })).toBe('blocked')
  })

  it('prefers any live state over a dead pane', () => {
    expect(mostSalientState(['a', 'b'], { a: 'gone', b: 'starting' })).toBe('starting')
  })

  it('treats an unknown session as gone', () => {
    expect(mostSalientState(['ghost'], {})).toBe('gone')
    expect(mostSalientState([], {})).toBe('gone')
  })
})

describe('Recent as a peer section', () => {
  // Recent is the high-frequency affordance (hop back to an agent you were just
  // using); the project tree is browse-and-explore. The fast path goes first,
  // and the two headers must read as siblings — a smaller header made Recent
  // look like a subheading of Projects.
  it('gives its header the same treatment as the Projects header', async () => {
    rows = [row({})]
    render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    // Both sections now render the SAME component, so parity is structural
    // rather than two class lists that have to be kept in step by hand.
    const header = await screen.findByText('Recent')
    for (const cls of SECTION_LABEL_CLASSES.split(' ')) {
      expect(header.className).toContain(cls)
    }
  })
})

describe('bounded height (TASK N)', () => {
  const listBox = (c: HTMLElement) => c.querySelector('.overflow-y-auto') as HTMLElement

  it('scrolls internally instead of growing', async () => {
    rows = Array.from({ length: 20 }, (_, i) =>
      row({ tabId: `t${i}`, title: `agent ${i}`, sessionIds: [`s${i}`] }),
    )
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('agent 0')
    const box = listBox(container)
    expect(box.className).toContain('overflow-y-auto')
    expect(box.style.maxHeight).toBeTruthy()
  })

  it('keeps the SAME fixed height whether it holds 3 rows or 20', async () => {
    // The Recent section must never grow into the project tree's space —
    // anything whose height varies with content pushes its neighbours around.
    rows = Array.from({ length: 3 }, (_, i) => row({ tabId: `t${i}`, title: `agent ${i}` }))
    const small = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('agent 0')
    const smallMax = listBox(small.container).style.maxHeight

    small.unmount()
    rows = Array.from({ length: 20 }, (_, i) => row({ tabId: `t${i}`, title: `agent ${i}` }))
    const big = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('agent 19')
    expect(listBox(big.container).style.maxHeight).toBe(smallMax)
  })

  it('sizes the window to a small row count, not to the backing set', async () => {
    rows = Array.from({ length: 20 }, (_, i) => row({ tabId: `t${i}`, title: `agent ${i}` }))
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('agent 0')
    const px = parseInt(listBox(container).style.maxHeight, 10)
    // A shortlist, not a second tree. The invariant is the ROW COUNT — the
    // height is derived from it, so asserting a pixel budget instead just
    // pinned whatever type scale happened to be in force (which is how this
    // failed when Recent adopted the project tree's scale, TASK AL).
    // ~5 rows by default (founder, 150 render): PROJECTS gets the remaining height.
    expect(VISIBLE_ROWS).toBeGreaterThanOrEqual(4)
    expect(VISIBLE_ROWS).toBeLessThanOrEqual(6)
    expect(px).toBe(VISIBLE_ROWS * ROW_HEIGHT_PX + 8)
    expect(px).toBeLessThan(20 * ROW_HEIGHT_PX) // nowhere near the backing set
  })
})

/**
 * TASKS T/U/Y. The visible size is ONE value with two controls — a drag handle
 * and a settings field. If they could disagree, the design would be wrong.
 */
describe('resizable, bounded, persisted', () => {
  const listBox = (c: HTMLElement) => c.querySelector('[data-recent-list]') as HTMLElement
  const handle = () => screen.getByRole('separator', { name: /resize recent/i })

  it('clamps outside the bounds instead of overflowing', () => {
    expect(clampVisibleRows(MIN_ROWS - 5)).toBe(MIN_ROWS)
    expect(clampVisibleRows(MAX_ROWS + 50)).toBe(MAX_ROWS)
    expect(clampVisibleRows(NaN)).toBe(VISIBLE_ROWS)
    // Whole rows only — a half-clipped row reads as a rendering bug.
    expect(clampVisibleRows(6.4)).toBe(6)
  })

  it('adopts the persisted size on mount (survives a reload)', async () => {
    savedRows = 4
    rows = [row({})]
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    await waitFor(() =>
      expect(listBox(container).style.maxHeight).toBe(`${4 * ROW_HEIGHT_PX + 8}px`),
    )
  })

  it('dragging DOWN grows the list and persists the new size', async () => {
    rows = [row({})]
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')

    act(() => {
      fireEvent.mouseDown(handle(), { clientY: 100 })
      fireEvent.mouseMove(window, { clientY: 100 + 3 * ROW_HEIGHT_PX })
      fireEvent.mouseUp(window)
    })
    expect(listBox(container).style.maxHeight).toBe(`${(VISIBLE_ROWS + 3) * ROW_HEIGHT_PX + 8}px`)
    expect(window.workspace.settings.setUi).toHaveBeenCalledWith({
      recentVisibleRows: VISIBLE_ROWS + 3,
    })
  })

  it('the drag spans the FULL configured range, both ends', async () => {
    // The setting and the handle must agree end to end: if the setting can
    // reach MAX, dragging has to be able to reach MAX. A drag that stopped
    // short is what "the range feels limited" meant.
    rows = [row({})]
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    const listBox = () => container.querySelector('[data-recent-list]') as HTMLElement

    act(() => {
      fireEvent.mouseDown(handle(), { clientY: 0 })
      fireEvent.mouseMove(window, { clientY: (MAX_ROWS + 5) * ROW_HEIGHT_PX })
      fireEvent.mouseUp(window)
    })
    expect(listBox().style.maxHeight).toBe(`${MAX_ROWS * ROW_HEIGHT_PX + 8}px`)
    expect(MAX_ROWS - MIN_ROWS).toBeGreaterThanOrEqual(15) // real travel

    act(() => {
      fireEvent.mouseDown(handle(), { clientY: 1000 })
      fireEvent.mouseMove(window, { clientY: 0 })
      fireEvent.mouseUp(window)
    })
    expect(listBox().style.maxHeight).toBe(`${MIN_ROWS * ROW_HEIGHT_PX + 8}px`)
  })

  it('draws a visible divider and keeps clear of the header click target', async () => {
    // Measured in a browser: this was 6px of invisible dead space, so nothing
    // said it was grabbable.
    rows = [row({})]
    render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    const h = handle()
    expect(h.className).toContain('cursor-row-resize')
    expect(h.querySelector('span')).not.toBeNull() // the hairline it draws
  })

  it('dragging far beyond the bounds clamps rather than running away', async () => {
    rows = [row({})]
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')

    act(() => {
      fireEvent.mouseDown(handle(), { clientY: 0 })
      fireEvent.mouseMove(window, { clientY: 5000 }) // way past MAX
      fireEvent.mouseUp(window)
    })
    expect(listBox(container).style.maxHeight).toBe(`${MAX_ROWS * ROW_HEIGHT_PX + 8}px`)

    act(() => {
      fireEvent.mouseDown(handle(), { clientY: 5000 })
      fireEvent.mouseMove(window, { clientY: 0 }) // way past MIN — the tree must keep room
      fireEvent.mouseUp(window)
    })
    expect(listBox(container).style.maxHeight).toBe(`${MIN_ROWS * ROW_HEIGHT_PX + 8}px`)
  })

  it('follows the settings control live — one value, two controls', async () => {
    rows = [row({})]
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    // What the settings field does when you type a number.
    act(() => {
      window.dispatchEvent(new CustomEvent('workspace-recent-rows-changed', { detail: { rows: 5 } }))
    })
    expect(listBox(container).style.maxHeight).toBe(`${5 * ROW_HEIGHT_PX + 8}px`)
  })
})

describe('collapsible sections', () => {
  it('collapses and expands from the header, hiding the list and its handle', async () => {
    rows = [row({})]
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    const header = screen.getByTitle(/Hide Recent/)

    act(() => header.click())
    expect(container.querySelector('[data-recent-list]')).toBeNull()
    // The resize handle goes with it — a handle for a hidden list is a trap.
    expect(screen.queryByRole('separator', { name: /resize recent/i })).toBeNull()

    act(() => screen.getByTitle(/Show Recent/).click())
    expect(container.querySelector('[data-recent-list]')).not.toBeNull()
  })

  it('remembers the collapsed state across a remount', async () => {
    rows = [row({})]
    const first = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    act(() => screen.getByTitle(/Hide Recent/).click())
    first.unmount()

    const second = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await waitFor(() => expect(screen.getByTitle(/Show Recent/)).toBeTruthy())
    expect(second.container.querySelector('[data-recent-list]')).toBeNull()
  })
})

/**
 * TASK AU — revises TASK AA.
 *
 * AA said Recent rows must never carry the selected fill, on the invariant
 * "exactly one ROW in the sidebar is filled". That was stated wrong. The real
 * invariant is EXACTLY ONE TAB IS THE SELECTION, and it is marked wherever it
 * appears: the active pane showing in both Recent and the tree is one thing
 * shown twice, not two things competing. Two DIFFERENT tabs looking selected is
 * the thing that must never happen — the AJ bug.
 */
describe('the active pane is marked here exactly as it is in the tree', () => {
  it('gives the ACTIVE pane the full Tier 1 treatment', async () => {
    rows = [row({ tabId: 'active-tab' }), row({ tabId: 'other', title: 'other' })]
    const { container } = render(
      <RecentAgents domains={DOMAINS} activeTabId="active-tab" onOpen={() => {}} />,
    )
    await screen.findByText('landing CRO')
    const active = container.querySelector('[data-recent-row="active-tab"]')!
    // All three cues, identical to the tree's row — not a weaker echo, which
    // would leave the human wondering whether the two marks mean the same.
    expect(active.className).toContain('bg-[rgb(var(--bg-selected))]')
    expect(active.className).toContain('font-semibold')
    expect(active.querySelector('[class*="w-[3px]"]')!.className).toContain(
      'bg-[rgb(var(--selection))]',
    )
  })

  it('marks NO other row, however recently it was used', async () => {
    rows = [row({ tabId: 'active-tab' }), row({ tabId: 'other', title: 'other' })]
    const { container } = render(
      <RecentAgents domains={DOMAINS} activeTabId="active-tab" onOpen={() => {}} />,
    )
    await screen.findByText('landing CRO')
    const other = container.querySelector('[data-recent-row="other"]')!
    expect(other.className).not.toContain('bg-[rgb(var(--bg-selected))]')
    expect(other.className).not.toContain('font-semibold')
    expect(other.querySelector('[class*="w-[3px]"]')!.className).not.toContain(
      'bg-[rgb(var(--selection))]',
    )
  })

  it('never shows TIER 2 here — a return hint is meaningless across projects', async () => {
    // "Where you'd land if you came back to THIS project" has no reading in a
    // cross-project list, and several of them would be the competing-selections
    // problem Tier 2 exists to avoid.
    rows = [row({ tabId: 'a' }), row({ tabId: 'b', title: 'b' }), row({ tabId: 'c', title: 'c' })]
    const { container } = render(
      <RecentAgents domains={DOMAINS} activeTabId="a" onOpen={() => {}} />,
    )
    await screen.findByText('landing CRO')
    for (const b of container.querySelectorAll('[data-recent-list] button')) {
      expect(b.className).not.toContain('bg-[rgb(var(--bg-selected-weak))]')
    }
  })

  it('has a hover that is actually visible', async () => {
    // --bg-panel is the sidebar's own background: hovering used to do nothing.
    rows = [row({})]
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    const btn = container.querySelector('[data-recent-list] button')!
    expect(btn.className).toContain('hover:bg-[rgb(var(--bg-elev))]')
  })
})

describe('the sort menu is reachable, not just present', () => {
  // The menu existed on the section header's right-click and nowhere else, so
  // in practice it could not be found: rows fill this list, every right-click
  // aimed at "the list" lands on one, and nothing on screen said the header
  // had a menu at all. Three ways in, all opening the SAME menu.

  it('opens from a visible control on the section header', async () => {
    rows = [row({})]
    render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    const control = screen.getByLabelText('Sort and view options')
    fireEvent.click(control)
    expect(await screen.findByRole('menu', { name: 'Recent sort' })).toBeTruthy()
  })

  it('opens from a right-click on the list itself', async () => {
    rows = [row({})]
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    fireEvent.contextMenu(container.querySelector('[data-recent-list]')!)
    expect(await screen.findByRole('menu', { name: 'Recent sort' })).toBeTruthy()
  })

  it('offers a way out to it from a right-clicked ROW, whose own menu is item actions', async () => {
    // A row's menu acts on the TAB — sorting is a property of the list, a
    // different scope, so it stays out of the item menu proper and is reached
    // through one clearly-worded exit at the bottom.
    rows = [row({ tabId: 'active-tab' })]
    useTerminalStore.setState({
      tabs: {
        'active-tab': { id: 'active-tab', title: 'landing CRO', domainId: 'd1' },
      },
    } as never)
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    fireEvent.contextMenu(container.querySelector('[data-recent-row="active-tab"]')!)
    const exit = await screen.findByText('Sort this list…')
    fireEvent.click(exit)
    expect(await screen.findByRole('menu', { name: 'Recent sort' })).toBeTruthy()
  })
})

describe('row context menu — the tree tab menu, wherever the tab appears', () => {
  // Recent and the tree show the same objects; a right-click on either view
  // of a tab must answer with the same menu (group / ungroup / close).
  async function openMenuOn(tabId: string) {
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    const rowEl = container.querySelector(`[data-recent-row="${tabId}"]`)!
    fireEvent.contextMenu(rowEl)
    return container
  }

  beforeEach(() => {
    useTerminalStore.getState().hydrate({
      tabs: {
        t1: {
          id: 't1',
          domainId: 'd1',
          cwd: '/w',
          title: 'landing CRO',
          group: null,
          tree: { kind: 'leaf', id: 't1-p', sessionId: 's1' },
          activePaneId: 't1-p',
        } as unknown as TerminalTab,
      },
      tabsByDomain: { d1: ['t1'] },
      activeTabByDomain: {},
    })
  })

  it('opens the tab menu on right-click, with Close tab', async () => {
    rows = [row({})]
    await openMenuOn('t1')
    expect(await screen.findByText('Close tab')).toBeTruthy()
    expect(screen.getByText('Move to group…')).toBeTruthy()
  })

  it('Close tab actually closes THAT tab', async () => {
    rows = [row({})]
    const removeTab = vi.fn(async () => {})
    useTerminalStore.setState({ removeTab })
    await openMenuOn('t1')
    fireEvent.click(await screen.findByText('Close tab'))
    expect(removeTab).toHaveBeenCalledWith('t1')
  })

  it('does not explode when the row went stale (tab already gone)', async () => {
    rows = [row({ tabId: 'ghost' })]
    const { container } = render(<RecentAgents domains={DOMAINS} onOpen={() => {}} />)
    await screen.findByText('landing CRO')
    fireEvent.contextMenu(container.querySelector('[data-recent-row="ghost"]')!)
    expect(screen.queryByText('Close tab')).toBeNull() // no menu, no crash
  })
})
