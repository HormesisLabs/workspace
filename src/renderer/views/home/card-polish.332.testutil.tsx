/** 332 · the gallery fixture, shared by card-polish.332.test.tsx and header-chip-fit.332.guard.test.ts: every card type and
 *  state the map paints, plus a project header that carries every chip founder-header-0510.png shows (the asleep moon, the
 *  working tally, ⧗/✋, the related count and the Git chip). Callers mock `useGitStatus` for `GIT_PROJECT_PATH` (vi.mock is
 *  per file), answering `gitReading(branch)`. */
import { cleanup, render, screen } from '@testing-library/react'
import { vi } from 'vitest'
import { HomeActivityMap } from '../HomeActivityMap'
import { HOME_LAYOUT_KEY, readLayout } from '../home-layout'
import { __setSurfaceCountsForTest } from '../../components/surfaces/SurfacesHost'
import { useDomainStore } from '../../stores/domainStore'

export const GIT_PROJECT_PATH = '/w/hw'
/** The project's Git reading as main would push it: the founder's header (main, six changes, two ahead). */
export const gitReading = (branch = 'main') => ({ root: GIT_PROJECT_PATH, state: 'dirty', branch, dirtyCount: 6, ahead: 2, behind: 0, worktree: false })
export const NOW = 1_800_000_000_000
const P = { projectId: 'hw', projectName: 'HormesisWorkspace' }
const act = (provider: 'claude' | 'codex', toolName = 'Bash', ago = 2_000) => ({ availability: 'available', active: [], latest: { provider, sessionId: 's', toolId: 't', toolName, summary: toolName, status: 'running', evidenceSource: 'hook', timestamp: null, observedAt: NOW - ago } })
/** Rows of the gallery: [key, label, agent]. */
export const GALLERY_CARDS = [
  ['lead-working', 'Lead · working', { ...P, paneId: 'lead', sessionId: 's-lead', tabId: 't-lead', title: 'Lena T. — Lead', state: 'working', group: 'Lead', activity: act('claude') }],
  ['pm-idle', 'PM lead · idle, tasks', { ...P, paneId: 'pm', sessionId: 's-pm', tabId: 't-pm', title: 'Hormesis Workspace PM', state: 'idle', group: 'Lead', activity: act('claude', 'Read', 240_000) }],
  ['lead-asleep', 'Lead · asleep', { ...P, paneId: 'lz', sessionId: 's-lz', tabId: 't-lz', title: 'Codex HW PM', state: 'asleep', asleep: true, group: 'Lead', kind: 'codex' }],
  // 332 r4: the founder's lead row mixes states with and without a subject (release272 at 59 %: V4 · USER Profiling · PM BirdBite).
  ['lead-needs', 'Lead · needs you', { ...P, paneId: 'ln', sessionId: 's-ln', tabId: 't-ln', title: 'PM BirdBite', state: 'blocked', group: 'Lead', activity: act('claude', 'Bash', 30_000) }],
  ['lead-asleep-subject', 'Lead · asleep, with a subject', { ...P, paneId: 'ls', sessionId: 's-ls', tabId: 't-ls', title: 'Yara N. — Agent', state: 'asleep', asleep: true, group: 'Lead' }],
  ['worker-working', 'Worker · working', { ...P, paneId: 'w1', sessionId: 's-w1', tabId: 't-w1', title: 'Norah S. — Agent', state: 'working', group: 'Design', activity: act('claude') }],
  ['worker-idle', 'Worker · idle', { ...P, paneId: 'i1', sessionId: 's-i1', tabId: 't-i1', title: 'Alex C. — Agent', state: 'idle', group: 'Design', activity: act('claude', 'Edit', 960_000) }],
  ['codex-idle', 'Codex · idle', { ...P, paneId: 'c1', sessionId: 's-c1', tabId: 't-c1', title: 'Daniel X. — Codex pair', state: 'idle', group: 'Design', kind: 'codex', activity: act('codex', 'exec', 960_000) }],
  ['codex-working', 'Codex · working', { ...P, paneId: 'c2', sessionId: 's-c2', tabId: 't-c2', title: 'Quill Y. — Codex reviewer', state: 'working', group: 'Design', kind: 'codex', activity: act('codex', 'exec') }],
  ['worker-needs', 'Worker · needs you', { ...P, paneId: 'n1', sessionId: 's-n1', tabId: 't-n1', title: 'Uma E. — Agent', state: 'blocked', group: 'Lanes', activity: act('claude', 'Bash', 30_000) }],
  ['worker-waiting', 'Worker · waiting', { ...P, paneId: 'a1', sessionId: 's-a1', tabId: 't-a1', title: 'Yara J. — Agent', state: 'awaiting', group: 'Lanes', activity: act('claude', 'Bash', 90_000) }],
  ['worker-blocked', 'Worker · blocked on agents', { ...P, paneId: 'b1', sessionId: 's-b1', tabId: 't-b1', title: 'Kip B. — Agent', state: 'idle', group: 'Lanes', activity: act('claude', 'Read', 300_000) }],
  ['worker-error', 'Worker · error', { ...P, paneId: 'e1', sessionId: 's-e1', tabId: 't-e1', title: 'Timo Y. — Verifier', state: 'idle', group: 'Lanes', activity: act('claude', 'Bash', 120_000), interrupted: { reason: 'API error 529 · overloaded', cutAt: NOW - 120_000 } }],
  ['worker-asleep', 'Worker · asleep', { ...P, paneId: 'z1', sessionId: 's-z1', tabId: 't-z1', title: 'Jules D. — Agent', state: 'asleep', asleep: true, group: 'Lanes' }],
] as const
const agents = GALLERY_CARDS.map(([, , a]) => a)
const who = (id: string) => { const a = agents.find(x => x.paneId === id)!; return { sessionId: a.sessionId, paneId: a.paneId, tabId: a.tabId, projectId: 'hw', title: a.title, cwd: '/w' } }
const msg = (id: string, kind: string, from: string, to: string, text: string, ago: number) => ({ id, kind, status: 'delivered', source: who(from), target: who(to), text, at: NOW - ago, updatedAt: NOW - ago, truncated: false })
/** Delegations make the subjects, the PM's tasks, and the ⧗ waits (the PM and Kip wait on agents). */
const receipts = [
  msg('d1', 'delegation', 'pm', 'w1', 'Lane 331 · a stable map', 600_000),
  msg('d2', 'delegation', 'pm', 'n1', 'Lane 313 · URGENT, from Lena A', 500_000),
  msg('d3', 'delegation', 'lead', 'c2', 'Lane 332 · Codex design audit', 400_000),
  msg('d4', 'delegation', 'b1', 'a1', 'Verify 317 r2 on release268', 700_000),
  msg('d5', 'review', 'lead', 'e1', 'Verify 330 · scratch cleanup', 800_000),
  msg('d6', 'delegation', 'pm', 'lead', 'Lane 332 r4 · one top padding', 650_000),
  msg('d7', 'delegation', 'pm', 'ls', 'Growth plan for October', 900_000),
]
/** A graph run whose node failed: the error card. */
const runs = [{ runId: 'r1', graph: 'verify-330', root: '/w', domainId: 'hw', startedAt: NOW - 900_000, activityCheckedAt: NOW, edges: {}, verifies: {},
  nodes: { verify: { state: 'running', attempts: 1, paneId: 'e1', liveAgentState: 'idle' }, build: { state: 'failed', attempts: 2 } } }]


/** The map's markup at `zoom`: the jsdom render, ready for Chromium with the app's CSS. */
export function snapshot(zoom: number): string {
  localStorage.clear()
  const layout = readLayout(JSON.stringify({ version: 1, positions: {} })); layout.viewport = { x: 0, y: 0, zoom }
  localStorage.setItem(HOME_LAYOUT_KEY, JSON.stringify(layout))
  __setSurfaceCountsForTest({ total: { w1: 1, pm: 40, lead: 3 }, unseen: { pm: 2 } })
  // The project header carries every chip founder-header-0510.png shows: the asleep moon (folded sleepers), the working tally,
  // ⧗/✋, the related count and the Git chip (branch + dirty count).
  useDomainStore.setState({ domains: [{ id: 'hw', name: 'HormesisWorkspace', projectPath: '/w/hw', isActive: true }] } as never)
  const folded = Array.from({ length: 6 }, (_, i) => ({ ...P, paneId: `f${i}`, sessionId: `s-f${i}`, tabId: `t-f${i}`, title: `Folded ${i} — Agent`, state: 'asleep', asleep: true, group: 'Lanes' }))
  render(<HomeActivityMap runs={runs as never} agents={agents as never} receipts={receipts as never} recent={{}} now={NOW} query="" onAgent={vi.fn()} onRun={vi.fn()} onInspect={vi.fn()} foldedAgents={folded as never} />)
  const html = screen.getByLabelText('Workspace activity map').closest('.home-arrange')?.outerHTML ?? document.body.innerHTML
  cleanup(); __setSurfaceCountsForTest(null)
  // The header row is only a fair comparison with its Git chip in it: fail the fixture, not the measurement, when it is missing.
  if (!/class="git-chip"[^>]*data-variant="map"/.test(html)) throw new Error(`332 fixture: the project header has no Git chip at ${zoom}`)
  return html
}
