// 438 (founder, 17 Oct: "it's impossible to get rid of these"): a failing monitor's Needs-you row. Titled by the
// monitor, one row per incident (repeats update it), cleared by the next valid run at once, and by the founder's own
// Pause monitor / Snooze 2 h / Dismiss. Live delivery over inert recording ports (a durable ledger like delivery.json).
import { describe, expect, it } from 'vitest'
import { emptyRecord, type RunResult } from './engine'
import { MonitorDelivery, type DeliveryPorts, type LeadLookup } from './delivery'
import { MonitorsService, type MonitorsPorts, type MonitorsState } from './service'
import { registerToastActionPrefix, runToastAction } from '../toast-actions'
import { MONITOR_DETAIL_MAX, MONITOR_INCIDENT_ACTION, MONITOR_SNOOZE_MS, monitorIncidentAction, parseMonitorIncidentAction, type MonitorIncidentNotice } from '../../../shared/monitor-incident'

const MIN = 60_000
const T0 = Date.UTC(2026, 9, 17, 6, 0)
const ERROR = "Eroare în script: TimeoutExpired: Command '['docker', 'exec', '-i', '-e', 'ROURL', '-e', 'AFTERID', 'roboshop-api', 'python', '-']' timed out after 120 seconds (line 1253)"
const leads: LeadLookup = {
  permas: () => [{ projectId: 'p', id: 'lead', displayName: 'PM Roboshop', role: 'lead', enabled: true }],
  panes: () => [], paneForPerma: () => 'lead-pane', projectName: () => 'Roboshop',
}
type Raise = { at: number; id: string; title: string; detail: string; monitor?: MonitorIncidentNotice }

function world() {
  let state: MonitorsState = { records: {}, previews: {} }
  let now = T0
  let outcome: 'OK' | 'ERROR' = 'ERROR'
  let saveFails: string | null = null
  let clearFails: string | null = null
  let noopWithdraw = false
  let savesLeft: number | null = null
  const ledger = new Set<string>()
  /** The founder's rows, as main's toast layer holds them: identity → what it shows. */
  const rows = new Map<string, Raise>()
  const raises: Raise[] = [], clears: Array<{ at: number; id: string }> = [], updates: Raise[] = []
  const at = () => (now - T0) / MIN
  const inert: DeliveryPorts = {
    ...leads, now: () => now,
    sendLead: async (_l, _t, meta) => ({ id: meta.key, status: 'delivered' }),
    resolved: async () => {},
    raise: (r) => {
      const key = `${r.incidentId}:needs-you-raise`
      if (!ledger.has(key)) { ledger.add(key); const x = { at: at(), id: r.incidentId, title: r.title, detail: r.detail, monitor: r.monitor }; raises.push(x); rows.set(r.incidentId, x) }
      return `att:${r.incidentId}`
    },
    clear: (identity) => {
      if (clearFails) throw new Error(clearFails)
      const key = `${identity}:needs-you-clear`
      if (!ledger.has(key)) { ledger.add(key); clears.push({ at: at(), id: identity }); rows.delete(identity) }
    },
    update: (u) => { const x = { at: at(), id: u.incidentId, title: u.title, detail: u.detail, monitor: u.monitor }; updates.push(x); if (rows.has(u.incidentId)) rows.set(u.incidentId, x) },
  }
  const live = new MonitorDelivery(inert)
  const ports: MonitorsPorts = {
    roots: () => [{ projectId: 'p', projectName: 'Roboshop', root: '/p' }],
    listManifests: () => [{ stem: 'errors', raw: { name: 'errors', title: 'Roboshop · erori', script: 'e.sh', schedule: { every: '30m' }, tz: 'UTC' } }],
    readBundle: () => ({ ok: true, hash: 'h', files: [], notPinned: [], totalBytes: 0 }),
    snapshot: () => '/snap', verifySnapshot: () => true, cronValid: () => null,
    run: async () => ({ startedAt: now, durationMs: 13_000, result: (outcome === 'ERROR'
      ? { ok: false, error: 'exit 1', stderrTail: ERROR }
      : { ok: true, truncated: [], card: { status: 'OK', summary: 'ok', periodOf: null, kpis: [], tables: [], series: [], anomalies: [], events: [], conditions: [], nextCursor: null, complete: true } }) as RunResult }),
    requestApproval: async () => ({ ok: false, error: 'unused' }),
    approvalOf: async () => ({ state: 'approved', bundleHash: 'h' }), awaitApproval: () => new Promise(() => {}),
    publish: () => {}, arrive: () => 'reports-only', health: () => {}, shadowLog: () => {},
    scheduler: { occurrencesBetween: () => [], dueOccurrence: () => null, offer: () => {} },
    delivery: { dispatch: async (r, i, u) => i.kind === 'needs-you-withdraw' && noopWithdraw ? undefined : live.dispatch(r, i, u), tick: (r, m, n) => live.tick(r, m, n), ack: (r, m, id, ep, by, n) => live.ack(r, m, id, ep, by, n), leads: async () => leads },
    load: () => JSON.parse(JSON.stringify(state)), save: (s) => {
      if (savesLeft !== null && savesLeft-- <= 0) throw new Error('state.json: disk full')
      if (saveFails) throw new Error(saveFails); state = JSON.parse(JSON.stringify(s))
    },
    now: () => now, newId: () => String(now), clock: () => '09:00', periodOf: () => '2026-10-17', log: { info: () => {}, warn: () => {} },
  }
  state.records['p:errors'] = { ...emptyRecord('p:errors', 'p', 'errors'), approval: { bundleHash: 'h', state: 'approved', cardId: 'card', at: T0, generation: 1 } }
  const svc = new MonitorsService(ports)
  const flush = () => new Promise((r) => setTimeout(r, 0))
  return {
    svc, rows, raises, clears, updates, get state() { return state },
    /** r2: the next saves throw (a full disk), until set back to null. */
    failSaves(message: string | null) { saveFails = message },
    /** r3: the attention layer's clear throws, until set back to null. */
    failClears(message: string | null) { clearFails = message },
    /** r5: delivery answers a withdrawal with nothing (a no-op: neither cleared nor gone). */
    noopWithdrawals(value: boolean) { noopWithdraw = value },
    /** r6: the next `n` saves succeed, then every save throws, until set back to null. */
    failSavesAfter(n: number | null) { savesLeft = n },
    /** Minute by minute: a run where `runs` says, a founder act where `acts` says, a delivery tick every minute. */
    async play(runs: Record<number, 'OK' | 'ERROR'>, until: number, acts: Record<number, (svc: MonitorsService) => unknown> = {}) {
      for (let m = Math.round(at()); m <= until; m++) {
        now = T0 + m * MIN
        if (runs[m]) { outcome = runs[m]; await svc.execute({ key: 'p:errors', scheduledFor: now, generation: state.records['p:errors'].approval!.generation }) }
        await acts[m]?.(svc)
        svc.tick(); await flush(); await flush()
      }
    },
  }
}

const open = (w: ReturnType<typeof world>) => w.svc.list()[0].openIncidents

describe('438 · a failing monitor\'s Needs-you row', () => {
  it('PM addition: fail, fail, ok → the incident closes on the ONE ok run and its row is gone at once', async () => {
    const w = world()
    await w.play({ 0: 'ERROR', 30: 'ERROR' }, 59)
    expect(w.rows.size).toBe(1) // raised at the 20-minute deadline (nobody acked)
    expect(open(w)).toBe(1)
    await w.play({ 60: 'OK' }, 60)
    expect(open(w)).toBe(0)
    expect(w.rows.size).toBe(0)
    expect(w.clears).toEqual([{ at: 60, id: 'p:errors|run#1' }])
  })

  it('is titled by the monitor; the script error is its cut detail, never the title', async () => {
    const w = world()
    await w.play({ 0: 'ERROR' }, 25)
    expect(w.raises).toHaveLength(1)
    const r = w.raises[0]
    expect(r.title).toBe("Roboshop monitor 'errors' failing")
    expect(r.title).not.toMatch(/Eroare|TimeoutExpired|Unnamed/)
    expect(r.detail).toContain('TimeoutExpired')
    expect(r.detail.length).toBeLessThanOrEqual(MONITOR_DETAIL_MAX)
    expect(r.monitor).toMatchObject({ monitorKey: 'p:errors', name: 'errors', projectName: 'Roboshop', incidentId: 'p:errors|run', episode: 1, kind: 'run', failures: 1 })
  })

  it('one row per incident: every repeat failure updates that row (count + last time), never a second row', async () => {
    const w = world()
    await w.play({ 0: 'ERROR', 30: 'ERROR', 60: 'ERROR', 90: 'ERROR' }, 95)
    expect(w.raises).toHaveLength(1)
    expect(w.rows.size).toBe(1)
    expect(w.updates.map((u) => [u.at, u.monitor?.failures, u.monitor?.lastFailAt])).toEqual([[30, 2, T0 + 30 * MIN], [60, 3, T0 + 60 * MIN], [90, 4, T0 + 90 * MIN]])
    expect(w.rows.get('p:errors|run#1')?.monitor?.failures).toBe(4)
  })

  it('Dismiss: the row goes and stays gone for this episode; after a recovery a NEW episode raises again', async () => {
    const w = world()
    await w.play({ 0: 'ERROR' }, 25, { 25: async (svc) => expect(await svc.founderAction('dismiss', 'p:errors|run', 1)).toEqual({ ok: true }) })
    expect(w.rows.size).toBe(0)
    await w.play({ 30: 'ERROR', 60: 'ERROR' }, 89)
    expect(w.raises).toHaveLength(1) // still failing, still dismissed
    await w.play({ 90: 'OK', 150: 'ERROR' }, 175)
    expect(w.raises.map((r) => r.id)).toEqual(['p:errors|run#1', 'p:errors|run#2'])
    expect(w.rows.size).toBe(1)
  })

  it('Snooze 2 h: the row goes now and comes back (a new item) only if the monitor is still failing after 2 h', async () => {
    const w = world()
    const runs = Object.fromEntries([0, 30, 60, 90, 120, 150].map((m) => [m, 'ERROR' as const]))
    await w.play(runs, 160, { 25: async (svc) => expect(await svc.founderAction('snooze', 'p:errors|run', 1)).toEqual({ ok: true }) })
    expect(w.clears.map((c) => [c.at, c.id])).toEqual([[25, 'p:errors|run#1']])
    expect(w.raises.map((r) => [r.at, r.id])).toEqual([[20, 'p:errors|run#1'], [25 + MONITOR_SNOOZE_MS / MIN, 'p:errors|run#1~1']])
    expect(w.rows.size).toBe(1)
  })

  it('Pause monitor: the monitor is paused (reversible) and its row goes; unpaused and still failing, it is back at once', async () => {
    const w = world()
    await w.play({ 0: 'ERROR' }, 25, { 25: async (svc) => expect(await svc.founderAction('pause', 'p:errors|run', 1)).toEqual({ ok: true }) })
    expect(w.svc.list()[0].paused).toBe(true)
    expect(w.rows.size).toBe(0)
    await w.play({}, 30, { 30: (svc) => svc.setPaused('p', 'errors', false) })
    expect(w.svc.list()[0].paused).toBe(false)
    expect(w.raises.map((r) => [r.at, r.id])).toEqual([[20, 'p:errors|run#1'], [30, 'p:errors|run#1~1']])
    expect(w.rows.size).toBe(1)
  })

  it('a flap after the recovery brings the row back (the founder never loses a failing monitor), as a new round', async () => {
    const w = world()
    await w.play({ 0: 'ERROR', 30: 'OK', 45: 'ERROR' }, 50)
    expect(w.clears.map((c) => c.at)).toEqual([30])
    expect(w.raises.map((r) => [r.at, r.id])).toEqual([[20, 'p:errors|run#1'], [45, 'p:errors|run#1~1']])
    expect(w.rows.size).toBe(1)
  })

  it('r2: the handler answers what really happened: a refusal with its reason, an unreadable action', async () => {
    const w = world()
    await w.play({ 0: 'ERROR' }, 21)
    const handle = w.svc.founderActionHandler(() => {})
    expect(await handle(monitorIncidentAction('dismiss', 'p:errors|run', 7))).toEqual({ ok: false, reason: 'stale episode' })
    expect(await handle('monitor-incident:bogus')).toEqual({ ok: false, reason: 'the action could not be read' })
    expect(w.rows.size).toBe(1)
  })

  // r3 (Quill's review, PM ruling 2): commit only after the save AND the withdrawal succeed. A failure leaves memory as it
  // was (the row live there), so the retry withdraws it: the row is gone and the ORIGINAL identity is the one cleared.
  for (const verb of ['dismiss', 'snooze', 'pause'] as const) {
    it(`r3 · ${verb}: a failed save changes nothing; the retry really removes the original row`, async () => {
      const w = world()
      await w.play({ 0: 'ERROR' }, 21)
      const before = JSON.stringify(w.svc.list())
      const handle = w.svc.founderActionHandler(() => {})
      const action = monitorIncidentAction(verb, 'p:errors|run', 1)
      w.failSaves('state.json: disk full')
      await expect(handle(action)).rejects.toThrow('state.json: disk full')
      expect(w.rows.size).toBe(1)
      expect(JSON.stringify(w.svc.list())).toBe(before) // memory untouched: not paused, row still live
      w.failSaves(null)
      expect(await handle(action)).toBe(true)
      expect(w.rows.size).toBe(0)
      expect(w.clears.map((c) => c.id)).toEqual(['p:errors|run#1'])
      if (verb === 'pause') expect(w.svc.list()[0].paused).toBe(true)
    })

    it(`r3 · ${verb}: a withdrawal that fails answers ok:false with its reason; the retry removes the original row`, async () => {
      const w = world()
      await w.play({ 0: 'ERROR' }, 21)
      const handle = w.svc.founderActionHandler(() => {})
      const action = monitorIncidentAction(verb, 'p:errors|run', 1)
      w.failClears('attention clear failed')
      expect(await handle(action)).toEqual({ ok: false, reason: 'the row could not be withdrawn (attention clear failed)' })
      expect(w.rows.size).toBe(1)
      expect(w.svc.list()[0].paused).toBe(false)
      w.failClears(null)
      expect(await handle(action)).toBe(true)
      expect(w.rows.size).toBe(0)
      expect(w.clears.map((c) => c.id)).toEqual(['p:errors|run#1'])
    })
  }

  it('r3 · the registered action (real service, real delivery, real registry) does not answer ok while the row stays', async () => {
    const w = world()
    await w.play({ 0: 'ERROR' }, 21)
    w.failClears('attention clear failed')
    const off = registerToastActionPrefix(MONITOR_INCIDENT_ACTION, w.svc.founderActionHandler(() => {}))
    try {
      expect(await runToastAction(monitorIncidentAction('dismiss', 'p:errors|run', 1), 'toast')).toEqual({ ok: false, reason: 'the row could not be withdrawn (attention clear failed)' })
      expect(w.rows.size).toBe(1)
      w.failClears(null)
      expect(await runToastAction(monitorIncidentAction('dismiss', 'p:errors|run', 1), 'toast')).toEqual({ ok: true })
      expect(w.rows.size).toBe(0)
    } finally { off() }
  })

  it('the toast action round-trips: incident ids with colons and bars survive', () => {
    const a = monitorIncidentAction('snooze', 'proj:1:errors|cond:access|pay:4818', 3)
    expect(parseMonitorIncidentAction(a)).toEqual({ verb: 'snooze', episode: 3, incidentId: 'proj:1:errors|cond:access|pay:4818' })
    expect(parseMonitorIncidentAction('needs-you:not-ask:x')).toBeNull()
  })
})

// 438 r2 (Quill's review, PM ruling 1): Pause means silence for that monitor. Delivery reads `paused` when it would raise,
// so no pending first escalation and no snooze running out brings a row back; unpausing re-evaluates at once.
describe('438 r2 · a paused monitor raises no Needs-you row; unpaused, a still-failing incident raises one at once', () => {
  const pause = (svc: MonitorsService) => { svc.setPaused('p', 'errors', true) }
  const resume = (svc: MonitorsService) => { svc.setPaused('p', 'errors', false) }

  it("Quill's sequence 1: fail at 0, pause before the 20-minute deadline → nothing at 20 or after; unpause at 90 → one row then", async () => {
    const w = world()
    await w.play({ 0: 'ERROR' }, 300, { 5: pause })
    expect(w.svc.list()[0].paused).toBe(true)
    expect(w.raises).toEqual([])
    await w.play({}, 310, { 301: resume })
    expect(w.raises.map((r) => [r.at, r.id])).toEqual([[301, 'p:errors|run#1']])
    expect(w.rows.size).toBe(1)
  })

  it("Quill's sequence 2: raised at 20, Snooze 2 h at 21, paused at 22 → the snooze's end at 141 raises nothing; unpause → one row", async () => {
    const w = world()
    await w.play({ 0: 'ERROR' }, 22, { 21: async (svc) => expect(await svc.founderAction('snooze', 'p:errors|run', 1)).toEqual({ ok: true }), 22: pause })
    await w.play({}, 200)
    expect(w.raises.map((r) => r.at)).toEqual([20])
    expect(w.rows.size).toBe(0)
    await w.play({}, 205, { 201: resume })
    expect(w.raises.map((r) => [r.at, r.id])).toEqual([[20, 'p:errors|run#1'], [201, 'p:errors|run#1~1']])
    expect(w.rows.size).toBe(1)
  })

  it('the visible row goes with the pause, stays gone however long it is paused, and is back once (a new item) at unpause', async () => {
    const w = world()
    await w.play({ 0: 'ERROR' }, 25, { 25: pause })
    expect(w.clears.map((c) => [c.at, c.id])).toEqual([[25, 'p:errors|run#1']])
    await w.play({}, 400)
    expect(w.raises).toHaveLength(1)
    await w.play({}, 410, { 401: resume })
    expect(w.raises.map((r) => [r.at, r.id])).toEqual([[20, 'p:errors|run#1'], [401, 'p:errors|run#1~1']])
    expect(w.rows.size).toBe(1)
  })

  it('unpaused before the 20-minute deadline, a still-failing incident raises its row at once, not at the deadline', async () => {
    const w = world()
    await w.play({ 0: 'ERROR' }, 30, { 5: pause, 10: resume })
    expect(w.raises.map((r) => [r.at, r.id])).toEqual([[10, 'p:errors|run#1']])
    expect(w.rows.size).toBe(1)
  })

  it("unpause keeps the founder's own holds: a Dismiss stays dismissed, a running Snooze runs out first", async () => {
    const dismissed = world()
    await dismissed.play({ 0: 'ERROR' }, 30, { 22: (svc) => { svc.founderAction('dismiss', 'p:errors|run', 1) }, 25: pause, 30: resume })
    await dismissed.play({}, 200)
    expect(dismissed.raises).toHaveLength(1)
    expect(dismissed.rows.size).toBe(0)

    const snoozed = world()
    await snoozed.play({ 0: 'ERROR' }, 30, { 22: (svc) => { svc.founderAction('snooze', 'p:errors|run', 1) }, 25: pause, 30: resume })
    await snoozed.play({}, 145)
    expect(snoozed.raises.map((r) => [r.at, r.id])).toEqual([[20, 'p:errors|run#1'], [22 + MONITOR_SNOOZE_MS / MIN, 'p:errors|run#1~1']])
  })

  it('a paused monitor does not run (its OK is not taken); resumed, its row is back, and the first OK run takes it', async () => {
    const w = world()
    await w.play({ 0: 'ERROR', 30: 'OK' }, 35, { 25: pause })
    expect(w.svc.list()[0].openIncidents).toBe(1)
    await w.play({ 40: 'OK' }, 40, { 39: resume })
    expect(w.raises.map((r) => [r.at, r.id])).toEqual([[20, 'p:errors|run#1'], [39, 'p:errors|run#1~1']])
    expect(w.clears.map((c) => [c.at, c.id])).toEqual([[25, 'p:errors|run#1'], [40, 'p:errors|run#1~1']])
    expect(w.svc.list()[0].openIncidents).toBe(0)
    expect(w.rows.size).toBe(0)
  })
})

describe('438 r5 · a withdrawal that did nothing keeps its intent', () => {
  for (const verb of ['dismiss', 'snooze', 'pause'] as const) {
    it(`${verb}: delivery answers neither cleared nor gone: ok:false, the intent and the row stay, a retry finishes it`, async () => {
      const w = world()
      await w.play({ 0: 'ERROR' }, 20)
      w.noopWithdrawals(true)
      expect(await w.svc.founderAction(verb, 'p:errors|run', 1)).toEqual({ ok: false, error: 'the row could not be withdrawn (delivery did not clear it)' })
      expect(Object.keys(w.state.rowIntents ?? {})).toEqual(['p:errors|run#1'])
      expect(w.rows.size).toBe(1)
      w.noopWithdrawals(false)
      expect(await w.svc.founderAction(verb, 'p:errors|run', 1)).toEqual({ ok: true })
      expect(w.state.rowIntents).toEqual({})
      expect(w.rows.size).toBe(0)
    })
  }
})

describe('438 r6 · a confirmed withdrawal is its own settled obligation', () => {
  for (const verb of ['dismiss', 'snooze', 'pause'] as const) {
    it(`${verb}: the clear is confirmed, the effect's save fails: the retry commits the effect without clearing again`, async () => {
      const w = world()
      await w.play({ 0: 'ERROR' }, 20)
      w.failSavesAfter(2) // the intent, then "withdraw done"; the commit's save fails
      await expect(w.svc.founderAction(verb, 'p:errors|run', 1)).rejects.toThrow('state.json: disk full')
      w.failSavesAfter(null)
      expect(w.rows.size).toBe(0)
      expect(Object.values(w.state.rowIntents ?? {}).map((i) => i.withdraw)).toEqual(['done'])
      w.failClears('attention clear failed') // a second clear would fail: it must not be asked for
      expect(await w.svc.founderAction(verb, 'p:errors|run', 1)).toEqual({ ok: true })
      expect(w.state.rowIntents).toEqual({})
      expect(w.clears.map((c) => c.id)).toEqual(['p:errors|run#1'])
    })
  }
})
