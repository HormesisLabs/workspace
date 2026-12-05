// 516 B (27 Oct, founder via BirdBite's lead): prefer panes whose turn ended on a DELIVERED report with nothing still
// owed, for automatic sleep and for the lead rule. BirdBite's finished workers were on no lane, so "every lane done" (item
// 1, item 5) never applied to them; and the fleet's task form `DELIVERED T-XXXXXX:` was not even read as a final report.
import { describe, expect, it } from 'vitest'
import type { GcInteraction, GcPane, GcSnapshot } from './agent-gc'
import { evaluateAgentForArchive, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'
import { finalReportKind, isFinalReport } from './pane-archive-signals'

const NOW = 1_800_000_000_000
const H = 3_600_000

describe('516 B: the report a turn ends on', () => {
  it.each([
    ['DELIVERED T-6XPR8E: parity table in tmp/x.md', 'delivered'],
    ['Summary.\n\n**DELIVERED T-PEJ8A0:** items 1-6 on the branch', 'delivered'],
    ['DELIVERED: patch at tmp/x.patch', 'delivered'],
    ['NOT DELIVERED T-PN2X0S: P1 waits on your relaunch', 'not-delivered'],
    ['## NOT DELIVERED: tsc fails in foo.ts', 'not-delivered'],
    // Two tasks, one still open: the turn did not deliver everything.
    ['DELIVERED T-6XPR8E: rev 7 passed\nNOT DELIVERED T-S3MKE2: prep is written; review pending', 'not-delivered'],
  ])('%j → %s', (text, kind) => {
    expect(finalReportKind(text)).toBe(kind)
    expect(isFinalReport(text)).toBe(true)
  })

  it.each([
    'I have DELIVERED T-6XPR8E: the patch, but more remains.',
    'DELIVERED T-6XPR8E: early claim\na\nb\nc\nstill working on d',
    'Next I will write DELIVERED T-6XPR8E: when done.',
  ])('not a final report: %j', (text) => {
    expect(finalReportKind(text)).toBeNull()
  })
})

function pane(id: string, o: Partial<GcPane> = {}): GcPane {
  return {
    paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'birdbite', group: 'Ops',
    state: 'idle', suspended: false, visible: false, pinned: false, conversationId: `conv-${id}`,
    lastAgentOutputAt: NOW - 50 * 60_000, lastHumanInputAt: 0, lastOutputAt: NOW - 50 * 60_000, ...o,
  }
}

// A worker on no lane (lanesDone false), typed in 1 h ago, its project's last-used tab.
const worker: ArchiveSignals = { monitor: { active: false, evidence: [] }, spawnedByPaneId: 'lead', lastTypedAt: NOW - H, lastUsedInProject: true }
const delivered: ArchiveSignals = { ...worker, finalReport: true, delivered: true }
const notDelivered: ArchiveSignals = { ...worker, finalReport: true, delivered: false }

function snap(sig: ArchiveSignals, gc: Partial<GcSnapshot> = {}, more: GcPane[] = []): ArchiveSnapshot {
  const panes = [pane('lead', { lastAgentOutputAt: NOW - 60_000, lastOutputAt: NOW - 60_000 }), pane('other'), pane('w'), ...more]
  const signals = new Map<string, ArchiveSignals>(panes.map((p) => [p.paneId, { monitor: { active: false, evidence: [] } }]))
  signals.set('w', sig)
  return { gc: { now: NOW, panes, runs: [], interactions: [], assignments: [], isResumable: () => true, lanes: [], doneLanes: [], ...gc }, signals, shells: [], archived: [] }
}

const evalW = (s: ArchiveSnapshot, rules?: 'agent', caller?: string) =>
  evaluateAgentForArchive(s, s.gc.panes.find((p) => p.paneId === 'w')!, { olderThanMs: 45 * 60_000, ...(rules ? { rules, callerSessionId: `s-${caller}` } : {}) })
const codes = (s: ArchiveSnapshot, rules?: 'agent', caller?: string) => evalW(s, rules, caller).keeps.map((k) => k.code)

const handoff = (from: string): GcInteraction => ({
  id: `i-${from}`, at: NOW - 2 * H, updatedAt: NOW - 2 * H, kind: 'delegation', status: 'delivered',
  source: { paneId: from, sessionId: `s-${from}` }, target: { paneId: 'w', sessionId: 's-w' },
})

describe('516 B: automatic sleep prefers a turn that ended DELIVERED with nothing owed', () => {
  it('typed in 1 h ago, last turn DELIVERED: "you typed here" no longer holds it', () => {
    expect(codes(snap(delivered))).not.toContain('recent-human-input')
  })

  it('NOT DELIVERED: it still waits on something, the keep holds', () => {
    expect(codes(snap(notDelivered))).toContain('recent-human-input')
  })

  it('DELIVERED but another agent\'s hand-off to it is still open: the keep holds', () => {
    expect(codes(snap(delivered, { interactions: [handoff('other')] }))).toEqual(expect.arrayContaining(['unanswered-handoff', 'recent-human-input']))
  })

  it('a DELIVERED turn scores below an equal pane without one; NOT DELIVERED does not', () => {
    const free = { lastTypedAt: undefined, lastUsedInProject: false }
    const plain = evalW(snap({ ...worker, ...free })).keepScore!
    expect(plain).toBeTypeOf('number')
    expect(evalW(snap({ ...delivered, ...free })).keepScore!).toBeLessThan(plain)
    expect(evalW(snap({ ...notDelivered, ...free })).keepScore!).toBe(plain)
  })
})

describe('516 B: the lead rule applies to a worker whose turn ended DELIVERED', () => {
  it('its lead archives it (on no lane, typed 1 h ago, the last-used tab)', () => {
    expect(codes(snap(delivered), 'agent', 'lead')).toEqual([])
  })

  it('NOT DELIVERED: the soft keeps hold against its lead', () => {
    expect(codes(snap(notDelivered), 'agent', 'lead')).toContain('last-used-in-project')
  })

  it('a caller that neither spawned nor briefed it: refused', () => {
    expect(codes(snap(delivered), 'agent', 'other')).toContain('last-used-in-project')
  })
})
