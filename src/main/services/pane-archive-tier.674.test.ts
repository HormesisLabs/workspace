/** 674 · the Archived tier reads the one lead rule (founder 20 Nov, PM ruling 1). Founder shape: BirdBite's 31 Lead-group
 *  panes (workspace.db, 20 Nov ~10:30Z). Before 674 the Lead group alone protected all of them (`isTierLead`), so no
 *  consultant, planner, second opinion or poster filed there by BigLead was ever hidden, and Home drew each as a lead.
 *  Now its 11 real leads are still never hidden; its helpers asleep past the tier window (7 days by default) are. */
import { describe, expect, it } from 'vitest'
import type { GcPane, GcSnapshot } from './agent-gc'
import { isTierLead, mainLeads, planArchiveTier, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'
import { ARCHIVE_TIER_HOURS_DEFAULT } from './settings'
import { BIRDBITE_LEAD_GROUP_20NOV as PANES, BIRDBITE_REAL_LEADS } from '../../shared/lead-membership.674.fixture'

const NOW = Date.parse('2026-11-20T10:30:00Z'), H = 3_600_000, D = 24 * H
const TIER = ARCHIVE_TIER_HOURS_DEFAULT * H

function founder(): ArchiveSnapshot {
  const panes: GcPane[] = PANES.map((p) => {
    const ago = p.asleepDays != null ? p.asleepDays * D : 5 * 60_000
    return { paneId: p.paneId, sessionId: `s-${p.paneId}`, tabId: `t-${p.paneId}`, kind: p.kind, title: p.name, projectId: 'birdbite', group: 'Lead',
      state: 'idle', suspended: p.asleepDays != null, archived: p.asleepDays != null, visible: false, pinned: false, conversationId: `conv-${p.paneId}`,
      lastAgentOutputAt: NOW - ago, lastHumanInputAt: 0, lastOutputAt: NOW - ago }
  })
  const gc: GcSnapshot = { now: NOW, panes, runs: [], interactions: [], assignments: [], lanes: [], doneLanes: [], isResumable: () => true }
  const signals = new Map<string, ArchiveSignals>()
  for (const p of PANES) signals.set(p.paneId, {
    // BigLead worked last (it is main's main-lead pick on his machine: `mainLead` on its leaf).
    monitor: { active: false, evidence: [] }, workedAt: p.mainLead ? NOW : NOW - H - (p.asleepDays ?? 0) * D,
    role: p.identity?.role ?? null, identity: p.identity ? { name: p.name, ...p.identity } : null, creator: p.spawnedBy ?? null,
  })
  return { gc, signals, shells: [], archived: [] }
}
const plan = (s: ArchiveSnapshot) => planArchiveTier(s, { olderThanMs: TIER, paneIds: new Set(s.gc.panes.filter((p) => p.archived).map((p) => p.paneId)) })

describe('674 · the tier hides an agent\'s helpers filed under Lead, never a real lead', () => {
  it('the default window is 7 days', () => expect(TIER).toBe(7 * D))

  it("BirdBite: the 15 helpers asleep 7 days or more are hidden; every real lead is kept as 'lead'; BigLead is the main lead", () => {
    const s = founder(), p = plan(s)
    const helpersPastWeek = PANES.filter((x) => (x.asleepDays ?? 0) >= 7 && !BIRDBITE_REAL_LEADS.includes(x.paneId)).map((x) => x.paneId).sort()
    expect(helpersPastWeek).toHaveLength(15)
    expect(p.promote.map((e) => e.paneId).sort()).toEqual(helpersPastWeek)
    const kept = Object.fromEntries(p.keeping.map((e) => [e.paneId, e.keeps.map((k) => k.code)]))
    for (const id of BIRDBITE_REAL_LEADS.filter((x) => PANES.find((y) => y.paneId === x)!.asleepDays != null)) expect(kept[id], id).toContain('lead')
    expect([...mainLeads(s).values()]).toEqual(['9320776d'])
  })

  it('the rule: a lead identity or the human\'s filing leads; a helper with a lead-like automatic label does not; a chief does', () => {
    const sig = (o: Partial<ArchiveSignals>): ArchiveSignals => ({ ...o })
    expect(isTierLead({ group: 'Lead' }, sig({ identity: { role: 'Fix track coordinator', source: 'automatic' }, role: 'Fix track coordinator', creator: 'big' }))).toBe(false)
    expect(isTierLead({ group: 'Lead' }, sig({ identity: { role: 'Correctness sprint lead', source: 'automatic' }, role: 'Correctness sprint lead', creator: 'big' }))).toBe(false)
    expect(isTierLead({ group: 'Lead' }, sig({ identity: null, creator: null }))).toBe(true)
    expect(isTierLead({ group: 'Orchestrator' }, sig({ identity: null, creator: null }))).toBe(true)
    expect(isTierLead({ group: 'Backend' }, sig({ identity: { role: 'v41.1 Lead', source: 'user' }, role: 'v41.1 Lead', creator: 'big' }))).toBe(true)
    expect(isTierLead({ group: 'Backend' }, sig({ identity: { role: 'Worker', source: 'automatic' }, fleetRole: 'chief', creator: 'big' }))).toBe(true)
    // Not gathered (no creator signal): read as the human's filing, as before 674.
    expect(isTierLead({ group: 'Lead' }, sig({ identity: { role: 'Consultant', source: 'automatic' } }))).toBe(true)
  })
})
