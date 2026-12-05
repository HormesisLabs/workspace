import { describe, expect, it, vi } from 'vitest'
import { AUTO_SWITCH_DEFAULTS, type AccountProfile, type AutoSwitchSettings } from '../../../shared/accounts'
import type { AgentPaneState } from '../../../shared/agent-busy'
import { AutoSwitchController, FAILED_MOVE_RETRY_MS, LIMIT_FRESH_MS, RESEND_FRESH_MS, WALL_HORIZON_MS, acceptStopFailure, agentAutoSwitchPatchAllowed, isAccountLimitError, lastUnansweredPrompt, resendWhenSafe, type AutoPane, type QuotaView } from './autoswitch'

const prof = (id: string): AccountProfile => ({ id, label: id.toUpperCase(), provider: 'claude', configDir: `/${id}`, createdAt: 0 })

function rig(over: { settings?: Partial<AutoSwitchSettings>; quota?: Record<string, QuotaView | null>; panes?: AutoPane[]; usable?: string[]; sameAccount?: (a: string, b: string) => boolean; wallAt?: Record<string, number | null> } = {}) {
  let now = 1_000_000
  const settings: AutoSwitchSettings = { ...AUTO_SWITCH_DEFAULTS, enabled: true, policyAcceptedAt: 1, profileIds: ['a', 'b', 'c'], ...over.settings }
  const quota: Record<string, QuotaView | null> = { a: null, b: null, c: null, ...over.quota }
  const panes: AutoPane[] = over.panes ?? []
  const notices: unknown[] = []
  const move = vi.fn(async (paneId: string, to: string, _reason: string) => {
    const p = panes.find((x) => x.paneId === paneId)!
    p.accountProfileId = to
    // 688: the relaunched agent is no longer stopped (Health clears the stop once it runs on the new account).
    delete p.limitStopAt
    return { ok: true }
  })
  const resend = vi.fn(async () => true)
  const c = new AutoSwitchController({
    settings: () => settings,
    profiles: () => ['a', 'b', 'c'].map(prof),
    usable: (p) => (over.usable ?? ['a', 'b', 'c']).includes(p.id),
    quota: (id) => quota[id] ?? null,
    sameAccount: over.sameAccount,
    wallAt: (id) => over.wallAt?.[id] ?? null,
    panes: () => panes,
    move,
    resend,
    notify: (n) => notices.push(n),
    now: () => now,
  })
  return { c, settings, quota, panes, notices, move, resend, tick: (ms: number) => { now += ms }, now: () => now }
}
const pane = (paneId: string, account: string, over: Partial<AutoPane> = {}): AutoPane => ({ paneId, sessionId: `s-${paneId}`, title: paneId, accountProfileId: account, state: 'idle', draft: false, ...over })
const fresh = (usedMax: number, observedAt = 1_000_000): QuotaView => ({ usedMax, observedAt })
/** 688: a pane stopped at its usage limit (the transcript's stop, read just before the account's latest reading). */
const stopped = (paneId: string, account: string, over: Partial<AutoPane> = {}): AutoPane => pane(paneId, account, { limitStopAt: 999_999, ...over })

describe('AutoSwitchController', () => {
  it('688: a reading at the threshold moves nobody; only the agent stopped at its limit moves, to the account with the most headroom', async () => {
    const idle = rig({ quota: { a: { ...fresh(96), window: 'seven_day' }, b: fresh(60), c: fresh(20) }, panes: [pane('p1', 'a'), pane('p2', 'a'), pane('p3', 'b')] })
    expect(await idle.c.onReadings()).toEqual([])
    expect(idle.move, 'idle agents at 96 % stay: a move loses their preserved thinking').not.toHaveBeenCalled()
    const r = rig({ quota: { a: { ...fresh(96), window: 'seven_day' }, b: fresh(60), c: fresh(20) }, panes: [stopped('p1', 'a'), pane('p2', 'a'), pane('p3', 'b')] })
    const batches = await r.c.onReadings()
    expect(batches).toHaveLength(1)
    expect(r.move.mock.calls.map((c) => [c[0], c[1], c[2]])).toEqual([['p1', 'c', 'auto-limit']])
    expect(r.notices).toEqual([{ kind: 'moved', batchId: batches[0].id, fromLabel: 'A', toLabel: 'C', count: 1, reason: 'auto-limit', window: 'seven_day' }])
  })

  it('a fresh limit failure (StopFailure) triggers even without a reading, and the failed turn is re-sent exactly once', async () => {
    const r = rig({ quota: { b: fresh(10) }, panes: [pane('p1', 'a'), pane('p2', 'a')] })
    const batch = await r.c.onStopFailure('s-p1', 'rate_limit')
    // 688: only the pane whose turn failed on the limit; p2 can still work and stays.
    expect(batch?.paneIds).toEqual(['p1'])
    expect(r.move).toHaveBeenCalledWith('p1', 'b', 'auto-limit')
    expect(r.resend).toHaveBeenCalledTimes(1)
    expect(r.resend).toHaveBeenCalledWith('p1')
    // The same failure again (same pane, now on b and fine): no second resend.
    await r.c.evaluate('a')
    expect(r.resend).toHaveBeenCalledTimes(1)
  })

  it('never triggers on unknown or stale quota, nor on a non-limit error', async () => {
    const r = rig({ quota: { a: null, b: fresh(10) }, panes: [pane('p1', 'a')] })
    expect(await r.c.onReadings()).toEqual([])
    expect(await r.c.onStopFailure('s-p1', 'overloaded_error')).toBeNull()
    expect(await r.c.onStopFailure('s-p1', 'server_error')).toBeNull()
    expect(r.move).not.toHaveBeenCalled()
    expect(isAccountLimitError('rate_limit')).toBe(true)
    expect(isAccountLimitError('overloaded_rate_limit')).toBe(false)
  })

  it('an old limit failure stops counting; a later fresh reading under the threshold clears it sooner', async () => {
    const r = rig({ quota: { b: fresh(10) }, panes: [pane('p1', 'a', { state: 'working' })] })
    await r.c.onStopFailure('s-p1', 'usage_limit')
    expect(r.c.exhausted('a')).toBe('auto-limit')
    r.quota.a = fresh(40, r.now() + 1)
    expect(r.c.exhausted('a')).toBeNull()
    r.quota.a = null
    expect(r.c.exhausted('a')).toBe('auto-limit')
    r.tick(LIMIT_FRESH_MS)
    expect(r.c.exhausted('a')).toBeNull()
  })

  it('never moves a working, blocked or monitoring pane, or one with a human draft — re-checked at move time', async () => {
    const panes = [pane('w', 'a', { state: 'working' }), pane('b', 'a', { state: 'blocked' }), pane('m', 'a', { state: 'monitoring' }), pane('d', 'a', { draft: true }), pane('late', 'a')]
    const r = rig({ quota: { a: fresh(99), b: fresh(10) }, panes })
    const realPanes = r.panes
    let calls = 0
    // `late` starts working between the candidate scan and its move.
    const orig = realPanes.find((p) => p.paneId === 'late')!
    Object.defineProperty(orig, 'state', { get: () => (++calls > 1 ? 'working' : 'idle') })
    expect(await r.c.evaluate('a')).toBeNull()
    expect(r.move).not.toHaveBeenCalled()
  })

  it('never picks an unknown/stale, exhausted, unusable or out-of-group account; no known headroom → no move, one notice', async () => {
    const r = rig({ quota: { a: fresh(97), b: null, c: fresh(98) }, panes: [stopped('p1', 'a')] })
    expect(r.c.pickTarget('a')).toBeNull()
    await r.c.onReadings()
    await r.c.onReadings()
    expect(r.move).not.toHaveBeenCalled()
    expect(r.notices).toEqual([{ kind: 'no-headroom', fromLabel: 'A', reason: 'auto-limit' }])

    const r2 = rig({ quota: { a: fresh(97), b: fresh(5), c: fresh(30) }, usable: ['a', 'c'] })
    expect(r2.c.pickTarget('a')?.id).toBe('c')
    // 158: an account with under 10 % left is never a target, even when it is the only other one with a reading.
    const r3 = rig({ quota: { a: fresh(97), b: fresh(94), c: null } })
    expect(r3.c.pickTarget('a')).toBeNull()
    const r4 = rig({ quota: { a: fresh(97), b: fresh(90), c: null } })
    expect(r4.c.pickTarget('a')?.id).toBe('b')
    // Dedupe: a directory that is the same account as the exhausted one is not a target (same quota).
    const r5 = rig({ quota: { a: fresh(97), b: fresh(60), c: fresh(70) }, sameAccount: (x, y) => x === y || (x === 'a' && y === 'c') || (x === 'c' && y === 'a') })
    expect(r5.c.pickTarget('a')?.id).toBe('b')
    r2.settings.profileIds = ['a', 'b']
    expect(r2.c.pickTarget('a')).toBeNull()
  })

  it('R1: after Undo the agent stays put — no re-move from readings or a new limit failure — until the account recovers or a human moves it', async () => {
    const r = rig({ quota: { b: fresh(10) }, panes: [pane('p1', 'a'), pane('p2', 'b')] })
    const batch = (await r.c.onStopFailure('s-p1', 'rate_limit'))!
    expect(await r.c.undo(batch.id)).toBe(1)
    r.tick(60_000)
    expect(await r.c.onReadings()).toEqual([])
    r.quota.a = { usedMax: 99, observedAt: r.now() - 1 }
    expect(await r.c.onReadings()).toEqual([])
    expect(await r.c.onStopFailure('s-p1', 'rate_limit')).toBeNull()
    expect(r.move.mock.calls.map((c) => c[2])).toEqual(['auto-limit', 'undo'])
    // A fresh reading under the threshold after the undo: A recovered, p1 is eligible again.
    r.tick(1000)
    r.quota.a = fresh(40, r.now())
    await r.c.onReadings()
    r.tick(1000)
    r.quota.a = fresh(99, r.now())
    await r.c.onReadings()
    expect(r.move.mock.calls.map((c) => [c[0], c[1]])).toEqual([['p1', 'b'], ['p1', 'a'], ['p1', 'b']])
  })

  it('R1: a human move places the agent; automatic moves leave it there', async () => {
    const r = rig({ quota: { a: fresh(99), b: fresh(10) }, panes: [pane('p1', 'a')] })
    r.c.noteHumanMove('p1', 'a')
    expect(await r.c.onReadings()).toEqual([])
    expect(r.move).not.toHaveBeenCalled()
  })

  it('R2: a limit failure is not recorded while off, and a stale one is never re-sent', async () => {
    const r = rig({ settings: { enabled: false }, quota: { b: fresh(10) }, panes: [pane('p1', 'a')] })
    await r.c.onStopFailure('s-p1', 'rate_limit')
    r.settings.enabled = true
    r.tick(5 * 3600_000)
    r.quota.a = fresh(99, r.now())
    await r.c.onReadings()
    // 688: a reading at 99 % alone moves nobody (the failure from while it was off was never recorded).
    expect(r.move).not.toHaveBeenCalled()
    expect(r.resend).not.toHaveBeenCalled()

    const r2 = rig({ quota: { b: fresh(10) }, panes: [pane('p1', 'a', { state: 'working' })] })
    await r2.c.onStopFailure('s-p1', 'usage_limit')
    r2.tick(RESEND_FRESH_MS)
    r2.panes[0].state = 'idle'
    await r2.c.onReadings()
    expect(r2.move).toHaveBeenCalledWith('p1', 'b', 'auto-limit')
    expect(r2.resend).not.toHaveBeenCalled()
  })

  it('does nothing unless enabled with the policy accepted and a group of two', async () => {
    for (const s of [{ enabled: false }, { policyAcceptedAt: null }, { profileIds: ['a'] }]) {
      const r = rig({ settings: s, quota: { a: fresh(99), b: fresh(1) }, panes: [pane('p1', 'a')] })
      expect(await r.c.onReadings()).toEqual([])
      expect(await r.c.onStopFailure('s-p1', 'rate_limit')).toBeNull()
      expect(r.c.routeNewAgent('a')).toBe('a')
      expect(r.move).not.toHaveBeenCalled()
    }
  })

  it('is idempotent: repeated and concurrent evaluations move each pane once', async () => {
    const r = rig({ quota: { a: fresh(99), b: fresh(10) }, panes: [stopped('p1', 'a')] })
    const [x, y] = await Promise.all([r.c.evaluate('a'), r.c.evaluate('a')])
    expect([x, y].filter(Boolean)).toHaveLength(1)
    expect(await r.c.onReadings()).toEqual([])
    expect(r.move).toHaveBeenCalledTimes(1)
  })

  it('routes new agents off an exhausted default, and undo moves a batch back', async () => {
    const r = rig({ quota: { a: fresh(99), b: fresh(10) }, panes: [stopped('p1', 'a'), stopped('p2', 'a')] })
    expect(r.c.routeNewAgent('a')).toBe('b')
    expect(r.c.routeNewAgent('b')).toBe('b')
    const batch = (await r.c.evaluate('a'))!
    r.panes[1].accountProfileId = 'c' // moved elsewhere by hand since
    expect(await r.c.undo(batch.id)).toBe(1)
    expect(r.move).toHaveBeenLastCalledWith('p1', 'a', 'undo')
    expect(await r.c.undo(batch.id)).toBe(0)
  })
})

describe('lastUnansweredPrompt (what a limit-failed turn re-sends)', () => {
  const u = (content: unknown, extra = {}) => JSON.stringify({ type: 'user', message: { role: 'user', content }, ...extra })
  const a = (text: string, extra = {}) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] }, ...extra })
  // The shape Claude writes (seen in real transcripts): error class on the record.
  const limit = (text = "You're out of usage credits.") => a(text, { isApiErrorMessage: true, error: 'rate_limit', message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }] } })
  const system = JSON.stringify({ type: 'system', subtype: 'x' })

  it('re-sends the prompt only when the tail is prompt → limit-error record(s)', () => {
    expect(lastUnansweredPrompt([u('old'), a('done'), u('ship the fix'), limit(), system])).toBe('ship the fix')
    expect(lastUnansweredPrompt([u([{ type: 'text', text: 'block prompt' }]), limit(), limit()])).toBe('block prompt')
  })

  it('R2: nothing without a limit-error record, or for another error, or server-side throttling', () => {
    expect(lastUnansweredPrompt([u('ship it')])).toBeNull()
    expect(lastUnansweredPrompt([u('ship it'), a('Shipped.')])).toBeNull()
    expect(lastUnansweredPrompt([u('ship it'), a('API Error: 529 Overloaded', { isApiErrorMessage: true, error: 'server_error' })])).toBeNull()
    expect(lastUnansweredPrompt([u('ship it'), a('limit', { isApiErrorMessage: true })])).toBeNull()
    expect(lastUnansweredPrompt([u('ship it'), limit('API Error: Server is temporarily limiting requests (not your usage limit)')])).toBeNull()
  })

  it('R2: nothing for an interrupt marker, a command, a tool result, or a user record after the error', () => {
    expect(lastUnansweredPrompt([u('do it'), a('', { message: { content: [{ type: 'tool_use', id: 't' }] } }), u([{ type: 'text', text: '[Request interrupted by user for tool use]' }]), limit()])).toBeNull()
    expect(lastUnansweredPrompt([u('[Request interrupted by user]'), limit()])).toBeNull()
    expect(lastUnansweredPrompt([u('<command-name>/model</command-name>'), limit()])).toBeNull()
    expect(lastUnansweredPrompt([u('ship it'), u([{ type: 'tool_result', tool_use_id: 't', content: 'ok' }]), limit()])).toBeNull()
    expect(lastUnansweredPrompt([u('ship it'), limit(), u('never mind')])).toBeNull()
    expect(lastUnansweredPrompt(['not json'])).toBeNull()
  })
})

describe('resendWhenSafe (draft-safe re-send)', () => {
  const tail = [JSON.stringify({ type: 'user', message: { content: 'ship it' } }), JSON.stringify({ type: 'assistant', isApiErrorMessage: true, error: 'rate_limit', message: { content: [{ type: 'text', text: 'limit' }] } })]
  const deps = (snaps: Array<{ state: AgentPaneState; draft: boolean } | null>, lines: string[] | null = tail) => {
    let i = 0
    const typed: string[] = []
    return { typed, d: { snapshot: () => snaps[Math.min(i++, snaps.length - 1)], transcriptTail: async () => lines, type: async (t: string) => { typed.push(t) }, sleep: async () => undefined } }
  }

  it('waits for the moved agent to boot, then types the prompt', async () => {
    const r = deps([{ state: 'starting', draft: false }, { state: 'idle', draft: false }])
    expect(await resendWhenSafe(r.d)).toBe(true)
    expect(r.typed).toEqual(['ship it'])
  })

  it('never types over a human draft (before or right at typing), into a working pane, or a stale tail', async () => {
    for (const snaps of [[{ state: 'idle' as const, draft: true }], [{ state: 'idle' as const, draft: false }, { state: 'idle' as const, draft: true }], [{ state: 'working' as const, draft: false }], [null]]) {
      const r = deps(snaps)
      expect(await resendWhenSafe(r.d)).toBe(false)
      expect(r.typed).toEqual([])
    }
    const stale = deps([{ state: 'idle', draft: false }], [tail[0]])
    expect(await resendWhenSafe(stale.d)).toBe(false)
    const neverBoots = deps([{ state: 'starting', draft: false }])
    expect(await resendWhenSafe(neverBoots.d, { waitMs: 3, stepMs: 1 })).toBe(false)
  })
})

describe('acceptStopFailure (R3: the pane’s own conversation only)', () => {
  const run = (body: Record<string, unknown>, own: string | null) => {
    const settle = vi.fn()
    const trigger = vi.fn()
    const ok = acceptStopFailure(body, { paneClaudeSessionId: () => own, settle, trigger })
    return { ok, settle, trigger }
  }

  it('settles and triggers when the event is from the pane’s own Claude session', () => {
    const r = run({ paneId: 'pty-1', sessionId: 'conv-a', error: 'rate_limit' }, 'conv-a')
    expect(r.ok).toBe(true)
    expect(r.settle).toHaveBeenCalledWith('pty-1')
    expect(r.trigger).toHaveBeenCalledWith('pty-1', 'rate_limit')
  })

  it('a nested claude (other session id), an unknown pane session, or no session id changes nothing', () => {
    for (const [body, own] of [
      [{ paneId: 'pty-1', sessionId: 'nested-b', error: 'rate_limit' }, 'conv-a'],
      [{ paneId: 'pty-1', sessionId: 'conv-a', error: 'rate_limit' }, null],
      [{ paneId: 'pty-1', error: 'rate_limit' }, 'conv-a'],
    ] as const) {
      const r = run(body, own)
      expect(r.ok).toBe(false)
      expect(r.settle).not.toHaveBeenCalled()
      expect(r.trigger).not.toHaveBeenCalled()
    }
  })
})

describe('agents can read the setting but only turn it off', () => {
  it('allows exactly {enabled:false}', () => {
    expect(agentAutoSwitchPatchAllowed({ enabled: false })).toBe(true)
    for (const body of [{ enabled: true }, { enabled: false, profileIds: ['a', 'b'] }, { thresholdPercent: 50 }, { acceptPolicy: true }, {}, null, 'enabled=false'])
      expect(agentAutoSwitchPatchAllowed(body)).toBe(false)
  })
})

describe('R5c: auto-switch on time-to-wall', () => {
  it('an account whose wall is within 2 h is exhausted (moves idle agents away) even under the threshold; a farther wall is not', () => {
    const near = rig({ quota: { a: fresh(60), b: fresh(20) }, wallAt: { a: 1_000_000 + WALL_HORIZON_MS / 2 }, panes: [pane('p1', 'a')] })
    expect(near.c.exhausted('a')).toBe('auto-threshold')
    expect(near.c.pickTarget('a')?.id).toBe('b')
    const far = rig({ quota: { a: fresh(60), b: fresh(20) }, wallAt: { a: 1_000_000 + 3 * WALL_HORIZON_MS } })
    expect(far.c.exhausted('a')).toBeNull()
    const both = rig({ quota: { a: fresh(97), b: fresh(20), c: fresh(30) }, wallAt: { b: 1_000_000 + WALL_HORIZON_MS / 3 } })
    expect(both.c.pickTarget('a')?.id).toBe('c')
  })
})

describe('555 (a): canRelieve — may the founder be spared the limit-stop notice?', () => {
  it('only when on, the account is in the group, it counts as exhausted, and a group account has room', () => {
    const r = rig({ quota: { a: fresh(100), b: fresh(20), c: fresh(99) }, panes: [stopped('p1', 'a'), stopped('px', 'x')] })
    expect(r.c.canRelieve('a', 'p1')).toBe(true)
    expect(r.c.reliefBlocker('x', 'px')).toBe('outside-group') // not in the group (fixtureInbox on 31 Oct)
    r.settings.enabled = false
    expect(r.c.reliefBlocker('a', 'p1')).toBe('off')
  })
  it('no group account with room, or nothing recorded the account as out: the founder is told', () => {
    expect(rig({ quota: { a: fresh(100), b: fresh(96), c: fresh(99) }, panes: [stopped('p1', 'a')] }).c.reliefBlocker('a', 'p1')).toBe('no-room')
    expect(rig({ quota: { a: fresh(10), b: fresh(20), c: null }, panes: [stopped('p1', 'a')] }).c.reliefBlocker('a', 'p1')).toBe('not-out')
    // 688: an agent at 100 % that is not stopped (it can still work) is not moved, so not relieved either.
    expect(rig({ quota: { a: fresh(100), b: fresh(20), c: null }, panes: [pane('p1', 'a')] }).c.reliefBlocker('a', 'p1')).toBe('not-out')
  })
})

/**
 * 555 r2 (Codex REVIEW r1, required fix 2): account headroom alone is no relief. `evaluate` leaves a pane a human placed,
 * a pane with a draft or still working, and a pane whose move failed; for each of those the founder keeps his notice.
 * Codex's probes (tmp/reviews/555-r1/autoswitch.test.ts:311), per pane.
 */
describe('555 r2: relief is per pane, exactly what evaluate would move', () => {
  it('cannot claim relief for a stopped pane held by human placement', async () => {
    const r = rig({ quota: { a: fresh(100), b: fresh(10) }, panes: [stopped('p1', 'a')] })
    r.c.noteHumanMove('p1', 'a')
    expect(await r.c.evaluate('a')).toBeNull()
    expect(r.move).not.toHaveBeenCalled()
    expect(r.c.canRelieve('a', 'p1'), 'stopped pane cannot move: founder notice must not be suppressed').toBe(false)
    expect(r.c.reliefBlocker('a', 'p1')).toBe('placed')
  })
  it('cannot claim relief after every move failed; a later successful move clears that', async () => {
    const r = rig({ quota: { a: fresh(100), b: fresh(10) }, panes: [stopped('p1', 'a'), stopped('p2', 'a')] })
    expect(r.c.canRelieve('a', 'p1')).toBe(true) // before any attempt: evaluate would move it
    r.move.mockImplementation(async () => ({ ok: false }))
    expect(await r.c.evaluate('a')).toBeNull()
    expect(r.c.canRelieve('a', 'p1'), 'failed moves need founder recovery').toBe(false)
    expect(r.c.reliefBlocker('a', 'p2')).toBe('move-failed')
    r.move.mockImplementation(async (paneId: string, to: string) => { r.panes.find(p => p.paneId === paneId)!.accountProfileId = to; return { ok: true } })
    // 686: not on the next reading (each failed try could restart the agent), only after the retry interval.
    expect(await r.c.evaluate('a')).toBeNull()
    r.tick(FAILED_MOVE_RETRY_MS)
    expect(await r.c.evaluate('a')).not.toBeNull()
    r.panes.forEach(p => { p.accountProfileId = 'a'; p.limitStopAt = 999_999 }) // back on a, stopped again (say a human moved them back): the old failure no longer counts
    expect(r.c.reliefBlocker('a', 'p1')).toBeNull()
  })
  it('a pane with a draft, or not at its prompt, is not moved and so not relieved', () => {
    const r = rig({ quota: { a: fresh(100), b: fresh(10) }, panes: [stopped('p1', 'a', { draft: true }), stopped('p2', 'a', { state: 'working' }), stopped('p3', 'a', { state: 'awaiting' })] })
    expect(r.c.reliefBlocker('a', 'p1')).toBe('not-idle')
    expect(r.c.reliefBlocker('a', 'p2')).toBe('not-idle')
    expect(r.c.reliefBlocker('a', 'p3')).toBeNull()
    expect(r.c.reliefBlocker('a', 'gone')).toBe('not-idle') // no live pane: nothing to move
  })
  it('everything out has no relief', () => {
    const r = rig({ quota: { a: fresh(100), b: fresh(100), c: fresh(100) }, panes: [stopped('p1', 'a')] })
    expect(r.c.canRelieve('a', 'p1')).toBe(false)
  })
})
