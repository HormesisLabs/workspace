import { render, screen, act, waitFor, within, fireEvent } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { StatusBar, STATUS_BAR_HEIGHT_PX, formatAge } from './StatusBar'
import { notificationCenter } from '../../stores/notificationCenter'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'
import type { AgentActivitySnapshot } from '../../../shared/agent-activity'
import type { Domain } from '../../../shared/types'
import { __resetArchiveCounts } from '../../stores/archiveCounts'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { ARCHIVE_PREVIEW_EVENT } from './ArchivePreviewOverlay'
import type { ArchivedCounts } from '../../../shared/pane-archive'

/**
 * The bar's contract, in order of importance:
 *   1. Its height NEVER changes with content. A content-sized bar would resize
 *      every terminal on every notification — the "compressed text" bug.
 *   2. It shows the latest transient notification WITH its project chip; a needs-you item is never text here (275).
 *   3. It carries the needs-you COUNT (275: a "N need you" chip that opens Needs you; it replaced the bell).
 *   4. It shows live agent tallies.
 */

const DOMAIN = { id: 'dom-1', name: 'BirdBite', icon: '📦', iconDataUrl: null } as Domain

/** Agent panes the fake main reports. Counts in the bar are DERIVED from these
 *  — same rows the popover lists — so a test can't accidentally verify a count
 *  against a different source than the list. */
let panes: Array<{
  sessionId: string
  tabId: string
  paneId: string
  projectId: string | null
  projectName: string | null
  title: string
  state: string
  provider?: 'claude' | 'codex'
  activity?: AgentActivitySnapshot
}> = []

/** 416: blocked / asked count the items that need him (Needs-you rows). Give every stopped pane in `panes` a real one,
 *  as main records it (a permission for a blocked pane, a question for an awaiting one); the app-level hand set
 *  (views/home/hand-set.ts) turns them into rows, the same way it does in the app. */
function withRows() {
  act(() => {
    for (const p of panes.filter(p => p.state === 'blocked' || p.state === 'awaiting'))
      notificationCenter.record({ id: `ask-${p.paneId}`, attentionKey: `ask-${p.paneId}`, severity: 'warn', title: 'Which shop?', detail: 'Which shop is the export for?',
        createdAt: Date.now() - 1_000, pending: true, source: { paneId: p.paneId, tabId: p.tabId, domainId: p.projectId },
        intendedResponder: { kind: 'human', basis: p.state === 'blocked' ? 'permission' : 'question', reason: 'r' },
        agentNotice: { kind: p.state === 'blocked' ? 'permission' : 'question', paneId: p.paneId, sessionId: p.sessionId } } as never)
  })
}

function pane(over: Partial<(typeof panes)[number]> & { state: string }) {
  return {
    sessionId: `s-${over.title ?? over.state}`,
    tabId: `tab-${over.title ?? over.state}`,
    paneId: `pane-${over.title ?? over.state}`,
    projectId: 'd1',
    projectName: 'BirdBite',
    title: 'an agent',
    ...over,
  }
}

beforeEach(() => {
  notificationCenter.reset()
  panes = []
  __resetAgentPaneStates()
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    agentPanes: vi.fn(async () => panes),
  }
})

function record(over: Record<string, unknown> = {}) {
  act(() => {
    notificationCenter.record({
      id: 'n1',
      severity: 'info',
      title: 'Build finished',
      createdAt: Date.now(),
      pending: false,
      ...over,
    } as never)
  })
}

describe('StatusBar', () => {
  it('statusbar-v2: the fleet chip counts working / waiting from the existing pane poll (Codex named only when present); the bar stays one fixed height (275 r3: 32 px from StatusBar.css)', async () => {
    panes = [pane({ state: 'working', provider: 'codex', activity: {
      latest: null, active: [], availability: 'available', historyLimited: false,
      providerInstrument: {
        key: 'codex:provider', provider: 'codex', scope: 'provider', profile: null,
        currentRate: 75, activeWorkers: 1, unit: 'output-tokens/min', maximum: null,
        observedPeak: 90, samples: [{ at: 1000, rate: 75, sampleCount: 1 }],
        sampleCount: 1, lastEvidenceAt: 1000, freshness: 'fresh',
      },
    } }), pane({ paneId: 'p2', sessionId: 's2', state: 'awaiting' })]
    withRows()
    const { container } = render(<StatusBar />)
    const fleet = await screen.findByRole('group', { name: /1 working, 1 need you \(Claude 1 · Codex 1\)/ })
    // 485 A v2: the glyphs are drawn (the streaming triangle, the Home icon), not text. 557: the Needs-you count wears the
    // map's Needs-you hand and words ("⌛ waiting" read like the cards' Waiting).
    expect(fleet.textContent).toMatch(/^ 1 working 1 need you/)
    expect([...fleet.querySelectorAll('svg.hi')].map(s => s.getAttribute('data-icon'))).toEqual(['streaming', 'waits-human'])
    expect(fleet.textContent).not.toMatch(/↓|↑|tok/)
    expect(container.querySelector('footer')!.className).toContain('throughput-statusbar') // 275 r3: height from CSS, not inline
    expect(window.workspace.agentPanes).toHaveBeenCalledTimes(1)
    expect(screen.getByLabelText('1 working agents')).toBeTruthy()
  })

  it('keeps a fixed height no matter what it is showing', () => {
    const { container, rerender } = render(<StatusBar />)
    const bar = container.querySelector('footer')!
    // 275 r3 (audit 286 #27): 32 px, set by StatusBar.css (`--hw-status-bar-h`), not an inline style; measured in
    // Chromium by StatusBar.layout.275r3.test.tsx.
    expect(STATUS_BAR_HEIGHT_PX).toBe(32)
    expect(bar.className).toContain('throughput-statusbar')

    record({
      title: 'A '.repeat(400) + 'very long notification title that would wrap',
      detail: 'and '.repeat(200),
      severity: 'error',
      pending: true,
      source: { domainId: 'dom-2', domainName: 'A project with a rather long name' },
    })
    rerender(<StatusBar />)
    expect(bar.style.height).toBe('')
    // Overflow is clipped rather than allowed to grow the row.
    expect(bar.className).toContain('overflow-hidden')
  })

  it('does NOT restate the active project — the sidebar already shows it', () => {
    // The bar's space is for state you can't get at a glance elsewhere. The
    // current project is highlighted in the sidebar; repeating it here spent
    // the scarcest space on the one thing you cannot fail to know.
    render(<StatusBar />)
    expect(screen.queryByText(DOMAIN.name)).toBeNull()
  })

  it('275 r3: shows a transient notification by its title alone — no project name on the bar', () => {
    render(<StatusBar />)
    record({
      title: 'Build finished',
      pending: false,
      source: { domainId: 'dom-9', domainName: 'VoiceLedger', projectIcon: '🎙' },
    })
    expect(screen.getByText('Build finished')).toBeTruthy()
    expect(screen.queryByText('VoiceLedger')).toBeNull()
  })

  it('275: pending (needs-you) notifications are never text on the bar, whatever their severity', () => {
    render(<StatusBar />)
    const now = Date.now()
    record({ id: 'a', severity: 'error', title: 'Restore failed', pending: true, createdAt: now - 1000 })
    record({ id: 'b', severity: 'info', title: 'Copied', pending: true, createdAt: now })
    expect(screen.queryByText('Restore failed')).toBeNull()
    expect(screen.queryByText('Copied')).toBeNull()
  })

  it('275 r3: counts the human requests on one "N need you" chip; other sticky notices only on the backlog opener', () => {
    render(<StatusBar />)
    record({ id: 'a', pending: true, title: 'Claude needs you', attentionKey: 'a', intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } as never })
    record({ id: 'b', pending: true, title: 'Claude needs you too', attentionKey: 'b', intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } as never })
    record({ id: 'c', pending: true, title: 'Update ready' })
    const chip = screen.getByRole('button', { name: '2 need you — open Needs you' })
    expect(chip.textContent).toBe('2 need you')
    expect(document.querySelector('[data-notification-bell]')?.textContent).toBe('1')
  })

  it('clicking the (transient) notification navigates to its source', () => {
    const onNavigate = vi.fn()
    window.addEventListener('workspace-navigate', onNavigate)
    render(<StatusBar />)
    record({
      id: 'a',
      pending: false,
      title: 'Claude finished',
      source: { domainId: 'dom-9', tabId: 'tab-3', domainName: 'VoiceLedger' },
    })
    act(() => screen.getByTitle(/click to jump/).click())
    expect(onNavigate).toHaveBeenCalled()
    expect(
      (onNavigate.mock.calls[0][0] as CustomEvent).detail,
    ).toMatchObject({ tabId: 'tab-3', domainId: 'dom-9' })
    window.removeEventListener('workspace-navigate', onNavigate)
  })

  it('renders live agent tallies', async () => {
    panes = [
      ...Array.from({ length: 3 }, (_, i) => pane({ state: 'working', title: `w${i}` })),
      ...Array.from({ length: 2 }, (_, i) => pane({ state: 'blocked', title: `b${i}` })),
      ...Array.from({ length: 7 }, (_, i) => pane({ state: 'idle', title: `i${i}` })),
    ]
    withRows()
    render(<StatusBar />)
    await waitFor(() => expect(screen.getByLabelText('3 working agents')).toBeTruthy())
    expect(screen.getByLabelText('2 blocked items')).toBeTruthy()
    expect(screen.getByLabelText('7 idle agents')).toBeTruthy()
  })
})

describe('formatAge', () => {
  it('stays short enough for one row', () => {
    expect(formatAge(0)).toBe('0s')
    expect(formatAge(45_000)).toBe('45s')
    expect(formatAge(90_000)).toBe('1m')
    expect(formatAge(3 * 3600_000)).toBe('3h')
    expect(formatAge(50 * 3600_000)).toBe('2d')
  })
})

/**
 * TASK Q. A count is a question, not an answer: "2 blocked" is immediately
 * "which two, take me there". These pin that the list behind a number comes
 * from the SAME rows the number was counted from, and that a row leads
 * somewhere.
 */
describe('counts lead somewhere', () => {
  it('lists exactly the panes the count reports — one source, no drift', async () => {
    panes = [
      pane({ state: 'blocked', title: 'landing CRO' }),
      pane({ state: 'blocked', title: 'signup flow' }),
      pane({ state: 'working', title: 'busy one' }),
    ]
    withRows()
    render(<StatusBar />)
    const tally = await screen.findByLabelText('2 blocked items')

    act(() => fireEvent.mouseEnter(tally.parentElement!))
    const list = await screen.findByRole('dialog')
    const listed = within(list)
      .getAllByRole('button')
      .map((b) => b.textContent)
    expect(listed).toHaveLength(2) // exactly what the count said
    expect(listed[0]).toContain('landing CRO')
    expect(listed[1]).toContain('signup flow')
    expect(listed.join()).not.toContain('busy one') // not another state's pane
  })

  it('navigates to the pane a row points at, through the shared path', async () => {
    const onNavigate = vi.fn()
    window.addEventListener('workspace-navigate', onNavigate)
    panes = [
      pane({ state: 'blocked', title: 'landing CRO', tabId: 'tab-9', paneId: 'pane-9', projectId: 'd9' }),
      pane({ state: 'blocked', title: 'other' }),
    ]
    withRows()
    render(<StatusBar />)
    const tally = await screen.findByLabelText('2 blocked items')
    act(() => fireEvent.mouseEnter(tally.parentElement!))
    const list = await screen.findByRole('dialog')
    // Click the ROW button. (getByTitle would also match the state dot inside
    // it, which carries its own tooltip.)
    const rowButton = within(list)
      .getAllByRole('button')
      .find((b) => b.getAttribute('title')?.includes('landing CRO'))!
    act(() => rowButton.click())

    expect(onNavigate).toHaveBeenCalled()
    expect((onNavigate.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
      tabId: 'tab-9',
      paneId: 'pane-9',
      domainId: 'd9',
    })
    window.removeEventListener('workspace-navigate', onNavigate)
  })

  it('jumps straight there when the count is exactly one', async () => {
    const onNavigate = vi.fn()
    window.addEventListener('workspace-navigate', onNavigate)
    panes = [pane({ state: 'blocked', title: 'the only one', tabId: 'tab-solo' })]
    withRows()
    render(<StatusBar />)
    const tally = await screen.findByLabelText('1 blocked item')
    act(() => tally.click())
    expect((onNavigate.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ tabId: 'tab-solo' })
    window.removeEventListener('workspace-navigate', onNavigate)
  })

  it('works the same for every tally — one component, no per-state variants', async () => {
    panes = [
      pane({ state: 'working', title: 'progressing' }),
      pane({ state: 'idle', title: 'left lying around' }),
      pane({ state: 'idle', title: 'also idle' }),
    ]
    render(<StatusBar />)

    const working = await screen.findByLabelText('1 working agents')
    act(() => fireEvent.mouseEnter(working.parentElement!))
    const workingList = await screen.findByRole('dialog')
    expect(
      within(workingList)
        .getAllByRole('button')
        .some((b) => b.getAttribute('title')?.includes('progressing')),
    ).toBe(true)
    act(() => fireEvent.mouseLeave(working.parentElement!))

    const idle = await screen.findByLabelText('2 idle agents')
    act(() => fireEvent.mouseEnter(idle.parentElement!))
    const idleList = await screen.findByRole('dialog')
    expect(within(idleList).getAllByRole('button')).toHaveLength(2)
  })

  it('does not open a popover for a zero count', async () => {
    panes = [pane({ state: 'idle', title: 'only idle' })]
    render(<StatusBar />)
    const blocked = await screen.findByLabelText('0 blocked items')
    act(() => fireEvent.mouseEnter(blocked.parentElement!))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

/**
 * TASK R. A notification is a PAST EVENT; a count is CURRENT STATE. A 12-hour
 * old "Claude needs you" on the bar is residue pretending to be the latter — and
 * if that pane really is still blocked, the blocked count says so, live.
 */
describe('stale notifications age out', () => {
  it('does not show a notification older than its lifetime', () => {
    render(<StatusBar />)
    record({
      id: 'ancient',
      title: 'Claude needs you',
      pending: true,
      createdAt: Date.now() - 12 * 60 * 60 * 1000, // the 12h case from the report
    })
    expect(screen.queryByText('Claude needs you')).toBeNull()
    expect(screen.queryByRole('button', { name: /need you/ })).toBeNull()
  })

  it('still counts a fresh one (275: on the needs-you chip, never as text)', () => {
    render(<StatusBar />)
    record({ id: 'fresh', title: 'Claude needs you', pending: true, createdAt: Date.now(), intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } as never })
    expect(screen.getByRole('button', { name: '1 need you — open Needs you' })).toBeTruthy()
    expect(screen.queryByText('Claude needs you')).toBeNull()
  })

  it('a stale notification stops counting toward the bell too', () => {
    act(() => {
      notificationCenter.record({
        id: 'ancient',
        severity: 'warn',
        title: 'Claude needs you',
        createdAt: Date.now() - 12 * 60 * 60 * 1000,
        pending: true,
      } as never)
      notificationCenter.expireStale(Date.now())
    })
    expect(notificationCenter.getState().pending).toHaveLength(0)
  })

  it('the live blocked COUNT is unaffected — that is what reflects reality', async () => {
    panes = [pane({ state: 'blocked', title: 'still blocked' })]
    withRows()
    render(<StatusBar />)
    record({
      id: 'ancient',
      title: 'Claude needs you',
      pending: true,
      createdAt: Date.now() - 12 * 60 * 60 * 1000,
    })
    // The notification is gone; the fact it described is still reported, live.
    expect(screen.queryByText('Claude needs you')).toBeNull()
    await waitFor(() => expect(screen.getByLabelText('1 blocked item')).toBeTruthy())
  })
})

/**
 * TASK AD. Clicking a count "did nothing" while every test here passed — the
 * popover WAS in the DOM, absolutely positioned inside the status bar's
 * `overflow-hidden` footer, so it was clipped to nothing. A DOM assertion
 * cannot see clipping, which is exactly how a green suite hid a dead feature.
 *
 * These assert the structural property that made it invisible.
 */
describe('the popover is actually reachable', () => {
  it('does NOT render inside the clipped status bar', async () => {
    panes = [pane({ state: 'working', title: 'a' }), pane({ state: 'working', title: 'b' })]
    const { container } = render(<StatusBar />)
    const tally = await screen.findByLabelText('2 working agents')
    act(() => fireEvent.mouseEnter(tally.parentElement!))

    const list = await screen.findByRole('dialog')
    const footer = container.querySelector('footer')!
    // The footer clips (fixed height is load-bearing); the panel must live
    // outside it, or it is invisible no matter what the DOM says.
    expect(footer.className).toContain('overflow-hidden')
    expect(footer.contains(list)).toBe(false)
  })

  it('positions itself ABOVE the bar, never over the terminal below', async () => {
    panes = [pane({ state: 'idle', title: 'a' }), pane({ state: 'idle', title: 'b' })]
    render(<StatusBar />)
    const tally = await screen.findByLabelText('2 idle agents')
    act(() => fireEvent.mouseEnter(tally.parentElement!))
    const list = await screen.findByRole('dialog')
    // Anchored by `bottom`, which is what makes it grow upward.
    expect(list.style.position).toBe('fixed')
    expect(list.style.bottom).toBeTruthy()
    expect(list.style.top).toBe('')
  })

  it('CLICKING a count with several matches opens the list', async () => {
    panes = [pane({ state: 'working', title: 'a' }), pane({ state: 'working', title: 'b' })]
    render(<StatusBar />)
    const tally = await screen.findByLabelText('2 working agents')
    // Click, not hover — the reported gesture.
    act(() => tally.click())
    expect(await screen.findByRole('dialog')).toBeTruthy()
    // …and clicking again closes it.
    act(() => tally.click())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('CLICKING a count with exactly one match navigates instead of listing', async () => {
    const onNavigate = vi.fn()
    window.addEventListener('workspace-navigate', onNavigate)
    panes = [pane({ state: 'working', title: 'the only one', tabId: 'tab-solo', paneId: 'pane-solo' })]
    render(<StatusBar />)
    const tally = await screen.findByLabelText('1 working agents')
    act(() => tally.click())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect((onNavigate.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
      tabId: 'tab-solo',
      paneId: 'pane-solo',
    })
    window.removeEventListener('workspace-navigate', onNavigate)
  })
})

/**
 * TASK AQ. The list rendered, and was still unusable: it closed while the
 * pointer travelled toward it, so the human clicked "3 running", saw the list
 * flash, and could never reach a row.
 *
 * The old tests all passed, because they only ever asserted that the panel
 * APPEARS on mouseEnter. Nothing asserted it survives the journey. So these
 * assert the interaction — enter, leave, cross the gap, poll, dismiss.
 */
describe('the popover survives being reached (TASK AQ)', () => {
  const enter = (el: HTMLElement) => act(() => fireEvent.mouseEnter(el))
  const leave = (el: HTMLElement) => act(() => fireEvent.mouseLeave(el))
  const region = (tally: HTMLElement) => tally.parentElement!

  async function openByHover(count = 2) {
    panes = Array.from({ length: count }, (_, i) =>
      pane({ state: 'working', title: `agent ${i}`, tabId: `tab-${i}`, paneId: `pane-${i}` }),
    )
    render(<StatusBar />)
    const tally = await screen.findByLabelText(`${count} working agents`)
    enter(region(tally))
    return { tally, list: await screen.findByRole('dialog') }
  }

  it('stays open while the pointer moves from the count INTO the list', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { tally, list } = await openByHover()
    // The exact reported gesture: leave the trigger, arrive at the panel.
    // The panel is portalled, so it is NOT a descendant of the trigger — this
    // sequence is what the browser really fires, and what used to close it.
    leave(region(tally))
    enter(list)
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.queryByRole('dialog')).toBeTruthy()
    vi.useRealTimers()
  })

  it('tolerates the gap between them — a brief "outside" does not close it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { tally, list } = await openByHover()
    leave(region(tally))
    act(() => vi.advanceTimersByTime(80)) // mid-flight across the pixel gap
    expect(screen.queryByRole('dialog')).toBeTruthy()
    enter(list) // arrived — the pending close must be cancelled
    act(() => vi.advanceTimersByTime(1000))
    expect(screen.queryByRole('dialog')).toBeTruthy()
    vi.useRealTimers()
  })

  it('DOES close once the pointer leaves both, after the grace period', async () => {
    // The exit still has to work, or this becomes the opposite bug.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { tally, list } = await openByHover()
    leave(region(tally))
    enter(list)
    leave(list)
    act(() => vi.advanceTimersByTime(400))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    vi.useRealTimers()
  })

  it('a CLICKED list stays open when the pointer wanders off entirely', async () => {
    // Click is a deliberate "keep this open", not a hover. This is what removes
    // the timing race rather than merely widening it.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    panes = [
      pane({ state: 'working', title: 'a', tabId: 't-a' }),
      pane({ state: 'working', title: 'b', tabId: 't-b' }),
    ]
    render(<StatusBar />)
    const tally = await screen.findByLabelText('2 working agents')
    act(() => tally.click())
    const list = await screen.findByRole('dialog')
    leave(list)
    leave(region(tally))
    act(() => vi.advanceTimersByTime(2000))
    expect(screen.queryByRole('dialog')).toBeTruthy()
    vi.useRealTimers()
  })

  it('a REAL poll landing while open does not close it', async () => {
    // The counts poll every 2s. If a refresh remounted the popover, or its open
    // state lived in something replaced on refresh, the list would vanish on
    // the next tick no matter what the mouse did — invisible to a hover-only
    // test. So this drives the STORE's actual interval, not a stand-in: an
    // event nobody listens to would pass while proving nothing.
    const { list } = await openByHover()
    expect(list).toBeTruthy()
    // The next poll returns a genuinely different payload (a renamed pane), so
    // the store must publish and every subscriber re-render.
    panes = [
      pane({ state: 'working', title: 'agent 0', tabId: 'tab-0', paneId: 'pane-0' }),
      pane({ state: 'working', title: 'agent 1 RENAMED', tabId: 'tab-1', paneId: 'pane-1' }),
    ]
    await act(async () => {
      await new Promise((r) => setTimeout(r, 2100)) // past POLL_MS
    })
    // Proof the poll actually landed — otherwise the assertion below is empty.
    await waitFor(() =>
      expect(within(screen.getByRole('dialog')).getByText('agent 1 RENAMED')).toBeTruthy(),
    )
    expect(screen.queryByRole('dialog')).toBeTruthy()
  })

  it('clicking a row navigates to that pane', async () => {
    const onNavigate = vi.fn()
    window.addEventListener('workspace-navigate', onNavigate)
    panes = [
      pane({ state: 'working', title: 'first', tabId: 'tab-first', paneId: 'pane-first' }),
      pane({ state: 'working', title: 'second', tabId: 'tab-second', paneId: 'pane-second' }),
    ]
    render(<StatusBar />)
    const tally = await screen.findByLabelText('2 working agents')
    act(() => tally.click())
    const list = await screen.findByRole('dialog')
    // Exact title: the state dot inside the row carries 'second' too.
    act(() => within(list).getByTitle('BirdBite · second').click())
    expect((onNavigate.mock.calls[0][0] as CustomEvent).detail).toMatchObject({
      tabId: 'tab-second',
      paneId: 'pane-second',
    })
    // …and choosing a row dismisses the list; it has served its purpose.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    window.removeEventListener('workspace-navigate', onNavigate)
  })

  it('Escape dismisses a pinned list', async () => {
    panes = [pane({ state: 'idle', title: 'a' }), pane({ state: 'idle', title: 'b' })]
    render(<StatusBar />)
    const tally = await screen.findByLabelText('2 idle agents')
    act(() => tally.click())
    expect(await screen.findByRole('dialog')).toBeTruthy()
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' })
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('an outside click dismisses a pinned list', async () => {
    panes = [pane({ state: 'idle', title: 'a' }), pane({ state: 'idle', title: 'b' })]
    render(<StatusBar />)
    const tally = await screen.findByLabelText('2 idle agents')
    act(() => tally.click())
    expect(await screen.findByRole('dialog')).toBeTruthy()
    act(() => {
      fireEvent.mouseDown(document.body)
    })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('a click INSIDE the list does not dismiss it', async () => {
    // The panel is portalled, so a naive `trigger.contains(target)` check
    // treats every click in the list as "outside" and closes it before the row
    // handler runs — the same portal trap as the hover region.
    panes = [pane({ state: 'idle', title: 'a' }), pane({ state: 'idle', title: 'b' })]
    render(<StatusBar />)
    const tally = await screen.findByLabelText('2 idle agents')
    act(() => tally.click())
    const list = await screen.findByRole('dialog')
    act(() => {
      fireEvent.mouseDown(list)
    })
    expect(screen.queryByRole('dialog')).toBeTruthy()
  })
})

/**
 * TASK AC. The bar showed "Claude done 1m" for the tab the human was sitting
 * in, while that agent was actively working. Two faults in one line: a past
 * event contradicting current state, and a notification about the pane you are
 * already looking at.
 */
describe('live state beats a past notification', () => {
  it('drops a "done" notice for a pane that is producing output NOW', async () => {
    // Not merely old — CONTRADICTED. Ageing it out on a timer is not enough.
    panes = [pane({ state: 'working', title: 'busy', tabId: 'tab-busy' })]
    render(<StatusBar />)
    record({
      id: 'done',
      title: 'Claude done',
      createdAt: Date.now() - 60_000,
      source: { tabId: 'tab-busy', domainName: 'BirdBite' },
    })
    await waitFor(() => expect(screen.getByLabelText('1 working agents')).toBeTruthy())
    // The live count reports the truth; the stale notice is gone.
    expect(screen.queryByText('Claude done')).toBeNull()
  })

  it('still shows it once that pane goes quiet', async () => {
    panes = [pane({ state: 'idle', title: 'quiet', tabId: 'tab-quiet' })]
    render(<StatusBar />)
    record({
      id: 'done',
      title: 'Claude done',
      createdAt: Date.now() - 60_000,
      source: { tabId: 'tab-quiet', domainName: 'BirdBite' },
    })
    await waitFor(() => expect(screen.getByText('Claude done')).toBeTruthy())
  })

  it('never reports the pane the human is looking at', async () => {
    // Same rule toasts have had since 8904fd0 — the prompt is right there.
    render(<StatusBar activeTabId="tab-here" />)
    record({
      id: 'here',
      title: 'Claude needs you',
      pending: true,
      source: { tabId: 'tab-here', domainName: 'BirdBite' },
    })
    expect(screen.queryByText('Claude needs you')).toBeNull()
  })

  it('275: neither needs-you item is text, and the count includes the one about the tab I am on', async () => {
    render(<StatusBar activeTabId="tab-here" />)
    const now = Date.now()
    record({ id: 'here', title: 'about the tab I am on', pending: true, createdAt: now, source: { tabId: 'tab-here' }, attentionKey: 'here', intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } as never })
    record({ id: 'elsewhere', title: 'about another tab', pending: true, createdAt: now - 1000, source: { tabId: 'tab-other' }, attentionKey: 'elsewhere', intendedResponder: { kind: 'human', basis: 'question', reason: 'r' } as never })
    expect(screen.queryByText('about the tab I am on')).toBeNull()
    expect(screen.queryByText('about another tab')).toBeNull()
    expect(screen.getByRole('button', { name: '2 need you — open Needs you' })).toBeTruthy()
  })
})

// ── Pane archive ──────────────────────────────────────────────────────────
// An archived pane holds no process. It is reported as ARCHIVED, beside the
// tallies — never counted as idle (it isn't lying around; the GC dealt with it).

describe('StatusBar — archived panes and the terminal budget', () => {
  let counts: ArchivedCounts
  beforeEach(() => {
    __resetArchiveCounts()
    useTerminalStore.getState().hydrate({ tabs: {}, tabsByDomain: {}, activeTabByDomain: {} })
    counts = { total: 0, byProject: {}, pty: { used: 12, max: 511, level: 'ok' } }
    Object.assign(window.workspace, { archive: { counts: vi.fn(async () => counts) } })
  })

  it('never counts an archived pane in the tallies, even while the pane poll still lists it', async () => {
    // The tree already says p-arch is archived; the last pane poll (2s
    // cadence) still reported its dead session as idle.
    const archivedTab: TerminalTab = {
      id: 'tab-arch',
      domainId: 'd1',
      cwd: '/w',
      title: 'archived agent',
      activePaneId: 'pane-arch',
      tree: { kind: 'leaf', id: 'pane-arch', sessionId: 's-arch', paneKind: 'claude', archived: { at: Date.now(), reason: 'idle' } },
    }
    useTerminalStore.getState().hydrate({ tabs: { [archivedTab.id]: archivedTab }, tabsByDomain: { d1: ['tab-arch'] }, activeTabByDomain: {} })
    panes = [
      pane({ state: 'idle', title: 'live' }),
      pane({ state: 'idle', title: 'arch', tabId: 'tab-arch', paneId: 'pane-arch', sessionId: 's-arch' }),
    ]
    counts = { total: 1, byProject: { d1: 1 }, pty: { used: 12, max: 511, level: 'ok' } }
    render(<StatusBar />)
    expect(await screen.findByLabelText('1 idle agents')).toBeTruthy()
    expect(screen.queryByLabelText('2 idle agents')).toBeNull()
    expect(await screen.findByLabelText('1 archived panes')).toBeTruthy()
  })

  it('shows "N archived" separately and opens the archive preview', async () => {
    panes = [pane({ state: 'working', title: 'w' })]
    counts = { total: 7, byProject: { d1: 7 }, pty: { used: 40, max: 511, level: 'ok' } }
    const opened = vi.fn()
    window.addEventListener(ARCHIVE_PREVIEW_EVENT, opened)
    try {
      render(<StatusBar />)
      const item = await screen.findByLabelText('7 archived panes')
      expect(screen.getByLabelText('1 working agents')).toBeTruthy()
      expect(screen.getByLabelText('0 idle agents')).toBeTruthy()
      fireEvent.click(item)
      expect(opened).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener(ARCHIVE_PREVIEW_EVENT, opened)
    }
  })

  it('hides the archived item at 0 and the terminal warning while usage is ok', async () => {
    render(<StatusBar />)
    await act(async () => {})
    expect(screen.queryByLabelText(/archived panes/)).toBeNull()
    expect(screen.queryByText(/Terminals/)).toBeNull()
  })

  it('warns "Terminals used/max" in amber at high and red at full, explaining how to free terminals', async () => {
    counts = { total: 0, byProject: {}, pty: { used: 430, max: 511, level: 'high' } }
    const { unmount } = render(<StatusBar />)
    const high = await screen.findByText('Terminals 430/511')
    const highButton = high.closest('button')!
    expect(highButton.getAttribute('data-pty-level')).toBe('high')
    expect(highButton.className).toContain('--warn')
    expect(highButton.title).toMatch(/Archive idle panes/)
    unmount()

    __resetArchiveCounts()
    counts = { total: 3, byProject: {}, pty: { used: 511, max: 511, level: 'full' } }
    render(<StatusBar />)
    const full = (await screen.findByText('Terminals 511/511')).closest('button')!
    expect(full.className).toContain('--err')
  })

  it('keeps its fixed height with the archive items showing', async () => {
    counts = { total: 9, byProject: {}, pty: { used: 511, max: 511, level: 'full' } }
    const { container } = render(<StatusBar />)
    await screen.findByLabelText('9 archived panes')
    expect(container.querySelector('footer')!.className).toContain('throughput-statusbar') // 275 r3: --hw-status-bar-h, measured by StatusBar.layout.275r3
  })
})

describe('D30: countsFromRows', () => {
  it('counts monitoring as its own live tally; starting and unknown stay out of working', async () => {
    const { countsFromRows } = await import('./StatusBar')
    const row = (state: string, i: number) => ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: null, projectName: null, title: `a${i}`, state }) as Parameters<typeof countsFromRows>[0][number]
    const states = ['monitoring', 'monitoring', 'working', 'idle', 'starting', 'unknown', 'gone', 'blocked', 'awaiting']
    // 416: blocked / asked only with a Needs-you row (p7, p8 here); without one a stopped pane is `held` ("on hold").
    expect(countsFromRows(states.map(row), r => r.paneId === 'p7' || r.paneId === 'p8')).toEqual({ running: 1, blocked: 1, awaiting: 1, monitoring: 2, idle: 1, starting: 1, unknown: 1, gone: 1 })
    expect(countsFromRows(states.map(row))).toEqual({ running: 1, blocked: 0, awaiting: 0, monitoring: 2, idle: 1, starting: 1, unknown: 1, gone: 1, held: 2 })
  })
})
