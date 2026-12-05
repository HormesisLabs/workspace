import { describe, it, expect } from 'vitest'
import { DELEGATION_CHECK_MS, DELEGATION_UNCHECKED, DELEGATION_UNREADABLE, delegationEvidence, filterOpenDelegations, lastTurnIsDone, planRestoreWorking, reasonFor, RESTORE_WORKING_MAX } from './restore-working'
import { restoreSignals, DELEGATION_WINDOW_MS } from './startup-scheduler'

const c = (paneId: string, lastInteractionAt = 0) => ({ paneId, lastInteractionAt })

describe('265 planRestoreWorking', () => {
  it('orders by evidence (PM r2: working, turn cut, graph, delegated) and fills only the slots left', () => {
    const plan = planRestoreWorking([c('idle'), c('deleg'), c('graph'), c('work'), c('cut')], {
      turnCut: new Set(['cut']), workingAtQuit: new Set(['work']), graphRunning: new Set(['graph']),
      delegatedBy: new Map([['deleg', ['lead']]]), restoredLeads: new Set(['lead']),
    }, 3)
    expect(plan.live).toEqual([{ paneId: 'work', reason: 'working' }, { paneId: 'cut', reason: 'turn-cut' }, { paneId: 'graph', reason: 'graph' }])
    // Both stamps on one pane: working wins.
    expect(reasonFor('both', { workingAtQuit: new Set(['both']), turnCut: new Set(['both']), restoredLeads: new Set() })).toBe('working')
    expect(plan.held).toEqual([{ paneId: 'deleg', reason: 'delegated', why: expect.stringMatching(/budget full \(3 slots/) }])
  })

  it('a delegation counts only from a lead that is itself restored; a pane with no evidence is not mid-work', () => {
    const ev = { delegatedBy: new Map([['w', ['archived-lead']]]), restoredLeads: new Set(['lead']) }
    expect(reasonFor('w', ev)).toBeNull()
    expect(reasonFor('w', { ...ev, restoredLeads: new Set(['archived-lead']) })).toBe('delegated')
    expect(reasonFor('nobody', ev)).toBeNull()
  })

  it('never starts more than RESTORE_WORKING_MAX at once, whatever the budget; no slots → all held', () => {
    const many = Array.from({ length: RESTORE_WORKING_MAX + 3 }, (_, i) => c(`p${i}`))
    const ev = { workingAtQuit: new Set(many.map(p => p.paneId)), restoredLeads: new Set<string>() }
    const big = planRestoreWorking(many, ev, Number.POSITIVE_INFINITY)
    expect(big.live).toHaveLength(RESTORE_WORKING_MAX)
    expect(big.held.every(h => /start cap/.test(h.why))).toBe(true)
    expect(planRestoreWorking(many, ev, 0).live).toEqual([])
    expect(planRestoreWorking(many, ev, -2).held).toHaveLength(many.length)
  })
})

describe('265 restoreSignals: running graph nodes and open delegations', () => {
  const now = 10 * DELEGATION_WINDOW_MS
  it('collects running nodes (not pending) and open, unanswered delegations inside the window', () => {
    const s = restoreSignals([
      { id: 'h1', at: now - 60_000, kind: 'delegation', status: 'delivered', source: { paneId: 'lead' }, target: { paneId: 'w1' } },
      { id: 'h2', at: now - 60_000, kind: 'delegation', status: 'delivered', source: { paneId: 'lead' }, target: { paneId: 'w2' } },
      { id: 'r2', at: now - 30_000, kind: 'reply', status: 'delivered', replyTo: 'h2', source: { paneId: 'w2' }, target: { paneId: 'lead' } },
      { id: 'old', at: now - DELEGATION_WINDOW_MS - 1, kind: 'delegation', status: 'delivered', source: { paneId: 'lead' }, target: { paneId: 'w3' } },
    ], [{ finished: false, nodes: [{ state: 'running', paneId: 'g1' }, { state: 'pending', paneId: 'g2' }] }, { finished: true, nodes: [{ state: 'running', paneId: 'g3' }] }], now)
    expect([...s.graphRunning!]).toEqual(['g1'])
    expect([...s.delegatedBy!.entries()]).toEqual([['w1', ['lead']]])
  })
})

describe('265 r2: the delegation window is 6 h', () => {
  it('DELEGATION_WINDOW_MS is 6 h: a 5 h old open delegation counts, a 7 h old one does not', () => {
    expect(DELEGATION_WINDOW_MS).toBe(6 * 60 * 60_000)
    const now = Date.parse('2026-09-30T20:00:00Z')
    const h = (id: string, target: string, hoursAgo: number) => ({ id, at: now - hoursAgo * 3_600_000, kind: 'delegation', status: 'delivered', source: { paneId: 'lead' }, target: { paneId: target } })
    const s = restoreSignals([h('a', 'fresh', 5), h('b', 'stale', 7)], [], now)
    expect([...s.delegatedBy!.keys()]).toEqual(['fresh'])
  })
})

const claude = (type: 'user' | 'assistant', content: unknown) => JSON.stringify({ type, message: { role: type, content } })
const prompt = claude('user', 'Lane 262: verify r3.')
const text = (t: string) => claude('assistant', [{ type: 'text', text: t }])
const tool = (name: string) => claude('assistant', [{ type: 'tool_use', id: 't', name, input: {} }])
const result = claude('user', [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }])
const codex = (role: 'user' | 'assistant', t: string) => JSON.stringify({ type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text: t }] } })

describe('265 r2 lastTurnIsDone: a finished hand-back is not mid-work', () => {
  it.each([
    ['DELIVERED', [prompt, tool('Bash'), result, text('DELIVERED: lane 262 r3, patch in tmp/next191/262/.')]],
    ['a verdict', [prompt, text('Verdict: PASS — all six checks hold.')]],
    ['a bare FAIL line', [prompt, text('FAIL\n\n1. the guard test is tautological')]],
    ['a toast sent', [prompt, tool('mcp__hormesis-workspace__workspace_toast'), result, text('Toasted the founder.')]],
    ['a question', [prompt, text('Should the guard treat tmp/ as scratch?')]],
    ['Codex DELIVERED', [codex('user', 'Lane 258 r3b.'), codex('assistant', 'DELIVERED r3b.')]],
  ])('done: %s', (_label, lines) => { expect(lastTurnIsDone(lines as string[])).toBe(true) })

  it.each([
    ['cut mid-tool', [prompt, text('Running the gate.'), tool('Bash')]],
    ['a progress note', [prompt, tool('Bash'), result, text('Rebased 260 onto 252; running the scoped tests next.')]],
    ['an earlier turn delivered, the new one is mid-work', [prompt, text('DELIVERED r2.'), claude('user', 'r3: fix F2.'), tool('Edit')]],
    ['no turn at all', []],
    ['Codex mid-turn', [codex('user', 'Lane 258.'), JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{}' } })]],
  ])('not done: %s', (_label, lines) => { expect(lastTurnIsDone(lines as string[])).toBe(false) })
})

describe('265 r2 filterOpenDelegations', () => {
  it('keeps a delegate still at work, drops one that delivered, and keeps an unreadable one UNCHECKED (r4 F1: null or a throw)', async () => {
    const tails: Record<string, string[] | null> = { busy: [prompt, tool('Bash')], done: [prompt, text('DELIVERED.')], blind: null }
    const out = await filterOpenDelegations(new Map([['busy', ['lead']], ['done', ['lead']], ['blind', ['lead']], ['throws', ['lead']]]), async id => {
      if (id === 'throws') throw new Error('EACCES')
      return tails[id]
    })
    expect([...out.kept]).toEqual([['busy', ['lead']]])
    expect([...out.unchecked.keys()].sort()).toEqual(['blind', 'throws'])
    expect(out.done).toEqual(['done'])
  })
})

describe('265 r3: a delegation check that times out keeps the protection', () => {
  it('unchecked delegations are held asleep (never live, whatever the slots); other evidence still starts live', () => {
    const plan = planRestoreWorking([c('deleg'), c('work')], {
      workingAtQuit: new Set(['work']), delegatedBy: new Map([['deleg', ['lead']]]), uncheckedDelegates: new Map([['deleg', DELEGATION_UNCHECKED]]), restoredLeads: new Set(['lead']),
    }, 60)
    expect(plan.live).toEqual([{ paneId: 'work', reason: 'working' }])
    expect(plan.held).toEqual([{ paneId: 'deleg', reason: 'delegated', why: DELEGATION_UNCHECKED }])
    expect(DELEGATION_UNCHECKED).toBe('delegation unchecked (timeout)')
  })

  it('delegationEvidence: slower than the bound or thrown → every delegate unchecked; in time → open kept, unreadable unchecked', async () => {
    expect(DELEGATION_CHECK_MS).toBe(400)
    const d = new Map([['a', ['lead']], ['b', ['lead']], ['c', ['lead']]])
    const allUnchecked = { delegatedBy: d, uncheckedDelegates: new Map([['a', DELEGATION_UNCHECKED], ['b', DELEGATION_UNCHECKED], ['c', DELEGATION_UNCHECKED]]) }
    const slow = await delegationEvidence(d, () => new Promise(() => {}), 20)
    expect(slow.patch).toEqual(allUnchecked)
    expect(slow.mark).toMatch(/3 delegation unchecked \(timeout\)/)
    const thrown = await delegationEvidence(d, async () => { throw new Error('disk') }, 20)
    expect(thrown.patch).toEqual(allUnchecked)
    const fast = await delegationEvidence(d, async () => ({ kept: new Map([['a', ['lead']]]), unchecked: new Map([['c', ['lead']]]), done: ['b'] }), 20)
    expect(fast.patch).toEqual({ delegatedBy: new Map([['a', ['lead']], ['c', ['lead']]]), uncheckedDelegates: new Map([['c', DELEGATION_UNREADABLE]]) })
    expect(fast.mark).toBe('restore delegations: 1 open, 1 delegate done, 1 delegation unchecked (transcript unreadable): kept asleep, not archived, not live')
  })

  it('r4 F1: one unreadable delegate is held asleep while a checked one beside it starts live', () => {
    const plan = planRestoreWorking([c('open'), c('blind')], {
      delegatedBy: new Map([['open', ['lead']], ['blind', ['lead']]]), uncheckedDelegates: new Map([['blind', DELEGATION_UNREADABLE]]), restoredLeads: new Set(['lead']),
    }, 60)
    expect(plan.live).toEqual([{ paneId: 'open', reason: 'delegated' }])
    expect(plan.held).toEqual([{ paneId: 'blind', reason: 'delegated', why: DELEGATION_UNREADABLE }])
  })
})

describe('265 r4 F4/F5', () => {
  it.each([
    ['Not DELIVERED yet; the gate is still running.'],
    ['I have not DELIVERED — waiting on the HEAVY slot.'],
    ['The tests will FAIL if the window is 24 h, so fixing that next.'],
    ['Next: deliver, then the verdict: PASS will follow from the verifier.'],
  ])('unfinished work is not a final report: %s', (t) => { expect(lastTurnIsDone([prompt, text(t)])).toBe(false) })

  it.each([['DELIVERED: lane 265 r4.'], ['**DELIVERED** r4 — patch in tmp/.'], ['## Verdict: FAIL'], ['- PASS: all checks hold']])(
    'an affirmative line-start report is: %s', (t) => { expect(lastTurnIsDone([prompt, text(t)])).toBe(true) })

  it('F5: an ordinary message is not an open delegation; delegation and review are', () => {
    const now = Date.parse('2026-09-30T20:00:00Z')
    const i = (id: string, kind: string, target: string) => ({ id, at: now - 1_000, kind, status: 'delivered', source: { paneId: 'lead' }, target: { paneId: target } })
    const s = restoreSignals([i('m', 'message', 'status'), i('d', 'delegation', 'dev'), i('r', 'review', 'rev')], [], now)
    expect([...s.delegatedBy!.keys()].sort()).toEqual(['dev', 'rev'])
  })
})
