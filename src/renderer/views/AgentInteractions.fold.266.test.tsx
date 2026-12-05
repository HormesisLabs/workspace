/** 266 hotfix: since 215 the map drew EVERY archived agent pane as a card (568 against 33 live on the founder's machine).
 *  Now an asleep agent is a card only when it is a lead, an end of open work (delegation / review / graph node) or active
 *  in the last 2 h; the rest are one "+N asleep" count on their group. Nothing is closed or archived. */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentInteractions } from './AgentInteractions'
import { useTerminalStore, type TerminalTab } from '../stores/terminalStore'
import { useDomainStore } from '../stores/domainStore'
import { FOLD_WINDOW_DEFAULT_MS, asleepStaysVisible, foldAsleep, readFoldWindowMs } from './home/fold-rule'
import { asleepAgents } from './home/readiness'
import type { HomeAgent } from './home-map-model'
import { FEATURES } from '../../shared/feature-flags'
import { act } from '@testing-library/react'
import { workRows } from './home-work-model'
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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }); localStorage.clear()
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

// 319 (option B): the fold's visible count is the project header's moon chip (`data-asleep-count`: its off-map sleepers),
// not 266's per-group "+N asleep" strip chip; what folds and what stays a card is unchanged.
const cardNames = () => [...document.querySelectorAll('[data-home-agent]')].map(el => el.getAttribute('aria-label') ?? '')

describe('266: asleep agents fold into a per-group count', () => {
  it('the map draws the lead, the open-work end and the recent sleeper as cards; 41 others are "+41 asleep" on Testing', async () => {
    render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
    await screen.findByRole('button', { name: /Live worker/ })
    await vi.waitFor(() => { if (!cardNames().some(n => n.includes('Agent lead'))) throw new Error('asleep lead not drawn yet') })
    const names = cardNames()
    for (const shown of ['Agent lead', 'Agent open', 'Agent recent', 'Live worker']) expect(names.some(n => n.includes(shown)), `${shown} in ${names.join(' | ')}`).toBe(true)
    // The retired pane (rotated work, archived 12 min ago) and the 40 old sleepers are not cards.
    expect(names.some(n => n.includes('Agent retired') || /Agent old\d/.test(n))).toBe(false)
    expect(names).toHaveLength(4)
    const folded = document.querySelector('[data-asleep-count]')!
    expect(folded.textContent).toBe('41')
    expect(folded.getAttribute('data-asleep-count')).toBe('41')
    // Nothing closed or archived: the tabs are untouched and the archived total still counts every one.
    expect(Object.keys(useTerminalStore.getState().tabs)).toHaveLength(44)
  })
})

describe('266: the fold rule', () => {
  const facts = { now: NOW, windowMs: FOLD_WINDOW_DEFAULT_MS, open: new Set<string>() }
  const rows = asleepAgents(Object.values(fleet()), () => 'HormesisWorkspace')
  const row = (id: string) => rows.find(r => r.paneId === id)!
  it('reads when it slept, whether it is retired, whether it leads', () => {
    expect(row('lead')).toMatchObject({ asleepLead: true, retired: false, archivedAt: NOW - 72 * H })
    expect(row('retired')).toMatchObject({ retired: true })
    expect(asleepAgents([tab('t', 'X', leaf('rot', { at: NOW, reason: 'suspend', rotatedTo: { paneId: 'n', at: NOW } }))])[0].retired).toBe(true)
    expect(asleepAgents([tab('t', 'X', leaf('chief', { at: 1, reason: 'suspend' }, { fleetRole: 'chief' }))])[0].asleepLead).toBe(true)
  })
  it('rule C, asleep: only a lead, open work or the human\'s touch within the window keeps a sleeper (not its archive time)', () => {
    expect(asleepStaysVisible(row('recent'), facts), 'archived 30 min ago, untouched: folds').toBe(false)
    expect(asleepStaysVisible(row('recent'), { ...facts, recent: { 't-recent': NOW - 25 * 60_000 } })).toBe(true)
    expect(asleepStaysVisible(row('old0'), facts)).toBe(false)
    expect(asleepStaysVisible(row('old0'), { ...facts, recent: { 't-old0': NOW - 10 * 60_000 } })).toBe(true)
    expect(asleepStaysVisible(row('old0'), { ...facts, recent: { 't-old0': NOW - 3 * H } })).toBe(false)
    expect(asleepStaysVisible(row('old0'), { ...facts, open: new Set(['old0']) })).toBe(true)
    expect(asleepStaysVisible(row('lead'), facts)).toBe(true)
    expect(foldAsleep(rows, facts).folded).toEqual({ 'hw::Testing': 43 })
    expect(foldAsleep(rows, { ...facts, open: new Set(['open']) }).folded).toEqual({ 'hw::Testing': 42 })
  })
  it('rule C, live: a quiet agent (idle, or suspended) untouched and silent for the window folds; everything else stays', () => {
    const idle = { paneId: 'q', tabId: 't-q', sessionId: 'q', title: 'Quiet', projectId: 'hw', group: 'Testing', state: 'idle' } as HomeAgent
    expect(asleepStaysVisible(idle, facts), 'idle, untouched, no output').toBe(false)
    expect(asleepStaysVisible({ ...idle, state: 'unknown', availability: 'suspended' }, facts), 'suspended until revealed').toBe(false)
    // Touched by the human, or output within the window: stays.
    expect(asleepStaysVisible(idle, { ...facts, recent: { 't-q': NOW - H } })).toBe(true)
    expect(asleepStaysVisible({ ...idle, lastOutputAt: NOW - 30 * 60_000 }, facts)).toBe(true)
    expect(asleepStaysVisible({ ...idle, activity: { latest: { observedAt: NOW - 60_000 } } } as HomeAgent, facts)).toBe(true)
    expect(asleepStaysVisible({ ...idle, lastOutputAt: NOW - 3 * H }, facts)).toBe(false)
    // Never folded: working, needs-you, blocked, asking, interrupted, in trouble, a lead, open work, a skeleton, a lead shell.
    for (const state of ['working', 'awaiting', 'blocked', 'monitoring', 'unknown']) expect(asleepStaysVisible({ ...idle, state }, facts), state).toBe(true)
    expect(asleepStaysVisible({ ...idle, waitingOn: { kind: 'human', on: 'you' } } as unknown as HomeAgent, facts)).toBe(true)
    expect(asleepStaysVisible({ ...idle, interrupted: { cutAt: NOW, reason: 'restart' } }, facts)).toBe(true)
    expect(asleepStaysVisible({ ...idle, availability: 'stuck' }, facts)).toBe(true)
    expect(asleepStaysVisible({ ...idle, group: 'Lead' }, facts)).toBe(true)
    expect(asleepStaysVisible({ ...idle, agentIdentity: { name: 'Lena T.', role: 'lead', source: 'user' } }, facts)).toBe(true)
    expect(asleepStaysVisible(idle, { ...facts, open: new Set(['q']) })).toBe(true)
    expect(asleepStaysVisible({ ...idle, pending: true }, facts)).toBe(true)
    expect(asleepStaysVisible({ ...idle, noAgent: true }, facts)).toBe(true)
    const r = foldAsleep([idle, ...rows], facts)
    expect(r.folded['hw::Testing']).toBe(44)
    expect(r.foldedIdle).toEqual({ 'hw::Testing': 1 })
  })
  it('the window setting: hours, default 2 h on anything unreadable', () => {
    expect(readFoldWindowMs(null)).toBe(2 * H)
    expect(readFoldWindowMs('24')).toBe(24 * H)
    expect(readFoldWindowMs('nope')).toBe(2 * H)
    expect(readFoldWindowMs('-1')).toBe(2 * H)
  })
})

/** hotfix-r2 (the agent's verdict, P1 ×2): the owner of an outstanding human decision and an active run's recorded coordinator
 *  never fold, archived or retired; nothing folds until the judge store has answered. */
describe('266 r2: protected sleepers', () => {
  const card = (id: string, paneId: string) => ({ id, key: id, version: 1, state: 'pending', title: 'Decide', question: 'Decide?', createdAt: new Date(NOW).toISOString(), choices: { approve: true, reject: true }, artifacts: [], provenance: { paneId, agentName: `Agent ${paneId}` } })
  const drawn = (id: string) => cardNames().some(n => n.includes(`Agent ${id}`))
  const settle = async () => { await screen.findByRole('button', { name: /Live worker/ }); await vi.waitFor(() => { if (!drawn('lead')) throw new Error('not drawn yet') }) }

  it('a pending judge card keeps its old archived owner and its retired owner on the map; once decided they fold', async () => {
    let emit: (u: { card: { id: string; state: string } }) => void = () => {}
    const list = vi.fn().mockResolvedValue({ cards: [card('c1', 'old3'), card('c2', 'retired')] })
    // 416: every listener gets the update, as in the app (the shared judge store is no longer the last to subscribe).
    Object.assign(window.workspace, { judge: { list, onUpdated: vi.fn((cb: typeof emit) => { const prev = emit; emit = u => { prev(u); cb(u) }; return () => {} }) } })
    render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
    await settle()
    await vi.waitFor(() => { if (!drawn('old3')) throw new Error('owner folded') })
    expect(drawn('retired')).toBe(true)
    expect(document.querySelector('[data-asleep-count]')?.textContent).toBe('39')
    // Decided: the live update drops the cards and the next poll no longer lists them.
    list.mockResolvedValue({ cards: [] })
    act(() => { emit({ card: { ...card('c1', 'old3'), state: 'approved' } as never }); emit({ card: { ...card('c2', 'retired'), state: 'rejected' } as never }) })
    await vi.waitFor(() => { if (drawn('old3') || drawn('retired')) throw new Error('still drawn') }, { timeout: 7000 })
    expect(document.querySelector('[data-asleep-count]')?.textContent).toBe('41')
  }, 15_000)

  it('while the judge store has not answered, nothing folds (an owner is never hidden during hydration)', async () => {
    Object.assign(window.workspace, { judge: { list: vi.fn(() => new Promise(() => {})), onUpdated: vi.fn(() => () => {}) } })
    render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
    await settle()
    expect(drawn('old3')).toBe(true)
    expect(document.querySelector('[data-asleep-count]')).toBeNull()
  })

  it('an active graph run keeps its launcher (archived, and retired) on the map even outside the window', async () => {
    const was = FEATURES.agentGraphs
    ;(FEATURES as { agentGraphs: boolean }).agentGraphs = true
    try {
      const run = (runId: string, paneId: string) => ({ runId, graph: 'Repair', root: '/w', domainId: 'hw', startedAt: NOW - 60_000, nodes: { work: { state: 'running', attempts: 1, paneId: 'live' } }, edges: {}, verifies: {}, launchedBy: { sessionId: `pty-${paneId}`, paneId, title: `Agent ${paneId}` } })
      Object.assign(window.workspace, { graph: { status: vi.fn().mockResolvedValue({ runs: [run('r1', 'old7'), run('r2', 'retired'), { ...run('r3', 'old8'), finished: { ok: true, at: NOW } }] }) } })
      render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
      await settle()
      await vi.waitFor(() => { if (!drawn('old7')) throw new Error('coordinator folded') })
      expect(drawn('retired')).toBe(true)
      // A finished run's launcher is no longer protected.
      expect(drawn('old8')).toBe(false)
    } finally { (FEATURES as { agentGraphs: boolean }).agentGraphs = was }
  })
})

/** hotfix-r3 (the agent's r2 verdict, P1; his Leo266.notice-r2 cases): a native question/permission notice names its owner in
 *  `agentNotice.paneId` (agent-toast-routing.ts, read by Needs you in home-work-model.ts), not in `source.paneId`. */
it.each([['question', 'old0'], ['permission', 'old0'], ['question', 'retired']])('keeps the archived owner of a pending native %s notice (%s) on the map', async (kind, paneId) => {
  const id = `notice-${kind}-${paneId}`
  const notice = { id, severity: 'warn', title: 'Codex asked you something', createdAt: NOW, pending: true,
    intendedResponder: { kind: 'human', reason: 'Native synchronous user-input request' },
    source: { tabId: `t-${paneId}`, domainId: 'hw' },
    agentNotice: { kind, paneId, sessionId: `pty-${paneId}`, sourceEvent: 'codex-hook:PreToolUse', humanRequest: { basis: 'direct-user', reason: 'Native synchronous user-input request' } } }
  // Needs you owns it by agentNotice.paneId.
  expect(workRows({ runs: [], agents: asleepAgents(Object.values(fleet())), receipts: [], prompts: [notice] as never, judgeCards: [], now: NOW }).rows.some(r => r.group === 'Needs you' && r.owner?.paneId === paneId)).toBe(true)
  render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
  await screen.findByRole('button', { name: /Live worker/ })
  await vi.waitFor(() => expect(document.querySelector('[data-asleep-count]')).not.toBeNull())
  expect(cardNames().some(n => n.includes(`Agent ${paneId}`))).toBe(false)
  act(() => notificationCenter.record(notice as never))
  try {
    expect(notificationCenter.getState().pending.some(n => n.id === id)).toBe(true)
    await vi.waitFor(() => expect(cardNames().some(n => n.includes(`Agent ${paneId}`)), 'pending native notice owner must be a map member').toBe(true))
  } finally { act(() => notificationCenter.resolve(id)) }
  // Resolved: it folds again.
  await vi.waitFor(() => expect(cardNames().some(n => n.includes(`Agent ${paneId}`))).toBe(false))
})

import { pendingJudgeOwners } from './home/fold-rule'
it('hotfix-r4b: a judge.list answer without a cards array is answered-empty, never a crash', async () => {
  for (const bad of [undefined, null, {}, { cards: null }, { cards: 'x' }]) expect(pendingJudgeOwners(bad)).toEqual([])
  expect(pendingJudgeOwners({ cards: [null, { state: 'pending' }, { state: 'pending', provenance: { paneId: 'p1' } }, { state: 'decided', provenance: { paneId: 'p2' } }] })).toEqual(['p1'])
  const rejections: unknown[] = []; const onRej = (e: PromiseRejectionEvent | unknown) => rejections.push(e)
  process.on('unhandledRejection', onRej)
  try {
    Object.assign(window.workspace, { judge: { list: vi.fn().mockResolvedValue(undefined), onUpdated: vi.fn(() => () => {}) } })
    render(<AgentInteractions tabId="home" paneId="home" visible state={{}} />)
    await screen.findByRole('button', { name: /Live worker/ })
    // Answered-empty: the fold runs (it would stay off if the answer were treated as a failure).
    await vi.waitFor(() => expect(document.querySelector('[data-asleep-count]')).not.toBeNull())
    await new Promise(r => setTimeout(r, 0))
    expect(rejections).toEqual([])
  } finally { process.off('unhandledRejection', onRej) }
})
