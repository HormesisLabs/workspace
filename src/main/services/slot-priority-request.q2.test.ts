import { beforeEach, describe, expect, it, vi } from 'vitest'
/**
 * Q2 (358): who sets a live-slot level. r2 (review 1): the setter is the pane the call PROVES it comes from (its pane
 * token), never the claimed pane header, and an unproven call is refused, not credited to "the human". r2 (the founder,
 * card d5ef752c): `workspace.agents.priority` sets an existing agent's level with no message.
 */
const panes = vi.hoisted(() => ({
  bySession: new Map<string, { id: string; paneKind?: string; title?: string; agentIdentity?: { name: string }; sessionId?: string; archived?: unknown }>(),
}))
vi.mock('./tab-store', () => ({ tabStore: {
  findPaneBySessionId: (id: string) => (panes.bySession.has(id) ? { tabId: 't', leaf: panes.bySession.get(id) } : null),
  findPaneByAnyId: (id: string) => { const leaf = [...panes.bySession.values()].find(l => l.id === id || l.sessionId === id); return leaf ? { tabId: 't', leaf, via: 'paneId' } : null },
  findPaneById: (id: string) => { const leaf = [...panes.bySession.values()].find(l => l.id === id); return leaf ? { tabId: 't', leaf } : null },
} }))
vi.mock('./pane-token', () => ({ PANE_TOKEN_HEADER: 'x-hormesis-pane-token', sessionForPaneToken: (t: unknown) => (t === 'tok-pm' ? 's-pm' : t === 'tok-oscar' ? 's-oscar' : null) }))
const pty = vi.hoisted(() => ({ nudged: 0, holds: new Map<string, { position: number; level: string }>() }))
vi.mock('./pty-manager', () => ({ ptyManager: { nudgeBudgetWaiters: () => { pty.nudged++ }, budgetHold: (id: string) => pty.holds.get(id) ?? null } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {} }) }))
import { installSlotPriorityApi, provenSetter, slotPriorityRequest } from './slot-priority-request'
import { paneSlotLevel, resetPaneSlotLevels } from './pane-slot-levels'

const headers = (h: Record<string, string>) => (name: string) => h[name]
beforeEach(() => {
  panes.bySession.clear(); pty.holds.clear(); pty.nudged = 0; resetPaneSlotLevels()
  panes.bySession.set('s-pm', { id: 'p-pm', sessionId: 's-pm', paneKind: 'claude', agentIdentity: { name: 'Lena T.' } })
  panes.bySession.set('s-oscar', { id: 'p-oscar', sessionId: 's-oscar', paneKind: 'claude', title: 'privacy fix' })
  panes.bySession.set('s-shell', { id: 'p-shell', sessionId: 's-shell', paneKind: 'shell' })
})

describe('the setter is proven, never claimed', () => {
  it('names the pane its token proves; a claimed pane header alone proves nothing', () => {
    expect(provenSetter(headers({ 'x-hormesis-pane-token': 'tok-pm' }))).toEqual({ sessionId: 's-pm', paneId: 'p-pm', name: 'Lena T.' })
    expect(provenSetter(headers({ 'x-hormesis-source-pane': 's-pm' }))).toBeNull()
    expect(provenSetter(headers({ 'x-hormesis-pane-token': 'forged' }))).toBeNull()
  })

  it('openClaudePane / queueInput: no priority asked needs no proof; asked, it needs one (403) and a well-formed level (400)', () => {
    expect(slotPriorityRequest({}, headers({}))).toEqual({ ok: true, priority: null })
    expect(slotPriorityRequest(undefined, headers({}))).toEqual({ ok: true, priority: null })
    expect(slotPriorityRequest({ priority: 'urgent', priorityReason: 'deadline 14:00Z' }, headers({ 'x-hormesis-source-pane': 's-pm' }))).toMatchObject({ ok: false, code: 'priority-unproven', status: 403 })
    expect(slotPriorityRequest({ priority: 'urgent', priorityReason: 'deadline 14:00Z', by: 'someone else' } as never, headers({ 'x-hormesis-pane-token': 'tok-pm' })))
      .toMatchObject({ ok: true, priority: { level: 'urgent', by: 'Lena T.', why: 'deadline 14:00Z' } })
    expect(slotPriorityRequest({ priority: 'urgent' }, headers({ 'x-hormesis-pane-token': 'tok-pm' }))).toMatchObject({ ok: false, code: 'bad-priority', status: 400 })
  })
})

describe('workspace.agents.priority: an existing agent, no message', () => {
  const call = (body: Record<string, unknown>, h: Record<string, string> = { 'x-hormesis-pane-token': 'tok-pm' }) => {
    let handler!: (req: unknown, res: unknown) => void
    installSlotPriorityApi({ post: (_p: string, _a: unknown, fn: typeof handler) => { handler = fn } } as never, (() => {}) as never)
    const out: { status: number; body: Record<string, unknown> } = { status: 200, body: {} }
    const res = { status(n: number) { out.status = n; return res }, json(b: Record<string, unknown>) { out.body = b } }
    handler({ body, header: (n: string) => h[n] }, res)
    return out
  }

  it('sets the level by the proven caller, answers its place, and re-sorts the queue', () => {
    pty.holds.set('s-oscar', { position: 1, level: 'urgent' })
    const r = call({ paneId: 'p-oscar', priority: 'urgent', priorityReason: 'site down' })
    expect(r).toMatchObject({ status: 200, body: { ok: true, paneId: 'p-oscar', state: 'waiting', position: 1, priority: { level: 'urgent', by: 'Lena T.', why: 'site down' } } })
    expect(paneSlotLevel('p-oscar')).toMatchObject({ level: 'urgent', by: 'Lena T.' })
    expect(pty.nudged).toBe(1)
    expect(String(r.body.note)).toContain('stands until you reset it')
  })

  it('an asleep or live agent keeps it for its next wait; reset clears it', () => {
    expect(call({ sessionId: 's-oscar', priority: 'background' }).body).toMatchObject({ ok: true, state: 'live', priority: { level: 'background' } })
    expect(call({ paneId: 'p-oscar', reset: true }).body).toMatchObject({ ok: true, priority: null })
    expect(paneSlotLevel('p-oscar')).toBeNull()
  })

  it('refuses: unproven (403), its own pane (403), urgent without a reason, no target, not an agent, both reset and a level', () => {
    expect(call({ paneId: 'p-oscar', priority: 'normal' }, { 'x-hormesis-source-pane': 's-pm' })).toMatchObject({ status: 403, body: { code: 'priority-unproven' } })
    expect(call({ paneId: 'p-oscar', priority: 'urgent', priorityReason: 'me first' }, { 'x-hormesis-pane-token': 'tok-oscar' })).toMatchObject({ status: 403, body: { code: 'priority-self' } })
    expect(call({ paneId: 'p-oscar', priority: 'urgent' })).toMatchObject({ status: 400, body: { code: 'bad-priority' } })
    expect(call({ paneId: 'p-oscar' })).toMatchObject({ status: 400, body: { code: 'bad-priority' } })
    expect(call({ priority: 'normal' })).toMatchObject({ status: 400, body: { code: 'bad-input' } })
    expect(call({ paneId: 'p-nobody', priority: 'normal' })).toMatchObject({ status: 404 })
    expect(call({ paneId: 'p-shell', priority: 'normal' })).toMatchObject({ status: 400, body: { code: 'not-an-agent' } })
    expect(call({ paneId: 'p-oscar', priority: 'normal', reset: true })).toMatchObject({ status: 400 })
    expect(paneSlotLevel('p-oscar')).toBeNull()
  })
})
