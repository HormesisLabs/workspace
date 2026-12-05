import { describe, it, expect } from 'vitest'
import type { GcAssignment, GcInteraction, GcPane, GcRun, GcSnapshot } from './agent-gc'
import {
  ARCHIVE_MAX_PER_PASS, chooseTier, evaluateAgentForArchive, evaluateShellForArchive, holdingSummary, planArchive, PRESSURE_IDLE_FLOOR_MS,
  supersession, tierAfter, type ArchiveShellPane, type ArchiveSignals, type ArchiveSnapshot,
} from './pane-archive'

const NOW = 1_800_000_000_000
const H = 3_600_000
const M = 60_000

function pane(id: string, o: Partial<GcPane> = {}): GcPane {
  const idleFor = 5 * H
  return {
    paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'claude', title: id, projectId: 'proj', group: null,
    state: 'idle', suspended: false, visible: false, pinned: false, conversationId: `conv-${id}`,
    lastAgentOutputAt: NOW - idleFor, lastHumanInputAt: 0, lastOutputAt: NOW - idleFor, ...o,
  }
}

const quiet: ArchiveSignals = { monitor: { active: false, evidence: [] } }

function snap(panes: GcPane[], o: {
  signals?: Record<string, ArchiveSignals>
  runs?: GcRun[]
  interactions?: GcInteraction[]
  assignments?: GcAssignment[]
  shells?: ArchiveShellPane[]
  obligationsUnavailable?: boolean
  interactionsUnavailable?: boolean
  resumable?: (p: GcPane) => boolean
} = {}): ArchiveSnapshot {
  const gc: GcSnapshot = {
    now: NOW, panes, runs: o.runs ?? [], interactions: o.interactions ?? [], assignments: o.assignments ?? [],
    obligationsUnavailable: o.obligationsUnavailable, interactionsUnavailable: o.interactionsUnavailable,
    isResumable: o.resumable ?? (() => true),
  }
  const signals = new Map<string, ArchiveSignals>()
  for (const p of panes) signals.set(p.paneId, { ...quiet, ...(o.signals?.[p.paneId] ?? {}) })
  for (const s of o.shells ?? []) signals.set(s.paneId, { ...(o.signals?.[s.paneId] ?? {}) })
  return { gc, signals, shells: o.shells ?? [], archived: [] }
}

const policy = { olderThanMs: 2 * H }
const codes = (s: ArchiveSnapshot, id: string, opts = policy) =>
  evaluateAgentForArchive(s, s.gc.panes.find((p) => p.paneId === id)!, opts).keeps.map((k) => k.code)

function shell(id: string, o: Partial<ArchiveShellPane> = {}): ArchiveShellPane {
  return { paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind: 'shell', title: id, projectId: 'proj', group: null, visible: false, lastOutputAt: NOW - 5 * H, lastHumanInputAt: 0, children: [], ...o }
}

describe('hard keeps', () => {
  it('an idle, quiet, resumable agent is eligible', () => {
    expect(codes(snap([pane('a')]), 'a')).toEqual([])
  })

  it.each([
    ['visible', pane('a', { visible: true }), {}],
    ['focused-tab', pane('a'), { focusedTab: true }],
    ['last-used-in-project', pane('a'), { lastUsedInProject: true }],
    ['human-input', pane('a', { lastHumanInputAt: NOW - 3 * H, lastAgentOutputAt: NOW - 4 * H }), {}],
    ['recent-human-input', pane('a'), { lastTypedAt: NOW - H }], // 516: two hours; 516 A: a keystroke in its tab
    ['live-state', pane('a', { state: 'working' }), {}],
    ['live-state', pane('a', { state: 'blocked' }), {}],
    ['live-state', pane('a', { state: 'awaiting' }), {}],
    ['monitor-or-loop', pane('a'), { monitor: { active: true, evidence: ['live child process: tail -f build.log'] } }],
    ['keep-alive', pane('a'), { keepAlive: { reason: 'watching deploy', at: NOW - H, by: 'agent' as const } }],
    ['pinned', pane('a', { pinned: true }), {}],
    ['not-resumable', pane('a', { conversationId: null }), {}],
  ] as Array<[string, GcPane, ArchiveSignals]>)('%s', (code, p, sig) => {
    expect(codes(snap([p], { signals: { a: sig } }), 'a')).toContain(code)
  })

  it('monitor evidence that was never gathered is a keep (fail closed)', () => {
    const s = snap([pane('a')])
    s.signals.set('a', {})
    const e = evaluateAgentForArchive(s, s.gc.panes[0], policy)
    expect(e.keeps).toEqual([{ code: 'monitor-or-loop', detail: expect.stringContaining('not gathered') }])
  })

  it('carries the monitor evidence into the reason', () => {
    const s = snap([pane('a')], { signals: { a: { monitor: { active: true, evidence: ['ScheduleWakeup due 07:42 (in 12m)'] } } } })
    expect(evaluateAgentForArchive(s, s.gc.panes[0], policy).keeps).toContainEqual({ code: 'monitor-or-loop', detail: 'ScheduleWakeup due 07:42 (in 12m)' })
  })

  it('an agent pane whose shell runs something beside (or after) the agent is shell-busy', () => {
    const s = snap([pane('a')], { signals: { a: { shellTasks: [{ pid: 9, command: 'node node_modules/.bin/vite' }] } } })
    expect(evaluateAgentForArchive(s, s.gc.panes[0], policy).keeps).toEqual([{ code: 'shell-busy', detail: 'shell running node node_modules/.bin/vite' }])
  })

  it('human input survives a restart: a zero PTY stamp with a recent keystroke in its tab still keeps (review 6; 516 A: typed, not opened)', () => {
    const s = snap([pane('a', { lastHumanInputAt: 0 })], { signals: { a: { lastTypedAt: NOW - H } } })
    expect(evaluateAgentForArchive(s, s.gc.panes[0], policy).keeps).toEqual([{ code: 'recent-human-input', detail: 'you typed here 1h ago' }])
    // …and past 24h it scores as a conversation the human wrote in.
    const old = snap([pane('a', { lastHumanInputAt: 0 }), pane('b')], { signals: { a: { lastTypedAt: NOW - 30 * H } } })
    const plan = planArchive(old, { tier: 1, olderThanMs: 2 * H })
    expect(plan.candidates.find((c) => c.paneId === 'a')!.reasons).toContain('+ unfinished conversation you wrote in')
    expect(plan.candidates.map((c) => c.paneId)).toEqual(['b', 'a'])
  })

  it('an expired keep-alive no longer keeps', () => {
    expect(codes(snap([pane('a')], { signals: { a: { keepAlive: { reason: 'x', until: NOW - 1, at: NOW - H, by: 'human' } } } }), 'a')).toEqual([])
  })

  it('a coordinator of an active run, and any pane that launched a still-running run', () => {
    const runs: GcRun[] = [{ runId: 'r1', graph: 'g', active: true, launchedBy: { paneId: 'lead' }, nodes: [{ nodeId: 'n', state: 'running', paneId: 'worker', undelivered: false }] }]
    const s = snap([pane('lead'), pane('worker')], { runs })
    expect(codes(s, 'lead')).toContain('coordinator')
    expect(codes(s, 'worker')).toContain('graph-node-open')
  })

  it('open work: an unanswered handoff, an obligation it owes, and an agent another agent waits on', () => {
    const interactions: GcInteraction[] = [{ id: 'i1', at: NOW - 3 * H, updatedAt: NOW - 3 * H, kind: 'delegation', status: 'delivered', source: { paneId: 'lead' }, target: { paneId: 'w' } }]
    const assignments: GcAssignment[] = [{ id: 'as1', state: 'active', leadPaneId: 'pm', next: { id: 'o1', ownerPaneId: 'owner', kind: 'review', state: 'open', capability: 'live' } }]
    const s = snap([pane('lead'), pane('w', { lastAgentOutputAt: NOW - 4 * H }), pane('pm'), pane('owner')], { interactions, assignments })
    expect(codes(s, 'w')).toContain('unanswered-handoff')
    expect(codes(s, 'lead')).toContain('waiting-on-others')
    expect(codes(s, 'owner')).toEqual(expect.arrayContaining(['open-obligation', 'waited-on']))
  })

  it('unreadable ledgers keep everything (fail closed)', () => {
    expect(codes(snap([pane('a')], { obligationsUnavailable: true }), 'a')).toContain('obligations-unavailable')
    expect(codes(snap([pane('a')], { interactionsUnavailable: true }), 'a')).toContain('interactions-unavailable')
  })

  it('shells: only an idle shell is eligible; a running process, unreadable tree or ssh is kept', () => {
    const s = snap([], {
      shells: [shell('idle'), shell('dev', { children: [{ pid: 9, command: 'npm run dev' }] }), shell('blind', { children: 'unreadable' }), shell('remote', { kind: 'ssh' })],
    })
    const keeps = (id: string) => evaluateShellForArchive(s, s.shells.find((x) => x.paneId === id)!, policy).keeps.map((k) => k.code)
    expect(keeps('idle')).toEqual([])
    expect(keeps('dev')).toEqual(['shell-busy'])
    expect(keeps('blind')).toEqual(['shell-busy'])
    expect(keeps('remote')).toContain('ssh-session')
  })

  it('a human archiving from the menu overrides idleness and visibility, never a draft, live work or a monitor', () => {
    const human = { olderThanMs: 0, rules: 'human' as const }
    expect(codes(snap([pane('a', { visible: true, lastAgentOutputAt: NOW - M, lastOutputAt: NOW - M })]), 'a', human)).toEqual([])
    expect(codes(snap([pane('a', { lastHumanInputAt: NOW - M, lastAgentOutputAt: NOW - H })]), 'a', human)).toEqual(['human-input'])
    expect(codes(snap([pane('a', { state: 'working' })]), 'a', human)).toContain('live-state')
    expect(codes(snap([pane('a')], { signals: { a: { monitor: { active: true, evidence: ['Monitor started'] } } } }), 'a', human)).toEqual(['monitor-or-loop'])
  })

  it('a human archiving a visible bare shell whose agent never started: nothing to lose, so no not-resumable (192)', () => {
    const human = { olderThanMs: 0, rules: 'human' as const }
    const s = snap([pane('a', { visible: true, conversationId: null })])
    expect(codes(s, 'a', human)).toEqual(['not-resumable'])
    s.gc.neverStarted = () => true
    expect(codes(s, 'a', human)).toEqual([])
  })

  it('an agent asking by id overrides only idleness', () => {
    const agent = { olderThanMs: 0, rules: 'agent' as const }
    expect(codes(snap([pane('a', { visible: true })]), 'a', agent)).toEqual(['visible'])
  })
})

describe('tiers', () => {
  it('tier 1 uses the setting; ≥80% of the cap drops the floor to 30m and archives only what is needed', () => {
    expect(chooseTier({ used: 100, max: 511, level: 'ok' }, 2 * H)).toEqual({ tier: 1, olderThanMs: 2 * H, limit: ARCHIVE_MAX_PER_PASS })
    const t2 = chooseTier({ used: 420, max: 511, level: 'high' }, 2 * H)
    expect(t2.tier).toBe(2)
    expect(t2.olderThanMs).toBe(PRESSURE_IDLE_FLOOR_MS)
    expect(t2.limit).toBe(Math.min(ARCHIVE_MAX_PER_PASS, 420 - Math.floor(511 * 0.7)))
    expect(tierAfter({ used: 511, max: 511, level: 'full' })).toBe(3)
    expect(tierAfter({ used: 420, max: 511, level: 'high' })).toBeNull()
  })

  it('recent activity is the only keep the pressure tier relaxes', () => {
    const p = pane('a', { lastAgentOutputAt: NOW - 45 * M, lastOutputAt: NOW - 45 * M })
    expect(planArchive(snap([p]), { tier: 1, olderThanMs: 2 * H }).candidates).toEqual([])
    expect(planArchive(snap([p]), { tier: 2, olderThanMs: PRESSURE_IDLE_FLOOR_MS }).candidates.map((c) => c.paneId)).toEqual(['a'])
  })

  it('hard keeps are never selected, even under pressure', () => {
    const panes = [
      pane('monitor'), pane('draft', { lastHumanInputAt: NOW - 3 * H, lastAgentOutputAt: NOW - 4 * H }), pane('kept'),
      pane('working', { state: 'working' }), pane('shown', { visible: true }), pane('free'),
    ]
    const s = snap(panes, { signals: { monitor: { monitor: { active: true, evidence: ['/loop mode'] } }, kept: { keepAlive: { reason: 'r', at: NOW, by: 'human' } } } })
    const plan = planArchive(s, { tier: 2, olderThanMs: PRESSURE_IDLE_FLOOR_MS, limit: 100 })
    expect(plan.candidates.map((c) => c.paneId)).toEqual(['free'])
    expect(plan.keeping.map((k) => k.paneId).sort()).toEqual(['draft', 'kept', 'monitor', 'shown', 'working'])
  })

  it('names what holds the terminals', () => {
    const s = snap([pane('w1', { state: 'working' }), pane('w2', { state: 'blocked' }), pane('m')], { signals: { m: { monitor: { active: true, evidence: ['Monitor'] } } } })
    expect(holdingSummary(planArchive(s, { tier: 2, olderThanMs: PRESSURE_IDLE_FLOOR_MS }))).toBe('Holding terminals: 2 working or asking, 1 monitors or loops')
  })

  it('caps an automatic pass and reports the rest as deferred', () => {
    const many = Array.from({ length: ARCHIVE_MAX_PER_PASS + 3 }, (_, i) => pane(`p${i}`))
    const plan = planArchive(snap(many), { tier: 1, olderThanMs: 2 * H })
    expect(plan.candidates).toHaveLength(ARCHIVE_MAX_PER_PASS)
    expect(plan.deferred).toHaveLength(3)
    expect(planArchive(snap(many), { tier: 1, olderThanMs: 2 * H, uncapped: true }).candidates).toHaveLength(ARCHIVE_MAX_PER_PASS + 3)
  })
})

describe('keep-score ordering', () => {
  const order = (s: ArchiveSnapshot) => planArchive(s, { tier: 1, olderThanMs: 2 * H, uncapped: true }).candidates.map((c) => c.paneId)

  it('longer idle goes first', () => {
    expect(order(snap([pane('recent', { lastAgentOutputAt: NOW - 3 * H, lastOutputAt: NOW - 3 * H }), pane('old', { lastAgentOutputAt: NOW - 30 * H, lastOutputAt: NOW - 30 * H })]))).toEqual(['old', 'recent'])
  })

  it('a final DELIVERED report, a finished run and supersession lower the score', () => {
    const runs: GcRun[] = [{ runId: 'r', graph: 'g', active: false, outcome: 'completed', nodes: [{ nodeId: 'n', state: 'passed', paneId: 'done', undelivered: false }] }]
    const s = snap([pane('plain'), pane('done'), pane('reported')], { runs, signals: { reported: { finalReport: true, delivered: true } } })
    expect(order(s)).toEqual(['reported', 'done', 'plain'])
  })

  it('a lead role, frequent use, recent selection and a conversation a human wrote in raise it', () => {
    const s = snap([
      pane('lead', { group: 'Lead' }),
      pane('used'),
      pane('seen'),
      pane('wrote', { lastHumanInputAt: NOW - 30 * H, lastAgentOutputAt: NOW - 5 * H }),
      pane('plain'),
    ], { signals: { used: { interactionCount: 12 }, seen: { lastVisibleAt: NOW - H } } })
    const o = order(s)
    expect(o[0]).toBe('plain')
    expect(o.at(-1)).toBe('lead')
    expect(o.indexOf('used')).toBeLessThan(o.indexOf('lead'))
  })

  it('a dormant project lowers the score', () => {
    const s = snap([pane('dormant', { projectId: 'old', lastAgentOutputAt: NOW - 4 * 24 * H, lastOutputAt: NOW - 4 * 24 * H }), pane('live', { projectId: 'hot', lastAgentOutputAt: NOW - 4 * 24 * H + H, lastOutputAt: NOW - 4 * 24 * H + H }), pane('hot2', { projectId: 'hot', lastAgentOutputAt: NOW - M, lastOutputAt: NOW - M })])
    const plan = planArchive(s, { tier: 1, olderThanMs: 2 * H })
    expect(plan.candidates[0].paneId).toBe('dormant')
    expect(plan.candidates[0].reasons.some((r) => r.startsWith('project idle'))).toBe(true)
  })

  it('supersession: a newer pane in the same project, group and role', () => {
    const s = snap([pane('old', { group: 'Backend' }), pane('new', { group: 'Backend', lastAgentOutputAt: NOW - 3 * H, lastOutputAt: NOW - 3 * H })], {
      signals: { old: { role: 'Reviewer' }, new: { role: 'Reviewer' } },
    })
    expect(supersession(s)).toEqual(new Map([['old', 'new']]))
  })
})

describe('preview reasons', () => {
  it('groups Will archive / Keeping with reasons and lists archived panes newest first', () => {
    const s = snap([pane('a', { lastAgentOutputAt: NOW - 26 * H, lastOutputAt: NOW - 26 * H }), pane('b', { state: 'working' })], { signals: { a: { finalReport: true, delivered: true } } })
    s.archived = [
      { paneId: 'x', tabId: 't', title: 'x', projectId: 'proj', group: null, kind: 'claude', archivedAt: NOW - 2 * H, reason: 'idle' },
      { paneId: 'y', tabId: 't', title: 'y', projectId: 'proj', group: null, kind: 'shell', archivedAt: NOW - H, reason: 'budget' },
    ]
    const plan = planArchive(s, { tier: 1, olderThanMs: 2 * H })
    expect(plan.candidates[0]).toMatchObject({ paneId: 'a', keeps: [] })
    expect(plan.candidates[0].reasons).toEqual(expect.arrayContaining(['idle 26h', 'last message was a final DELIVERED report, no follow-up']))
    expect(typeof plan.candidates[0].keepScore).toBe('number')
    expect(plan.keeping[0]).toMatchObject({ paneId: 'b', keeps: [{ code: 'live-state', detail: 'agent is working' }] })
    expect(plan.archivedRecently.map((a) => a.paneId)).toEqual(['y', 'x'])
    expect(plan.summary).toBe('Will archive 1 pane idle over 2h; keeping 1')
  })

  it('scopes to a project', () => {
    const s = snap([pane('a', { projectId: 'p1' }), pane('b', { projectId: 'p2' })])
    expect(planArchive(s, { tier: 1, olderThanMs: 2 * H, projectId: 'p2' }).candidates.map((c) => c.paneId)).toEqual(['b'])
  })
})

describe('memory pressure (founder 20 Sep: 88 agents live, 145 idle > 24 h, swap full)', () => {
  const typedYesterday = () => pane('typed', { lastHumanInputAt: NOW - 20 * H, lastAgentOutputAt: NOW - 20 * H, lastOutputAt: NOW - 20 * H })

  it('516: typed in 20 h ago no longer holds a pane, pressure or not (the window is two hours everywhere)', () => {
    const e = evaluateAgentForArchive(snap([typedYesterday()]), typedYesterday(), { olderThanMs: 2 * H })
    expect(e.keeps.map((k) => k.code)).not.toContain('recent-human-input')
  })

  it('under memory pressure that keep yields, so the pane can sleep', () => {
    const e = evaluateAgentForArchive(snap([typedYesterday()]), typedYesterday(), { olderThanMs: 2 * H, memoryPressure: true })
    expect(e.keeps.map((k) => k.code)).not.toContain("recent-human-input")
    expect(e.keeps, `kept for: ${e.keeps.map((k) => k.code).join(', ')}`).toEqual([])
  })

  it('a memory-pressure plan (tier 2) picks up the same typed-in pane; one touched half an hour ago is never taken', () => {
    const panes = [
      typedYesterday(),
      pane('typed-recently', { lastHumanInputAt: NOW - 30 * M, lastAgentOutputAt: NOW - 30 * M, lastOutputAt: NOW - 30 * M }),
      pane('old', { lastAgentOutputAt: NOW - 40 * H, lastOutputAt: NOW - 40 * H }),
    ]
    const s = snap(panes)
    const normal = planArchive(s, { tier: 1, olderThanMs: 2 * H })
    const pressed = planArchive(s, { tier: 2, olderThanMs: PRESSURE_IDLE_FLOOR_MS, memoryPressure: true })
    // 516: the 20 h-old input no longer holds 'typed' in a normal plan either.
    expect(normal.candidates.map((c) => c.paneId)).toEqual(['old', 'typed'])
    expect(pressed.candidates.map((c) => c.paneId)).toEqual(['old', 'typed'])
    // Still idle-ordered, and a pane touched half an hour ago is never taken.
    expect(pressed.candidates.map((c) => c.paneId)).not.toContain('typed-recently')
  })

  it('hard keeps still hold under memory pressure (a pane on screen is never slept)', () => {
    const p = typedYesterday()
    const e = evaluateAgentForArchive(snap([p], { signals: { typed: { ...quiet, focusedTab: true } } }), p, { olderThanMs: 2 * H, memoryPressure: true })
    expect(e.keeps.map((k) => k.code)).toContain('focused-tab')
  })
})

describe('the idle default (founder 21 Sep: "sleep is too patient")', () => {
  it('is 45 minutes — short enough that an idle fleet sleeps before the host does', async () => {
    const { ARCHIVE_IDLE_MINUTES_DEFAULT, clampArchiveIdleMinutes } = await import('./settings')
    expect(ARCHIVE_IDLE_MINUTES_DEFAULT).toBe(45)
    expect(clampArchiveIdleMinutes(undefined)).toBe(45)
    // A pane idle for an hour is now eligible where it used to be kept for two.
    const p = pane('hour-idle', { lastAgentOutputAt: NOW - 1 * H, lastOutputAt: NOW - 1 * H })
    const e = evaluateAgentForArchive(snap([p]), p, { olderThanMs: ARCHIVE_IDLE_MINUTES_DEFAULT * M })
    expect(e.keeps).toEqual([])
  })
})

// 191 verification (Codex): human demand yielded `unstaged-work` whoever owned
// it, so spawning an agent could evict a pane holding its OWN unsaved edit.
describe('human demand and uncommitted work', () => {
  const dirty = (sharers: number, p: GcPane = pane('p'), o: Parameters<typeof snap>[1] = {}) => {
    const s = snap([p], { signals: { p: quiet }, ...o })
    s.gc.hasUnstagedWork = () => true
    s.gc.unstagedWorkSharers = () => sharers
    return s
  }
  const codes = (s: ArchiveSnapshot, rules: 'policy' | 'demand') =>
    evaluateAgentForArchive(s, s.gc.panes[0], { olderThanMs: 60_000, rules }).keeps.map((k) => k.code)

  it('a pane that alone owns uncommitted work keeps it under policy AND under demand (verifier fixture)', () => {
    expect(codes(dirty(1), 'policy')).toContain('unstaged-work')
    expect(codes(dirty(1), 'demand')).toContain('unstaged-work')
  })

  it('owned dirt still holds when demand overrode the cheaper keep that hid it from agent-gc', () => {
    // A handoff excludes the pane first, so agent-gc never asked about dirt;
    // demand yields the handoff — the dirt must then be asked for, and hold.
    const s = dirty(1, pane('p'), { interactions: [{ id: 'i1', at: NOW - H, updatedAt: NOW - H, kind: 'review', status: 'delivered', source: { paneId: 'lead', title: 'lead' }, target: { paneId: 'p', title: 'p' } } as GcInteraction] })
    expect(codes(s, 'policy')).toContain('unanswered-handoff')
    expect(codes(s, 'demand')).toEqual(['unstaged-work'])
  })

  it('dirt in a SHARED tree is yielded under demand — it is not evidence against this pane', () => {
    // Active inside agent-gc's 2 h shared-dirt hold, so the background still
    // keeps it: only the demand rule may yield it.
    const recent = pane('p', { lastAgentOutputAt: NOW - H, lastOutputAt: NOW - H })
    expect(codes(dirty(244, recent), 'policy')).toEqual(['unstaged-work'])
    expect(codes(dirty(244, recent), 'demand')).toEqual([])
  })
})

// 257: the live-agent budget suspends (resumable) under its own rules. A tab merely opened or typed into
// yesterday no longer holds an idle pane awake at 60/60; a draft, a monitor, a keep-alive, the screen and owed
// work still do. A coordinator waiting on other agents resumes on their answer, so the budget may suspend it.
describe('257 · the budget suspension rules', () => {
  const suspend = { olderThanMs: 5 * M, rules: 'suspend' as const }
  it('a tab touched 7 h ago (older than its last output) is suspendable by the budget and, since 516, by the GC policy', () => {
    const s = snap([pane('a', { lastHumanInputAt: NOW - 7 * H })])
    expect(codes(s, 'a')).toEqual([])
    expect(codes(s, 'a', suspend)).toEqual([])
  })
  it('the budget still keeps input inside 2 h, a draft, a monitor, a keep-alive and the screen', () => {
    const s = snap([
      pane('recent', { lastHumanInputAt: NOW - 30 * M, lastAgentOutputAt: NOW - H, lastOutputAt: NOW - H }),
      pane('draft', { lastHumanInputAt: NOW - 3 * H, lastAgentOutputAt: NOW - 4 * H, lastOutputAt: NOW - 4 * H }),
      pane('mon'), pane('alive'), pane('seen', { visible: true }),
    ], { signals: {
      mon: { monitor: { active: true, evidence: ['Monitor tail -f'] } },
      alive: { keepAlive: { reason: 'watching', at: NOW - H, by: 'agent' } },
    } })
    expect(codes(s, 'recent', suspend)).toContain('recent-human-input')
    expect(codes(s, 'draft', suspend)).toContain('human-input')
    expect(codes(s, 'mon', suspend)).toContain('monitor-or-loop')
    expect(codes(s, 'alive', suspend)).toContain('keep-alive')
    expect(codes(s, 'seen', suspend)).toContain('visible')
  })
  it('724: an agent waiting on others holds against the budget too, as owed work does', () => {
    const interactions: GcInteraction[] = [{ id: 'i1', at: NOW - 3 * H, updatedAt: NOW - 3 * H, kind: 'delegation', status: 'delivered', source: { paneId: 'lead' }, target: { paneId: 'w' } }]
    const s = snap([pane('lead'), pane('w', { lastAgentOutputAt: NOW - 4 * H })], { interactions })
    expect(codes(s, 'lead')).toContain('waiting-on-others')
    expect(codes(s, 'lead', suspend)).toContain('waiting-on-others')
    expect(codes(s, 'w', suspend)).toContain('unanswered-handoff')
  })
})

describe('571: a pane with no conversation has nothing to lose', () => {
  const blank = (o: Partial<GcPane> = {}) => pane('blank', { conversationId: null, ...o })
  const handoff = { id: 'i1', kind: 'delegation', status: 'delivered', at: NOW - 56 * H, updatedAt: NOW - 56 * H, closed: undefined, source: { sessionId: 's-lead', paneId: 'lead', title: 'Lead' }, target: { sessionId: 's-blank', paneId: 'blank' } } as unknown as GcInteraction
  const build = (over: { neverStarted?: boolean; spawnedBy?: string; panes?: GcPane[]; draft?: boolean; pendingMessages?: number } = {}) => {
    const s = snap(over.panes ?? [blank({ ...(over.draft ? { draft: true } : {}) }), pane('lead'), pane('other')], { interactions: [handoff], signals: { blank: { spawnedByPaneId: over.spawnedBy ?? 'lead', pendingMessages: over.pendingMessages } } })
    s.gc.noConversation = (p) => p.paneId === 'blank' && (over.neverStarted ?? true)
    return s
  }
  const keepsFor = (s: ArchiveSnapshot, callerSessionId: string | null, rules: 'agent' | 'human' = 'agent') =>
    evaluateAgentForArchive(s, s.gc.panes[0], { olderThanMs: 0, rules, callerSessionId }).keeps.map((k) => k.code)

  it('its lead archives it despite an old open hand-off (Roboshop, Codex pane stuck 56 h on its picker)', () => {
    expect(keepsFor(build(), 's-lead')).toEqual([])
  })

  it('the brief still waiting in it yields too: its sender is told it was not delivered', () => {
    expect(keepsFor(build({ pendingMessages: 1 }), 's-lead')).toEqual([])
  })

  it('a stranger cannot: the hand-off still holds for an agent that neither spawned it nor delegated to it', () => {
    expect(keepsFor(build({ spawnedBy: 'other' }), 's-stranger')).toContain('unanswered-handoff')
  })

  it('the human can, from the menu', () => {
    expect(keepsFor(build({ spawnedBy: 'other' }), null, 'human')).toEqual([])
  })

  it('a pane that had a conversation is untouched by this', () => {
    expect(keepsFor(build({ neverStarted: false }), 's-lead')).toContain('unanswered-handoff')
  })

  it('a draft in its composer still holds', () => {
    expect(keepsFor(build({ draft: true }), 's-lead')).toContain('human-input')
  })

  it('no automatic pass gets this: the policy GC still keeps it', () => {
    const s = build()
    expect(evaluateAgentForArchive(s, s.gc.panes[0], { olderThanMs: 0 }).keeps.map((k) => k.code)).toContain('unanswered-handoff')
  })

  it('an unresumable pane with no conversation yields to the ask, and only to the ask', () => {
    const s = build()
    s.gc.interactions = []
    s.gc.isResumable = () => false
    expect(keepsFor(s, 's-lead')).toEqual([])
    expect(evaluateAgentForArchive(s, s.gc.panes[0], { olderThanMs: 0 }).keeps.map((k) => k.code)).toContain('not-resumable')
  })
})
