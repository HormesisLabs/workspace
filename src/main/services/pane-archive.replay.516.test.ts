// 516 proof: the founder's dry run of 27 Oct 06:20 (60 live panes, 0 eligible at tier 1 / 45 min), replayed as a
// synthetic fixture with the same keep mix (titles dropped). Each row is [id, kind, state, idle minutes, what kept it].
// Base: 0 eligible. After 516: the finished, idle panes are eligible; every working, asking, drafting, monitoring,
// undelivered-to, kept-alive, permanent or on-screen pane is still kept.
// The five unstaged-work holds were untracked notes, which no longer count (proven on real git in
// pane-own-edits.untracked.516), so here the tree predicate answers clean for them.
import { describe, expect, it } from 'vitest'
import type { GcInteraction, GcLane, GcPane } from './agent-gc'
import { evaluateAgentForArchive, evaluationContext, type ArchiveSignals, type ArchiveSnapshot } from './pane-archive'

type Keys = { typedMin?: number; monitor?: 'child' | 'unchecked' | 'missing'; pending?: number; untrackedNote?: 1 } & Record<string, number | string | undefined>
type Row = [string, 'claude' | 'codex', string, number, Keys]
const ROWS: Row[] = [["p00","claude","idle",655,{"last-used-in-project":1,"perma-agent":1}],["p01","claude","idle",655,{"open-lane":1,"typedMin":1327,"pending":2}],["p02","claude","idle",655,{"open-lane":1,"unanswered-handoff":1,"pending":6,"waited-on":1}],["p03","claude","awaiting",385,{"live-state":1,"waiting-on-others":1,"perma-agent":1,"typedMin":600}],["p04","claude","idle",0,{"visible":1,"human-input":1,"recent-activity":1,"open-lane":1,"waiting-on-others":1,"typedMin":0,"monitor":"unchecked"}],["p05","claude","idle",655,{"pending":3}],["p06","claude","idle",0,{"recent-activity":1,"open-lane":1,"waiting-on-others":1,"typedMin":14,"monitor":"unchecked"}],["p07","claude","monitoring",1,{"live-state":1,"recent-activity":1,"open-lane":1,"unanswered-handoff":1,"waiting-on-others":1,"typedMin":6,"monitor":"child"}],["p08","codex","idle",4,{"recent-activity":1,"monitor":"unchecked"}],["p09","codex","working",0,{"live-state":1,"recent-activity":1,"unanswered-handoff":1,"monitor":"child","waited-on":1}],["p10","codex","idle",624,{"open-lane":1}],["p11","claude","idle",654,{"unanswered-handoff":1,"pending":9,"waited-on":1}],["p12","codex","unknown",1177,{"live-state":1,"unanswered-handoff":1,"waited-on":1}],["p13","codex","idle",765,{"untrackedNote":1,"typedMin":1386}],["p14","claude","idle",654,{"typedMin":1407}],["p15","claude","idle",12,{"recent-activity":1,"monitor":"unchecked"}],["p16","claude","monitoring",4,{"live-state":1,"recent-activity":1,"typedMin":56,"monitor":"child"}],["p17","claude","idle",12,{"recent-activity":1,"typedMin":1392,"monitor":"unchecked"}],["p18","claude","idle",45,{"waiting-on-others":1,"typedMin":627}],["p19","codex","idle",802,{"keep-alive":1}],["p20","codex","idle",3,{"recent-activity":1,"monitor":"unchecked"}],["p21","codex","awaiting",297,{"live-state":1,"unanswered-handoff":1,"typedMin":1361,"waited-on":1}],["p22","codex","idle",1165,{"untrackedNote":1,"typedMin":1360}],["p23","codex","idle",1177,{"typedMin":1252}],["p24","codex","idle",878,{"typedMin":1252}],["p25","claude","idle",654,{"typedMin":1213}],["p26","codex","idle",590,{"typedMin":645}],["p27","codex","idle",678,{"typedMin":1172}],["p28","codex","idle",657,{"human-input":1,"typedMin":656}],["p29","codex","idle",1111,{"typedMin":1126}],["p30","claude","idle",368,{"not-resumable":1,"typedMin":1118,"monitor":"missing","pending":3}],["p31","codex","idle",727,{"typedMin":733}],["p32","claude","idle",370,{"not-resumable":1,"last-used-in-project":1,"typedMin":730,"monitor":"missing","pending":2}],["p33","codex","idle",9,{"recent-activity":1,"unanswered-handoff":1,"typedMin":657,"monitor":"unchecked"}],["p34","claude","idle",10,{"recent-activity":1,"typedMin":646,"monitor":"unchecked"}],["p35","claude","idle",68,{"open-lane":1,"typedMin":646}],["p36","claude","monitoring",4,{"live-state":1,"recent-activity":1,"typedMin":646,"monitor":"child"}],["p37","claude","idle",376,{"untrackedNote":1,"typedMin":646}],["p38","codex","idle",10,{"recent-activity":1,"typedMin":643,"monitor":"unchecked"}],["p39","codex","idle",638,{"typedMin":643}],["p40","claude","idle",67,{"typedMin":642}],["p41","claude","idle",366,{"untrackedNote":1,"typedMin":636}],["p42","claude","idle",365,{"typedMin":635}],["p43","codex","idle",20,{"recent-activity":1,"typedMin":633,"monitor":"unchecked"}],["p44","claude","idle",386,{"typedMin":626}],["p45","claude","monitoring",5,{"live-state":1,"recent-activity":1,"typedMin":623,"monitor":"child"}],["p46","claude","idle",18,{"recent-activity":1,"typedMin":618,"monitor":"unchecked"}],["p47","claude","idle",221,{"untrackedNote":1,"typedMin":604}],["p48","claude","idle",362,{"typedMin":602}],["p49","claude","idle",359,{"typedMin":599}],["p50","claude","idle",377,{"last-used-in-project":1,"typedMin":599}],["p51","claude","idle",17,{"recent-activity":1,"typedMin":588,"monitor":"unchecked"}],["p52","claude","working",0,{"live-state":1,"recent-activity":1,"typedMin":584,"monitor":"child"}],["p53","claude","working",0,{"caller":1,"live-state":1,"recent-activity":1,"unanswered-handoff":1,"typedMin":578,"monitor":"unchecked","waited-on":1}],["p54","claude","idle",18,{"recent-activity":1,"typedMin":552,"monitor":"unchecked"}],["p55","claude","idle",7,{"recent-activity":1,"typedMin":429,"monitor":"unchecked"}],["p56","claude","monitoring",7,{"live-state":1,"recent-activity":1,"last-used-in-project":1,"typedMin":296,"monitor":"child"}],["p57","claude","working",0,{"live-state":1,"recent-activity":1,"open-lane":1,"unanswered-handoff":1,"typedMin":40,"monitor":"unchecked","waited-on":1}],["p58","claude","working",0,{"live-state":1,"recent-activity":1,"open-lane":1,"unanswered-handoff":1,"typedMin":32,"monitor":"child","waited-on":1}],["p59","claude","idle",4,{"recent-activity":1,"focused-tab":1,"last-used-in-project":1,"typedMin":5,"monitor":"unchecked"}]]

const NOW = 1_800_000_000_000
const M = 60_000

function replay(): { snap: ArchiveSnapshot; caller: string | null } {
  const panes: GcPane[] = []
  const signals = new Map<string, ArchiveSignals>()
  const lanes: GcLane[] = []
  const interactions: GcInteraction[] = []
  let caller: string | null = null
  // The other side of hand-offs: a working helper (so a wait on it is live, and its hand-offs are open).
  panes.push({ paneId: 'helper', sessionId: 's-helper', tabId: 't-helper', kind: 'claude', title: 'helper', projectId: 'proj', group: null,
    state: 'working', suspended: false, visible: false, pinned: false, conversationId: 'c-helper', lastAgentOutputAt: NOW, lastHumanInputAt: 0, lastOutputAt: NOW })
  for (const [id, kind, state, idleMin, k] of ROWS) {
    panes.push({
      paneId: id, sessionId: `s-${id}`, tabId: `t-${id}`, kind, title: id, projectId: 'proj', group: null,
      state: state as GcPane['state'], suspended: false, visible: !!k.visible, pinned: false,
      conversationId: k['not-resumable'] ? null : `c-${id}`, ...(k['human-input'] ? { draft: true } : {}),
      lastAgentOutputAt: NOW - idleMin * M, lastHumanInputAt: 0, lastOutputAt: NOW - idleMin * M,
    })
    const sig: ArchiveSignals = {
      monitor: k.monitor === 'child' ? { active: true, evidence: ['live child process'] }
        : k.monitor === 'missing' ? { active: true, evidence: ['transcript not found; cannot prove no schedule'] }
        : k.monitor === 'unchecked' ? undefined : { active: false, evidence: [] },
      ...(k.typedMin !== undefined ? { lastInteractionAt: NOW - k.typedMin * M } : {}),
      ...(k.pending ? { pendingMessages: k.pending } : {}),
      ...(k['keep-alive'] ? { keepAlive: { reason: 'kept alive', at: NOW - 60 * M, by: 'agent' as const } } : {}),
      ...(k['perma-agent'] ? { perma: { id: 'perma', lifecycle: 'always-on' as const, displayName: 'Perma' } } : {}),
      ...(k['last-used-in-project'] ? { lastUsedInProject: true } : {}),
      ...(k['focused-tab'] ? { focusedTab: true } : {}),
    }
    signals.set(id, sig)
    if (k['open-lane']) lanes.push({ id: `L-${id}`, state: 'working', ownerPaneId: id, reviewerPaneId: 'helper', integratorPaneId: null, leadPaneId: null })
    if (k['unanswered-handoff'] || k['waited-on']) interactions.push({ id: `in-${id}`, at: NOW - 30 * M, updatedAt: NOW, kind: 'delegation', status: 'delivered', source: { paneId: 'helper', sessionId: 's-helper' }, target: { paneId: id, sessionId: `s-${id}` } })
    if (k['waiting-on-others']) interactions.push({ id: `out-${id}`, at: NOW - 30 * M, updatedAt: NOW - 30 * M, kind: 'delegation', status: 'delivered', source: { paneId: id, sessionId: `s-${id}` }, target: { paneId: 'helper', sessionId: 's-helper' } })
    if (k.caller) caller = `s-${id}`
  }
  signals.set('helper', { monitor: { active: false, evidence: [] } })
  return { snap: { gc: { now: NOW, panes, runs: [], interactions, assignments: [], lanes, isResumable: () => true, hasUnstagedWork: () => false }, signals, shells: [], archived: [] }, caller }
}

describe('516 proof: the 06:20 dry run, replayed', () => {
  const { snap, caller } = replay()
  const ctx = evaluationContext(snap)
  const evals = ROWS.map(([id, , , idleMin, k]) => ({ id, idleMin, k, e: evaluateAgentForArchive(snap, snap.gc.panes.find((p) => p.paneId === id)!, { olderThanMs: 45 * M, callerSessionId: caller }, ctx) }))
  const eligible = evals.filter((x) => !x.e.keeps.length).map((x) => x.id)

  it('finished, idle panes become eligible (0 before 516)', () => {
    expect(eligible.length).toBe(19) // 0 on bf53fe24 (run with the base pane-archive.ts + agent-gc.ts)
    // Every eligible pane is idle past the tier window.
    for (const x of evals.filter((v) => !v.e.keeps.length)) expect(x.idleMin).toBeGreaterThanOrEqual(45)
  })

  it('every working, asking, drafting, monitoring, undelivered-to, kept-alive, permanent or on-screen pane is still kept', () => {
    const hard = evals.filter(({ e, k }) => ['working', 'awaiting', 'blocked', 'monitoring', 'starting'].includes(e.state) || k['human-input'] || k.monitor === 'child' || k.pending || k['keep-alive'] || k['perma-agent'] || k.visible || k['focused-tab'])
    expect(hard.length).toBeGreaterThan(10)
    for (const { id, e } of hard) expect(e.keeps.length, `${id} (${e.state}) must stay kept`).toBeGreaterThan(0)
  })

  it('input inside two hours, an open lane or a hand-off still keeps a pane', () => {
    for (const { id, e, k } of evals) {
      if ((k.typedMin !== undefined && k.typedMin < 120) || k['open-lane'] || k['unanswered-handoff']) expect(e.keeps.length, id).toBeGreaterThan(0)
    }
  })

  it('reports the replay', () => {
    console.log(`516 replay: ${eligible.length} of ${evals.length} eligible (${evals.filter((x) => x.idleMin >= 45).length} idle >= 45 min)`)
  })
})
