import { useHomeWorkSlot } from '../lib/home-work-slot'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { HomeActivityMap } from './HomeActivityMap'
beforeEach(() => { const slot=document.createElement('div');document.body.appendChild(slot);useHomeWorkSlot.setState({element:slot}) })
afterEach(() => { useHomeWorkSlot.getState().element?.remove();useHomeWorkSlot.setState({element:null});cleanup(); vi.unstubAllGlobals(); localStorage.clear() })
it('Addendum 12: eight active runs put no run cards and no "runs not shown" control on the map; every worker, the blocked one included, is on it with a run glyph', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const now = Date.now()
  const run = (id: string, live = 'working') => ({ runId: id, graph: `Run ${id}`, root: '/a', domainId: 'a', activityCheckedAt: now, startedAt: now - 60_000, nodes: { work: { paneId: `${id}-w`, state: 'running', liveAgentState: live, attempts: 1 } }, edges: {}, verifies: {} })
  const runs = [...Array.from({ length: 7 }, (_, i) => run(`busy${i}`)), run('blocked', 'blocked')]
  const agents = runs.map(r => ({ paneId: `${r.runId}-w`, tabId: 't', sessionId: 's', title: `${r.runId} worker`, state: r.runId === 'blocked' ? 'awaiting' : 'working', projectId: 'a', group: 'Workers' }))
  render(<HomeActivityMap runs={runs as any} agents={agents as any} receipts={[]} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} />)
  const svg = screen.getByLabelText('Workspace activity map')
  expect(svg.querySelector('.home-run-card')).toBeNull()
  expect(screen.queryByRole('button', { name: /active runs not shown/ })).toBeNull()
  for (const r of runs) expect(svg.textContent).toContain(`${r.runId} worker`)
  expect(screen.getAllByRole('img', { name: /^Step work of Run / })).toHaveLength(8)
})

it('describes six un-replied delegations without inventing a waiting state or duplicating the lead title', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const now = Date.now()
  const lead = { paneId: 'lead', sessionId: 's', title: 'Orchestrator · builds + fixes', state: 'working', group: 'Lead', projectId: 'a' }
  const receipts = Array.from({ length: 6 }, (_, i) => ({ id: `delegation-${i}`, source: lead, target: { paneId: `peer-${i}`, sessionId: `p${i}`, title: `verify · Home · Operations ${i}` }, at: now, updatedAt: now, kind: 'delegation', status: 'delivered', text: 'Report your findings in the agreed file', truncated: false }))
  // The six recipients are live panes: a hand-off to an exited or archived pane is not a wait (152 §5.3).
  const peers = receipts.map(r => ({ ...r.target, state: 'working', group: 'Workers', projectId: 'a' }))
  render(<HomeActivityMap runs={[]} agents={[lead, ...peers]} receipts={receipts as any} query="" now={now} onAgent={vi.fn()} onRun={vi.fn()} />)
  const card = screen.getByRole('button', { name: /Orchestrator · builds \+ fixes · Working/ })
  expect(card.textContent).not.toContain('6 delegated')
  expect(document.querySelectorAll('[data-work-row^="delivery:delegation-"]')).toHaveLength(6)
  // The card's state stays Working; the open hand-offs show only as the waits-on-agents badge (§18.3).
  expect(card.querySelector('.home-tile-state')?.textContent).not.toMatch(/waiting|awaiting|replies/i)
  expect(document.querySelector('.home-dep-badge[data-which="agent"] .home-dep-badge-count')?.textContent).toBe('6')
  // Pressing the badge lists the waits and never selects the card underneath.
  fireEvent.click(document.querySelector('.home-dep-badge[data-which="agent"]')!)
  expect(screen.getByRole('dialog', { name: /is waiting on 6 agents$/ })).toBeInTheDocument()
  expect(document.querySelector('.home-agent-tile[data-selected="true"]')).toBeNull()
  fireEvent.keyDown(window, { key: 'Escape' })
  /**
   * The title appears ONCE, and from 22 Sep that is an assertion about a suppression rather than about scarcity.
   * `subjectOf()` falls back to the agent's own title when it finds no distinct job, so this card's name and its
   * subject row resolve to the same string. THE OLD PASS WAS AN ACCIDENT: the subject row never had the room to
   * appear, because the budget was told the card was `detailHeight` px shorter than it is painted. Giving the card
   * its true box (`contentPx: paintedHeight - 16`) made the room real and the duplicate visible.
   * Suppressing the subject when it equals the name is the contract this test's NAME always stated; capping the room
   * would have restored the duplicate's hiding place instead of honouring it.
   */
  expect(card.textContent?.match(/Orchestrator · builds \+ fixes/g)).toHaveLength(1)
  expect(card.querySelector('.home-tile-subject')).toBeNull()
  expect(card.querySelector('.home-agent-bar')).toBeNull()
  expect(card.querySelectorAll('.home-tile-state .home-glyph-inline')).toHaveLength(1)
})

/**
 * THE LONG-TITLE CASE (the agent's Finding 1, 22 Sep). The fixture above has a 28-character title, so it cannot see the
 * defect it is guarding: the name is cleaned at 65 (`workOwnerName`) and the subject at 80 (`subjectOf`'s title
 * branch), and `titleLooksBriefed` admits up to 120. Any title whose cleaned form runs past 65 is ellipsised at a
 * DIFFERENT point on each side, so a naive `subject.text === name` comparison never fires and the card prints the
 * same fact twice — with a longer string, which is the worse version of the bug.
 * ***Two strings cleaned at different limits are not two forms of one value.***
 */
it('suppresses the duplicate subject for a LONG title too, where the name and the subject are ellipsised differently', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  const now = Date.now()
  // 68 characters: past the name's 65 limit, inside the subject's 80 and inside titleLooksBriefed's 120.
  const title = 'Orchestrator · builds and fixes the founder release pipeline daily x'
  expect(title.length).toBeGreaterThan(65)
  expect(title.length).toBeLessThan(80)
  const lead = { paneId: 'lead', sessionId: 's', title, state: 'working', group: 'Lead', projectId: 'a' }
  render(<HomeActivityMap runs={[]} agents={[lead] as any} receipts={[]} query="" now={now} onAgent={vi.fn()} onRun={vi.fn()} />)
  const card = screen.getByRole('button', { name: new RegExp('builds and fixes the founder release pipeline') })
  expect(card.querySelector('.home-tile-subject'), 'the subject row duplicates the name and must be suppressed').toBeNull()
})
