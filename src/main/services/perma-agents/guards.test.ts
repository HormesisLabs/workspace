import { describe, it, expect } from 'vitest'
import { evaluatePane, selectPruneCandidates, type GcPane, type GcSnapshot } from '../agent-gc'
import { evaluateAgentForArchive, planArchive, type ArchiveSignals, type ArchiveSnapshot } from '../pane-archive'

/**
 * GC and archive must never touch a perma agent (WAVE perma-p1). The pure
 * policies are driven directly: an always-on or scheduled binding is a hard
 * keep for the archive, and any binding is a hard exclusion for a close —
 * under policy, human and agent rules alike.
 */

const NOW = 1_800_000_000_000
const H = 3_600_000

function pane(id: string, o: Partial<GcPane> = {}): GcPane {
  return {
    paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'proj', group: null,
    state: 'idle', suspended: false, visible: false, pinned: false, conversationId: `conv-${id}`,
    lastAgentOutputAt: NOW - 30 * H, lastHumanInputAt: 0, lastOutputAt: NOW - 30 * H, ...o,
  }
}

function gcSnap(panes: GcPane[]): GcSnapshot {
  return { now: NOW, panes, runs: [], interactions: [], assignments: [], isResumable: () => true }
}

function archiveSnap(panes: GcPane[], signals: Record<string, ArchiveSignals>): ArchiveSnapshot {
  const map = new Map<string, ArchiveSignals>()
  for (const p of panes) map.set(p.paneId, { monitor: { active: false, evidence: [] }, ...(signals[p.paneId] ?? {}) })
  return { gc: gcSnap(panes), signals: map, shells: [], archived: [] }
}

const bound = (lifecycle: 'always-on' | 'on-demand' | 'scheduled'): ArchiveSignals['perma'] => ({ id: 'prod-lead', lifecycle, displayName: 'PROD Lead' })

describe('archive GC', () => {
  it.each(['always-on', 'scheduled'] as const)('%s perma agents are a hard keep, whatever the rules', (lifecycle) => {
    const s = archiveSnap([pane('a')], { a: { perma: bound(lifecycle) } })
    for (const rules of ['policy', 'human', 'agent'] as const) {
      const e = evaluateAgentForArchive(s, s.gc.panes[0], { olderThanMs: 2 * H, rules })
      expect(e.keeps.map((k) => k.code)).toEqual(['perma-agent'])
      expect(e.keeps[0].detail).toContain('.hormesis/agents/prod-lead.json')
    }
    const plan = planArchive(s, { tier: 1, olderThanMs: 2 * H, limit: 10 })
    expect(plan.candidates).toEqual([])
    expect(plan.keeping.map((k) => k.paneId)).toEqual(['a'])
  })

  it('an on-demand perma agent archives like any idle pane (archived is its dormant state)', () => {
    const s = archiveSnap([pane('a')], { a: { perma: bound('on-demand') } })
    expect(evaluateAgentForArchive(s, s.gc.panes[0], { olderThanMs: 2 * H }).keeps).toEqual([])
  })

  it('an unbound pane is unaffected', () => {
    const s = archiveSnap([pane('a')], {})
    expect(evaluateAgentForArchive(s, s.gc.panes[0], { olderThanMs: 2 * H }).keeps).toEqual([])
  })
})

describe('agent GC (prune)', () => {
  it('never closes or suspends a bound pane, on-demand included', () => {
    const p = pane('a', { perma: { id: 'helper', displayName: 'Helper' } })
    for (const action of ['close', 'suspend'] as const) {
      const e = evaluatePane(gcSnap([p]), p, { action, olderThanMs: 0 })
      expect(e.exclusions.map((x) => x.code)).toEqual(['perma-agent'])
    }
    const proposal = selectPruneCandidates(gcSnap([p, pane('b')]), { action: 'close', olderThanMs: 0 })
    expect(proposal.candidates.map((c) => c.paneId)).toEqual(['b'])
    expect(proposal.excluded.find((x) => x.paneId === 'a')?.exclusions[0].detail).toContain('Helper is a permanent agent')
  })
})
