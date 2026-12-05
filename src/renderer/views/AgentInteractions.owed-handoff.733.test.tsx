/** 733 · Home keeps a worker that still owes its lead an answer (Codex RC355 review, required 3). Codex's scenario: the lead
 *  delegated 25 h ago, the worker only ACKed ("ACK w1, waiting.") and has slept since, and its lane went stale (732's day).
 *  Agent GC keeps the lead awake for that worker up to its 72 h horizon (724c); Home folded the worker, since its open set
 *  read the ACK as the answer. Home now reads GC's rule (`shared/handoff-owed.ts`) on its own ledger, plus main's list for
 *  the hand-offs its ledger (the newest receipts) no longer holds. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentInteractions } from './AgentInteractions'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useDomainStore } from '../stores/domainStore'
import { lanesStore } from '../stores/lanes'

const NOW = Date.now(), H = 3_600_000, D = 24 * H
const leaf = (id: string, archivedAgo: number) => ({ id, kind: 'leaf', sessionId: `pty-${id}`, paneKind: 'claude', cwd: '/w', userTitle: `Agent ${id}`, archived: { at: NOW - archivedAgo, reason: 'suspend' } })
const tab = (id: string, group: string, tree: unknown): TerminalTab => ({ id, domainId: 'bb', title: id, cwd: '/w', tree, activePaneId: 'x', group } as unknown as TerminalTab)
const party = (paneId: string) => ({ paneId, sessionId: `pty-${paneId}`, title: `Agent ${paneId}` })
const receipt = (id: string, kind: string, from: string, to: string, ago: number, o: Record<string, unknown> = {}) =>
  ({ id, kind, status: 'delivered', truncated: false, text: 'Lane 9 · build it', at: NOW - ago, updatedAt: NOW - ago, source: party(from), target: party(to), ...o })
const staleLane = { id: 'old', project: 'bb', release: null, title: 'old', owner: { paneId: 'worker', sessionId: 'pty-worker', name: 'Agent worker' }, reviewer: { paneId: 'pending:reviewer', sessionId: null },
  integrator: null, lead: null, base: '/w', baseSha: null, brief: '/w/brief', state: 'working', round: 1, maxRounds: 2, artifacts: { patch: null, sha: null, report: null, review: null },
  gate: '', gateResult: null, stalled: null, required: [], events: [], tokens: { owner: 0, reviewer: 0 }, createdAt: NOW - 3 * D, updatedAt: NOW - 25 * H, stateSince: NOW - 25 * H }
const original = window.workspace

function mount(receipts: unknown[], owedEnds?: unknown) {
  useTerminalStore.setState({ tabs: Object.fromEntries([tab('t-worker', 'Backend', leaf('worker', 24.5 * H)), tab('t-other', 'Backend', leaf('other', 2 * D))].map(t => [t.id, t])) })
  const lead = { sessionId: 'pty-lead', paneId: 'lead', tabId: 't-lead', projectId: 'bb', projectName: 'BirdBite', title: 'Big boss', group: 'Lead', state: 'idle' }
  Object.assign(window, { workspace: { ...original,
    agentInteractions: vi.fn().mockResolvedValue(receipts), agentPanes: vi.fn().mockResolvedValue([lead]), graph: { status: vi.fn().mockResolvedValue({ runs: [] }) },
    judge: { list: vi.fn().mockResolvedValue({ cards: [] }), onUpdated: vi.fn(() => () => {}) }, archive: { counts: async () => ({ total: 2 }) },
    lanes: { list: vi.fn().mockResolvedValue({ lanes: [staleLane] }), onUpdated: vi.fn(() => () => {}) },
    ...(owedEnds !== undefined ? { owedHandoffEnds: typeof owedEnds === 'function' ? owedEnds : vi.fn().mockResolvedValue(owedEnds === 'answers undefined' ? undefined : owedEnds) } : {}),
  } })
  lanesStore.__set([staleLane] as never)
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
  vi.spyOn(SVGSVGElement.prototype, 'getScreenCTM').mockReturnValue(null)
  useDomainStore.setState({ domains: [{ id: 'bb', name: 'BirdBite' }] as never })
})
afterEach(() => { cleanup(); lanesStore.__set([]); vi.restoreAllMocks(); vi.unstubAllGlobals(); Object.assign(window, { workspace: original }) })

const cardNames = () => [...document.querySelectorAll('[data-home-agent]')].map(el => el.getAttribute('aria-label') ?? '')
async function settled() {
  await screen.findByRole('button', { name: /^Big boss/ })
  await vi.waitFor(() => expect(document.querySelector('[data-asleep-count]')).not.toBeNull())
  return cardNames()
}

it('an ACK-only reply 25 h on: the sleeping worker keeps its card; a sleeper with nothing owed folds', async () => {
  mount([receipt('d1', 'delegation', 'lead', 'worker', 25 * H), receipt('a1', 'reply', 'worker', 'lead', 24.6 * H, { replyTo: 'd1', text: 'ACK w1, waiting.' })])
  const names = await settled()
  expect(names.some(n => n.includes('Agent worker')), names.join(' | ')).toBe(true)
  expect(names.some(n => n.includes('Agent other')), names.join(' | ')).toBe(false)
})

it('a real answer releases it: the worker folds with its stale lane', async () => {
  mount([receipt('d1', 'delegation', 'lead', 'worker', 25 * H), receipt('a1', 'reply', 'worker', 'lead', 24.6 * H, { replyTo: 'd1', text: 'DELIVERED T-1: done' })])
  const names = await settled()
  expect(names.some(n => n.includes('Agent worker')), names.join(' | ')).toBe(false)
})

it('a hand-off older than Home\'s ledger: main\'s owed list keeps the worker', async () => {
  mount([], ['lead', 'worker'])
  const names = await settled()
  expect(names.some(n => n.includes('Agent worker')), names.join(' | ')).toBe(true)
  expect(window.workspace.owedHandoffEnds).toHaveBeenCalled()
})

// 733d (founder.356's gate: renderer-dom-budget.559 went 26 → 155 Home tiles): an owed list that answers no array (here
// undefined, as the guard's API stub does) is answered-empty, as the judge poll's is (hotfix-r4b). It held the WHOLE fold
// off: every sleeper kept its card.
it('main answers the owed list with no array: answered-empty, the fold still runs (a sleeper with nothing owed folds)', async () => {
  mount([], 'answers undefined')
  const names = await settled()
  await vi.waitFor(() => expect(cardNames().some(n => n.includes('Agent other')), cardNames().join(' | ')).toBe(false))
  expect(names.length).toBeGreaterThan(0)
  expect(window.workspace.owedHandoffEnds).toHaveBeenCalled()
})

it('folds a worker whose only open request is older than 72 hours', async () => {
  mount([receipt('old', 'delegation', 'lead', 'worker', 73 * H)])
  expect((await settled()).some(n => n.includes('Agent worker'))).toBe(false)
})

it('recovers the fold and refreshes the keep list after an initial IPC failure', async () => {
  let resolve!: (ends: string[]) => void
  const next = new Promise<string[]>(done => { resolve = done })
  const read = vi.fn().mockRejectedValueOnce(new Error('offline')).mockReturnValue(next)
  mount([], read)
  expect((await settled()).some(n => n.includes('Agent worker'))).toBe(false)
  resolve(['worker'])
  await vi.waitFor(() => {
    expect(cardNames().some(n => n.includes('Agent worker'))).toBe(true)
    expect(cardNames().some(n => n.includes('Agent other'))).toBe(false)
  }, { timeout: 7000 })
}, 10000)
