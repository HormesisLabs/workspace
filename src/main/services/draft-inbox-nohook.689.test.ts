import { describe, expect, it, vi } from 'vitest'
import { DraftInbox, QUEUED_FOR_SLOT, type HookRoute } from './draft-inbox'

/**
 * 689 (23 Nov): lead the agent (2) sat idle for hours with 9 messages parked, the founder's questions among them, and
 * nobody was told. Workspace had woken her through her only wake poll, and the human pressed Esc in the woken turn; an
 * interrupted turn fires no Stop, so no poll came back and every later message parked `nohook`.
 *
 * r2 (the agent's review, PM ruling): Workspace never types queued mail on its own. After a minute with no wake hook it
 * re-arms ONCE per outage without typing (the slot path's re-check: a poll that came back takes the mail); a pane that
 * only typing could reach keeps its mail parked, and after 10 minutes ONE Needs-you item names it, marked sent only once
 * the notice service really raised it. A Deliver now that fails before writing a byte leaves the message parked exactly
 * once. r3 (the agent's r2 review): mail that waited for a slot is no exception: admitted with no wake hook, it stays parked
 * for a hook, a click, the one re-arm and the report (641's fallback typed it).
 */

const MIN = 60_000
const notReady = (): Error => Object.assign(new Error('agent never became ready — input not delivered'), { neverTyped: true })

function rig(o: { route?: () => HookRoute | null; mayType?: () => boolean; held?: () => boolean; raised?: () => boolean; deliver?: (...a: any[]) => Promise<any> } = {}) {
  let now = 1_800_000_000_000
  const deliver = vi.fn(o.deliver ?? (async (_id: string, _text: string, _guard: any) => ({ typed: true, submitted: true, method: 'raw' as const })))
  const wake = vi.fn()
  const alerts: Array<{ id: string; alert: { waiting: number; since: number } | null; raised: boolean }> = []
  const inbox = new DraftInbox({
    exists: () => true,
    // 571: a pane the live-agent budget holds says so; nothing else holds here.
    quickHold: () => o.held?.() ? { hold: true, paused: true, reason: QUEUED_FOR_SLOT } : { hold: false },
    hookRoute: o.route ?? (() => 'nohook'),
    deliver,
    wake,
    clickMayType: () => (o.mayType ?? (() => true))() ? { ok: true } : { ok: false, why: 'a draft' },
    // The pane as Yara exposed it: idle, positively empty composer (what r2's 641 gate, slotMayType, read). r3 has no
    // such gate; the replay keeps the answer so it runs unchanged on r2 (RED there).
    slotMayType: o.mayType ?? (() => true),
    noHookAlert: (id: string, alert: { waiting: number; since: number } | null) => {
      const raised = alert ? (o.raised ?? (() => true))() : true
      alerts.push({ id, alert, raised })
      return raised
    },
  } as any, () => now)
  const tick = async (ms = 0): Promise<void> => {
    now += ms
    inbox.rearm('lead')
    for (let i = 0; i < 40; i++) await Promise.resolve()
  }
  return { inbox, deliver, wake, alerts, tick, at: () => now }
}

describe('689 r2/r3: an idle pane with mail and no wake hook listening', () => {
  it.each(['nohook', 'resumeNoHook'] as const)('Workspace never types queued mail on its own: one re-arm after a minute, nothing typed or submitted (%s)', async (route) => {
    const r = rig({ route: () => route })
    try {
      const a = r.inbox.submit('lead', 'From the founder: are you there?'); expect((await a.decided).parked).toBe(true)
      const b = r.inbox.submit('lead', 'second'); expect((await b.decided).parked).toBe(true)
      await r.tick(59_999)
      expect(r.deliver).not.toHaveBeenCalled()
      expect(r.wake).not.toHaveBeenCalled()
      await r.tick(1) // 60 000 ms: the one re-arm, never a typed message (the agent's replay: message 1 was typed here)
      expect(r.deliver).not.toHaveBeenCalled()
      expect(r.wake).toHaveBeenCalledTimes(1)
      await r.tick(60_000) // 120 000 ms: message 2 was typed here
      expect(r.deliver).not.toHaveBeenCalled()
      expect(r.wake).toHaveBeenCalledTimes(1) // once per outage
      await r.tick(30 * MIN)
      expect(r.deliver).not.toHaveBeenCalled()
      expect(r.inbox.waiting('lead').map(m => m.text)).toEqual(['From the founder: are you there?', 'second'])
      // ...and the human is told once, at 10 minutes, with the count.
      expect(r.alerts).toEqual([{ id: 'lead', alert: expect.objectContaining({ waiting: 2 }), raised: true }])
    } finally { r.inbox.dispose() }
  })

  it.each(['nohook', 'resumeNoHook'] as const)('r3: mail that waited for a slot is never typed when the pane is admitted with no wake hook (%s)', async (after) => {
    let held = true
    let route: HookRoute | null = null // held for a slot: no session runs yet
    const r = rig({ route: () => route, held: () => held })
    try {
      const q = r.inbox.submit('lead', 'From the founder: are you there?')
      expect(await q.decided).toMatchObject({ parked: true, reason: QUEUED_FOR_SLOT })
      await r.tick(5 * MIN)
      held = false; route = after // the agent's replay: the slot is granted; idle, empty composer, no listener
      await r.tick(0)
      expect(r.deliver).not.toHaveBeenCalled() // r2 typed and submitted it here (humanRequested false, submit true)
      await r.tick(MIN) // the one re-arm, nothing typed
      expect(r.wake).toHaveBeenCalledTimes(1)
      await r.tick(100_000)
      expect(r.deliver).not.toHaveBeenCalled()
      expect(r.inbox.waiting('lead').map(m => m.text)).toEqual(['From the founder: are you there?'])
      await r.tick(10 * MIN) // ten minutes after admission: ONE report
      expect(r.deliver).not.toHaveBeenCalled()
      expect(r.alerts).toEqual([{ id: 'lead', alert: expect.objectContaining({ waiting: 1 }), raised: true }])
      // It is still there for a hook: the agent's next turn takes it, once.
      const taken = r.inbox.takeForHook('lead', 'Stop', 'h4')
      expect(taken.map(t => t.text)).toEqual(['From the founder: are you there?'])
      r.inbox.settleHook('lead', 'h4', true)
      await expect(q.delivery).resolves.toMatchObject({ method: 'hook' })
      ;(r.inbox as any).sweep()
      expect(r.alerts.at(-1)).toMatchObject({ id: 'lead', alert: null })
    } finally { r.inbox.dispose() }
  })

  it('r3: a slot waiter admitted with no wake hook goes on the human\'s click (typed into an idle, empty composer)', async () => {
    let held = true
    let route: HookRoute | null = null
    const r = rig({ route: () => route, held: () => held })
    try {
      const q = r.inbox.submit('lead', 'brief'); await q.decided
      held = false; route = 'resumeNoHook'
      await r.tick(2 * MIN)
      expect(r.deliver).not.toHaveBeenCalled()
      r.inbox.deliverNow('lead')
      for (let i = 0; i < 40; i++) await Promise.resolve()
      expect(r.deliver).toHaveBeenCalledTimes(1)
      expect(r.deliver.mock.calls[0][2]).toMatchObject({ humanRequested: true })
      await expect(q.delivery).resolves.toMatchObject({ typed: true })
    } finally { r.inbox.dispose() }
  })

  it('r3: Keep parked after the report takes the item down, and nothing is typed', async () => {
    const r = rig({ mayType: () => false })
    try {
      const m = r.inbox.submit('lead', 'hello'); await m.decided
      await r.tick(11 * MIN)
      expect(r.alerts.filter(x => x.alert)).toHaveLength(1)
      r.inbox.keepParked('lead')
      await r.tick(1000)
      expect(r.alerts.at(-1)).toMatchObject({ id: 'lead', alert: null })
      expect(r.deliver).not.toHaveBeenCalled()
    } finally { r.inbox.dispose() }
  })

  it('a new outage gets its own re-arm; the same outage never a second one', async () => {
    let route: HookRoute = 'nohook'
    const r = rig({ route: () => route })
    try {
      const m = r.inbox.submit('lead', 'hello'); await m.decided
      await r.tick(MIN); await r.tick(5 * MIN)
      expect(r.wake).toHaveBeenCalledTimes(1)
      route = 'boundary'; await r.tick(1000) // a hook came back (a turn): the outage is over
      route = 'nohook'; await r.tick(1000) // and it ended again
      await r.tick(MIN)
      expect(r.wake).toHaveBeenCalledTimes(2)
      expect(r.deliver).not.toHaveBeenCalled()
    } finally { r.inbox.dispose() }
  })

  it('the report is marked sent only once the notice service raised it: a failed pane lookup is retried, then ONE item', async () => {
    let paneFound = false
    const r = rig({ raised: () => paneFound, mayType: () => false })
    try {
      const m = r.inbox.submit('lead', 'hello'); await m.decided
      await r.tick(10 * MIN)
      expect(r.alerts.filter(x => x.alert)).toEqual([expect.objectContaining({ raised: false })]) // the lookup failed
      paneFound = true
      await r.tick(1000) // the next sweep
      expect(r.alerts.filter(x => x.alert && x.raised)).toHaveLength(1)
      await r.tick(10 * MIN)
      expect(r.alerts.filter(x => x.alert && x.raised)).toHaveLength(1) // one item, not one per sweep
      expect(r.alerts.filter(x => x.alert)).toHaveLength(2)
    } finally { r.inbox.dispose() }
  })

  it('a Deliver now that fails before typing a byte leaves the parked message in the inbox exactly once; the next hook takes it', async () => {
    const r = rig({ deliver: async () => { throw notReady() } })
    try {
      const m = r.inbox.submit('lead', 'the one message'); await m.decided
      let settled = false
      void m.delivery.then(() => { settled = true }, () => { settled = true })
      r.inbox.deliverNow('lead') // the human's click: typing is allowed, but the readiness gate refuses before a byte
      for (let i = 0; i < 40; i++) await Promise.resolve()
      expect(r.deliver).toHaveBeenCalledTimes(1)
      expect(settled).toBe(false) // not rejected: nothing is lost
      expect(r.inbox.waiting('lead').map(w => w.text)).toEqual(['the one message'])
      await r.tick(MIN)
      expect(r.deliver).toHaveBeenCalledTimes(1) // never retried by typing on its own
      expect(r.inbox.waiting('lead')).toHaveLength(1)
      // The agent's next turn: its hook takes it, once.
      const taken = r.inbox.takeForHook('lead', 'PostToolUse', 'h1')
      expect(taken.map(t => t.text)).toEqual(['the one message'])
      r.inbox.settleHook('lead', 'h1', true)
      await expect(m.delivery).resolves.toMatchObject({ method: 'hook' })
      expect(r.inbox.waiting('lead')).toEqual([])
    } finally { r.inbox.dispose() }
  })

  it('the report clears when a wake hook comes back, and nothing is typed', async () => {
    let route: HookRoute = 'nohook'
    const r = rig({ route: () => route, mayType: () => false })
    try {
      const m = r.inbox.submit('lead', 'hello'); await m.decided
      await r.tick(11 * MIN)
      expect(r.alerts).toHaveLength(1)
      route = 'boundary'
      await r.tick(1000)
      expect(r.alerts.at(-1)).toMatchObject({ id: 'lead', alert: null })
      expect(r.deliver).not.toHaveBeenCalled()
    } finally { r.inbox.dispose() }
  })

  it('the report clears when the hook hands the mail over (the queue empties)', async () => {
    const r = rig({ mayType: () => false })
    try {
      const m = r.inbox.submit('lead', 'hello'); await m.decided
      await r.tick(11 * MIN)
      expect(r.alerts).toHaveLength(1)
      r.inbox.takeForHook('lead', 'Stop', 'h2'); r.inbox.settleHook('lead', 'h2', true)
      await m.delivery
      ;(r.inbox as any).sweep()
      expect(r.alerts.at(-1)).toMatchObject({ id: 'lead', alert: null })
      expect(r.alerts).toHaveLength(2)
    } finally { r.inbox.dispose() }
  })

  it('a hook-only message is never typed, so it is reported', async () => {
    const r = rig()
    try {
      const m = r.inbox.submit('lead', 'lane brief', { hookOnly: true }); await m.decided
      await r.tick(11 * MIN)
      expect(r.deliver).not.toHaveBeenCalled()
      expect(r.alerts).toEqual([{ id: 'lead', alert: expect.objectContaining({ waiting: 1 }), raised: true }])
    } finally { r.inbox.dispose() }
  })

  it('Keep parked is the human\'s own choice: neither typed nor reported', async () => {
    const r = rig()
    try {
      const m = r.inbox.submit('lead', 'later'); await m.decided
      r.inbox.keepParked('lead')
      await r.tick(11 * MIN)
      expect(r.deliver).not.toHaveBeenCalled()
      expect(r.alerts).toEqual([])
    } finally { r.inbox.dispose() }
  })
})
