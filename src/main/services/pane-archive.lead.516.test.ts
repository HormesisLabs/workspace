// 516 item 5: a lead may archive a pane it spawned or delegated to, once that pane's lanes are done, despite soft keeps
// (27 Oct: a lead's archive of four finished panes — Nils J., Norah J., Kip J., Quill Q. — was refused by "you typed
// here" and a tmp/ note). Hard keeps (working, asking, a draft, a live child, undelivered messages) never yield.
import { describe, expect, it } from 'vitest'
import type { GcInteraction, GcPane, GcSnapshot } from './agent-gc'
import { evaluateAgentForArchive, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'

const NOW = 1_800_000_000_000
const H = 3_600_000

function pane(id: string, o: Partial<GcPane> = {}): GcPane {
  return {
    paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'proj', group: null,
    state: 'idle', suspended: false, visible: false, pinned: false, conversationId: `conv-${id}`,
    lastAgentOutputAt: NOW - 3 * H, lastHumanInputAt: 0, lastOutputAt: NOW - 3 * H, ...o,
  }
}

const done: ArchiveSignals = { monitor: { active: false, evidence: [] }, spawnedByPaneId: 'lead', lanesDone: true, lastTypedAt: NOW - H, lastUsedInProject: true }

function snap(worker: GcPane, sig: ArchiveSignals, gc: Partial<GcSnapshot> = {}): ArchiveSnapshot {
  const lead = pane('lead', { lastAgentOutputAt: NOW - 60_000, lastOutputAt: NOW - 60_000 })
  const panes = [lead, pane('other'), worker]
  const signals = new Map<string, ArchiveSignals>(panes.map((p) => [p.paneId, { monitor: { active: false, evidence: [] } }]))
  signals.set(worker.paneId, sig)
  return { gc: { now: NOW, panes, runs: [], interactions: [], assignments: [], isResumable: () => true, ...gc }, signals, shells: [], archived: [] }
}

const keepsBy = (s: ArchiveSnapshot, caller: string) =>
  evaluateAgentForArchive(s, s.gc.panes.find((p) => p.paneId === 'w')!, { olderThanMs: 0, rules: 'agent', callerSessionId: `s-${caller}` }).keeps.map((k) => k.code)

const handoff = (from: string, o: Partial<GcInteraction> = {}): GcInteraction => ({
  id: `i-${from}`, at: NOW - 2 * H, updatedAt: NOW - 2 * H, kind: 'delegation', status: 'delivered',
  source: { paneId: from, sessionId: `s-${from}` }, target: { paneId: 'w', sessionId: 's-w' }, ...o,
})

describe('516: a lead archives its finished worker', () => {
  it('spawned by the caller, lanes done, typed 1 h ago, its project\'s last-used tab: archivable', () => {
    expect(keepsBy(snap(pane('w'), done), 'lead')).toEqual([])
  })

  it('delegated by the caller (its own open hand-off yields): archivable', () => {
    const s = snap(pane('w'), { ...done, spawnedByPaneId: undefined }, { interactions: [handoff('lead')] })
    expect(keepsBy(s, 'lead')).toEqual([])
  })

  it('a tracked uncommitted file in its own tree yields to the lead', () => {
    const s = snap(pane('w'), done, { hasUnstagedWork: () => true, unstagedWorkDetail: () => 'uncommitted changes in its own working tree: a.ts' })
    expect(keepsBy(s, 'lead')).toEqual([])
  })
})

describe('516: what a lead cannot override', () => {
  it('lanes not done: the soft keeps hold', () => {
    expect(keepsBy(snap(pane('w'), { ...done, lanesDone: false }), 'lead')).toContain('recent-human-input')
  })

  it('a caller that neither spawned nor delegated to it: the soft keeps hold', () => {
    // (item 1 already lifts "you typed here" on a done lane nobody waits on; the project's last-used tab still holds)
    expect(keepsBy(snap(pane('w'), done), 'other')).toContain('last-used-in-project')
  })

  it('another agent\'s open hand-off to it holds', () => {
    const s = snap(pane('w'), done, { interactions: [handoff('other')] })
    expect(keepsBy(s, 'lead')).toContain('unanswered-handoff')
  })

  it.each([
    ['live-state', pane('w', { state: 'working' }), done],
    ['live-state', pane('w', { state: 'awaiting' }), done],
    ['human-input', pane('w', { draft: true }), done],
    ['monitor-or-loop', pane('w'), { ...done, monitor: { active: true, evidence: ['live child process: sleep 600'] } }],
    ['pending-messages', pane('w'), { ...done, pendingMessages: 2 }],
    ['keep-alive', pane('w'), { ...done, keepAlive: { reason: 'watching', at: NOW - H, by: 'agent' as const } }],
    ['visible', pane('w', { visible: true }), done],
  ] as Array<[string, GcPane, ArchiveSignals]>)('%s holds', (code, p, sig) => {
    expect(keepsBy(snap(p, sig), 'lead')).toContain(code)
  })

  it('a lead archiving itself is still the caller', () => {
    const s = snap(pane('w'), done)
    const lead = s.gc.panes.find((p) => p.paneId === 'lead')!
    expect(evaluateAgentForArchive(s, lead, { olderThanMs: 0, rules: 'agent', callerSessionId: 's-lead' }).keeps.map((k) => k.code)).toContain('caller')
  })
})
