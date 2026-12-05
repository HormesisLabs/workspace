/** 645 (founder, 24 Oct: "you'll archive all my leads if I don't work for a day ?!"; 17 Nov: "still hiding agents that
 *  shouldn't be hidden"): leads sleep but are never hidden. What stays from 335 below: the main-lead pick, side roles never
 *  being leads, the tier's own keeps (live workers, needs you) and their release, and no flapping. The open-work keeps are
 *  shown on non-leads now, since a lead is kept anyway.
 *
 *  335 · stale leads (founder, 5 Oct, founder-stale-leads-0510.png): "unused leads archived". A lead goes to the Archived
 *  tier like any agent (24 h asleep with no open work: no live workers, no open delegation, lane or obligation, nothing
 *  waiting on it). The one exception is its project's MAIN lead, the most recently active, which always stays. A Codex
 *  pair, Codex reviewer or inspector is never a lead, so it is never the main lead either, not even after a promotion. */
import { describe, expect, it } from 'vitest'
import type { GcAssignment, GcInteraction, GcPane, GcSnapshot } from './agent-gc'
import { mainLeads, planArchiveTier, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'

const NOW = 1_800_000_000_000, M = 60_000, H = 60 * M, D = 24 * H, TIER = 24 * H

const pane = (id: string, ago: number, o: Partial<GcPane> = {}): GcPane => ({
  paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'birdbite', group: 'Lead',
  state: 'idle', suspended: true, archived: true, visible: false, pinned: false, conversationId: `conv-${id}`,
  lastAgentOutputAt: NOW - ago, lastHumanInputAt: 0, lastOutputAt: NOW - ago, ...o,
})
const live = (id: string, ago: number, o: Partial<GcPane> = {}): GcPane => pane(id, ago, { archived: false, suspended: false, ...o })
const lead = (name: string, o: Partial<{ role: string; promotedFrom: { role?: string; group?: string | null } }> = {}): ArchiveSignals =>
  ({ role: o.role ?? 'Lead', identity: { name: `${name} — ${o.role ?? 'Lead'}`, role: o.role ?? 'Lead', source: 'user', ...(o.promotedFrom ? { promotedFrom: o.promotedFrom } : {}) } })

function snap(panes: GcPane[], o: { signals?: Record<string, ArchiveSignals>; interactions?: GcInteraction[]; assignments?: GcAssignment[] } = {}): ArchiveSnapshot {
  const gc: GcSnapshot = { now: NOW, panes, runs: [], interactions: o.interactions ?? [], assignments: o.assignments ?? [], isResumable: () => true }
  const signals = new Map<string, ArchiveSignals>()
  // r2: the fixture's genuine work clock defaults to its last output; a test that separates the two says so.
  for (const p of panes) signals.set(p.paneId, { monitor: { active: false, evidence: [] }, workedAt: p.lastAgentOutputAt, ...(o.signals?.[p.paneId] ?? {}) })
  return { gc, signals, shells: [], archived: [] }
}
const plan = (s: ArchiveSnapshot, tiered: string[] = []) => planArchiveTier(s, { olderThanMs: TIER, paneIds: new Set(s.gc.panes.filter(p => p.archived && !tiered.includes(p.paneId)).map(p => p.paneId)), tiered: new Set(tiered) })
const promoted = (s: ArchiveSnapshot) => plan(s).promote.map(e => e.paneId).sort()
/** 645: a non-lead agent (an Ops worker), for the keeps a lead no longer needs to show. */
const worker = (id: string, ago: number, o: Partial<GcPane> = {}): GcPane => pane(id, ago, { group: 'Ops', ...o })
const keepsOf = (s: ArchiveSnapshot, id: string) => plan(s).keeping.find(e => e.paneId === id)?.keeps.map(k => k.code) ?? []

/** The founder's BirdBite Leads (5 Oct): BigLead idle 10 min, six leads long asleep, one of them a Codex pair. */
const BIRDBITE = () => snap([
  live('biglead', 10 * M),
  pane('v4', 4 * D), pane('user-profiling', 3 * D), pane('prod-lead', 5 * D), pane('pm-birdbite', 2 * D),
  pane('ravi', 2 * D), pane('hana', 30 * H),
], {
  signals: {
    biglead: lead('BirdBite BigLead'), v4: lead('V4'), 'user-profiling': lead('USER Profiling'), 'prod-lead': lead('PROD Lead'), 'pm-birdbite': lead('PM BirdBite'),
    // "the agent — Agent" with a Codex brief: filed under Lead, an ordinary lead for the tier.
    ravi: { role: 'Agent', identity: { name: 'Ravi Z. — Agent', role: 'Agent', source: 'automatic' } },
    hana: { role: 'Codex pair', identity: { name: 'Hana Z. — Codex pair', role: 'Codex pair', source: 'automatic' } },
  },
})

describe('335 · stale leads reach the Archived tier; the main lead stays', () => {
  it("the founder's BirdBite: BigLead is the main lead; 645: the five long-asleep leads stay out of the tier, only the Codex pair goes", () => {
    const s = BIRDBITE()
    expect(promoted(s)).toEqual(['hana'])
    for (const id of ['pm-birdbite', 'prod-lead', 'ravi', 'user-profiling', 'v4']) expect(keepsOf(s, id), id).toEqual(['lead'])
    expect(plan(s).keeping.find(e => e.paneId === 'v4')!.keeps[0].detail).toBe('a lead: leads sleep but are never hidden')
    expect(mainLeads(s).get('birdbite')).toBe('biglead')
  })

  it('when every lead is asleep, the most recently active one is the main lead (its keep says why); 645: the rest stay too', () => {
    const s = BIRDBITE()
    s.gc.panes = s.gc.panes.filter(p => p.paneId !== 'biglead')
    expect(mainLeads(s).get('birdbite')).toBe('pm-birdbite')
    expect(keepsOf(s, 'pm-birdbite')).toEqual(['lead'])
    expect(plan(s).keeping.find(e => e.paneId === 'pm-birdbite')!.keeps[0].detail).toBe("Kept: this project's most recently active lead")
    expect(promoted(s)).toEqual(['hana'])
  })

  it('r2 (verifier F1): most recently active is the genuine work clock or a tab interaction, never a GC clock (the archive stamp, the repaint)', () => {
    // The GC snapshot lists an archived pane with lastAgentOutputAt = its archive stamp: b and c were put to sleep after a,
    // but a WORKED last. c was touched by the human more recently than anyone worked.
    const s = snap([pane('a', 25 * H), pane('b', 25 * H), pane('c', 25 * H)], {
      signals: { a: { ...lead('A'), workedAt: NOW - 26 * H }, b: { ...lead('B'), workedAt: NOW - 240 * H }, c: { ...lead('C'), workedAt: NOW - 300 * H } },
    })
    s.gc.panes.find(p => p.paneId === 'b')!.lastAgentOutputAt = NOW - 2 * H
    s.gc.panes.find(p => p.paneId === 'b')!.lastOutputAt = NOW - 2 * H
    expect(mainLeads(s).get('birdbite')).toBe('a')
    s.signals.get('c')!.lastInteractionAt = NOW - 25.5 * H
    expect(mainLeads(s).get('birdbite')).toBe('c')
    // No genuine clock at all reads as never active, not as "now".
    const none = snap([pane('x', 30 * H), pane('y', 26 * H)], { signals: { x: { ...lead('X'), workedAt: 0 }, y: { ...lead('Y'), workedAt: NOW - 50 * H } } })
    expect(mainLeads(none).get('birdbite')).toBe('y')
  })

  it('a Codex pair, Codex reviewer or inspector is never the main lead, even the most recent and even once promoted', () => {
    const s = snap([pane('old-lead', 4 * D), pane('pair', 25 * H), pane('reviewer', 25 * H), pane('inspector', 25 * H), pane('promoted-pair', 25 * H)], {
      signals: {
        'old-lead': lead('Old'),
        pair: { role: 'Codex pair' }, reviewer: { role: 'Codex cross-model reviewer' }, inspector: { role: 'Inspector' },
        'promoted-pair': lead('Hana Z.', { promotedFrom: { role: 'Codex pair', group: 'Lead' } }),
      },
    })
    expect(mainLeads(s).get('birdbite')).toBe('old-lead')
    expect(promoted(s)).toEqual(['inspector', 'pair', 'promoted-pair', 'reviewer'])
  })

  it('each project keeps its own main lead', () => {
    const s = snap([pane('bb-1', 3 * D), pane('bb-2', 2 * D), pane('hw-1', 5 * D, { projectId: 'hw' }), pane('hw-2', 4 * D, { projectId: 'hw' })], {
      signals: { 'bb-1': lead('1'), 'bb-2': lead('2'), 'hw-1': lead('3'), 'hw-2': lead('4') },
    })
    expect([...mainLeads(s)].sort()).toEqual([['birdbite', 'bb-2'], ['hw', 'hw-2']])
    // 645: the other lead of each project sleeps but is not hidden.
    expect(promoted(s)).toEqual([])
    expect(keepsOf(s, 'bb-1')).toEqual(['lead'])
  })

  it('a stale agent with open work stays: live workers, a worker question or approval (needs you), an open delegation, an owed obligation', () => {
    const interactions: GcInteraction[] = [{ id: 'd1', at: NOW - 3 * D, updatedAt: NOW - 3 * D, kind: 'delegation', status: 'delivered', source: { paneId: 'delegates' }, target: { paneId: 'worker-x' } }]
    const assignments: GcAssignment[] = [{ id: 'as1', state: 'active', leadPaneId: 'pm', next: { id: 'o1', ownerPaneId: 'owes', kind: 'review', state: 'open', capability: 'live' } }]
    const s = snap([live('main', 5 * M), worker('workers', 3 * D), worker('asked', 3 * D), worker('delegates', 3 * D), worker('owes', 3 * D), worker('free', 3 * D)], {
      interactions, assignments,
      signals: { main: lead('Main'), workers: { liveWorkers: ['Ava V.', 'Ben I.'] }, asked: { needsYou: 2 } },
    })
    expect(promoted(s)).toEqual(['free'])
    expect(keepsOf(s, 'workers')).toEqual(['live-workers'])
    expect(plan(s).keeping.find(e => e.paneId === 'workers')!.keeps[0].detail).toBe('Ava V., Ben I. still live')
    expect(keepsOf(s, 'asked')).toEqual(['needs-you'])
    expect(keepsOf(s, 'delegates').some(c => c === 'waiting-on-others' || c === 'needs-attention')).toBe(true)
    expect(keepsOf(s, 'owes')).toContain('open-obligation')
  })

  it('a non-lead with live workers is kept the same way (one rule for every agent)', () => {
    const s = snap([pane('spawner', 3 * D, { group: 'Ops' })], { signals: { spawner: { liveWorkers: ['w'] } } })
    expect(keepsOf(s, 'spawner')).toEqual(['live-workers'])
  })

  it('r2 (verifier F2): an already-tiered pane is released when positive evidence holds it; nothing else changes', () => {
    const interactions: GcInteraction[] = [{ id: 'd1', at: NOW - 3 * D, updatedAt: NOW - 3 * D, kind: 'delegation', status: 'delivered', source: { paneId: 'delegates' }, target: { paneId: 'worker-x' } }]
    const assignments: GcAssignment[] = [{ id: 'as1', state: 'active', leadPaneId: 'pm', next: { id: 'o1', ownerPaneId: 'owes', kind: 'review', state: 'open', capability: 'live' } }]
    const s = snap([live('main', 5 * M), worker('workers', 3 * D), worker('asked', 3 * D), worker('delegates', 3 * D), worker('owes', 3 * D), worker('quiet', 3 * D), worker('fresh', 3 * D)], {
      interactions, assignments,
      signals: { main: lead('Main'), workers: { liveWorkers: ['Ava V.'] }, asked: { needsYou: 1 } },
    })
    const tiered = ['workers', 'asked', 'delegates', 'owes', 'quiet']
    const p = plan(s, tiered)
    expect(p.release.map(e => e.paneId).sort()).toEqual(['asked', 'delegates', 'owes', 'workers'])
    expect(p.release.find(e => e.paneId === 'workers')!.keeps.map(k => k.code)).toEqual(['live-workers'])
    expect(p.release.find(e => e.paneId === 'asked')!.keeps.map(k => k.code)).toEqual(['needs-you'])
    // A tiered pane is never promoted or listed as kept again; an untiered one is judged as before.
    expect(p.promote.map(e => e.paneId)).toEqual(['fresh'])
    expect(p.keeping.map(e => e.paneId)).toEqual([])
  })

  it('r2: main-lead succession: the main lead gone (closed or demoted), the most recent tiered lead is its main lead; 645: every tiered lead comes back out', () => {
    const s = snap([pane('older', 5 * D), pane('newer', 3 * D)], { signals: { older: lead('O'), newer: lead('N') } })
    const p = plan(s, ['older', 'newer'])
    expect(p.release.map(e => e.paneId)).toEqual(['older', 'newer'])
    expect(p.release.find(e => e.paneId === 'newer')!.keeps.map(k => k.detail)).toEqual(["Kept: this project's most recently active lead"])
    expect(p.release.find(e => e.paneId === 'older')!.keeps.map(k => k.code)).toEqual(['lead'])
  })

  it('r2: an unverifiable keep (ledger unreadable, monitor not gathered) never releases a stamp (no flapping)', () => {
    const s = snap([live('main', 5 * M), worker('t', 3 * D)], { signals: { main: lead('Main'), t: { monitor: undefined } } })
    s.gc.obligationsUnavailable = true
    expect(plan(s, ['t']).release).toEqual([])
  })
})

describe('335 r6 (R5-F4) · a lead the human archived by hand is never the main lead', () => {
  it('the pick skips it: the next most active lead is the main lead, and the hand-archived one gets no lead keep', () => {
    const s = BIRDBITE()
    s.gc.panes = s.gc.panes.filter(p => p.paneId !== 'biglead')
    const byHand = new Set(['pm-birdbite'])
    expect(mainLeads(s, byHand).get('birdbite')).toBe('ravi')
    const p = planArchiveTier(s, { olderThanMs: TIER, paneIds: new Set(s.gc.panes.map(x => x.paneId)), tiered: new Set(), byHand })
    expect(p.keeping.find(e => e.paneId === 'pm-birdbite')?.keeps.map(k => k.code) ?? []).not.toContain('lead')
    expect(p.promote.map(e => e.paneId)).toContain('pm-birdbite')
    expect(p.keeping.find(e => e.paneId === 'ravi')?.keeps.map(k => k.code)).toEqual(['lead'])
  })
})
