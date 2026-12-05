/** 266 A1 (FIX-BRIEF), as 319 option B (founder pick 4 Oct) changed it: a project's sleepers sit behind ONE moon chip on its
 *  header; its drawer's "Show on map" draws a group's sleepers inline as cards and the group's strip "Hide N asleep" folds
 *  them again; a group whose every member is folded has no strip and is listed in the drawer; a woken agent un-folds.
 *  319 replaces A3 inside a project (fold-hold.319.test.ts); a project with nobody awake is just its header. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentInteractions } from './AgentInteractions'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useDomainStore } from '../stores/domainStore'
import { toggleAsleep } from './home/fold-rule'
import { useAsleepPrefs } from './home/asleep-prefs'

const NOW = Date.now(), H = 3_600_000
const leaf = (id: string, archived: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, paneKind: 'claude', cwd: '/w', userTitle: `Agent ${id}`, archived, ...over })
const tab = (id: string, group: string, tree: unknown): TerminalTab => ({ id, domainId: 'hw', title: id, cwd: '/w', tree, activePaneId: 'x', group } as unknown as TerminalTab)
/** The founder's shape at small scale: 40 old asleep workers in Testing, plus the ones that must stay cards. */
function fleet(): Record<string, TerminalTab> {
  const tabs: TerminalTab[] = [
    tab('t-lead', 'Lead', leaf('lead', { at: NOW - 72 * H, reason: 'suspend' })),
    tab('t-recent', 'Testing', leaf('recent', { at: NOW - 0.5 * H, reason: 'suspend' })),
    tab('t-open', 'Testing', leaf('open', { at: NOW - 48 * H, reason: 'suspend' })),
    tab('t-retired', 'Testing', leaf('retired', { at: NOW - 0.2 * H, reason: 'retire' })),
    ...Array.from({ length: 40 }, (_, i) => tab(`t-old${i}`, 'Testing', leaf(`old${i}`, { at: NOW - (30 + i) * H, reason: 'suspend' }))),
  ]
  return Object.fromEntries(tabs.map(t => [t.id, t]))
}
const original = window.workspace
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear(); useAsleepPrefs.setState({ onMap: false, groups: {} })
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [{ id: 'hw', name: 'HormesisWorkspace' }] as never })
  useTerminalStore.setState({ tabs: fleet() })
  const worker = { sessionId: 'w', paneId: 'live', tabId: 't-live', projectId: 'hw', projectName: 'HormesisWorkspace', title: 'Live worker', group: 'Testing', state: 'working' }
  Object.assign(window, { workspace: { ...original,
    // An open review to the 48 h-old asleep agent: its end stays a card.
    agentInteractions: vi.fn().mockResolvedValue([{ id: 'r1', at: NOW - 60_000, updatedAt: NOW - 60_000, kind: 'review', status: 'delivered', text: 'Review', truncated: false,
      source: { sessionId: 'w', paneId: 'live', projectId: 'hw', title: 'Live worker' }, target: { sessionId: 'pty-open', paneId: 'open', projectId: 'hw', title: 'Agent open' } }]),
    agentPanes: vi.fn().mockResolvedValue([worker]), graph: { status: vi.fn().mockResolvedValue({ runs: [] }) },
    archive: { counts: async () => ({ total: 44 }) },
    // Rule C: the recent sleeper is one the human touched 25 min ago (its archive time alone no longer keeps it).
    recentAgentTabs: vi.fn().mockResolvedValue([{ tabId: 't-recent', lastInteractionAt: NOW - 25 * 60_000 }]),
    judge: { list: vi.fn().mockResolvedValue({ cards: [] }), onUpdated: vi.fn(() => () => {}) },
  } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.assign(window, { workspace: original }) })


const cardNames = () => [...document.querySelectorAll('[data-home-agent]')].map(el => el.getAttribute('aria-label') ?? '')
const olds = () => cardNames().filter(n => /Agent old\d+/.test(n)).length
/** A3 (358): the chip names live idle agents "idle" (the status bar's and the group strip's word), sleepers "asleep". */
const moon = (n: number, words = `${n} asleep`) => screen.findByRole('button', { name: `${words} in HormesisWorkspace` })
/** Open the project's drawer and press its group's "Show on map". */
async function showFromDrawer(n: number, group: string, words?: string) {
  fireEvent.click(await moon(n, words))
  const section = (await screen.findByRole('dialog')).querySelector(`[data-group="hw::${group}"]`) as HTMLElement
  fireEvent.click(within(section).getByRole('button', { name: 'Show on map' }))
}

it('the chip toggles one set of groups: all open → all fold; otherwise all open', () => {
  expect([...toggleAsleep(new Set(), ['a', 'b'])]).toEqual(['a', 'b'])
  expect([...toggleAsleep(new Set(['a']), ['a', 'b'])].sort()).toEqual(['a', 'b'])
  expect([...toggleAsleep(new Set(['a', 'b', 'c']), ['a', 'b'])]).toEqual(['c'])
})

it('the drawer\'s "Show on map" draws Testing\'s sleepers inline as named cards; the strip\'s "Hide 41 asleep" folds them again', async () => {
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await screen.findByRole('button', { name: /Live worker/ })
  expect((await moon(41)).closest('.home-map-project-header')).not.toBeNull()
  expect(screen.queryByRole('button', { name: /asleep$/ }), 'no per-group chip while they are off the map').toBeNull()
  expect(olds()).toBe(0)
  await showFromDrawer(41, 'Testing')
  await vi.waitFor(() => expect(olds()).toBe(40))
  // Still counted, now as the way back; the retired pane is folded work too and comes back as a card.
  const hide = screen.getByRole('button', { name: 'Hide 41 asleep' })
  expect(hide.getAttribute('aria-expanded')).toBe('true')
  expect(cardNames().some(n => n.includes('Agent retired'))).toBe(true)
  expect(screen.queryByRole('button', { name: /asleep in HormesisWorkspace/ }), 'nothing left in the drawer').toBeNull()
  fireEvent.click(hide)
  await vi.waitFor(() => expect(olds()).toBe(0))
  expect(await moon(41)).toBeTruthy()
})

it('a group whose every member is folded has no strip: it is listed in the drawer and shows from there', async () => {
  const tabs = fleet(); tabs['t-old0'].group = 'Isolated'; tabs['t-old1'].group = 'Isolated'
  useTerminalStore.setState({ tabs })
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await screen.findByRole('button', { name: /Live worker/ })
  expect(document.querySelector('[data-layout-key=\'header:["group","hw::Isolated"]\']')).toBeNull()
  await showFromDrawer(41, 'Isolated')
  await vi.waitFor(() => expect(cardNames().filter(n => /Agent old[01]\b/.test(n)).length).toBe(2))
  // Now Isolated has a strip: its chip is the way back, and the drawer holds the other 39.
  const hide = screen.getByRole('button', { name: 'Hide 2 asleep' })
  expect(hide.closest('.home-map-group-header')).not.toBeNull()
  expect(await moon(39)).toBeTruthy()
  fireEvent.click(hide)
  await vi.waitFor(() => expect(cardNames().filter(n => /Agent old[01]\b/.test(n)).length).toBe(0))
  expect(await moon(41)).toBeTruthy()
})

it('a woken agent un-folds by itself: it is live, a card, and leaves the count', async () => {
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await moon(41)
  const woken = { sessionId: 'pty-old3', paneId: 'old3', tabId: 't-old3', projectId: 'hw', projectName: 'HormesisWorkspace', title: 'Agent old3', group: 'Testing', state: 'idle', lastOutputAt: Date.now() } // a resumed agent prints at once
  const worker = { sessionId: 'w', paneId: 'live', tabId: 't-live', projectId: 'hw', projectName: 'HormesisWorkspace', title: 'Live worker', group: 'Testing', state: 'working' }
  const tabs = fleet(); delete (tabs['t-old3'].tree as { archived?: unknown }).archived
  ;(window.workspace.agentPanes as ReturnType<typeof vi.fn>).mockResolvedValue([worker, woken])
  useTerminalStore.setState({ tabs })
  await vi.waitFor(() => expect(cardNames().some(n => n.includes('Agent old3'))).toBe(true), { timeout: 8000 })
  expect(await moon(40)).toBeTruthy()
})

it('rule C: a live agent that is idle, untouched and silent for 2 h folds too, into the drawer, and shows like a sleeper', async () => {
  const worker = { sessionId: 'w', paneId: 'live', tabId: 't-live', projectId: 'hw', projectName: 'HormesisWorkspace', title: 'Live worker', group: 'Testing', state: 'working' }
  const quiet = { sessionId: 'q', paneId: 'quiet', tabId: 't-quiet', projectId: 'hw', projectName: 'HormesisWorkspace', title: 'Quiet worker', group: 'Ops', state: 'idle', lastOutputAt: Date.now() - 3 * H }
  const busyIdle = { ...quiet, sessionId: 'b', paneId: 'busy', tabId: 't-busy', title: 'Just finished', lastOutputAt: Date.now() - 10 * 60_000 }
  const mixed = { ...quiet, sessionId: 'm', paneId: 'mixed', tabId: 't-mixed', title: 'Quiet tester', group: 'Testing' }
  ;(window.workspace.agentPanes as ReturnType<typeof vi.fn>).mockResolvedValue([worker, quiet, busyIdle, mixed])
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await screen.findByRole('button', { name: /Live worker/ })
  // Ops: one idle agent folds, the one that printed 10 min ago stays. Testing: 41 asleep + 1 idle. 43 in the drawer.
  await moon(43, '2 idle, 41 asleep')
  expect(cardNames().some(n => n.includes('Just finished'))).toBe(true)
  expect(cardNames().some(n => n.includes('Quiet worker'))).toBe(false)
  await showFromDrawer(43, 'Ops', '2 idle, 41 asleep')
  await vi.waitFor(() => expect(cardNames().some(n => n.includes('Quiet worker'))).toBe(true))
  expect(screen.getByRole('button', { name: 'Hide 1 idle' })).toBeTruthy()
  // The toolbar still counts every live agent: folding hides a card, never an agent.
  expect(document.querySelector('.home-checked')?.textContent).toMatch(/^4 agents/)
})

// Leo266.project-chip-A (VERDICT-A P2), as 319 changed it: a project whose every member is folded keeps its header chip; show, hide, pane data unchanged.
it.each([[true, false], [false, false], [true, true], [false, true]])('Leo A: folded project chip retains access and data (visible member=%s, idle=%s)', async (visible, idle) => {
 const tabs = { 't-old0': fleet()['t-old0'], 't-old1': fleet()['t-old1'] }
 if (idle) for (const t of Object.values(tabs)) delete (t.tree as any).archived
 useTerminalStore.setState({ tabs })
 const before = JSON.stringify(useTerminalStore.getState().tabs)
 ;(window.workspace.agentPanes as ReturnType<typeof vi.fn>).mockResolvedValue([...(idle ? ['old0','old1'].map(id=>({sessionId:'pty-'+id,paneId:id,tabId:'t-'+id,title:'Agent '+id,group:'Testing',projectId:'hw',projectName:'HormesisWorkspace',state:'idle',lastOutputAt:NOW-3*H})) : []), ...(visible ? [{sessionId: 'w', paneId: 'live', tabId: 't-live', title: 'Visible control', group: 'Other', projectId: 'hw', projectName: 'HormesisWorkspace', state: 'working'}] : [])])
 ;(window.workspace.agentInteractions as ReturnType<typeof vi.fn>).mockResolvedValue([])
 render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
 const chip = await screen.findByRole('button', { name: idle ? '2 idle in HormesisWorkspace' : '2 asleep in HormesisWorkspace' }, {timeout: 3000})
 expect(chip.closest('.home-map-project-header')).not.toBeNull()
 await showFromDrawer(2, 'Testing', idle ? '2 idle' : undefined)
 await vi.waitFor(() => expect(olds()).toBe(2))
 fireEvent.click(screen.getByRole('button', { name: idle ? 'Hide 2 idle' : 'Hide 2 asleep' }))
 await vi.waitFor(() => expect(olds()).toBe(0))
 expect(await moon(2, idle ? '2 idle' : undefined)).toBeTruthy()
 expect(JSON.stringify(useTerminalStore.getState().tabs)).toBe(before)
})

it('an all-folded project is a compact header only: no fake cards, no "no lead"; hiding them again leaves just the header (319 B: a project with nobody awake)', async () => {
  const tabs = { 't-old0': fleet()['t-old0'], 't-old1': fleet()['t-old1'] }
  useTerminalStore.setState({ tabs })
  ;(window.workspace.agentPanes as ReturnType<typeof vi.fn>).mockResolvedValue([{ sessionId: 'w', paneId: 'live', tabId: 't-live', title: 'Elsewhere', group: 'G', projectId: 'other', projectName: 'Other', state: 'working' }])
  ;(window.workspace.agentInteractions as ReturnType<typeof vi.fn>).mockResolvedValue([])
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  const box = () => document.querySelector('rect[data-container-key=\'header:["project","hw"]\']')!
  const height = () => Number(box().getAttribute('height'))
  const chip = await moon(2)
  const header = chip.closest('.home-map-project-header')!
  expect(header.querySelector('.home-project-no-lead')).toBeNull()
  expect(olds()).toBe(0)
  expect(document.querySelector('rect[data-container-key^=\'header:["group","hw::\']')).toBeNull()
  const compact = height()
  expect(compact).toBeLessThan(120)
  await showFromDrawer(2, 'Testing')
  await vi.waitFor(() => expect(olds()).toBe(2))
  await vi.waitFor(() => expect(height()).toBeGreaterThan(compact))
  const shown = height()
  fireEvent.click(screen.getByRole('button', { name: 'Hide 2 asleep' }))
  await vi.waitFor(() => expect(olds()).toBe(0))
  // DESIGN B: a project with nobody awake is just its header again (its top-left never moves, and the root never pulls a
  // neighbour into the room: home/fold-hold.319.test.ts holds the room for a group inside a project that has awake agents).
  await vi.waitFor(() => expect(height()).toBe(compact))
  expect(shown).toBeGreaterThan(compact)
})
