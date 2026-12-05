/** 645 · agents hidden that shouldn't be (founder, 17 Nov: "We're also still hiding agents that shouldn't be hidden I
 *  think?"). Measured on release338's fleet (tmp/next191/645-hidden-agents/FINDINGS.md): sleep never hid anyone; the
 *  Archived tier did, 24 h after a pane fell asleep. It took every lead but each project's main one (335), the live release
 *  integrator, standing Fable consultants filed under Lead, and the old Morning Card perma pane. Leads, permanent agents,
 *  an open lane's reviewer or integrator and a pane whose card waits on the founder now sleep but are never hidden, and
 *  those already hidden come back out. Separately, no automatic pass puts a pane back to sleep within WAKE_GRACE_MS of
 *  the wake (BirdBite's standing Codex reviewer: archived 10-30 s after each verdict, woken by the next delivery). */
import { describe, expect, it } from 'vitest'
import type { GcLane, GcPane, GcSnapshot } from './agent-gc'
import { evaluateAgentForArchive, planArchiveTier, tierProtection, BUDGET_WAKE_GRACE_MS, WAKE_GRACE_MS, type ArchiveRules, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'

const NOW = 1_800_000_000_000, M = 60_000, H = 60 * M, D = 24 * H, TIER = 24 * H

const asleep = (id: string, ago: number, group: string | null, o: Partial<GcPane> = {}): GcPane => ({
  paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'birdbite', group,
  state: 'idle', suspended: true, archived: true, visible: false, pinned: false, conversationId: `conv-${id}`,
  lastAgentOutputAt: NOW - ago, lastHumanInputAt: 0, lastOutputAt: NOW - ago, ...o,
})
const live = (id: string, ago: number, group: string | null, o: Partial<GcPane> = {}): GcPane => asleep(id, ago, group, { archived: false, suspended: false, ...o })
const who = (name: string, role: string, source: 'user' | 'automatic' = 'automatic'): ArchiveSignals => ({ role, identity: { name: `${name} — ${role}`, role, source } })

function snap(panes: GcPane[], o: { signals?: Record<string, ArchiveSignals>; lanes?: GcLane[]; doneLanes?: GcLane[] } = {}): ArchiveSnapshot {
  const gc: GcSnapshot = { now: NOW, panes, runs: [], interactions: [], assignments: [], lanes: o.lanes ?? [], doneLanes: o.doneLanes ?? [], isResumable: () => true }
  const signals = new Map<string, ArchiveSignals>()
  for (const p of panes) signals.set(p.paneId, { monitor: { active: false, evidence: [] }, workedAt: p.lastAgentOutputAt, ...(o.signals?.[p.paneId] ?? {}) })
  return { gc, signals, shells: [], archived: [] }
}
const lane = (id: string, state: string, cast: Partial<GcLane>): GcLane => ({ id, state, ownerPaneId: 'builder', reviewerPaneId: 'pending:reviewer', integratorPaneId: null, leadPaneId: 'pm', updatedAt: NOW - 3 * D, ...cast })

/** BirdBite and Workspace on 17 Nov, as release338 left them (FINDINGS.md table): the agent is the main lead, live. */
const FOUNDER = () => snap([
  live('will', 10 * M, 'Lead'),
  asleep('ada-v41', 9 * D, 'Lead'), asleep('grace-mail', 10 * D, 'Lead'), asleep('ravi-standing', 5 * D, 'Lead'),
  asleep('norah-integrator', 25 * H, 'Testing'), asleep('quill-reviewer', 30 * H, 'Testing'), asleep('cross-reviewer', 30 * H, 'Testing'),
  asleep('morning-card', 2 * D, 'Ops'), asleep('carded', 2 * D, 'Research'),
  // Controls: still tiered.
  asleep('timo-consultant', 5 * D, 'Research'), asleep('hand-lead', 3 * D, 'Lead'), asleep('pair', 3 * D, 'Lead'), asleep('shipped-integrator', 3 * D, 'Testing'),
], {
  signals: {
    will: who('Will G.', 'Launch Lead', 'user'),
    'ada-v41': who('Ada Y. (2)', 'v41.1 Lead', 'user'), 'grace-mail': who('Grace Z. (2)', 'Mail client lead (Fable)', 'user'),
    'ravi-standing': who('Ravi X. (2)', 'Standing Fable consultant'),
    'norah-integrator': who('Norah D. (2)', 'Integrator'), 'quill-reviewer': who('Quill C. (2)', 'Reviewer'), 'cross-reviewer': who('Mila J. (2)', 'Re-reviewer (Fable 5.2)'),
    'morning-card': { ...who('BirdBite Morning Card', 'Owner'), perma: { id: 'birdbite-morning-card', lifecycle: 'on-demand', displayName: 'BirdBite Morning Card' } },
    carded: { ...who('Nora L. (2)', 'Funding researcher'), decisionPending: 'a judge card or Needs-you item of its own waits on the founder' },
    'timo-consultant': { ...who('Timo T. (2)', 'Fable consultant: priorities + subscription'), finalReport: true, delivered: true },
    'hand-lead': who('Omar G. (3)', 'Lead', 'user'),
    pair: who('Hana Z.', 'Codex pair'),
    'shipped-integrator': who('Isaac L. (2)', 'Integrator'),
  },
  lanes: [
    lane('release338-integration', 'passed', { integratorPaneId: 'norah-integrator', reviewerPaneId: 'other' }),
    lane('auto/queue-qa', 'passed', { reviewerPaneId: 'quill-reviewer', additionalReviewerPaneId: 'cross-reviewer' }),
  ],
  doneLanes: [lane('acc-10', 'shipped', { integratorPaneId: 'shipped-integrator' })],
})

const plan = (s: ArchiveSnapshot, tiered: string[] = [], byHand: string[] = []) => planArchiveTier(s, {
  olderThanMs: TIER, paneIds: new Set(s.gc.panes.filter((p) => p.archived && !tiered.includes(p.paneId)).map((p) => p.paneId)), tiered: new Set(tiered), byHand: new Set(byHand),
})

describe('645 · the Archived tier never hides leads, permanent agents, an open lane\'s reviewer or integrator, or a pane a card waits on', () => {
  it("release338's fleet: only the delivered consultant, the lead he archived by hand, the Codex pair and a shipped lane's integrator are hidden", () => {
    const p = plan(FOUNDER(), [], ['hand-lead'])
    expect(p.promote.map((e) => e.paneId).sort()).toEqual(['hand-lead', 'pair', 'shipped-integrator', 'timo-consultant'])
    const kept = Object.fromEntries(p.keeping.map((e) => [e.paneId, e.keeps.map((k) => k.code)]))
    expect(kept['ada-v41']).toContain('lead')
    expect(kept['grace-mail']).toContain('lead')
    expect(kept['ravi-standing']).toContain('lead')
    expect(kept['norah-integrator']).toContain('lane-party')
    expect(kept['quill-reviewer']).toContain('lane-party')
    expect(kept['cross-reviewer']).toContain('lane-party')
    expect(kept['morning-card']).toContain('perma-agent')
    expect(kept.carded).toContain('needs-you')
  })

  it('the panes it already hid come back out (still asleep); the hand-archived lead and the delivered consultant stay hidden', () => {
    const all = FOUNDER().gc.panes.filter((x) => x.archived).map((x) => x.paneId)
    const p = plan(FOUNDER(), all, ['hand-lead'])
    expect(p.release.map((e) => e.paneId).sort()).toEqual(['ada-v41', 'carded', 'norah-integrator', 'cross-reviewer', 'grace-mail', 'morning-card', 'quill-reviewer', 'ravi-standing'].sort())
    expect(p.promote).toEqual([])
  })

  it('the integrator leaves the protection once its lane closes; a reviewer waiting on nothing is still kept while the lane is open', () => {
    const s = FOUNDER()
    s.gc.doneLanes = [...s.gc.doneLanes!, { ...s.gc.lanes![0], state: 'shipped' }]
    s.gc.lanes = s.gc.lanes!.slice(1)
    expect(plan(s).promote.map((e) => e.paneId)).toContain('norah-integrator')
    const reviewer = s.gc.panes.find((x) => x.paneId === 'quill-reviewer')!
    expect(tierProtection(s, reviewer, s.signals.get('quill-reviewer')).map((k) => k.detail)[0]).toMatch(/^reviewer of lane auto\/queue-qa \(passed\)/)
  })

  it('a lead or permanent agent archived by hand may be hidden; work a card or a lane still holds is never yielded to the hand', () => {
    const s = FOUNDER()
    const ids = ['ada-v41', 'morning-card', 'norah-integrator', 'carded']
    const p = plan(s, [], ids)
    const promoted = p.promote.map((e) => e.paneId)
    expect(promoted).toEqual(expect.arrayContaining(['ada-v41', 'morning-card']))
    expect(promoted).not.toContain('norah-integrator')
    expect(promoted).not.toContain('carded')
  })
})

describe('645 r2 (review) · a pane pinned on Home is never hidden; unreadable visibility evidence hides nothing new', () => {
  it('a "Keep visible" (or Inspector-pinned) pane stays out of the tier, by hand or not, and comes back out if it was hidden', () => {
    const s = FOUNDER()
    s.signals.get('timo-consultant')!.mapPinned = true
    s.signals.get('hand-lead')!.mapPinned = true
    const p = plan(s, [], ['hand-lead'])
    expect(p.promote.map((e) => e.paneId).sort()).toEqual(['pair', 'shipped-integrator'])
    expect(p.keeping.find((e) => e.paneId === 'timo-consultant')!.keeps.map((k) => k.code)).toContain('pinned')
    const tiered = plan(s, ['timo-consultant', 'pair'])
    expect(tiered.release.map((e) => e.paneId)).toContain('timo-consultant')
    expect(tiered.release.map((e) => e.paneId)).not.toContain('pair')
  })

  it("while pins or cards cannot be read, nothing new is hidden, and nothing hidden is released for that reason", () => {
    const s = FOUNDER()
    s.visibilityUnverified = "Home's pins not reported yet this run; nothing is hidden until they are"
    const p = plan(s, ['pair'], ['hand-lead'])
    expect(p.promote).toEqual([])
    expect(p.keeping.find((e) => e.paneId === 'timo-consultant')!.keeps.map((k) => k.code)).toEqual(['visibility-unverified'])
    expect(p.release.map((e) => e.paneId)).not.toContain('pair')
  })
})

describe('645 · no automatic pass re-archives a pane within WAKE_GRACE_MS of a wake', () => {
  // e3f8be45 (Quill C. (2), BirdBite's standing Codex reviewer): woken by a delivery, verdict in 3 min, idle.
  const woken = (agoMs: number) => {
    const s = snap([live('quill', 2 * H, 'Testing', { kind: 'codex', lastAgentOutputAt: NOW - 2 * M, lastOutputAt: NOW - 2 * M })], {
      signals: { quill: { ...who('Quill C. (2)', 'Reviewer'), wokeAt: NOW - agoMs } },
    })
    return { s, pane: s.gc.panes[0] }
  }
  const keeps = (rules: ArchiveRules, agoMs: number, o: { caller?: string; wakeYields?: boolean } = {}) => {
    const { s, pane } = woken(agoMs)
    return evaluateAgentForArchive(s, pane, { olderThanMs: 0, rules, callerSessionId: o.caller, wakeYields: o.wakeYields }).keeps.map((k) => k.code)
  }

  it('the budget (suspend, slot), the timer (policy) and the harness archiving by id (agent, no caller) all keep it', () => {
    for (const rules of ['suspend', 'slot', 'policy', 'agent'] as const) expect(keeps(rules, 3 * M), rules).toContain('recent-wake')
  })

  it('the grace ends at WAKE_GRACE_MS; 724: the budget\'s own rules wait BUDGET_WAKE_GRACE_MS', () => {
    expect(keeps('policy', WAKE_GRACE_MS - 1)).toContain('recent-wake')
    expect(keeps('policy', WAKE_GRACE_MS)).not.toContain('recent-wake')
    expect(keeps('suspend', BUDGET_WAKE_GRACE_MS - 1)).toContain('recent-wake')
    expect(keeps('suspend', BUDGET_WAKE_GRACE_MS)).toEqual([])
  })

  it('the human, an agent naming it, a human waiting for a slot (demand) and memory red are not held by it', () => {
    expect(keeps('human', 3 * M)).not.toContain('recent-wake')
    expect(keeps('agent', 3 * M, { caller: 's-somebody' })).not.toContain('recent-wake')
    expect(keeps('demand', 3 * M)).not.toContain('recent-wake')
    expect(keeps('suspend', 3 * M, { wakeYields: true })).toEqual([])
  })

  it('a pane archived again needs no grace (it is not live), and an archive lists what its rules set aside', () => {
    const { s } = woken(3 * M)
    const pane = { ...s.gc.panes[0], archived: true, suspended: true }
    expect(evaluateAgentForArchive(s, pane, { olderThanMs: 0, rules: 'suspend' }).keeps.map((k) => k.code)).not.toContain('recent-wake')
    s.signals.get('quill')!.lastUsedInProject = true
    const e = evaluateAgentForArchive(s, { ...s.gc.panes[0] }, { olderThanMs: 0, rules: 'slot', wakeYields: true })
    expect(e.keeps).toEqual([])
    expect(e.yielded).toEqual(['last-used-in-project'])
  })
})
