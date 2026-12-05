/** 266c (founder 1 Oct, 168.png), as 319 option B changed it: the project header's moon chip counts its OWN folded members once
 *  (266c: a group header counted its own and a project header only its strip-less groups). Two projects with a same-named group
 *  (Design) and uneven counts, so a count read from the wrong key (the project's, a sibling's, the other project's) differs. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentInteractions } from './AgentInteractions'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useDomainStore } from '../stores/domainStore'
import { headerLayoutKey } from './home-layout'

const NOW = Date.now(), H = 3_600_000
const leaf = (id: string) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, paneKind: 'claude', cwd: '/w', userTitle: `Agent ${id}`, archived: { at: NOW - 40 * H, reason: 'suspend' } })
const tab = (id: string, domainId: string, group: string): TerminalTab => ({ id: `t-${id}`, domainId, title: id, cwd: '/w', tree: leaf(id), activePaneId: 'x', group } as unknown as TerminalTab)
const sleepers = (domainId: string, group: string, n: number) => Array.from({ length: n }, (_, i) => tab(`${domainId}-${group}-${i}`, domainId, group))
const live = (paneId: string, projectId: string, projectName: string, group: string) => ({ sessionId: `s-${paneId}`, paneId, tabId: `t-${paneId}`, projectId, projectName, title: `Live ${paneId}`, group, state: 'working' })

const original = window.workspace
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [{ id: 'hw', name: 'HormesisWorkspace' }, { id: 'bb', name: 'BirdBite' }] as never })
  // HW: Design 48 and Testing 5 asleep, each with a live member (so each has a strip); Ops 7 + Infra 3 all folded (no strip).
  // BirdBite: Design 12 asleep beside a live member.
  const tabs = [...sleepers('hw', 'Design', 48), ...sleepers('hw', 'Testing', 5), ...sleepers('hw', 'Ops', 7), ...sleepers('hw', 'Infra', 3), ...sleepers('bb', 'Design', 12)]
  useTerminalStore.setState({ tabs: Object.fromEntries(tabs.map(t => [t.id, t])) })
  Object.assign(window, { workspace: { ...original,
    agentInteractions: vi.fn().mockResolvedValue([]),
    agentPanes: vi.fn().mockResolvedValue([live('hw-design', 'hw', 'HormesisWorkspace', 'Design'), live('hw-testing', 'hw', 'HormesisWorkspace', 'Testing'), live('bb-design', 'bb', 'BirdBite', 'Design')]),
    graph: { status: vi.fn().mockResolvedValue({ runs: [] }) },
    archive: { counts: async () => ({ total: 75 }) },
    recentAgentTabs: vi.fn().mockResolvedValue([]),
    judge: { list: vi.fn().mockResolvedValue({ cards: [] }), onUpdated: vi.fn(() => () => {}) },
  } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.assign(window, { workspace: original }) })

// 319 (option B): one moon chip per project header counts all its off-map sleepers; group strips carry none while hidden.
const chipIn = (layoutKey: string) => [...document.querySelectorAll('[data-layout-key]')].find(el => el.getAttribute('data-layout-key') === layoutKey)?.querySelector('[data-asleep-count]')?.getAttribute('data-asleep-count') ?? null

it('each project header counts all of its own folded members, once; group strips carry no count while they are off the map', async () => {
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await screen.findByRole('button', { name: /Live hw-design/ })
  await vi.waitFor(() => expect(document.querySelector('[data-asleep-count]')).not.toBeNull())
  expect(chipIn(headerLayoutKey('project', 'hw'))).toBe(String(48 + 5 + 7 + 3))
  expect(chipIn(headerLayoutKey('project', 'bb'))).toBe('12')
  for (const g of ['hw::Design', 'hw::Testing', 'bb::Design']) expect(chipIn(headerLayoutKey('group', g)), g).toBeNull()
  expect(document.querySelector('[data-asleep-folded]')).toBeNull()
  // The sum of every chip on the map is the number of folded agents: nothing is counted twice.
  const all = [...document.querySelectorAll('[data-asleep-count]')].reduce((s, el) => s + Number(el.getAttribute('data-asleep-count')), 0)
  expect(all).toBe(48 + 5 + 7 + 3 + 12)
})
