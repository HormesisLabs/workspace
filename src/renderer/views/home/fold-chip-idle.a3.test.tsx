/** A3 (358): the project's fold chip names what it counts in the status bar's words. The S1 smoke's fleet showed
 *  "94 asleep in DEMO · Workspace" on the chip while the status bar said "95 idle": the chip folds LIVE idle agents too
 *  (untouched for the fold window) and called them asleep. Now they are "idle"; only agents with no process are "asleep". */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentInteractions } from '../AgentInteractions'
import { useTerminalStore, type TerminalTab } from '../../stores/terminalStore'
import { useDomainStore } from '../../stores/domainStore'
import { useAsleepPrefs } from './asleep-prefs'
import { AsleepChip } from './AsleepDrawer'
import { ASLEEP_COPY } from './home-copy'

const NOW = Date.now(), H = 3_600_000
const leaf = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, paneKind: 'claude', cwd: '/w', userTitle: `Agent ${id}`, ...over })
const tab = (id: string, tree: unknown): TerminalTab => ({ id, domainId: 'hw', title: id, cwd: '/w', tree, activePaneId: 'x', group: 'Testing' } as unknown as TerminalTab)
const pane = (id: string, state: string) => ({ sessionId: `pty-${id}`, paneId: id, tabId: `t-${id}`, projectId: 'hw', projectName: 'HormesisWorkspace', title: `Agent ${id}`, group: 'Testing', state })
const original = window.workspace
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); useAsleepPrefs.setState({ onMap: false, groups: {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [{ id: 'hw', name: 'HormesisWorkspace' }] as never })
  // One working agent (a card), three live idle agents nobody touched (folded: idle), two asleep since yesterday (folded: asleep).
  const tabs = [tab('t-live', leaf('live')), ...['i1', 'i2', 'i3'].map(id => tab(`t-${id}`, leaf(id))),
    ...['z1', 'z2'].map(id => tab(`t-${id}`, leaf(id, { archived: { at: NOW - 30 * H, reason: 'suspend' } })))]
  useTerminalStore.setState({ tabs: Object.fromEntries(tabs.map(t => [t.id, t])) })
  Object.assign(window, { workspace: { ...original,
    agentInteractions: vi.fn().mockResolvedValue([]),
    agentPanes: vi.fn().mockResolvedValue([pane('live', 'working'), pane('i1', 'idle'), pane('i2', 'idle'), pane('i3', 'idle')]),
    graph: { status: vi.fn().mockResolvedValue({ runs: [] }) }, archive: { counts: async () => ({ total: 2 }) },
    recentAgentTabs: vi.fn().mockResolvedValue([]),
    judge: { list: vi.fn().mockResolvedValue({ cards: [] }), onUpdated: vi.fn(() => () => {}) },
  } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.assign(window, { workspace: original }) })

it('the chip says "3 idle, 2 asleep", and its drawer the same, for live idle and asleep agents folded together', async () => {
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  const chip = await screen.findByRole('button', { name: '3 idle, 2 asleep in HormesisWorkspace' })
  expect(chip.textContent, 'the visible number is unchanged: all five').toBe('5')
  expect(chip.getAttribute('title')).toBe('3 idle and 2 asleep in HormesisWorkspace, off the map. Idle: running, quiet, and nobody touched them recently. Click to list them: a click previews one, a double-click opens it (an asleep one wakes in its place).')
  fireEvent.click(chip)
  const drawer = await screen.findByRole('dialog', { name: 'HormesisWorkspace · 3 idle · 2 asleep' })
  const rows = [...drawer.querySelectorAll('.home-asleep-row')]
  expect(rows.find(r => r.getAttribute('data-pane') === 'i1')?.getAttribute('title')).toBe(ASLEEP_COPY.idleRowTitle('Agent i1'))
  expect(rows.find(r => r.getAttribute('data-pane') === 'z1')?.getAttribute('title')).toBe(ASLEEP_COPY.rowTitle('Agent z1'))
  expect(screen.getByRole('searchbox', { name: 'Find an agent' }), 'the filter does not call the idle ones asleep').toBeTruthy()
  const icon = (pane: string) => rows.find(r => r.getAttribute('data-pane') === pane)?.querySelector('svg')?.outerHTML
  expect(icon('i1'), 'an idle row wears the idle ring, not the moon').toBe(icon('i2'))
  expect(icon('i1')).not.toBe(icon('z1'))
})

it('the S1 smoke\'s fleet: 94 live idle agents folded read "94 idle", the status bar\'s word; sleepers alone keep "asleep"', () => {
  render(<AsleepChip project="DEMO · Workspace" asleep={94} idle={94} open={false} onToggle={() => {}} />)
  expect(screen.getByRole('button', { name: '94 idle in DEMO · Workspace' }).getAttribute('title')).toBe('94 idle in DEMO · Workspace, off the map. Idle: running, quiet, and nobody touched them recently. Click to list them: a click previews one, a double-click opens it.')
  cleanup()
  render(<AsleepChip project="BirdBite" asleep={3} archived={1} open={false} onToggle={() => {}} />)
  expect(screen.getByRole('button', { name: '3 asleep, 1 archived in BirdBite' })).toBeTruthy()
})
