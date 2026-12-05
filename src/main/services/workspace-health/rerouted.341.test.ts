import { describe, expect, it } from 'vitest'
import { INVARIANTS, reroutedNotices, type HealthSnapshot } from './invariants'

/** 341: a delivery/receipt problem or an unled agent's lateness is a Health finding, never a Needs-you ask. */
const snap = (rerouted: HealthSnapshot['reroutedNotices']) => ({ now: 2_000_000, bootAt: 0, panes: [], runs: [], interactions: [], terminals: null, notifications: null, reroutedNotices: rerouted }) as HealthSnapshot

describe('341 · rerouted notices are Health findings', () => {
  it("the sale-watch receipt ('typed, but the agent read none of it') is an amber delivery finding named by the agent", () => {
    const [f] = reroutedNotices(snap([{ key: 'perma:/r::sale-watch:turn', cls: 'health', title: 'Needs you · Roboshop · vânzări noi', detail: 'typed, but the agent read none of it', agent: 'Roboshop · vânzări noi', projectId: 'roboshop', at: 1_000_000, rule: 'declared:health' }]))
    expect(f).toMatchObject({ invariant: 'handoff', code: 'agent-delivery', severity: 'amber', title: 'Roboshop · vânzări noi: Needs you · Roboshop · vânzări noi' })
    expect(f.evidence[0]).toBe('typed, but the agent read none of it')
  })
  it('liveness with no lead is an agent-liveness finding with a Jump to pane when it has one', () => {
    const [f] = reroutedNotices(snap([{ key: 'stopped:s', cls: 'liveness', title: 'Mila G. stopped', agent: 'Mila G.', paneId: 'p', sessionId: 's', at: 1, rule: 'agent-stopped' }]))
    expect(f).toMatchObject({ code: 'agent-liveness', title: 'Mila G. stopped' })
    expect(f.actions.map(a => a.kind)).toEqual(['open-pane'])
  })
  it('is wired into the handoff invariant', () => {
    const drafts = INVARIANTS.handoff(snap([{ key: 'k', cls: 'health', title: 't', agent: 'a', at: 1, rule: 'r' }]))
    expect(drafts.some(d => d.code === 'agent-delivery')).toBe(true)
  })
})
