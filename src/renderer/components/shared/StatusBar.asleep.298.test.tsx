/**
 * 298 (founder screenshot, 2 Oct: "29 starting — coming up"): the status bar's tallies and the list each one opens.
 * A pane with no agent process by design is asleep (moon), a launch the agent budget holds is waiting, and neither is
 * ever counted or listed as starting. Rows are shaped exactly as main's visibleAgentStatus projects them.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { StatusBar, countsFromRows, tallyOf } from './StatusBar'
import { __resetAgentPaneStates } from '../../stores/agentPaneStates'
import { AgentCountPopover } from './AgentCountPopover'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

const row = (i: number, state: AgentPaneRow['state'], availability?: AgentPaneRow['availability']) =>
  ({ sessionId: `s${i}`, tabId: `t${i}`, paneId: `p${i}`, projectId: null, projectName: 'Roboshop', title: `agent ${i}`, state, availability }) as AgentPaneRow

describe('298: status-bar tallies', () => {
  // The founder's fleet after the 07:46 restart, as the projection now reports it.
  const rows = [
    ...Array.from({ length: 29 }, (_, i) => row(i, 'unknown', 'suspended')),
    row(100, 'unknown', 'launch-deferred'),
    row(101, 'starting'),
    row(102, 'idle'),
    row(103, 'working'),
  ]

  it('a restored suspended pane counts as asleep, never starting', () => {
    expect(countsFromRows(rows)).toEqual({ running: 1, blocked: 0, awaiting: 0, monitoring: 0, idle: 1, starting: 1, asleep: 29, waiting: 1 })
  })

  it('each tally lists exactly the rows it counted', () => {
    expect(rows.filter(r => tallyOf(r) === 'starting').map(r => r.sessionId)).toEqual(['s101'])
    expect(rows.filter(r => tallyOf(r) === 'asleep')).toHaveLength(29)
    expect(rows.filter(r => tallyOf(r) === 'waiting').map(r => r.sessionId)).toEqual(['s100'])
  })

  // 416: an obligation is a Needs-you row (the hand set); a stopped pane with no row is no obligation of his.
  it('an obligation outranks any availability', () => {
    expect(tallyOf(row(1, 'blocked', 'suspended'), true)).toBe('blocked')
    expect(tallyOf(row(1, 'awaiting', 'launch-deferred'), true)).toBe('awaiting')
    expect(tallyOf(row(1, 'blocked', 'suspended'))).toBe('asleep')
    expect(tallyOf(row(1, 'awaiting', 'launch-deferred'))).toBe('waiting')
  })

  it('the asleep list says asleep and wears the moon; the waiting list names the budget; neither is "coming up"', () => {
    const { unmount } = render(<AgentCountPopover state="asleep" rows={rows.slice(0, 3)} anchor={null} onOpen={() => {}} />)
    const asleep = screen.getByRole('dialog')
    expect(asleep.textContent).toContain('asleep — its conversation is saved: opening it starts it')
    expect(asleep.textContent).not.toMatch(/coming up|starting/i)
    expect(asleep.querySelectorAll('[data-state="asleep"]')).toHaveLength(3)
    unmount()
    render(<AgentCountPopover state="waiting" rows={[rows[29]]} anchor={null} onOpen={() => {}} />)
    const waiting = screen.getByRole('dialog')
    expect(waiting.textContent).toContain('queued — live-agent budget full: starts by itself when a slot frees') // 308: was 'waiting to start — agent budget full: …'
    expect(waiting.textContent).not.toMatch(/coming up/i)
  })
})

describe('298: the sidebar group row', () => {
  it('counts asleep panes apart: never as working, and the moon only when they are the whole group', async () => {
    const { stateIconItems } = await import('../sidebar/SidebarBadges')
    const n = (items: ReturnType<typeof stateIconItems>) => Object.fromEntries(items.filter(i => i.n > 0).map(i => [i.icon, i.n]))
    expect(n(stateIconItems([], 29))).toEqual({ asleep: 29 })
    expect(n(stateIconItems(['idle', 'working'], 5))).toEqual({ working: 1, idle: 1 })
  })
})

describe('298 r2 (verdict F1): the strip', () => {
  // 557: the FleetChip's count reads "need you" now, so "waiting" is free again and names what the cards call Waiting (a
  // pane stopped with no Needs-you row: `held`). The budget queue still reads "queued", never "waiting".
  it('the budget tally reads "queued"; the only "waiting" is the held tally, never the budget queue', async () => {
    __resetAgentPaneStates()
    const panes = [row(1, 'blocked'), row(2, 'unknown', 'launch-deferred'), row(3, 'unknown', 'suspended')]
    ;(window as unknown as { workspace: Record<string, unknown> }).workspace = { agentPanes: vi.fn(async () => panes) }
    render(<StatusBar />)
    expect(await screen.findByLabelText(/^1 queued agents$/)).toBeTruthy()
    expect(screen.getByLabelText(/^1 asleep agents$/)).toBeTruthy()
    // The blocked pane has no Needs-you row here, so it is `held`: the one "waiting" tally.
    expect(screen.getByLabelText(/^1 waiting agents$/)).toBeTruthy()
    expect(screen.queryAllByLabelText(/^\d+ waiting agents$/)).toHaveLength(1)
    expect(document.querySelector('.fleet-chip')?.textContent ?? '').not.toMatch(/waiting/)
  })
})
