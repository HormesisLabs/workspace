/** 319 (founder pick 4 Oct, option B), end to end on the Home map: sleepers are off the map by default (a global setting);
 *  turning it on draws them all; a group overrides; Find on map and the drawer bring one back in its slot on the same frame;
 *  an asleep agent with a pending ask is on the map (Needs you finds it); the Archived tier stays in the drawer. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentInteractions } from './AgentInteractions'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useArchiveTierStore } from '../stores/archiveTierStore'
import { useDomainStore } from '../stores/domainStore'
import { useAsleepPrefs } from './home/asleep-prefs'
import { useHome } from '../lib/open-home'
import { notificationCenter } from '../stores/notificationCenter'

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
  useArchiveTierStore.setState({ tierAt: {}, mainLead: {} })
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
afterEach(() => { useHome.getState().inspect(undefined); cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.assign(window, { workspace: original }) })

const cardNames = () => [...document.querySelectorAll('[data-home-agent]')].map(el => el.getAttribute('aria-label') ?? '')
const olds = () => cardNames().filter(n => /Agent old\d+/.test(n)).length
const moon = () => document.querySelector('[data-asleep-count]')
const ready = async () => { await screen.findByRole('button', { name: /Live worker/ }); await vi.waitFor(() => expect(moon()).not.toBeNull()) }

it('default: the 40 old sleepers are off the map, behind the project\'s moon chip', async () => {
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await ready()
  expect(olds()).toBe(0)
  expect(moon()!.getAttribute('data-asleep-count')).toBe('41')
})

it('the global setting on draws every sleeper; a group set to hide keeps its own off; setting it again clears the overrides', async () => {
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await ready()
  act(() => useAsleepPrefs.getState().setOnMap(true))
  await vi.waitFor(() => expect(olds()).toBe(40))
  expect(moon()).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Hide 41 asleep' }))
  await vi.waitFor(() => expect(olds()).toBe(0))
  expect(useAsleepPrefs.getState().groups).toEqual({ 'hw::Testing': 'hide' })
  act(() => useAsleepPrefs.getState().setOnMap(false))
  expect(useAsleepPrefs.getState().groups).toEqual({})
  expect(localStorage.getItem('home-asleep-on-map')).toBeNull()
})

it('Find on map names a sleeper: it is drawn in its slot while the query stands, and folds when it clears', async () => {
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await ready()
  const find = document.querySelector<HTMLInputElement>('.home-find input, input[type="search"][aria-label*="Find"], input[placeholder*="Find"]')
  expect(find, 'the map has a find field').not.toBeNull()
  fireEvent.change(find!, { target: { value: 'Agent old17' } })
  await vi.waitFor(() => expect(cardNames().some(n => n.includes('Agent old17'))).toBe(true))
  expect(olds()).toBe(1)
  fireEvent.change(find!, { target: { value: '' } })
  await vi.waitFor(() => expect(olds()).toBe(0))
})

it('RULING-r2: a click in the drawer previews the sleeper in the dock; a double-click wakes it and it is a card on that frame, before any poll says it is live', async () => {
  const unarchivePane = vi.fn(() => new Promise(() => {})) // never answers: the card must not wait for main
  Object.assign(window.workspace, { tabs: { ...(window.workspace as unknown as { tabs?: object }).tabs, unarchivePane } })
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await ready()
  fireEvent.click(moon()!)
  fireEvent.click(within(screen.getByRole('dialog')).getByText('Agent old5'))
  expect(useHome.getState().terminal?.paneId).toBe('old5')
  expect(unarchivePane).not.toHaveBeenCalled()
  // Rule C: the pane the human inspects is never folded out from under them: it is drawn in its slot, still asleep.
  await vi.waitFor(() => expect(document.querySelector('[data-home-agent][data-asleep][data-layout-key*="old5"]')).not.toBeNull())
  fireEvent.doubleClick(within(screen.getByRole('dialog')).getByText('Agent old5'))
  expect(unarchivePane).toHaveBeenCalledWith('t-old5', 'old5')
  await vi.waitFor(() => expect(cardNames().some(n => n.includes('Agent old5'))).toBe(true), { timeout: 1000 })
  expect(olds()).toBe(1)
  expect(moon()!.getAttribute('data-asleep-count')).toBe('40')
})

it('an asleep agent with a pending ask is on the map at once (Needs you finds it), and folds again when answered', async () => {
  const id = 'n-old9'
  const notice = { id, severity: 'warn', title: 'Agent old9 asks', createdAt: NOW, pending: true, intendedResponder: { kind: 'human', reason: 'question' },
    source: { tabId: 't-old9', domainId: 'hw' }, agentNotice: { kind: 'question', paneId: 'old9', sessionId: 'pty-old9', sourceEvent: 'claude-hook:Notification', humanRequest: { basis: 'direct-user', reason: 'question' } } }
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await ready()
  act(() => notificationCenter.record(notice as never))
  try {
    await vi.waitFor(() => expect(cardNames().some(n => n.includes('Agent old9'))).toBe(true))
  } finally { act(() => notificationCenter.resolve(id)) }
  await vi.waitFor(() => expect(cardNames().some(n => n.includes('Agent old9'))).toBe(false))
})

it('the Archived tier is listed apart in the drawer and never drawn, even when the global setting shows sleepers', async () => {
  const tabs = fleet()
  const old0 = tabs['t-old0'].tree as unknown as { id: string; archived: Record<string, unknown> }
  old0.archived = { at: NOW - 40 * H, reason: 'suspend' }
  useTerminalStore.setState({ tabs })
  // 514: main's tier stamp reaches the renderer on its own channel (archiveTierStore), not on the row.
  useArchiveTierStore.setState({ tierAt: { [old0.id]: NOW - H } })
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await ready()
  expect(moon()!.getAttribute('data-asleep-count')).toBe('41') // 40 asleep + 1 archived
  fireEvent.click(moon()!)
  expect(within(screen.getByRole('dialog')).getByRole('button', { name: /Archived · 1/ })).toBeTruthy()
  act(() => useAsleepPrefs.getState().setOnMap(true))
  await vi.waitFor(() => expect(olds()).toBe(39))
  expect(cardNames().some(n => n.includes('Agent old0'))).toBe(false)
})
