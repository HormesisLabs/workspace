import { describe, it, expect } from 'vitest'
import { parseGraph, type AgentGraph } from './schema'
import { step, initialRunState, parseVerdict, type RunState, type GraphAction } from './engine'

/**
 * The engine decides when an agent is sent back to redo work and when the human
 * gets woken up. Both are consequential and neither is observable from the
 * outside until it has already happened, so the policy is pinned here
 * exhaustively — no panes, no ptys, no clock.
 */

function graphOf(nodes: Record<string, unknown>): AgentGraph {
  const { graph, errors } = parseGraph({ name: 'g', nodes })
  if (!graph) throw new Error(`fixture invalid: ${errors.join('; ')}`)
  return graph
}

const types = (actions: GraphAction[]): string[] => actions.map((a) => a.type)
const find = <T extends GraphAction['type']>(actions: GraphAction[], t: T) =>
  actions.find((a) => a.type === t) as Extract<GraphAction, { type: T }> | undefined

/** Drive a node from pending to "its agent just finished a turn". */
function runToFinish(
  graph: AgentGraph,
  state: RunState,
  node: string,
  lastMessage?: string,
): { state: RunState; actions: GraphAction[] } {
  let s = step(graph, state, { kind: 'spawned', node, paneId: `pane-${node}`, sessionId: `s-${node}` }).state
  return step(graph, s, { kind: 'agent-finished', paneId: `pane-${node}`, lastMessage })
}

describe('scheduling', () => {
  const g = graphOf({
    a: { agent: 'claude', brief: 'A' },
    b: { agent: 'codex', brief: 'B', needs: ['a'] },
  })

  it('starts only nodes whose dependencies have passed', () => {
    const r = step(g, initialRunState(g, 'r1'), { kind: 'start' })
    expect(types(r.actions)).toEqual(['spawn'])
    expect(find(r.actions, 'spawn')!.node).toBe('a')
  })

  it('unblocks a dependent when its dependency passes', () => {
    const started = step(g, initialRunState(g, 'r1'), { kind: 'start' }).state
    const done = runToFinish(g, started, 'a')
    expect(done.state.nodes.a.state).toBe('passed')
    expect(find(done.actions, 'spawn')!.node).toBe('b')
  })

  it('briefs a spawned node with its own text', () => {
    const started = step(g, initialRunState(g, 'r1'), { kind: 'start' }).state
    const r = step(g, started, { kind: 'spawned', node: 'a', paneId: 'p', sessionId: 's' })
    expect(find(r.actions, 'brief')!.text).toBe('A')
  })

  it('respects the concurrency cap', () => {
    // Unbounded fan-out would spawn a machine's worth of agents in one tick.
    const wide = graphOf({
      a: { agent: 'claude', brief: 'A' },
      b: { agent: 'claude', brief: 'B' },
      c: { agent: 'claude', brief: 'C' },
    })
    const r = step(wide, initialRunState(wide, 'r'), { kind: 'start' }, { maxConcurrency: 2 })
    expect(types(r.actions)).toEqual(['spawn', 'spawn'])
  })

  it('takes the cap from the graph itself (WS-014)', () => {
    const { graph } = parseGraph({ name: 'capped', maxConcurrency: 2, nodes: {
      a: { agent: 'claude', brief: 'A' }, b: { agent: 'claude', brief: 'B' }, c: { agent: 'claude', brief: 'C' },
    } })
    const r = step(graph!, initialRunState(graph!, 'r'), { kind: 'start' })
    expect(types(r.actions)).toEqual(['spawn', 'spawn'])
  })

  it('never schedules a verifier by readiness', () => {
    // Briefing a verifier before its target has produced anything gives it
    // nothing to read.
    const gv = graphOf({
      impl: { agent: 'claude', brief: 'I' },
      verify: { agent: 'claude', brief: 'V', verifies: 'impl' },
    })
    const r = step(gv, initialRunState(gv, 'r'), { kind: 'start' })
    expect(r.actions.map((a) => (a.type === 'spawn' ? a.node : ''))).toEqual(['impl'])
  })

  it('ignores a stop event from a pane outside the run', () => {
    const started = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    const r = step(g, started, { kind: 'agent-finished', paneId: 'someone-elses-pane' })
    expect(r.actions).toEqual([])
  })
})

describe('verification', () => {
  const g = graphOf({
    impl: { agent: 'claude', brief: 'Implement' },
    verify: { agent: 'claude', brief: 'Check', verifies: 'impl' },
    ship: { agent: 'claude', brief: 'Ship', needs: ['impl'] },
  })

  function upToVerifierRunning(): RunState {
    const started = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    const afterImpl = runToFinish(g, started, 'impl')
    // impl parks; the verifier is summoned
    expect(afterImpl.state.nodes.impl.state).toBe('awaiting-verify')
    expect(find(afterImpl.actions, 'spawn')!.node).toBe('verify')
    return step(g, afterImpl.state, {
      kind: 'spawned',
      node: 'verify',
      paneId: 'pane-verify',
      sessionId: 's-verify',
    }).state
  }

  it('a producer parks in awaiting-verify and does NOT unblock dependents', () => {
    const started = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    const afterImpl = runToFinish(g, started, 'impl')
    // `ship` needs impl, and impl has not passed — only the verifier spawns.
    expect(afterImpl.actions.filter((a) => a.type === 'spawn').map((a) => a.node)).toEqual(['verify'])
    expect(afterImpl.state.nodes.ship.state).toBe('pending')
  })

  it('PASS passes the target and unblocks its dependents', () => {
    const s = upToVerifierRunning()
    const r = step(g, s, { kind: 'agent-finished', paneId: 'pane-verify', lastMessage: 'VERDICT: PASS' })
    expect(r.state.nodes.impl.state).toBe('passed')
    expect(find(r.actions, 'spawn')!.node).toBe('ship')
  })

  it('FAIL sends the PRODUCER back carrying the verifier\'s exact complaint', () => {
    const s = upToVerifierRunning()
    const r = step(g, s, {
      kind: 'agent-finished',
      paneId: 'pane-verify',
      lastMessage: 'VERDICT: FAIL — the retry loop is unbounded',
    })
    expect(r.state.nodes.impl.state).toBe('running')
    expect(r.state.nodes.impl.attempts).toBe(1)
    const brief = find(r.actions, 'brief')!
    expect(brief.node).toBe('impl')
    expect(brief.text).toContain('the retry loop is unbounded')
    // Dependents must not proceed on rejected work.
    expect(r.state.nodes.ship.state).toBe('pending')
  })

  it('re-arms the verifier so it checks the next attempt too', () => {
    // Leaving it 'passed' would let attempt 2 through unchecked.
    const s = upToVerifierRunning()
    const r = step(g, s, { kind: 'agent-finished', paneId: 'pane-verify', lastMessage: 'VERDICT: FAIL — no' })
    expect(r.state.nodes.verify.state).toBe('pending')
  })

  it('re-checks with the SAME verifier pane rather than spawning another', () => {
    // A verifier that rejected work is re-armed. Its pane is idle, not dead —
    // spawning a second one would leave one verifier pane per attempt in the
    // sidebar and discard the context of what it already rejected.
    const s = upToVerifierRunning()
    const rejected = step(g, s, {
      kind: 'agent-finished',
      paneId: 'pane-verify',
      lastMessage: 'VERDICT: FAIL — nope',
    }).state
    // producer finishes its retry
    const again = step(g, rejected, { kind: 'agent-finished', paneId: 'pane-impl' })
    expect(again.actions.filter((a) => a.type === 'spawn')).toHaveLength(0)
    const rebrief = find(again.actions, 'brief')!
    expect(rebrief.node).toBe('verify')
    expect(rebrief.paneId).toBe('pane-verify')
    expect(rebrief.text).toMatch(/reworked/i)
  })

  it('escalates and fails the target after maxAttempts, leaving dependents blocked', () => {
    const gg = graphOf({
      impl: { agent: 'claude', brief: 'I' },
      verify: { agent: 'claude', brief: 'V', verifies: 'impl', maxAttempts: 2 },
      ship: { agent: 'claude', brief: 'S', needs: ['impl'] },
    })
    let s = step(gg, initialRunState(gg, 'r'), { kind: 'start' }).state
    let actions: GraphAction[] = []
    for (let attempt = 0; attempt < 2; attempt++) {
      const after = runToFinish(gg, s, 'impl')
      s = after.state
      s = step(gg, s, { kind: 'spawned', node: 'verify', paneId: 'pane-verify', sessionId: 's-v' }).state
      const v = step(gg, s, {
        kind: 'agent-finished',
        paneId: 'pane-verify',
        lastMessage: 'VERDICT: FAIL — still broken',
      })
      s = v.state
      actions = v.actions
    }
    expect(s.nodes.impl.state).toBe('failed')
    expect(s.nodes.ship.state).toBe('pending')
    const esc = find(actions, 'escalate')!
    expect(esc.node).toBe('impl')
    expect(esc.reason).toContain('still broken')
  })
})

describe('gates', () => {
  const g = graphOf({
    impl: { agent: 'claude', brief: 'I' },
    verify: { agent: 'claude', brief: 'V', verifies: 'impl', gate: 'npm test' },
  })

  function verifierAnswered(msg: string) {
    let s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    s = runToFinish(g, s, 'impl').state
    s = step(g, s, { kind: 'spawned', node: 'verify', paneId: 'pane-verify', sessionId: 's-v' }).state
    return step(g, s, { kind: 'agent-finished', paneId: 'pane-verify', lastMessage: msg })
  }

  it('defers the verdict until the gate has run', () => {
    const r = verifierAnswered('VERDICT: PASS')
    expect(types(r.actions)).toEqual(['run-gate'])
    expect(r.state.nodes.impl.state).toBe('awaiting-verify')
  })

  it('a failing gate OVERRIDES a PASS verdict', () => {
    // An agent can talk itself into PASS; the suite cannot.
    const answered = verifierAnswered('VERDICT: PASS')
    const r = step(g, answered.state, { kind: 'gate-result', node: 'verify', ok: false, output: '3 tests failed' })
    expect(r.state.nodes.impl.state).toBe('running')
    expect(find(r.actions, 'brief')!.text).toContain('3 tests failed')
  })

  it('a passing gate does NOT override a FAIL verdict', () => {
    // Green tests do not overrule a reviewer who found what tests do not cover.
    const answered = verifierAnswered('VERDICT: FAIL — races under load')
    const r = step(g, answered.state, { kind: 'gate-result', node: 'verify', ok: true })
    expect(r.state.nodes.impl.state).toBe('running')
    expect(find(r.actions, 'brief')!.text).toContain('races under load')
  })

  it('a passing gate and a PASS verdict pass the target', () => {
    const answered = verifierAnswered('VERDICT: PASS')
    const r = step(g, answered.state, { kind: 'gate-result', node: 'verify', ok: true })
    expect(r.state.nodes.impl.state).toBe('passed')
  })
})

describe('parseVerdict', () => {
  it('reads both verdicts and the reason', () => {
    expect(parseVerdict('VERDICT: PASS').kind).toBe('pass')
    expect(parseVerdict('verdict: pass').kind).toBe('pass')
    const f = parseVerdict('blah\nVERDICT: FAIL — missing tests')
    expect(f.kind).toBe('reject')
    expect(f.reason).toBe('missing tests')
  })

  it('treats a MISSING verdict as failure, never approval', () => {
    // An agent that errored, wandered off, or answered a different question has
    // not approved anything. Defaulting to pass would let work through exactly
    // when the verifier was least reliable.
    for (const msg of [undefined, '', '   ', 'Looks good to me!', 'I think it is fine']) {
      const v = parseVerdict(msg)
      expect(v.kind, JSON.stringify(msg)).toBe('incomplete')
      expect(v.reason).toBeTruthy()
    }
  })
})

describe('run completion', () => {
  it('reports finished-ok when every node passed', () => {
    const g = graphOf({ a: { agent: 'claude', brief: 'A' } })
    const s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    const r = runToFinish(g, s, 'a')
    expect(find(r.actions, 'finished')).toEqual({ type: 'finished', ok: true })
  })

  it('reports finished-not-ok when a node failed', () => {
    const g = graphOf({
      impl: { agent: 'claude', brief: 'I' },
      verify: { agent: 'claude', brief: 'V', verifies: 'impl', maxAttempts: 1 },
    })
    let s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    s = runToFinish(g, s, 'impl').state
    s = step(g, s, { kind: 'spawned', node: 'verify', paneId: 'pv', sessionId: 'sv' }).state
    const r = step(g, s, { kind: 'agent-finished', paneId: 'pv', lastMessage: 'VERDICT: FAIL — no' })
    expect(find(r.actions, 'finished')).toEqual({ type: 'finished', ok: false })
  })
})

describe('release execution regressions', () => {
  it('waits for a verifier’s additional dependencies', () => {
    const g = graphOf({
      a: { agent: 'codex', brief: 'A' },
      b: { agent: 'codex', brief: 'B' },
      v: { agent: 'claude', brief: 'V', verifies: 'a', needs: ['b'] },
    })
    const s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    const a = runToFinish(g, s, 'a')
    expect(a.actions).toEqual([])
    const b = runToFinish(g, a.state, 'b')
    expect(find(b.actions, 'spawn')?.node).toBe('v')
  })
  it('ignores events once the run has stopped', () => {
    const g = graphOf({ a: { agent: 'codex', brief: 'A' } })
    const s = initialRunState(g, 'r')
    s.finished = { ok: false, at: 1 }
    expect(step(g, s, { kind: 'start' }).actions).toEqual([])
  })
  it('does not run the gate twice for a duplicate completion hook', () => {
    const g = graphOf({ a: { agent: 'codex', brief: 'A' }, v: { agent: 'claude', brief: 'V', verifies: 'a', gate: 'true' } })
    const s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    const a = runToFinish(g, s, 'a')
    const v = runToFinish(g, a.state, 'v', 'VERDICT: PASS')
    expect(step(g, v.state, { kind: 'agent-finished', paneId: 'pane-v', lastMessage: 'VERDICT: PASS' }).actions).toEqual([])
  })
  it('uses the closing verdict instead of an earlier quoted PASS', () => {
    expect(parseVerdict('Earlier: VERDICT: PASS\nThe implementation is broken.\nVERDICT: FAIL — missing tests').kind).not.toBe('pass')
    expect(parseVerdict('Example: VERDICT: PASS\nI have not reviewed the code.').kind).not.toBe('pass')
  })
})

/**
 * Acceptance protocol (PLAN-GRAPH-ACCEPTANCE-2026-09-12, P0).
 *
 * The distinction these pin: a reviewer that JUDGED the work and rejected it is
 * a different event from a reviewer that never delivered a usable judgement.
 * Conflating them charged the producer's repair budget for the reviewer's
 * malfunction and sent it back with an un-actionable complaint.
 */
describe('review protocol vs substantive rejection', () => {
  const g = graphOf({
    impl: { agent: 'claude', brief: 'Implement' },
    verify: { agent: 'claude', brief: 'Check', verifies: 'impl', maxAttempts: 3 },
  })

  /** impl finishes, verify is spawned and briefed, verify answers `msg`. */
  function reviewed(msg: string | undefined, opts: { candidate?: string } = {}) {
    let s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    s = step(g, s, { kind: 'spawned', node: 'impl', paneId: 'p-impl', sessionId: 's-impl' }).state
    s = step(g, s, { kind: 'agent-finished', paneId: 'p-impl', candidate: opts.candidate }).state
    s = step(g, s, { kind: 'spawned', node: 'verify', paneId: 'p-ver', sessionId: 's-ver' }).state
    return { before: s, after: step(g, s, { kind: 'agent-finished', paneId: 'p-ver', lastMessage: msg }) }
  }

  it('an unusable review does NOT spend the producer repair budget', () => {
    const { after } = reviewed('I had a look and it seems fine')
    expect(after.state.nodes.impl.attempts).toBe(0)
    expect(after.state.nodes.verify.reviewAttempts).toBe(1)
  })

  it('correlates a protocol retry independently of the unusable review', () => {
    const { before, after } = reviewed('No verdict supplied')
    expect(after.state.nodes.verify.attemptId).not.toBe(before.nodes.verify.attemptId)
    const stale = step(g, after.state, { kind: 'agent-finished', paneId: 'p-ver',
      attemptId: before.nodes.verify.attemptId, lastMessage: 'VERDICT: PASS' })
    expect(stale.actions).toEqual([])
    expect(stale.state.nodes.impl.state).toBe('awaiting-verify')
  })

  it('an unusable review leaves the work unreviewed, not rejected and not accepted', () => {
    const { after } = reviewed(undefined)
    expect(after.state.nodes.impl.state).toBe('awaiting-verify')
  })

  it('an unusable review re-briefs the REVIEWER with the protocol it missed', () => {
    const { after } = reviewed('Looks good!')
    const brief = find(after.actions, 'brief')!
    expect(brief.node).toBe('verify')
    expect(brief.text).toContain('VERDICT: PASS')
    // and not the producer, with nonsense as its complaint
    expect(after.actions.filter((a) => a.type === 'brief').map((a) => a.node)).not.toContain('impl')
  })

  it('a substantive rejection still spends the producer budget', () => {
    const { after } = reviewed('VERDICT: FAIL — no tests')
    expect(after.state.nodes.impl.attempts).toBe(1)
    expect(after.state.nodes.verify.reviewAttempts).toBe(0)
    expect(find(after.actions, 'brief')!.node).toBe('impl')
  })

  it('an exhausted review budget escalates a REVIEW blocker, not a failed producer', () => {
    // DEFAULT_MAX_REVIEW_ATTEMPTS is 2, so the second unusable review exhausts
    // it. Asserted unconditionally: an escalation that only sometimes happens
    // is the bug this guards against.
    const first = reviewed('no verdict here').after
    expect(first.state.nodes.verify.reviewAttempts).toBe(1)
    expect(first.state.nodes.verify.state).toBe('running')

    const second = step(g, first.state, { kind: 'agent-finished', paneId: 'p-ver', lastMessage: 'still nothing' })
    expect(second.state.nodes.verify.reviewAttempts).toBe(2)
    expect(second.state.nodes.verify.state).toBe('failed')

    const esc = find(second.actions, 'escalate')!
    expect(esc.node).toBe('verify')
    expect(esc.reason).toMatch(/unreviewed, not rejected/)
    // The producer is neither accepted nor blamed.
    expect(second.state.nodes.impl.state).toBe('awaiting-verify')
    expect(second.state.nodes.impl.attempts).toBe(0)
  })

  it('keeps an immutable record of every judgement', () => {
    // A later PASS must not erase an earlier FAIL: historical findings are
    // evidence, not superseded state.
    const { after } = reviewed('VERDICT: FAIL — missing tests')
    expect(after.state.nodes.impl.history?.map((h) => h.kind)).toEqual(['reject'])
    expect(after.state.nodes.impl.history?.[0].reason).toBe('missing tests')
  })
})

describe('gates and unusable reviews', () => {
  const g = graphOf({
    impl: { agent: 'claude', brief: 'Implement' },
    verify: { agent: 'claude', brief: 'Check', verifies: 'impl', gate: 'exit 1' },
  })

  it('does not run the gate at all when the review is unusable', () => {
    // Otherwise a failing gate turns "the reviewer never answered" into a
    // substantive rejection the producer is charged for.
    let s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    s = step(g, s, { kind: 'spawned', node: 'impl', paneId: 'p-impl', sessionId: 's-impl' }).state
    s = step(g, s, { kind: 'agent-finished', paneId: 'p-impl' }).state
    s = step(g, s, { kind: 'spawned', node: 'verify', paneId: 'p-ver', sessionId: 's-ver' }).state
    const r = step(g, s, { kind: 'agent-finished', paneId: 'p-ver', lastMessage: 'dunno' })
    expect(r.actions.filter((a) => a.type === 'run-gate')).toHaveLength(0)
    expect(r.state.nodes.impl.attempts).toBe(0)
  })
})

describe('attempt correlation', () => {
  const g = graphOf({
    impl: { agent: 'claude', brief: 'Implement' },
    verify: { agent: 'claude', brief: 'Check', verifies: 'impl', gate: 'true' },
  })

  it('changes repair and re-review identities while rejecting late completion and gate evidence', () => {
    let s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    s = step(g, s, { kind: 'spawned', node: 'impl', paneId: 'p-impl', sessionId: 's-impl' }).state
    const firstProducer = s.nodes.impl.attemptId
    s = step(g, s, { kind: 'agent-finished', paneId: 'p-impl', candidate: 'v1' }).state
    s = step(g, s, { kind: 'spawned', node: 'verify', paneId: 'p-ver', sessionId: 's-ver' }).state
    const firstReview = s.nodes.verify.attemptId
    s = step(g, s, { kind: 'agent-finished', paneId: 'p-ver', lastMessage: 'VERDICT: FAIL — missing evidence' }).state
    s = step(g, s, { kind: 'gate-result', node: 'verify', ok: true, attemptId: firstReview, targetCandidate: 'v1' }).state
    const repairedProducer = s.nodes.impl.attemptId
    expect(repairedProducer).not.toBe(firstProducer)
    expect(s.nodes.impl.history).toContainEqual(expect.objectContaining({ attemptId: firstProducer, kind: 'reject', candidate: 'v1' }))
    const staleProducer = step(g, s, { kind: 'agent-finished', paneId: 'p-impl', attemptId: firstProducer, candidate: 'stale' })
    expect(staleProducer.actions).toEqual([])
    expect(staleProducer.state.nodes.impl.state).toBe('running')
    s = step(g, s, { kind: 'agent-finished', paneId: 'p-impl', attemptId: repairedProducer, candidate: 'v2' }).state
    const repairedReview = s.nodes.verify.attemptId
    expect(repairedReview).not.toBe(firstReview)
    s = step(g, s, { kind: 'agent-finished', paneId: 'p-ver', attemptId: repairedReview, lastMessage: 'VERDICT: PASS', targetCandidate: 'v2' }).state
    const staleGate = step(g, s, { kind: 'gate-result', node: 'verify', ok: true, attemptId: firstReview, targetCandidate: 'stale' })
    expect(staleGate.actions).toEqual([])
    expect(staleGate.state.nodes.impl).toMatchObject({ state: 'awaiting-verify', candidate: 'v2' })
    s = step(g, s, { kind: 'gate-result', node: 'verify', ok: true, attemptId: repairedReview, targetCandidate: 'v2' }).state
    expect(s.nodes.impl).toMatchObject({ state: 'passed', attemptId: repairedProducer })
    expect(s.nodes.impl.history).toContainEqual(expect.objectContaining({ attemptId: repairedProducer, kind: 'pass', candidate: 'v2' }))
  })

  it('ignores a completion carrying a previous attempt id', () => {
    // A pane outlives many attempts, so pane identity alone cannot reject a
    // delayed or duplicated Stop hook.
    let s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    s = step(g, s, { kind: 'spawned', node: 'impl', paneId: 'p-impl', sessionId: 's-impl' }).state
    const current = s.nodes.impl.attemptId
    expect(current).toBeTruthy()
    const r = step(g, s, { kind: 'agent-finished', paneId: 'p-impl', attemptId: 'impl#9.9' })
    expect(r.state.nodes.impl.state).toBe('running')
    expect(r.actions).toEqual([])
  })

  it('ignores a gate result issued for a previous attempt', () => {
    let s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    s = step(g, s, { kind: 'spawned', node: 'impl', paneId: 'p-impl', sessionId: 's-impl' }).state
    s = step(g, s, { kind: 'agent-finished', paneId: 'p-impl' }).state
    s = step(g, s, { kind: 'spawned', node: 'verify', paneId: 'p-ver', sessionId: 's-ver' }).state
    const gated = step(g, s, { kind: 'agent-finished', paneId: 'p-ver', lastMessage: 'VERDICT: PASS' })
    expect(find(gated.actions, 'run-gate')!.attemptId).toBe(gated.state.nodes.verify.attemptId)
    const stale = step(g, gated.state, { kind: 'gate-result', node: 'verify', ok: true, attemptId: 'verify#7.7' })
    expect(stale.state.nodes.impl.state).toBe('awaiting-verify')
  })
})

describe('candidate identity', () => {
  const g = graphOf({
    impl: { agent: 'claude', brief: 'Implement' },
    verify: { agent: 'claude', brief: 'Check', verifies: 'impl', gate: 'true' },
  })

  function upToGate(candidateAtFinish: string, candidateNow?: string) {
    let s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    s = step(g, s, { kind: 'spawned', node: 'impl', paneId: 'p-impl', sessionId: 's-impl' }).state
    s = step(g, s, { kind: 'agent-finished', paneId: 'p-impl', candidate: candidateAtFinish }).state
    s = step(g, s, { kind: 'spawned', node: 'verify', paneId: 'p-ver', sessionId: 's-ver' }).state
    expect(s.nodes.verify.reviewedCandidate).toBe(candidateAtFinish)
    s = step(g, s, { kind: 'agent-finished', paneId: 'p-ver', lastMessage: 'VERDICT: PASS' }).state
    // the work moves on WHILE the gate runs
    if (candidateNow) s = { ...s, nodes: { ...s.nodes, impl: { ...s.nodes.impl, candidate: candidateNow } } }
    return step(g, s, { kind: 'gate-result', node: 'verify', ok: true, attemptId: s.nodes.verify.attemptId })
  }

  it('accepts when the reviewed identity still matches the candidate', () => {
    expect(upToGate('abc123').state.nodes.impl.state).toBe('passed')
  })

  it('re-checks the candidate AFTER the gate, not only when the reviewer started', () => {
    // The gate is async. If the tree changed while it ran, the PASS describes
    // work that is no longer the candidate.
    const r = upToGate('abc123', 'def456')
    expect(r.state.nodes.impl.state).not.toBe('passed')
    expect(r.state.nodes.impl.attempts).toBe(0) // the producer is not blamed
    // Nor the reviewer: the re-review is bound to the candidate at gate exit.
    expect(r.state.nodes.verify).toMatchObject({ reviewAttempts: 0, reviewedCandidate: 'def456', staleRebinds: 1 })
  })
})

describe('restored snapshots', () => {
  it('an old snapshot without reviewAttempts retries instead of producing NaN', () => {
    const g = graphOf({
      impl: { agent: 'claude', brief: 'I' },
      verify: { agent: 'claude', brief: 'V', verifies: 'impl' },
    })
    // Shape written before reviewAttempts existed.
    const old: RunState = {
      runId: 'r',
      graphName: 'g',
      group: 'g',
      nodes: {
        impl: { state: 'awaiting-verify', attempts: 0 } as never,
        verify: { state: 'running', paneId: 'p-ver', sessionId: 's-ver', attempts: 0 } as never,
      },
    }
    const r = step(g, old, { kind: 'agent-finished', paneId: 'p-ver', lastMessage: 'no verdict' })
    expect(r.state.nodes.verify.reviewAttempts).toBe(1)
    expect(Number.isNaN(r.state.nodes.verify.reviewAttempts)).toBe(false)
  })
})

describe('candidate refreshed at judgement time', () => {
  const g = graphOf({
    impl: { agent: 'claude', brief: 'I' },
    verify: { agent: 'claude', brief: 'V', verifies: 'impl', gate: 'true' },
  })
  const upToReviewer = () => {
    let s = step(g, initialRunState(g, 'r'), { kind: 'start' }).state
    s = step(g, s, { kind: 'spawned', node: 'impl', paneId: 'p-i', sessionId: 's-i' }).state
    s = step(g, s, { kind: 'agent-finished', paneId: 'p-i', candidate: 'v1' }).state
    return step(g, s, { kind: 'spawned', node: 'verify', paneId: 'p-v', sessionId: 's-v' }).state
  }

  it('an edit made DURING the review invalidates the PASS', () => {
    // The reviewer was bound to v1 when it started. Someone edited the tree
    // while it read; its approval describes work that no longer exists.
    // Ungated verifier, so the verdict is judged immediately rather than
    // deferred to a gate (that window is the next test).
    const ng = graphOf({
      impl: { agent: 'claude', brief: 'I' },
      verify: { agent: 'claude', brief: 'V', verifies: 'impl' },
    })
    let s = step(ng, initialRunState(ng, 'r'), { kind: 'start' }).state
    s = step(ng, s, { kind: 'spawned', node: 'impl', paneId: 'p-i', sessionId: 's-i' }).state
    s = step(ng, s, { kind: 'agent-finished', paneId: 'p-i', candidate: 'v1' }).state
    s = step(ng, s, { kind: 'spawned', node: 'verify', paneId: 'p-v', sessionId: 's-v' }).state
    const r = step(ng, s, { kind: 'agent-finished', paneId: 'p-v', lastMessage: 'VERDICT: PASS', targetCandidate: 'v2' })
    expect(r.state.nodes.impl.state).not.toBe('passed')
    expect(r.state.nodes.impl.attempts).toBe(0)
    // The work moved, the reviewer did nothing wrong: free retry, re-bound to what exists now (WS-019).
    expect(r.state.nodes.verify).toMatchObject({ reviewAttempts: 0, reviewedCandidate: 'v2', staleRebinds: 1, state: 'running' })
    expect((r.actions.find(x => x.type === 'brief') as { text: string }).text).toMatch(/bound to v1, and the work is now v2\. .*Review the CURRENT work \(v2\)/)
    expect(r.state.nodes.verify.history?.at(-1)).toMatchObject({ kind: 'incomplete', candidate: 'v1' })
    // Its next PASS covers v2 and is accepted.
    const ok = step(ng, r.state, { kind: 'agent-finished', paneId: 'p-v', lastMessage: 'VERDICT: PASS', targetCandidate: 'v2', attemptId: r.state.nodes.verify.attemptId })
    expect(ok.state.nodes.impl.state).toBe('passed')
  })

  it('a free re-bind mints a new attempt id, so a replayed stale PASS cannot accept the new candidate', () => {
    const ng = graphOf({ impl: { agent: 'claude', brief: 'I' }, verify: { agent: 'claude', brief: 'V', verifies: 'impl' } })
    let s = step(ng, initialRunState(ng, 'r'), { kind: 'start' }).state
    s = step(ng, s, { kind: 'spawned', node: 'impl', paneId: 'p-i', sessionId: 's-i' }).state
    s = step(ng, s, { kind: 'agent-finished', paneId: 'p-i', candidate: 'A' }).state
    s = step(ng, s, { kind: 'spawned', node: 'verify', paneId: 'p-v', sessionId: 's-v' }).state
    const staleAttempt = s.nodes.verify.attemptId
    const rebound = step(ng, s, { kind: 'agent-finished', paneId: 'p-v', lastMessage: 'VERDICT: PASS', targetCandidate: 'B', attemptId: staleAttempt }).state
    expect(rebound.nodes.verify.attemptId).not.toBe(staleAttempt)
    // A late duplicate of the SAME stale PASS, carrying its original attempt id, is dropped.
    const replay = step(ng, rebound, { kind: 'agent-finished', paneId: 'p-v', lastMessage: 'VERDICT: PASS', targetCandidate: 'B', attemptId: staleAttempt })
    expect(replay.state.nodes.impl.state).not.toBe('passed')
    expect(replay.state.nodes.verify.state).toBe('running')
  })

  it('a tree that keeps moving is charged to the reviewer after the free re-binds', () => {
    const ng = graphOf({ impl: { agent: 'claude', brief: 'I' }, verify: { agent: 'claude', brief: 'V', verifies: 'impl' } })
    let s = step(ng, initialRunState(ng, 'r'), { kind: 'start' }).state
    s = step(ng, s, { kind: 'spawned', node: 'impl', paneId: 'p-i', sessionId: 's-i' }).state
    s = step(ng, s, { kind: 'agent-finished', paneId: 'p-i', candidate: 'v1' }).state
    s = step(ng, s, { kind: 'spawned', node: 'verify', paneId: 'p-v', sessionId: 's-v' }).state
    for (const next of ['v2', 'v3', 'v4', 'v5']) {
      if (s.finished || s.nodes.verify.state !== 'running') break
      s = step(ng, s, { kind: 'agent-finished', paneId: 'p-v', lastMessage: 'VERDICT: PASS', targetCandidate: next, attemptId: s.nodes.verify.attemptId }).state
    }
    expect(s.nodes.verify.staleRebinds).toBe(2)
    expect(s.nodes.verify.state).toBe('failed')
    expect(s.nodes.impl.state).not.toBe('passed')
  })

  it('an edit made while the GATE runs invalidates the PASS', () => {
    const s = upToReviewer()
    const gated = step(g, s, { kind: 'agent-finished', paneId: 'p-v', lastMessage: 'VERDICT: PASS', targetCandidate: 'v1' })
    const r = step(g, gated.state, {
      kind: 'gate-result', node: 'verify', ok: true,
      attemptId: gated.state.nodes.verify.attemptId, targetCandidate: 'v2',
    })
    expect(r.state.nodes.impl.state).not.toBe('passed')
  })

  it('accepts when the tree did not move', () => {
    const s = upToReviewer()
    const gated = step(g, s, { kind: 'agent-finished', paneId: 'p-v', lastMessage: 'VERDICT: PASS', targetCandidate: 'v1' })
    const r = step(g, gated.state, {
      kind: 'gate-result', node: 'verify', ok: true,
      attemptId: gated.state.nodes.verify.attemptId, targetCandidate: 'v1',
    })
    expect(r.state.nodes.impl.state).toBe('passed')
  })
})

describe('direction changes (requirements revisions)', () => {
  const g = () => parseGraph({ name: 'dir', nodes: {
    impl: { agent: 'codex', brief: 'Implement grouping' },
    impl_review: { agent: 'claude', brief: 'Review grouping', verifies: 'impl' },
    later: { agent: 'codex', brief: 'Build on grouping', needs: ['impl'] },
    other: { agent: 'codex', brief: 'Unrelated rendering work' },
  } }).graph!
  const decide = (nodes: string[] | 'all', id = 'd1') => ({ kind: 'decision' as const, id, summary: 'Group by merchant, not by date', source: 'user', at: 1000, nodes })
  function boot() {
    const graph = g()
    let st = step(graph, initialRunState(graph, 'r'), { kind: 'start' }).state
    st = step(graph, st, { kind: 'spawned', node: 'impl', paneId: 'p-impl', sessionId: 's-impl' }).state
    st = step(graph, st, { kind: 'spawned', node: 'other', paneId: 'p-other', sessionId: 's-other' }).state
    return { graph, st }
  }

  it('mid-implementation: tells the affected agent now, leaves unaffected work alone, and is idempotent', () => {
    const { graph, st } = boot()
    const r = step(graph, st, decide(['impl']))
    expect(r.state.requirements?.revision).toBe(1)
    const notices = r.actions.filter(a => a.type === 'notify')
    expect(notices.map(a => (a as { node: string }).node)).toEqual(['impl'])
    expect(r.state.nodes.impl).toMatchObject({ state: 'running', revising: { revision: 1 } })
    expect(r.state.nodes.other.revising).toBeUndefined()
    expect(step(graph, r.state, decide(['impl'])).actions).toEqual([])
  })

  it('before a pending node starts: the node starts under the new revision and its direction text includes it', async () => {
    const { graph, st } = boot()
    const { directionText } = await import('./engine')
    let s1 = step(graph, st, decide(['later'])).state
    expect(directionText(graph, s1, 'later')).toContain('Group by merchant')
    expect(directionText(graph, s1, 'other')).toBe('')
    s1 = step(graph, s1, { kind: 'agent-finished', paneId: 'p-impl', lastMessage: 'done', attemptId: s1.nodes.impl.attemptId }).state
    s1 = step(graph, s1, { kind: 'spawned', node: 'impl_review', paneId: 'p-rev', sessionId: 's-rev' }).state
    const passed = step(graph, s1, { kind: 'agent-finished', paneId: 'p-rev', lastMessage: 'VERDICT: PASS', attemptId: s1.nodes.impl_review.attemptId })
    expect(passed.state.nodes.later).toMatchObject({ state: 'running', requirementsRevision: 1 })
  })

  it('during review: a verdict started under the old revision is kept as history and the reviewer re-reviews without spending its budget', () => {
    const { graph, st } = boot()
    let s1 = step(graph, st, { kind: 'agent-finished', paneId: 'p-impl', lastMessage: 'done', attemptId: st.nodes.impl.attemptId }).state
    s1 = step(graph, s1, { kind: 'spawned', node: 'impl_review', paneId: 'p-rev', sessionId: 's-rev' }).state
    expect(s1.nodes.impl_review.requirementsRevision).toBe(0)
    const d = step(graph, s1, decide(['impl']))
    expect(d.actions.filter(a => a.type === 'notify').map(a => (a as { node: string }).node).sort()).toEqual(['impl', 'impl_review'])
    const v = step(graph, d.state, { kind: 'agent-finished', paneId: 'p-rev', lastMessage: 'VERDICT: PASS', attemptId: d.state.nodes.impl_review.attemptId })
    expect(v.state.nodes.impl.state).toBe('awaiting-verify') // not accepted under the old criteria
    expect(v.state.nodes.impl_review).toMatchObject({ state: 'running', reviewAttempts: 0, requirementsRevision: 1 })
    expect(v.state.nodes.impl_review.history?.at(-1)?.reason).toMatch(/started under requirements r0.*kept as history: PASS/)
    expect(v.state.nodes.later.state).toBe('pending')
  })

  it('after acceptance: reopens the review, holds dependents that have not started, and keeps the earlier PASS as history', () => {
    const { graph, st } = boot()
    let s1 = step(graph, st, { kind: 'agent-finished', paneId: 'p-impl', lastMessage: 'done', attemptId: st.nodes.impl.attemptId }).state
    s1 = step(graph, s1, { kind: 'spawned', node: 'impl_review', paneId: 'p-rev', sessionId: 's-rev' }).state
    s1 = step(graph, s1, { kind: 'agent-finished', paneId: 'p-rev', lastMessage: 'VERDICT: PASS', attemptId: s1.nodes.impl_review.attemptId }).state
    expect(s1.nodes.impl.state).toBe('passed')
    // `later` was scheduled by that pass; decide before it spawns and it keeps running untouched (not in scope).
    const d = step(graph, s1, decide(['impl'], 'd2'))
    expect(d.state.nodes.impl.state).toBe('awaiting-verify')
    expect(d.state.nodes.impl.history?.map(h => h.kind)).toEqual(['pass', 'incomplete'])
    expect(d.state.nodes.impl_review).toMatchObject({ state: 'running', requirementsRevision: 1 })
    const rebrief = d.actions.find(a => a.type === 'brief' && a.node === 'impl_review') as { text: string } | undefined
    expect(rebrief?.text).toMatch(/Review "impl" again: Direction changed/)
    expect(d.state.nodes.other.state).toBe('running')
  })

  it('tells a dependent already building on reopened work, without stopping it', () => {
    const { graph, st } = boot()
    let s1 = step(graph, st, { kind: 'agent-finished', paneId: 'p-impl', lastMessage: 'done', attemptId: st.nodes.impl.attemptId }).state
    s1 = step(graph, s1, { kind: 'spawned', node: 'impl_review', paneId: 'p-rev', sessionId: 's-rev' }).state
    s1 = step(graph, s1, { kind: 'agent-finished', paneId: 'p-rev', lastMessage: 'VERDICT: PASS', attemptId: s1.nodes.impl_review.attemptId }).state
    s1 = step(graph, s1, { kind: 'spawned', node: 'later', paneId: 'p-later', sessionId: 's-later' }).state
    const d = step(graph, s1, decide(['impl'], 'd3'))
    expect(d.state.nodes.later).toMatchObject({ state: 'running', revising: { revision: 1 } })
    expect((d.actions.find(a => a.type === 'notify' && a.node === 'later') as { text: string }).text).toMatch(/builds on.*re-reviewed/)
    expect(d.state.nodes.other.revising).toBeUndefined()
  })
})
