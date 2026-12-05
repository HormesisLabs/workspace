import { describe, expect, it } from 'vitest'
import {
  widgetSources,
  accountHeadroom,
  contextCaps,
  type HealthAccount,
  type HealthContext,
  aggregateDrafts, blockedOnHuman, leakedPtmxFds, PTMX_FDS_LEAKED_PER_ENDED_PTY, PTMX_FDS_PER_LIVE_PTY, enrichmentPlan, evaluateInvariants, graphHealth, handoffs, HEALTH_THRESHOLDS as T,
  autoRetire, hostLoad, leadBoards, notificationNoise, restartFallout, scratchDisk, stuckStates, terminalBudget,
  type HealthInteraction, type HealthPane, type HealthRun, type HealthSnapshot,
  codeSigning, INVARIANTS,
} from './invariants'

/**
 * One block per invariant, each against a fake snapshot: the failure it exists
 * for (DOGFOODING-ORCHESTRATOR D20–D30) fires, and the healthy neighbour of
 * that failure does not.
 */

const MIN = 60_000
const NOW = Date.UTC(2026, 8, 15, 12, 0, 0)
const BOOT = NOW - 3 * 60 * MIN

function pane(over: Partial<HealthPane> = {}): HealthPane {
  return {
    paneId: 'p1', sessionId: 's1', tabId: 't1', projectId: 'proj', group: 'Backend', title: 'Ada', kind: 'claude',
    state: 'idle', suspended: false, conversationId: 'conv-1',
    spawnedAt: BOOT + 60 * MIN, agentStartedAt: BOOT + 60 * MIN,
    lastAgentOutputAt: NOW - 20 * MIN, lastHumanInputAt: 0, blockedSince: null, stateSince: null,
    ...over,
  }
}

function run(over: Partial<HealthRun> = {}): HealthRun {
  return { runId: 'r1', graph: 'release', projectId: 'proj', startedAt: BOOT + MIN, finished: false, interrupted: false, lastEventAt: NOW - MIN, nodes: [], ...over }
}

function interaction(over: Partial<HealthInteraction> = {}): HealthInteraction {
  return {
    id: 'i1', at: NOW - 10 * MIN, updatedAt: NOW - 10 * MIN, kind: 'message', status: 'delivered', confirmation: 'transcript',
    sourceTitle: 'Orchestrator', sourceKey: 'lead-pane', target: { paneId: 'p1', sessionId: 's1', title: 'Ada' }, answered: false,
    ...over,
  }
}

function snap(over: Partial<HealthSnapshot> = {}): HealthSnapshot {
  return { now: NOW, bootAt: BOOT, panes: [], runs: [], interactions: [], terminals: null, notifications: null, ...over }
}

const codes = (drafts: { code: string }[]) => drafts.map((d) => d.code)

describe('1. terminal budget', () => {
  // Model from terminals.pty.test.ts on the bundled (139, leak-patched) node-pty:
  // PTMX_FDS_PER_LIVE_PTY per live PTY, PTMX_FDS_LEAKED_PER_ENDED_PTY per ended one.
  const fdsFor = (live: number, leaked = 0) => PTMX_FDS_PER_LIVE_PTY * live + leaked

  it('budgets pty DEVICES and counts only descriptors beyond the live PTYs as leaked (D27, D29)', () => {
    const out = terminalBudget(snap({ terminals: { ptmxFds: fdsFor(221, 48), ptmxMax: 511, systemTtys: 503, livePtys: 221, spawnedPtys: 269 } }))
    expect(codes(out)).toEqual(['ptmx-budget', 'ptmx-leak'])
    expect(out[0]).toMatchObject({ severity: 'red', title: 'Terminals 503 of 511 in use (98%)' })
    expect(out[0].actions.map((a) => a.kind)).toEqual(['archive-idle', 'restart-app'])
    expect(out[0].actions.find((a) => a.kind === 'restart-app')?.humanOnly).toBe(true)
    expect(out[1].title).toBe('Terminal leak: 48 descriptors held for PTYs that are gone')
    expect(out[1].evidence.join(' ')).toContain(`model (${PTMX_FDS_PER_LIVE_PTY}·live + ${PTMX_FDS_LEAKED_PER_ENDED_PTY}·ended) expects ${fdsFor(221) + PTMX_FDS_LEAKED_PER_ENDED_PTY * 48}`)
    expect(leakedPtmxFds({ ptmxFds: fdsFor(221, 48), livePtys: 221 })).toBe(48)
  })

  it('does not report a leak-free fleet of 216 panes', () => {
    expect(terminalBudget(snap({ terminals: { ptmxFds: fdsFor(216), ptmxMax: 511, systemTtys: 230, livePtys: 216 } }))).toEqual([])
  })

  it('warns amber at 80% of devices, using live + leaked when the machine-wide count is unavailable', () => {
    expect(terminalBudget(snap({ terminals: { ptmxFds: fdsFor(100), ptmxMax: 511, systemTtys: 420, livePtys: 100 } }))[0]).toMatchObject({ code: 'ptmx-budget', severity: 'amber' })
    const out = terminalBudget(snap({ terminals: { ptmxFds: fdsFor(400, 20), ptmxMax: 511, systemTtys: null, livePtys: 400 } }))
    expect(out[0]).toMatchObject({ code: 'ptmx-budget', severity: 'amber', title: 'Terminals 420 of 511 in use (82%)' })
    expect(terminalBudget(snap({ terminals: { ptmxFds: fdsFor(118), ptmxMax: 511, systemTtys: 130, livePtys: 118 } }))).toEqual([])
  })

  it('needs a measurable budget', () => {
    expect(terminalBudget(snap({ terminals: { ptmxFds: 900, ptmxMax: null, systemTtys: null, livePtys: 1 } }))).toEqual([])
    expect(terminalBudget(snap())).toEqual([])
  })
})

describe('2. stuck states', () => {
  it('flags "starting" past 5 min while the agent owns the terminal, saying idle-at-prompt when the turn ended (D30)', () => {
    const out = stuckStates(snap({ panes: [pane({ state: 'starting', agentStartedAt: NOW - 25 * MIN, ownsForeground: true, transcript: { turnEnded: true, lastAt: NOW - 30 * MIN, mtime: NOW - 30 * MIN } })] }))
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ code: 'starting-too-long', severity: 'amber' })
    expect(out[0].detail).toContain('idle at its prompt')
    expect(out[0].actions.map((a) => a.kind)).toEqual(['reevaluate', 'open-pane'])
  })

  it('turns red after an hour only while its transcript shows a turn still open, and ignores a pane still inside the boot window', () => {
    const old = { state: 'starting' as const, agentStartedAt: NOW - 2 * 60 * MIN, spawnedAt: NOW - 2 * 60 * MIN, ownsForeground: true }
    expect(stuckStates(snap({ panes: [pane({ ...old, transcript: null })] }))[0].severity).toBe('amber')
    expect(stuckStates(snap({ panes: [pane({ ...old, transcript: { turnEnded: false, lastAt: NOW - 90 * MIN, mtime: NOW - 90 * MIN } })] }))[0].severity).toBe('red')
    expect(stuckStates(snap({ panes: [pane({ ...old, transcript: { turnEnded: true, lastAt: NOW - 90 * MIN, mtime: NOW - 90 * MIN } })] }))[0].severity).toBe('amber')
    expect(stuckStates(snap({ panes: [pane(old)] }))[0].severity).toBe('amber') // not read yet
    expect(stuckStates(snap({ panes: [pane({ state: 'starting', agentStartedAt: NOW - 2 * MIN, ownsForeground: true })] }))).toEqual([])
  })

  it('flags a pane with no agent process (not restored at boot)', () => {
    const out = stuckStates(snap({ panes: [pane({ state: 'starting', spawnedAt: NOW - 40 * MIN, agentStartedAt: NOW - 40 * MIN, ownsForeground: false })] }))
    expect(codes(out)).toEqual(['agent-not-running'])
  })

  describe('571: the liveness verdict', () => {
    const up = { state: 'idle' as const, spawnedAt: NOW - 40 * MIN, agentStartedAt: NOW - 40 * MIN, ownsForeground: true }
    const kinds = (out: ReturnType<typeof stuckStates>) => out[0]?.actions?.map((a) => a.kind)

    it('an agent up at an empty prompt reads idle and owns its terminal: flagged, with Restart first (the panes Health missed)', () => {
      const out = stuckStates(snap({ panes: [pane({ ...up, liveness: { liveness: 'stuck', cause: 'no-session', detail: 'the agent has been up for 40 min and still owns no conversation', relaunchable: true } })] }))
      expect(codes(out)).toEqual(['agent-not-running'])
      expect(out[0].title).toMatch(/up but has no conversation/)
      expect(kinds(out)).toEqual(['restart-agent', 'open-pane', 'reevaluate'])
    })

    it('agent process gone (the disk went away) reads the same, whatever the foreground check said', () => {
      const out = stuckStates(snap({ panes: [pane({ ...up, ownsForeground: null, liveness: { liveness: 'exited', cause: 'agent-exited', detail: 'the agent process is gone', relaunchable: true } })] }))
      expect(codes(out)).toEqual(['agent-not-running'])
      expect(out[0].title).toMatch(/no agent is running/)
      expect(kinds(out)?.[0]).toBe('restart-agent')
    })

    it('a CLI that is not installed gets no Restart: it would fail the same way', () => {
      const out = stuckStates(snap({ panes: [pane({ ...up, liveness: { liveness: 'exited', cause: 'cli-missing', detail: 'not installed', relaunchable: false } })] }))
      expect(kinds(out)).toEqual(['open-pane', 'reevaluate'])
    })

    it('the older foreground finding offers Restart too', () => {
      const out = stuckStates(snap({ panes: [pane({ state: 'starting', spawnedAt: NOW - 40 * MIN, agentStartedAt: NOW - 40 * MIN, ownsForeground: false })] }))
      expect(kinds(out)?.[0]).toBe('restart-agent')
    })

    it('a live agent, an unknown verdict and a working pane are left alone', () => {
      expect(stuckStates(snap({ panes: [pane({ ...up, liveness: { liveness: 'live', detail: 'ok' } })] }))).toEqual([])
      expect(stuckStates(snap({ panes: [pane({ ...up, liveness: { liveness: 'unknown', detail: 'walk failed' } })] }))).toEqual([])
      expect(codes(stuckStates(snap({ panes: [pane({ ...up, state: 'working', lastAgentOutputAt: NOW - 1000, liveness: { liveness: 'stuck', detail: 'x' } })] })))).not.toContain('agent-not-running')
    })
  })

  it('flags working with no output for 30 min, and working after the transcript ended the turn', () => {
    expect(codes(stuckStates(snap({ panes: [pane({ kind: 'codex', state: 'working', lastAgentOutputAt: NOW - 45 * MIN })] })))).toEqual(['working-no-output'])
    const ended = stuckStates(snap({ panes: [pane({ state: 'working', lastAgentOutputAt: NOW - 1000, transcript: { turnEnded: true, lastAt: NOW - 12 * MIN, mtime: NOW - 12 * MIN } })] }))
    expect(codes(ended)).toEqual(['turn-ended-still-working'])
    expect(stuckStates(snap({ panes: [pane({ state: 'working', lastAgentOutputAt: NOW - 1000, transcript: { turnEnded: false, lastAt: NOW - 10_000, mtime: NOW } })] }))).toEqual([])
  })

  it('never reports a suspended pane', () => {
    expect(stuckStates(snap({ panes: [pane({ state: 'starting', suspended: true, agentStartedAt: NOW - 90 * MIN, ownsForeground: false })] }))).toEqual([])
  })
})

describe('579: a hung pane', () => {
  const hung = (over: Partial<HealthPane> = {}) => stuckStates(snap({ panes: [pane({ state: 'hung', lastAgentOutputAt: NOW - 25 * MIN, ...over })] }))

  it('is one red finding of its own: not aggregated, and not also working-no-output', () => {
    const found = hung()
    expect(found.map((f) => f.code)).toEqual(['agent-hung'])
    expect(found[0]).toMatchObject({ severity: 'red' })
    expect(found[0].aggregate).toBeFalsy()
  })
  it('offers a human-only Restart whose button says what it costs', () => {
    const restart = hung()[0].actions.find((a) => a.kind === 'restart-hung')
    expect(restart).toMatchObject({ humanOnly: true, mutates: true, label: expect.stringContaining('ends its current turn') })
  })
  it('names the pane, so a Dismiss can release that pane and no other', () => {
    expect(hung({ paneId: 'p9', sessionId: 's9' })[0].subject).toMatchObject({ paneId: 'p9', sessionId: 's9' })
  })
  it('a pane with no agent in it says that instead', () => {
    expect(hung({ ownsForeground: false, spawnedAt: NOW - 60 * MIN, agentStartedAt: NOW - 60 * MIN }).map((f) => f.code)).toEqual(['agent-not-running'])
  })
  // 331 (571 × 579, the agent's interaction review item 2): the liveness sweep also calls a hung process with no recorded
  // conversation `stuck` (no-session). 571's amber agent-not-running took it first, and its Dismiss kept the slot held.
  it('331: a hung agent with no recorded conversation stays red agent-hung, with Restart, not amber agent-not-running', () => {
    const found = hung({ ownsForeground: true, spawnedAt: NOW - 60 * MIN, agentStartedAt: NOW - 60 * MIN,
      liveness: { liveness: 'stuck', cause: 'no-session', detail: 'no recorded conversation', relaunchable: true } })
    expect(found.map((f) => f.code)).toEqual(['agent-hung'])
    expect(found[0]).toMatchObject({ severity: 'red' })
    expect(found[0].actions.map((a) => a.kind)).toContain('restart-hung')
  })
  it('331: an agent that exited still reads agent-not-running, as 579 rules for a pane with no agent in it', () => {
    const found = hung({ ownsForeground: false, spawnedAt: NOW - 60 * MIN, agentStartedAt: NOW - 60 * MIN,
      liveness: { liveness: 'exited', cause: 'no-agent', detail: 'no agent process', relaunchable: true } })
    expect(found.map((f) => f.code)).toEqual(['agent-not-running'])
  })
})

describe('3. blocked on the human', () => {
  it('names the pane, the kind of wait, its age and the graph node it blocks (D22)', () => {
    const out = blockedOnHuman(snap({
      panes: [pane({ state: 'blocked', blockedSince: NOW - 7 * MIN, paneId: 'lior-pane', title: 'Lior' })],
      runs: [run({ graph: '137 container fix', nodes: [{ nodeId: 'implement', state: 'running', paneId: 'lior-pane' }] })],
    }))
    expect(out).toHaveLength(1)
    expect(out[0].title).toBe('Blocked on you: Lior (permission, 7m) — blocks 137 container fix · implement')
    expect(out[0]).toMatchObject({ severity: 'amber', since: NOW - 7 * MIN, subject: { runId: 'r1', nodeId: 'implement' } })
    expect(out[0].actions).toEqual([expect.objectContaining({ kind: 'open-pane', mutates: false })])
  })

  it('escalates to red after 30 min; a question stays amber; under 2 min is not reported', () => {
    expect(blockedOnHuman(snap({ panes: [pane({ state: 'blocked', blockedSince: NOW - 45 * MIN })] }))[0].severity).toBe('red')
    expect(blockedOnHuman(snap({ panes: [pane({ state: 'awaiting', stateSince: NOW - 45 * MIN })] }))[0]).toMatchObject({ code: 'question', severity: 'amber' })
    expect(blockedOnHuman(snap({ panes: [pane({ state: 'blocked', blockedSince: NOW - MIN })] }))).toEqual([])
  })
})

describe('4. graph health', () => {
  const nodePane = (over: Partial<HealthPane> = {}) => pane({ paneId: 'np', sessionId: 'ns', title: 'implement pane', ...over })

  it('flags a node briefed > 3 min ago whose agent never took the brief (D26, D28)', () => {
    const out = graphHealth(snap({
      panes: [nodePane({ state: 'starting', lastAgentOutputAt: NOW - 40 * MIN, transcript: null })],
      runs: [run({ nodes: [{ nodeId: 'implement', state: 'running', paneId: 'np', briefedAt: NOW - 20 * MIN }] })],
    }))
    expect(out).toEqual([expect.objectContaining({ code: 'brief-not-picked-up', severity: 'red', id: 'graph-health:brief-not-picked-up:r1:implement' })])
  })

  it('still flags it when the only output after the brief is a shell echo or a repaint (R2)', () => {
    const briefedAt = NOW - 20 * MIN
    const out = graphHealth(snap({
      // Output 2 ms after the brief (shell echo on Enter), idle ever since, and
      // the transcript's latest prompt predates the brief.
      panes: [nodePane({ state: 'idle', lastAgentOutputAt: briefedAt + 2, lastWorkingAt: null, transcript: { turnEnded: true, lastAt: NOW - 60 * MIN, mtime: NOW - 60 * MIN, promptAt: NOW - 61 * MIN } })],
      runs: [run({ nodes: [{ nodeId: 'implement', state: 'running', paneId: 'np', briefedAt }] })],
    }))
    expect(codes(out)).toEqual(['brief-not-picked-up'])
    expect(out[0].evidence.join(' ')).toContain('output alone is not receipt')
  })

  it('flags a Codex node with no conversation id that has been idle since its brief (R2b)', () => {
    // The reviewer's probe: a brief typed into the shell before Codex started
    // leaves no rollout, so no id is ever detected and no transcript can be read.
    const briefedAt = NOW - 20 * MIN
    const noId = snap({
      panes: [nodePane({ kind: 'codex', conversationId: null, state: 'idle', lastAgentOutputAt: briefedAt + 2, lastWorkingAt: null })],
      runs: [run({ nodes: [{ nodeId: 'review', state: 'running', paneId: 'np', briefedAt }] })],
    })
    expect(enrichmentPlan(noId).transcript).toEqual([])
    const out = graphHealth(noId)
    expect(out).toEqual([expect.objectContaining({ code: 'brief-not-picked-up', severity: 'red', id: 'graph-health:brief-not-picked-up:r1:review' })])
    expect(out[0].evidence.join(' ')).toContain('no conversation id recorded')
    // And through the whole evaluation, as the reviewer's probe ran it.
    expect(evaluateInvariants(noId).map((d) => d.code)).toContain('brief-not-picked-up')
    // Seen working after the brief still counts as taken, id or not.
    expect(graphHealth(snap({ ...noId, panes: [{ ...noId.panes[0], lastWorkingAt: NOW - 10 * MIN }] }))).toEqual([])
  })

  it('does not flag a node with evidence it took the brief, nor decide before the transcript is read', () => {
    const briefedAt = NOW - 20 * MIN
    const nodes = [{ nodeId: 'implement', state: 'running' as const, paneId: 'np', briefedAt }]
    // Seen working after the brief.
    expect(graphHealth(snap({ panes: [nodePane({ state: 'idle', lastAgentOutputAt: NOW - 2 * MIN, lastWorkingAt: NOW - 3 * MIN })], runs: [run({ nodes })] }))).toEqual([])
    // Transcript records the prompt (recorded just before briefedAt is stamped).
    expect(graphHealth(snap({ panes: [nodePane({ state: 'idle', transcript: { turnEnded: true, lastAt: NOW - 5 * MIN, mtime: NOW - 5 * MIN, promptAt: briefedAt - 5_000 } })], runs: [run({ nodes })] }))).toEqual([])
    // Not read yet: unknown, no finding — and the plan asks for that transcript first.
    const unread = snap({ panes: [nodePane({ state: 'idle' })], runs: [run({ nodes })] })
    expect(graphHealth(unread)).toEqual([])
    expect(enrichmentPlan(unread).transcript).toEqual(['ns'])
  })

  it('flags an undelivered hold after 10 min with a resume action for that node (D24)', () => {
    const out = graphHealth(snap({
      panes: [nodePane({ state: 'idle', lastAgentOutputAt: NOW - 30 * MIN })],
      runs: [run({ nodes: [{ nodeId: 'build', state: 'running', paneId: 'np', briefedAt: NOW - 50 * MIN, undelivered: { at: NOW - 25 * MIN, reason: 'NOT DELIVERED: waiting on approval' } }] })],
    }))
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ code: 'undelivered-hold', severity: 'amber' })
    expect(out[0].actions[0]).toMatchObject({ kind: 'graph-resume', mutates: true, params: { runId: 'r1', nodes: ['build'] } })
    expect(graphHealth(snap({
      panes: [nodePane({ state: 'idle' })],
      runs: [run({ nodes: [{ nodeId: 'build', state: 'running', paneId: 'np', undelivered: { at: NOW - 25 * MIN, reason: 'x' }, resumedAt: NOW - 5 * MIN }] })],
    }))).toEqual([])
  })

  it('flags a verifier idle 15 min with no verdict, and a run with no event for 30 min', () => {
    const out = graphHealth(snap({
      panes: [nodePane({ state: 'idle', lastAgentOutputAt: NOW - 20 * MIN, lastWorkingAt: NOW - 21 * MIN })],
      runs: [run({ lastEventAt: NOW - 40 * MIN, nodes: [
        { nodeId: 'implement', state: 'awaiting-verify', paneId: 'other' },
        { nodeId: 'verify', state: 'running', paneId: 'np', verifies: 'implement', briefedAt: NOW - 35 * MIN },
      ] })],
    }))
    expect(codes(out)).toEqual(['verifier-idle', 'run-no-progress'])
  })

  it('leaves interrupted and finished runs to restart fallout', () => {
    const nodes = [{ nodeId: 'implement', state: 'running' as const, paneId: 'np', briefedAt: NOW - 20 * MIN }]
    expect(graphHealth(snap({ panes: [nodePane({ state: 'starting' })], runs: [run({ interrupted: true, nodes }), run({ runId: 'r2', finished: true, nodes })] }))).toEqual([])
  })
})

describe('5. handoffs', () => {
  it('flags queueInput never submitted (D20, D23), red after 15 min', () => {
    const out = handoffs(snap({ panes: [pane()], interactions: [interaction({ status: 'pending', at: NOW - 20 * MIN })] }))
    expect(out[0]).toMatchObject({ code: 'input-not-received', severity: 'red' })
    // Pending input may still be queued: check the pane, never Resend (R4).
    expect(out[0].actions.map((a) => a.kind)).toEqual(['open-pane'])
  })

  it('flags unconfirmed input only when the recipient has not reacted since (D20, D25)', () => {
    const quiet = pane({ lastAgentOutputAt: NOW - 30 * MIN })
    expect(codes(handoffs(snap({ panes: [quiet], interactions: [interaction({ confirmation: 'unconfirmed' })] })))).toEqual(['input-unconfirmed'])
    expect(codes(handoffs(snap({ panes: [quiet], interactions: [interaction({ confirmation: 'unsupported' })] })))).toEqual(['input-unconfirmed'])
    expect(handoffs(snap({ panes: [pane({ lastAgentOutputAt: NOW - MIN })], interactions: [interaction({ confirmation: 'unconfirmed' })] }))).toEqual([])
  })

  it('flags a failed delivery that was never retried', () => {
    const failed = interaction({ status: 'failed', error: 'agent never became ready' })
    expect(codes(handoffs(snap({ panes: [pane()], interactions: [failed] })))).toEqual(['input-failed'])
    const retry = interaction({ id: 'i2', at: NOW - 5 * MIN, updatedAt: NOW - 5 * MIN, status: 'delivered', confirmation: 'transcript' })
    expect(handoffs(snap({ panes: [pane()], interactions: [failed, retry] }))).toEqual([])
  })

  it('keeps one coordinator item until the assignment has actual progress or a reviewed outcome', () => {
    const d = interaction({ kind: 'delegation', at: NOW - 50 * MIN, updatedAt: NOW - 50 * MIN })
    // Old assertions treated any output, any reply or a vanished pane as proof
    // the work advanced. Passing them hid the stalled transition being fixed.
    for (const over of [{ lastAgentOutputAt: NOW - 55 * MIN }, { lastAgentOutputAt: NOW - 40 * MIN }]) {
      const out = handoffs(snap({ panes: [pane(over)], interactions: [d] }))
      expect(codes(out)).toEqual(['coordinator-next-action'])
      expect(out[0].subject.paneId).toBe('lead-pane')
      expect(out[0].actions.some(a => a.kind === 'resend-input')).toBe(false)
    }
    expect(handoffs(snap({ panes: [pane()], interactions: [{ ...d, answered: true }] }))).toHaveLength(1)
    expect(handoffs(snap({ panes: [], interactions: [d] }))).toHaveLength(1)
    const newer = interaction({ id: 'i2', kind: 'review', at: NOW - 40 * MIN, updatedAt: NOW - 40 * MIN })
    expect(handoffs(snap({ panes: [pane()], interactions: [d, newer] })).map(f => f.subject.interactionId)).toEqual(['i2'])
  })

  it('265: next-action findings older than 6 h collapse into ONE line per coordinator; fresh ones stay individual', () => {
    const old = (id: string, target: string, sourceKey = 'lead-pane', sourceTitle = 'Orchestrator') =>
      interaction({ id, kind: 'delegation', at: NOW - 7 * 60 * MIN, updatedAt: NOW - 7 * 60 * MIN, sourceKey, sourceTitle, target: { paneId: target, sessionId: `s-${target}`, title: target } })
    const fresh = interaction({ id: 'fresh', kind: 'delegation', at: NOW - 50 * MIN, updatedAt: NOW - 50 * MIN, target: { paneId: 'p9', sessionId: 's9', title: 'Fresh' } })
    const out = handoffs(snap({ panes: [], interactions: [old('a', 'p1'), old('b', 'p2'), old('c', 'p3'), old('z', 'p4', 'pm-pane', 'PM'), fresh] }))
    expect(codes(out).sort()).toEqual(['coordinator-next-action', 'stale-handoffs', 'stale-handoffs'])
    const orch = out.find(f => f.code === 'stale-handoffs' && f.subject.label === 'Orchestrator')!
    expect(orch.title).toBe("Orchestrator: 3 handoffs waiting over 6h for the coordinator's next action")
    expect(orch.evidence).toHaveLength(3)
    expect(out.find(f => f.code === 'coordinator-next-action')!.subject.interactionId).toBe('fresh')
  })

})

describe('6. restart fallout', () => {
  it('lists interrupted runs with a recover action', () => {
    const out = restartFallout(snap({ runs: [run({ interrupted: true, nodes: [{ nodeId: 'implement', state: 'running' }] })] }))
    expect(out).toEqual([expect.objectContaining({ code: 'run-interrupted' })])
    expect(out[0].actions[0]).toMatchObject({ kind: 'graph-recover', params: { runId: 'r1' } })
  })

  it("reports graph.resume's own needs for nodes a restart cut off", () => {
    const out = restartFallout(snap({
      runs: [run()],
      resumeNeeds: { r1: [{ node: 'verify', reason: 'the app restarted after this node was briefed' }, { node: 'impl', reason: 'x', blocked: 'someone typed' }] },
    }))
    expect(out[0]).toMatchObject({ code: 'nodes-need-resume' })
    expect(out[0].actions[0].params).toEqual({ runId: 'r1', nodes: ['verify'] })
  })

  it('flags restored panes whose agent never resumed (D20, D23)', () => {
    const restored = pane({ state: 'starting', spawnedAt: BOOT + 10_000, agentStartedAt: null, ownsForeground: false })
    expect(codes(restartFallout(snap({ panes: [restored] })))).toEqual(['pane-not-resumed'])
    expect(restartFallout(snap({ panes: [{ ...restored, ownsForeground: true }] }))).toEqual([])
    expect(restartFallout(snap({ panes: [{ ...restored, suspended: true }] }))).toEqual([])
  })

  it('keeps the same coordinator item across restart instead of creating a second interrupted handoff', () => {
    const review = interaction({ kind: 'review', at: BOOT - 10 * MIN, updatedAt: BOOT - 10 * MIN })
    const idle = pane({ lastAgentOutputAt: 0, transcript: { turnEnded: false, lastAt: BOOT - 5 * MIN, mtime: BOOT - 5 * MIN } })
    // A native turn ending proves neither a reviewed result nor release. The
    // old assertion erased this obligation on generic output after restart.
    const after = snap({ panes: [idle], interactions: [review] })
    expect(restartFallout(after)).toEqual([])
    expect(handoffs(after)).toHaveLength(1)
    expect(handoffs({ ...after, bootAt: review.at - 1000 }).map(f => f.id)).toEqual(handoffs(after).map(f => f.id))
  })

  it('"interrupted by restart" (D38): a pane restart-resume marked, with Continue; graph nodes stay with their run; working clears it', () => {
    const cut = pane({ interrupted: { at: BOOT - 4 * MIN, reason: 'stopped at a tool call with no result', source: 'transcript' } })
    const out = restartFallout(snap({ panes: [cut] }))
    expect(out).toEqual([expect.objectContaining({ code: 'pane-interrupted', severity: 'amber', since: BOOT - 4 * MIN, aggregate: true })])
    expect(out[0].title).toBe('Ada was interrupted by the restart at 09:00Z')
    expect(out[0].actions.map((a) => a.kind)).toEqual(['continue-interrupted', 'open-pane'])
    expect(out[0].actions[0]).toMatchObject({ mutates: true, params: { paneId: 'p1' } })
    // Parked: the detail says why Continue was held back.
    const parked = restartFallout(snap({ panes: [{ ...cut, interrupted: { ...cut.interrupted!, parked: 'you typed in this pane since the restart' } }] }))
    expect(parked[0].detail).toContain('held back: you typed in this pane since the restart')
    // 154: an automatic Continue that could not run says so, with the reason.
    const refused = restartFallout(snap({ panes: [{ ...cut, interrupted: { ...cut.interrupted!, refused: 'waiting at a prompt only you can answer', auto: true } }] }))
    expect(refused[0].title).toBe('Ada could not be continued after the restart at 09:00Z')
    expect(refused[0].detail).toContain('The automatic Continue could not run: waiting at a prompt only you can answer.')
    expect(refused[0].actions.map((a) => a.kind)).toEqual(['continue-interrupted', 'open-pane'])
    expect(restartFallout(snap({ panes: [{ ...cut, interrupted: { ...cut.interrupted!, source: 'graph' } }] }))).toEqual([])
    expect(restartFallout(snap({ panes: [{ ...cut, state: 'working' }] }))).toEqual([])
    expect(restartFallout(snap({ panes: [{ ...cut, interrupted: null }] }))).toEqual([])
  })

  it('many interrupted panes collapse into one finding', () => {
    const panes = Array.from({ length: 7 }, (_, i) => pane({ paneId: `p${i}`, sessionId: `s${i}`, title: `A${i}`, interrupted: { at: BOOT - MIN, reason: 'x', source: 'transcript' } }))
    const out = aggregateDrafts(restartFallout(snap({ panes })))
    expect(out).toHaveLength(1)
    expect(out[0].title).toBe('7 agents interrupted by the restart')
  })
})

describe('7. notification noise', () => {
  it('flags the alert rate and the unknown-recipient share', () => {
    const out = notificationNoise(snap({ notifications: { windowMs: 60 * MIN, alerts: 55, agentAlerts: 40, unknownRecipient: 20 } }))
    expect(codes(out)).toEqual(['alert-rate', 'unknown-recipient'])
    expect(out[1].title).toBe('50% of agent alerts have no known recipient')
  })

  it('needs a minimum sample before judging the share', () => {
    expect(notificationNoise(snap({ notifications: { windowMs: 60 * MIN, alerts: 6, agentAlerts: 6, unknownRecipient: 6 } }))).toEqual([])
  })
})

describe('evaluation', () => {
  it('collapses many panes failing the same way into one finding', () => {
    const panes = Array.from({ length: T.aggregateAt + 3 }, (_, i) => pane({ paneId: `p${i}`, sessionId: `s${i}`, title: `Agent ${i}`, state: 'starting', agentStartedAt: NOW - 20 * MIN, ownsForeground: true }))
    const out = evaluateInvariants(snap({ panes }))
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ id: 'stuck-state:starting-too-long:*', title: '8 panes stuck reading "Starting"' })
    expect(out[0].actions).toHaveLength(3)
    expect(aggregateDrafts(stuckStates(snap({ panes: panes.slice(0, 2) })))).toHaveLength(2)
  })

  it('isolates a throwing invariant and reports it as a source error', () => {
    const errors: string[] = []
    const broken = snap({ runs: [{ ...run(), nodes: null as never }] })
    evaluateInvariants(broken, errors)
    expect(errors.some((e) => e.startsWith('graph-health'))).toBe(true)
  })

  it('plans expensive looks only for panes and runs that can fail an invariant', () => {
    const plan = enrichmentPlan(snap({
      panes: [
        pane({ sessionId: 'old-starting', state: 'starting', agentStartedAt: NOW - 20 * MIN }),
        pane({ sessionId: 'fresh', state: 'starting', agentStartedAt: NOW - MIN }),
        pane({ sessionId: 'busy', state: 'working', stateSince: NOW - 2 * MIN }),
        pane({ sessionId: 'sleeping', state: 'idle', suspended: true, agentStartedAt: NOW - 60 * MIN }),
      ],
      runs: [run({ nodes: [{ nodeId: 'a', state: 'running', briefedAt: BOOT - MIN }] }), run({ runId: 'r2', nodes: [{ nodeId: 'a', state: 'running', briefedAt: BOOT + MIN }] })],
    }))
    expect(plan.foreground).toEqual(['old-starting'])
    expect(plan.transcript).toEqual(['old-starting', 'fresh', 'busy', 'sleeping']) // 501: bounded limit-stop scan includes idle/asleep panes
    expect(plan.resumeRuns).toEqual(['r1'])
  })
})

describe('D30: starting settles, monitoring is live', () => {
  const nodePane = (over: Partial<HealthPane> = {}) => pane({ paneId: 'np', sessionId: 'ns', title: 'watch pane', ...over })
  it('a pane that timed out to unknown still gets the never-settled finding', () => {
    const out = stuckStates(snap({ panes: [pane({ state: 'unknown', agentStartedAt: NOW - 25 * MIN, ownsForeground: true, transcript: null })] }))
    expect(codes(out)).toEqual(['starting-too-long'])
  })

  it('a node monitoring its own background work keeps its run from reading as stalled', () => {
    const nodes = [{ nodeId: 'watch', state: 'running' as const, paneId: 'np', briefedAt: NOW - 35 * MIN }]
    const stalled = graphHealth(snap({ panes: [nodePane({ state: 'idle', lastAgentOutputAt: NOW - 34 * MIN, lastWorkingAt: NOW - 34 * MIN })], runs: [run({ lastEventAt: NOW - 40 * MIN, nodes })] }))
    expect(codes(stalled)).toContain('run-no-progress')
    const monitoring = graphHealth(snap({ panes: [nodePane({ state: 'monitoring', lastAgentOutputAt: NOW - 34 * MIN, lastWorkingAt: NOW - 34 * MIN })], runs: [run({ lastEventAt: NOW - 40 * MIN, nodes })] }))
    expect(codes(monitoring)).not.toContain('run-no-progress')
  })
})

describe('scratch-disk (docs/PLAN-SCRATCH-GC.md)', () => {
  const GB = 1024 ** 3
  const scratch = (over: Partial<NonNullable<HealthSnapshot['scratch']>> = {}) => ({ scannedAt: 1, freeBytes: 100 * GB, totalBytes: 1000 * GB, reclaimableBytes: 0, deletableBytes: 0, sessions: 0, unregistered: 0, incomplete: false, ...over })

  it('says nothing before the first scan, or when disk is fine and little is reclaimable', () => {
    expect(scratchDisk(snap({ scratch: null }))).toEqual([])
    expect(scratchDisk(snap({ scratch: scratch({ reclaimableBytes: 100 * 1024 ** 2, deletableBytes: 100 * 1024 ** 2, sessions: 3 }) }))).toEqual([])
  })

  it('the storage line: reclaimable, last GC, the undo window; report-only bytes are the human\'s call (s2)', () => {
    const [f] = scratchDisk(snap({ scratch: scratch({ reclaimableBytes: 8 * GB, deletableBytes: 6 * GB, reportBytes: 2 * GB, sessions: 12, unregistered: 3, foreign: 2, autoEnabled: true, lastRun: { at: Date.UTC(2026, 8, 17, 9, 0), freedBytes: 9.2 * GB, deleted: 84 }, trashBytes: 1.5 * GB }) }))
    expect(f).toMatchObject({ invariant: 'scratch-disk', code: 'storage', severity: 'amber' })
    expect(f.title).toMatch(/^storage: 8 GB reclaimable · last GC \d\d:\d\d freed 9.2 GB · 1.5 GB in the undo window$/)
    expect(f.detail).toMatch(/6 GB goes at the next hourly pass\. 2 GB needs your call \(2 foreign sessions, 3 unregistered hw dirs\)/)
    expect(f.actions).toEqual([{ id: 'scratch-gc', kind: 'scratch-gc', label: 'Run GC now (6 GB)', mutates: true, humanOnly: true }])
    // no finding when nothing is actionable (the line itself is on the snapshot); report-only bytes alone are actionable
    expect(scratchDisk(snap({ scratch: scratch({ reclaimableBytes: 100 * 1024 ** 2, lastRun: { at: 1, freedBytes: 1, deleted: 1 } }) }))).toEqual([])
    expect(scratchDisk(snap({ scratch: scratch({ reclaimableBytes: 3 * GB, reportBytes: 3 * GB, foreign: 4, autoEnabled: true }) }))[0]).toMatchObject({ code: 'storage', severity: 'amber' })
  })

  it('before the first confirm: an amber card that explains the policy and asks for the one confirm', () => {
    const [f] = scratchDisk(snap({ scratch: scratch({ reclaimableBytes: 12 * GB, deletableBytes: 11 * GB, sessions: 84, autoEnabled: false }) }))
    expect(f).toMatchObject({ code: 'first-gc-confirm', severity: 'amber', title: '11.81 GB of scratch is past its retention — confirm the first GC' })
    expect(f.detail).toMatch(/hourly cleanup rescues.*Unpushed commits.*git bundles.*SHA-256.*Settings → Storage/)
    expect(f.actions[0].label).toBe('Confirm the first GC (11.81 GB)')
  })

  it('disk pressure: amber below 20 GB (GC now), red below 10 GB (lanes and harnesses paused); an incomplete scan offers no delete', () => {
    const amber = scratchDisk(snap({ scratch: scratch({ freeBytes: 19 * GB, reclaimableBytes: 2 * GB, deletableBytes: 2 * GB, sessions: 1, pressure: 'gc', autoEnabled: true }) }))[0]
    expect(amber).toMatchObject({ code: 'disk-low', severity: 'amber', title: '19 GB free on disk — GC runs now' })
    expect(amber.actions).toHaveLength(1)
    const red = scratchDisk(snap({ scratch: scratch({ freeBytes: 9 * GB, reclaimableBytes: 2 * GB, deletableBytes: 2 * GB, sessions: 1, incomplete: true, pressure: 'pause' }) }))[0]
    expect(red).toMatchObject({ code: 'disk-low', severity: 'red', title: '9 GB free on disk — new lanes and harnesses paused' })
    expect(red.actions).toEqual([])
    expect(red.evidence.join()).toMatch(/scan incomplete/); expect(red.evidence.join()).toMatch(/disk-pressure/)
    // a v1 snapshot without `pressure` still warns from freeBytes
    expect(scratchDisk(snap({ scratch: scratch({ freeBytes: 10 * GB }) }))[0]).toMatchObject({ code: 'disk-low', severity: 'amber' })
  })

  // 231, founder rule "make sure we don't lose any work": what may hold unique work is listed, never reaped.
  it('what may hold unique work is a review item: Needs-you (red) under disk pressure, amber otherwise, never a delete button', () => {
    const preview = [
      { path: '/private/tmp/claude-501/p/old', bytes: 3 * GB, reason: 'session ended 40 h ago — may hold unique work, you confirm', needsConfirm: true },
      { path: '/private/tmp/claude-501/bash-edit-diff/e', bytes: GB, reason: 'edit snapshot 50 h old', needsConfirm: false },
      { path: '/private/tmp/hw-212-cardsC', bytes: 11 * GB, reason: 'unregistered worker copy idle 30 h — may hold undelivered work, you confirm', needsConfirm: true },
    ]
    const under = scratchDisk(snap({ scratch: scratch({ freeBytes: 13 * GB, reclaimableBytes: 15 * GB, deletableBytes: GB, reportBytes: 14 * GB, unregistered: 1, pressure: 'gc', autoEnabled: true, preview, unchecked: 2 }) }))
    const review = under.find((f) => f.code === 'cleanup-review')!
    expect(review).toMatchObject({ severity: 'red', title: 'Cleanup: 14 GB can be freed — review', actions: [] })
    expect(review.detail).toMatch(/Nothing on this list is deleted without you/)
    expect(review.evidence).toEqual(['11 GB /private/tmp/hw-212-cardsC — unregistered worker copy idle 30 h — may hold undelivered work, you confirm', '3 GB /private/tmp/claude-501/p/old — session ended 40 h ago — may hold unique work, you confirm'])
    expect(under.find((f) => f.code === 'disk-low')!.evidence.join()).toMatch(/2 entries kept: open files could not be checked/)
    const calm = scratchDisk(snap({ scratch: scratch({ reclaimableBytes: 14 * GB, reportBytes: 14 * GB, autoEnabled: true, preview }) }))
    expect(calm.find((f) => f.code === 'cleanup-review')).toMatchObject({ severity: 'amber' })
    expect(scratchDisk(snap({ scratch: scratch({ reclaimableBytes: GB, reportBytes: 100 * 1024 ** 2, autoEnabled: true }) })).find((f) => f.code === 'cleanup-review')).toBeUndefined()
  })
})

describe('lead-board-stale (docs/PLAN-LANES.md addendum)', () => {
  const H = 3_600_000
  const lane = (id: string, over: Partial<NonNullable<HealthSnapshot['lanes']>[number]> = {}) => ({ id, leadPaneId: 'p-lead', leadName: 'Orchestrator', projectId: 'hw', createdAt: NOW - 3 * H, ...over })

  it('warns when a lead has open lanes older than 2 h and no board (or a board older than 2 h)', () => {
    const [f] = leadBoards(snap({ lanes: [lane('a'), lane('b')], leadBoards: {} }))
    expect(f).toMatchObject({ invariant: 'handoff', code: 'lead-board-stale', severity: 'amber', title: 'Orchestrator has 2 open lanes and no status board' })
    expect(f.actions[0]).toMatchObject({ kind: 'open-pane', params: { paneId: 'p-lead' } })
    const stale = leadBoards(snap({ lanes: [lane('a')], leadBoards: { 'p-lead': NOW - 3 * H } }))[0]
    expect(stale.detail).toMatch(/last updated 3h ago|180m ago/)
  })

  it('stays quiet for fresh boards, young lanes, and lanes opened by a human', () => {
    expect(leadBoards(snap({ lanes: [lane('a')], leadBoards: { 'p-lead': NOW - H } }))).toEqual([])
    expect(leadBoards(snap({ lanes: [lane('a', { createdAt: NOW - H })], leadBoards: {} }))).toEqual([])
    expect(leadBoards(snap({ lanes: [lane('a', { leadPaneId: null })], leadBoards: {} }))).toEqual([])
    expect(leadBoards(snap({}))).toEqual([])
  })
})

describe('host-load (host governor, startup-priority step 0)', () => {
  const sample = (level: 'green' | 'amber' | 'red') => ({
    at: NOW, cores: 12, load1: level === 'red' ? 92 : level === 'amber' ? 15 : 3, availableMem: 13 * 1024 ** 3, totalMem: 32 * 1024 ** 3, freeDisk: 100 * 1024 ** 3,
    counts: { chromium: 3, vitest: 2, tsc: 1, vm: 1, electron: 4, node: 20, agent: 57, other: 300 },
    top: [
      { pid: 300, ppid: 200, cpu: 170, rss: 800 * 1024 ** 2, ageSec: 7200, command: 'com.apple.Virtualization.VirtualMachine', cls: 'vm' as const, owner: { paneId: 'p-vm', tabId: 't-vm', title: 'Alex B. — Agent' } },
      { pid: 500, ppid: 1, cpu: 60, rss: 900 * 1024 ** 2, ageSec: 2400, command: '/x/chrome-mac-arm64/Chromium --remote-debugging-port=9222', cls: 'chromium' as const, owner: null },
      { pid: 301, ppid: 200, cpu: 30, rss: 100 * 1024 ** 2, ageSec: 60, command: 'node /x/vitest run', cls: 'vitest' as const, owner: { paneId: 'p-vm', tabId: 't-vm', title: 'Alex B. — Agent' } },
    ],
    level, reasons: level === 'red' ? ['load 92 on 12 cores (red above 24)'] : level === 'amber' ? ['load 15 on 12 cores'] : [], errors: [],
  })
  it('is silent while green', () => {
    expect(hostLoad(snap({ host: null }))).toEqual([])
    expect(hostLoad(snap({ host: { sample: sample('green'), level: 'green', redSince: null, refused: 0 } }))).toEqual([])
  })
  it('red: one finding naming the reason, the counts and the top offenders with owner pane and age, with jump-to-pane for owned ones', () => {
    const [f] = hostLoad(snap({ host: { sample: sample('red'), level: 'red', redSince: NOW - 90_000, refused: 3 } }))
    expect(f).toMatchObject({ id: 'host-load:overloaded:host', severity: 'red', title: 'Host overloaded: load 92 on 12 cores (red above 24)', since: NOW - 90_000 })
    expect(f.detail).toMatch(/refused until amber \(3 refused so far\)/)
    expect(f.evidence).toEqual([
      'load 92 on 12 cores (red above 24)',
      'chromium 3 · vitest 2 · tsc 1 · VM 1 · node 20 · agents 57',
      'vm · com.apple.Virtualization.VirtualMachine · pid 300 · 170% CPU · 800 MB · 2h · pane “Alex B. — Agent”',
      'chromium · Chromium --remote-debugging-port=9222 · pid 500 · 60% CPU · 900 MB · 40m · outside Workspace',
      'vitest · node vitest run · pid 301 · 30% CPU · 100 MB · 60s · pane “Alex B. — Agent”',
    ])
    // Two offenders under one pane → one button.
    expect(f.actions).toEqual([expect.objectContaining({ kind: 'open-pane', label: 'Open “Alex B. — Agent”', params: expect.objectContaining({ paneId: 'p-vm' }) })])
  })
  it('amber: a warning, no refusal text', () => {
    const [f] = hostLoad(snap({ host: { sample: sample('amber'), level: 'amber', redSince: null, refused: 0 } }))
    expect(f).toMatchObject({ code: 'busy', severity: 'amber' })
    expect(f.detail).not.toMatch(/refused/)
  })
})

describe('code-signing (founder-signing lane)', () => {
  const adhoc = { signed: false, adhoc: true, identifier: 'Electron', teamId: null, authority: null, hardenedRuntime: false, checkedAt: NOW - 60_000 }
  it('says nothing in dev, off macOS, when signed, or when codesign could not be read', () => {
    expect(codeSigning(snap({ signing: null }))).toEqual([])
    expect(codeSigning(snap({}))).toEqual([])
    expect(codeSigning(snap({ signing: { ...adhoc, signed: true, adhoc: false, identifier: 'com.hormesislabs.workspace', teamId: 'TEAMID0001', authority: 'Developer ID Application: Jane Doe (TEAMID0001)', hardenedRuntime: true } }))).toEqual([])
    expect(codeSigning(snap({ signing: { ...adhoc, error: 'codesign: not found' } }))).toEqual([])
  })
  it('an ad-hoc build is one amber line that says permissions re-ask after install, with the identifier as evidence', () => {
    const [f, ...rest] = codeSigning(snap({ signing: adhoc }))
    expect(rest).toEqual([])
    expect(f).toMatchObject({ id: 'code-signing:unsigned:app', invariant: 'code-signing', severity: 'amber', title: 'Unsigned build — permissions re-ask after install', since: NOW - 60_000, actions: [] })
    expect(f.detail).toMatch(/ad-hoc signed \(identifier Electron, no Team ID\)/)
    expect(f.evidence).toContain('identifier Electron')
    expect(f.evidence).toContain('signature ad-hoc, TeamIdentifier not set')
  })
  it('is evaluated with the other invariants', () => {
    expect(INVARIANTS['code-signing']).toBe(codeSigning)
    expect(evaluateInvariants(snap({ signing: adhoc })).some((f) => f.invariant === 'code-signing')).toBe(true)
  })
})

describe('auto-retire (docs/PLAN-AUTO-RETIRE.md)', () => {
  const retire = (over: Partial<NonNullable<HealthSnapshot['retire']>> = {}) => ({ at: NOW - 60_000, enabled: false, idleMin: 45, wouldRetire: 0, kept: 0, unknown: 0, keepCounts: {}, names: [], retiredToday: 0, ...over })

  it('says nothing before the first dry run, or under three candidates with nothing retired today', () => {
    expect(autoRetire(snap({ retire: null }))).toEqual([])
    expect(autoRetire(snap({ retire: retire({ wouldRetire: 2, names: ['a', 'b'] }) }))).toEqual([])
  })

  it('off: reports who would retire, offers the table, a human-only enable and a human-only retire-now', () => {
    const [f] = autoRetire(snap({ retire: retire({ wouldRetire: 5, kept: 7, unknown: 1, names: ['Kip', 'Mira', 'Dan'], keepCounts: { 'open-lane': 4, lead: 2, 'needs-you': 1 } }) }))
    expect(f).toMatchObject({ invariant: 'auto-retire', code: 'retire-off', severity: 'amber', title: '5 idle agents would retire · auto-retire is off' })
    expect(f.detail).toMatch(/Kip, Mira, Dan, \+2\. 7 kept \(4 own an open lane, 2 lead, 1 need you\); 1 with unknown idle stay/)
    expect(f.actions.map((a) => [a.kind, a.mutates, a.humanOnly ?? false])).toEqual([
      ['retire-preview', false, false], ['retire-enable', true, true], ['retire-now', true, true],
    ])
    expect(f.actions[2].label).toBe('Retire 5 now')
  })

  it('on: counts today, drops the enable action, and still reports with nothing pending', () => {
    const [f] = autoRetire(snap({ retire: retire({ enabled: true, retiredToday: 4, wouldRetire: 0, kept: 12 }) }))
    expect(f).toMatchObject({ code: 'retire-pending', title: '4 retired today, 0 pending' })
    expect(f.actions.map((a) => a.kind)).toEqual(['retire-preview'])
  })
})

describe('accountHeadroom (capacity awareness, one finding per ACCOUNT)', () => {
  const acct = (id: string, weekLeftPercent: number | null, over: Partial<HealthAccount> = {}): HealthAccount => ({ id, label: id, weekLeftPercent, resetsAt: null, stale: false, agents: 3, newAgentsHere: false, ...over })
  it('amber under 10 %, red at 0 %, nothing for unknown or healthy; says where new agents start and what has headroom', () => {
    const s = snap({ now: 1_000_000, accounts: [acct('Default', 0, { newAgentsHere: true, resetsAt: 1_000_000 + 3 * 3600_000 }), acct('MAX2', 95), acct('Other', null), acct('Low', 6, { agents: 1 })] })
    const f = accountHeadroom(s)
    expect(f.map((x) => [x.id, x.severity])).toEqual([['account-headroom:exhausted:Default', 'red'], ['account-headroom:low:Low', 'amber']])
    expect(f[0].title).toBe('Default is out of its week: 3 agents on it will stall')
    expect(f[0].detail).toMatch(/New agents still start here/)
    expect(f[0].detail).toMatch(/With headroom: MAX2 95 %/)
    expect(f[0].evidence).toContain('resets 3h from now')
    expect(f[1].title).toBe('Low has 6 % of its week left')
    expect(accountHeadroom(snap({ accounts: [acct('a', 50), acct('b', null)] }))).toEqual([])
    expect(accountHeadroom(snap({}))).toEqual([])
  })
  it('R5c: fleet pressure `exhausting` is one red finding for the whole fleet (tighten WIP), on top of the per-account ones', () => {
    const f = accountHeadroom(snap({ now: 1_000_000, accounts: [acct('A', 57), acct('B', 0)], capacityPressure: { level: 'exhausting', soonestWallAt: 1_000_000 + 13 * 3600_000, reason: 'every account hits its wall before it resets at the current burn (last one in 13 h 0 m); tighten WIP or add capacity' } }))
    expect(f.map((x) => x.id)).toEqual(['account-headroom:fleet-exhausting:fleet', 'account-headroom:exhausted:B'])
    expect(f[0]).toMatchObject({ severity: 'red', title: 'Every account hits its wall before it resets at the current burn' })
    expect(f[0].evidence).toContain('first wall in 13h')
  })
})

describe('contextCaps (PLAN-CAPACITY-ALERTS: one line per account above normal; per-agent facts are evidence, never findings)', () => {
  const acct = (over: Partial<HealthContext['accounts'][number]> = {}): HealthContext['accounts'][number] => ({ id: 'acct', label: 'Default Claude', level: 'tight', why: '120 % of what is left would be used before the reset in 60.0 h', since: 900_000, rotated: 3, paused: false, laneHold: true, cardId: null, decision: null, ...over })
  const prop = (over: Partial<HealthContext['proposals'][number]> = {}): HealthContext['proposals'][number] => ({ paneId: 'p1', tabId: 't1', name: 'Norah Z. — Accounts', role: 'worker', level: 'hard', when: 'at-boundary', why: 'lane 165/x is delivered; rotation after it is delivered and passed (or its fixes are done)', deferred: false, deferReason: null, emergency: true, protectedPane: false, account: 'acct', ...over })
  const ctx = (accounts: HealthContext['accounts'], proposals: HealthContext['proposals'] = [prop()]): HealthContext => ({
    at: 1_000_000, rotate: false, rotationsToday: 3, accounts, proposals,
    top: [{ paneId: 'p1', name: 'Norah Z. — Accounts', role: 'worker', contextPerTurn: 1_400_000, tokensPerHour: 12_000_000, level: 'hard' }, { paneId: 'p2', name: 'Priya Z. — Reviewer', role: 'reviewer', contextPerTurn: 90_000, tokensPerHour: null, level: 'ok' }],
  })
  it('tight: one amber line naming the harness actions, with the over-cap agents as evidence; normal accounts and over-cap agents alone are no finding', () => {
    const f = contextCaps(snap({ context: ctx([acct(), acct({ id: 'b', label: 'MAX2', level: 'normal' })]) }))
    expect(f.map((x) => [x.id, x.severity])).toEqual([['context-caps:tight:acct', 'amber']])
    expect(f[0].title).toBe('Capacity: Default Claude tight — WIP held, 3 rotated')
    expect(f[0].detail).toMatch(/no new lane starts on it/)
    // 191: a level never rotates by itself — with Rotate live off Health says the human is asked.
    expect(f[0].detail).toMatch(/over-threshold agents are proposed on one card; nothing rotates without your OK/)
    expect(contextCaps(snap({ context: { ...ctx([acct()]), rotate: true } }))[0].detail).toMatch(/rotate at their next boundary \(Rotate live is on\)/)
    expect(f[0].evidence).toContain('Norah Z. — Accounts: hard, hand-off after its current lane, would exhaust the account')
    expect(f[0].evidence).toContain('Norah Z. — Accounts: 1.4M/turn, 12.0M/h')
    expect(f[0].actions.map((a) => a.kind)).toEqual(['open-pane'])
    expect(contextCaps(snap({ context: ctx([acct({ level: 'normal' })]) }))).toEqual([])
    expect(contextCaps(snap({}))).toEqual([])
  })
  it('525: a tight account another account covers says new lanes still start, naming that account; held, the old words stay', () => {
    const [covered] = contextCaps(snap({ context: ctx([acct({ laneHold: false, laneCover: 'fixture-inbox' })]) }))
    expect(covered.title).toBe('Capacity: Default Claude tight — 3 rotated')
    expect(covered.detail).toContain('120 % of what is left would be used before the reset in 60.0 h. New lanes still start: fixture-inbox has room until this account resets; running lanes finish; idle agents move to accounts with headroom;')
    expect(covered.detail).not.toMatch(/no new lane starts on it/)
    expect(contextCaps(snap({ context: ctx([acct()]) }))[0].detail).toContain('. no new lane starts on it, running lanes finish; idle agents move to accounts with headroom;')
  })
  it('wall is the only red; the open card and the decision show in the title', () => {
    const open = contextCaps(snap({ context: ctx([acct({ level: 'wall', paused: true, cardId: 'c1' })]) }))
    expect(open[0]).toMatchObject({ severity: 'red', title: 'Capacity: Default Claude wall — WIP held, 3 rotated, new turns paused · card open' })
    const decided = contextCaps(snap({ context: ctx([acct({ level: 'wall', paused: true, cardId: 'c1', decision: 'pause' })]) }))
    expect(decided[0].title).toMatch(/· paused now$/)
  })
})

describe('widget-sources (map widgets)', () => {
  it('one amber finding per bound source with a problem; none without', () => {
    expect(widgetSources(snap({ widgets: [] }))).toEqual([])
    const f = widgetSources(snap({ widgets: [{ name: 'mrr', projectId: 'hw', problem: 'awaiting-approval', detail: 'first run waits for your approval' }, { name: 'q', projectId: 'hw', problem: 'failing', detail: 'exit 1' }] }))
    expect(f.map((x) => [x.code, x.severity, x.title])).toEqual([['awaiting-approval', 'amber', 'Widget source mrr waits for your approval'], ['failing', 'amber', 'Widget source q is failing']])
    expect(f[0].detail).toMatch(/approval card is in Needs you/)
  })
})

describe('450: a wall with nothing on it to decide is not an alarm', () => {
  const acct = (over: Partial<HealthContext['accounts'][number]> = {}): HealthContext['accounts'][number] => ({ id: 'acct_k3v9p2wd', label: 'fixture-inbox', level: 'wall', why: 'the week is used up (0 % left)', since: 900_000, rotated: 2, paused: true, laneHold: true, cardId: null, decision: null, ...over })
  const ctx = (accounts: HealthContext['accounts']): HealthContext => ({ at: 1_000_000, rotate: false, rotationsToday: 0, accounts, proposals: [], top: [] })
  it('amber (no founder-build toast), says nothing runs on it and never that a card asks; with agents on it the wall stays red', () => {
    const quiet = contextCaps(snap({ context: ctx([acct({ nothingToDecide: true })]) }))
    expect(quiet.map((x) => [x.id, x.severity])).toEqual([['context-caps:wall:acct_k3v9p2wd', 'amber']])
    expect(quiet[0].title).toBe('Capacity: fixture-inbox wall — nothing runs on it')
    expect(quiet[0].detail).toMatch(/^the week is used up \(0 % left\)\. No agent or lane uses it, so there is nothing to decide/)
    expect(quiet[0].detail).not.toMatch(/card/)
    expect(contextCaps(snap({ context: ctx([acct({ nothingToDecide: false, cardId: 'c1' })]) }))[0].severity).toBe('red')
  })
})

it('495 Health identifies the offline volume separately from a healthy internal disk', () => {
  const findings = scratchDisk(snap({ scratch: null, workVolumes: [
    { path: '/internal', freeBytes: 100e9, issue: null }, { path: '/Volumes/SSD', freeBytes: null, issue: 'Drive not connected' },
  ] }))
  expect(findings).toHaveLength(1)
  expect(findings[0].title).toContain('/Volumes/SSD: Drive not connected')
})

it('RC327 F1 (Kip G. X6, less its 525-only cover line): a withdrawn delegation is not Health hand-off work, and cover findings are unchanged', () => {
  const context: HealthContext = { at: NOW, top: [], proposals: [], rotationsToday: 0, rotate: false, accounts: [{ id: 'a', label: 'A', level: 'tight', why: 'low', since: BOOT, rotated: 0, paused: false, laneHold: false, cardId: null, decision: null }] }
  const baseline = snap({ panes: [pane()], context })
  const withdrawn = snap({ ...baseline, interactions: [interaction({ kind: 'delegation', status: 'withdrawn', confirmation: undefined, at: NOW - 90 * MIN, updatedAt: NOW - 80 * MIN })] })
  expect(contextCaps(withdrawn)).toEqual(contextCaps(baseline))
  expect(handoffs(withdrawn)).toEqual(handoffs(baseline))
  expect(handoffs(snap({ ...baseline, interactions: [interaction({ kind: 'delegation', status: 'failed', confirmation: undefined, at: NOW - 90 * MIN, updatedAt: NOW - 80 * MIN })] }))).not.toEqual([]) // failed stays work
})
