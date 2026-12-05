/** 732 · Home's wiring of the lane keep: `AgentInteractions` gives `laneCardPanes` the map's clock, so a lane that has sat a
 *  day in an in-flight state keeps no card, while a lane that moved within the day still keeps its owner and reviewer
 *  (674 r2). Founder 1 Dec: 16 of his 25 BirdBite cards were parties of lanes idle 8 to 41 days.
 *  733 (Codex RC355 review, required 2): an escalated lane still waiting on the founder keeps its Needs-you row however
 *  stale, so the owner that row names keeps its card; its reviewer and an ordinary stale lane's parties still fold. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentInteractions } from './AgentInteractions'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useDomainStore } from '../stores/domainStore'
import { lanesStore } from '../stores/lanes'

const NOW = Date.now(), H = 3_600_000, D = 24 * H
const leaf = (id: string, archivedAgo: number) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, paneKind: 'claude', cwd: '/w', userTitle: `Agent ${id}`, archived: { at: NOW - archivedAgo, reason: 'suspend' } })
const tab = (id: string, group: string, tree: unknown): TerminalTab => ({ id, domainId: 'bb', title: id, cwd: '/w', tree, activePaneId: 'x', group } as unknown as TerminalTab)
const lane = (id: string, owner: string, reviewer: string, movedAgo: number, state = 'escalated') => ({ id, project: 'bb', release: null, title: id,
  owner: { paneId: owner, sessionId: `pty-${owner}`, name: `Agent ${owner}` }, reviewer: { paneId: reviewer, sessionId: `pty-${reviewer}`, name: `Agent ${reviewer}` },
  integrator: null, lead: null, base: '/w', baseSha: null, brief: '/w/brief', state, round: 1, maxRounds: 2,
  artifacts: { patch: null, sha: null, report: null, review: null }, gate: '', gateResult: null, stalled: null, required: [], events: [],
  tokens: { owner: 0, reviewer: 0 }, createdAt: NOW - 20 * D, updatedAt: NOW - movedAgo, stateSince: NOW - movedAgo })
const original = window.workspace
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [{ id: 'bb', name: 'BirdBite' }] as never })
  useTerminalStore.setState({ tabs: Object.fromEntries([
    tab('t-staleOwner', 'Frontend', leaf('staleOwner', 8 * D)), tab('t-staleReviewer', 'Testing', leaf('staleReviewer', 7 * D)),
    tab('t-freshOwner', 'Frontend', leaf('freshOwner', 2 * D)), tab('t-freshReviewer', 'Testing', leaf('freshReviewer', 2 * D)),
    tab('t-oldWorker', 'Backend', leaf('oldWorker', 8 * D)), tab('t-oldReviewer', 'Testing', leaf('oldReviewer', 8 * D)),
  ].map(t => [t.id, t])) })
  const worker = { sessionId: 'w', paneId: 'live', tabId: 't-live', projectId: 'bb', projectName: 'BirdBite', title: 'Live worker', group: 'Backend', state: 'working' }
  const lanes = [lane('stale', 'staleOwner', 'staleReviewer', 8 * D), lane('fresh', 'freshOwner', 'freshReviewer', 2 * H), lane('old', 'oldWorker', 'oldReviewer', 8 * D, 'working')]
  Object.assign(window, { workspace: { ...original,
    agentInteractions: vi.fn().mockResolvedValue([]), agentPanes: vi.fn().mockResolvedValue([worker]), graph: { status: vi.fn().mockResolvedValue({ runs: [] }) },
    judge: { list: vi.fn().mockResolvedValue({ cards: [] }), onUpdated: vi.fn(() => () => {}) }, archive: { counts: async () => ({ total: 4 }) },
    lanes: { list: vi.fn().mockResolvedValue({ lanes }), onUpdated: vi.fn(() => () => {}) },
  } })
  lanesStore.__set(lanes as never)
})
afterEach(() => { cleanup(); lanesStore.__set([]); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.assign(window, { workspace: original }) })

const cardNames = () => [...document.querySelectorAll('[data-home-agent]')].map(el => el.getAttribute('aria-label') ?? '')

it('an ordinary lane idle 8 days keeps no card; an escalated one keeps the owner its Needs-you row names; a lane that moved 2 h ago keeps its owner and reviewer', async () => {
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await screen.findByRole('button', { name: /Live worker/ })
  await vi.waitFor(() => expect(document.querySelector('[data-asleep-count]') /* 319: the moon chip says the fold ran */).not.toBeNull())
  const names = cardNames()
  expect(names.some(n => n.includes('Agent freshOwner')), names.join(' | ')).toBe(true)
  expect(names.some(n => n.includes('Agent freshReviewer')), names.join(' | ')).toBe(true)
  // 733: the founder can still answer the stale escalation (its Needs-you row stands): its owner keeps a card.
  expect(names.some(n => n.includes('Agent staleOwner')), names.join(' | ')).toBe(true)
  expect(names.some(n => n.includes('Agent staleReviewer') || n.includes('Agent oldWorker') || n.includes('Agent oldReviewer')), names.join(' | ')).toBe(false)
  expect(document.querySelector('[data-asleep-count]')!.getAttribute('data-asleep-count')).toBe('3')
})
