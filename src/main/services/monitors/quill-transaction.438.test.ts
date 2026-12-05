// 438 r4: Quill Z.'s r3 transaction probe (8 cases), adopted in the tree and adapted only to typecheck (unused imports
// removed); the diff against his file is r4/quill-transaction.diff. Below it, the r4 intent-log cases the PM asked for.
// 438 (founder, 17 Oct: "it's impossible to get rid of these"): a failing monitor's Needs-you row. Titled by the
// monitor, one row per incident (repeats update it), cleared by the next valid run at once, and by the founder's own
// Pause monitor / Snooze 2 h / Dismiss. Live delivery over inert recording ports (a durable ledger like delivery.json).
import { describe, expect, it } from 'vitest'
import { emptyRecord, type RunResult } from './engine'
import { MonitorDelivery, type DeliveryPorts, type LeadLookup } from './delivery'
import { MonitorsService, type MonitorsPorts, type MonitorsState } from './service'
import { type MonitorIncidentNotice } from '../../../shared/monitor-incident'

const MIN = 60_000
const T0 = Date.UTC(2026, 9, 17, 6, 0)
const ERROR = "Eroare în script: TimeoutExpired: Command '['docker', 'exec', '-i', '-e', 'ROURL', '-e', 'AFTERID', 'roboshop-api', 'python', '-']' timed out after 120 seconds (line 1253)"
const leads: LeadLookup = {
  permas: () => [{ projectId: 'p', id: 'lead', displayName: 'PM Roboshop', role: 'lead', enabled: true }],
  panes: () => [], paneForPerma: () => 'lead-pane', projectName: () => 'Roboshop',
}
type Raise = { at: number; id: string; title: string; detail: string; monitor?: MonitorIncidentNotice }

function world(names = ['errors']) {
  let state: MonitorsState = { records: {}, previews: {} }
  let now = T0
  let outcome: 'OK' | 'ERROR' = 'ERROR'
  let saveFails: string | null = null
  let clearFails = false
  let hold: Promise<void> | null = null; let release: (()=>void) | null = null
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
      if (clearFails) throw new Error('attention clear failed')
      const key = `${identity}:needs-you-clear`
      if (!ledger.has(key)) { ledger.add(key); clears.push({ at: at(), id: identity }); rows.delete(identity) }
    },
    update: (u) => { const x = { at: at(), id: u.incidentId, title: u.title, detail: u.detail, monitor: u.monitor }; updates.push(x); if (rows.has(u.incidentId)) rows.set(u.incidentId, x) },
  }
  const live = new MonitorDelivery(inert)
  const ports: MonitorsPorts = {
    roots: () => [{ projectId: 'p', projectName: 'Roboshop', root: '/p' }],
    listManifests: () => names.map(name => ({stem:name,raw:{name,title:name,script:'e.sh',schedule:{every:'30m'},tz:'UTC'}})),
    readBundle: () => ({ ok: true, hash: 'h', files: [], notPinned: [], totalBytes: 0 }),
    snapshot: () => '/snap', verifySnapshot: () => true, cronValid: () => null,
    run: async () => ({ startedAt: now, durationMs: 13_000, result: (outcome === 'ERROR'
      ? { ok: false, error: 'exit 1', stderrTail: ERROR }
      : { ok: true, truncated: [], card: { status: 'OK', summary: 'ok', periodOf: null, kpis: [], tables: [], series: [], anomalies: [], events: [], conditions: [], nextCursor: null, complete: true } }) as RunResult }),
    requestApproval: async () => ({ ok: false, error: 'unused' }),
    approvalOf: async () => ({ state: 'approved', bundleHash: 'h' }), awaitApproval: () => new Promise(() => {}),
    publish: () => {}, arrive: () => 'reports-only', health: () => {}, shadowLog: () => {},
    scheduler: { occurrencesBetween: () => [], dueOccurrence: () => null, offer: () => {} },
    delivery: { dispatch: async (r, i, u) => { if (i.kind === 'needs-you-withdraw' && hold) await hold; return live.dispatch(r, i, u) }, tick: (r, m, n) => live.tick(r, m, n), ack: (r, m, id, ep, by, n) => live.ack(r, m, id, ep, by, n), leads: async () => leads },
    load: () => JSON.parse(JSON.stringify(state)), save: (s) => { if (saveFails) throw new Error(saveFails); state = JSON.parse(JSON.stringify(s)) },
    now: () => now, newId: () => String(now), clock: () => '09:00', periodOf: () => '2026-10-17', log: { info: () => {}, warn: () => {} },
  }
  for (const name of names) state.records['p:'+name] = { ...emptyRecord('p:'+name, 'p', name), approval: { bundleHash: 'h', state: 'approved', cardId: 'card', at: T0, generation: 1 } }
  const svc = new MonitorsService(ports)
  const flush = () => new Promise((r) => setTimeout(r, 0))
  return {
    svc, rows, raises, clears, updates,
    restart: () => new MonitorsService(ports),
    hold() { hold = new Promise<void>(r => { release = r }) },
    release() { hold = null; release?.() },
    failSaves(message: string | null) { saveFails = message },
    failClears(value: boolean) { clearFails = value },
    async step(minute:number,name='errors',result?:'OK'|'ERROR') {
      now=T0+minute*MIN;
      if(result){outcome=result;await svc.execute({key:'p:'+name,scheduledFor:now,generation:state.records['p:'+name].approval!.generation})}
      svc.tick();await flush();await flush();
    }, get state() { return state },
    /** Minute by minute: a run where `runs` says, a founder act where `acts` says, a delivery tick every minute. */
    async play(runs: Record<number, 'OK' | 'ERROR'>, until: number, acts: Record<number, (svc: MonitorsService) => void> = {}) {
      for (let m = Math.round(at()); m <= until; m++) {
        now = T0 + m * MIN
        if (runs[m]) { outcome = runs[m]; await svc.execute({ key: 'p:errors', scheduledFor: now, generation: state.records['p:errors'].approval!.generation }) }
        acts[m]?.(svc)
        svc.tick(); await flush(); await flush()
      }
    },
  }
}




describe('Reviewer r3 independent transactional boundaries',()=>{
it.each(['dismiss','snooze','pause'] as const)('failed %s withdrawal remains retryable after reload',async verb=>{
 const w=world();await w.step(0,'errors','ERROR');await w.step(20);w.failClears(true)
 expect((await w.svc.founderAction(verb,'p:errors|run',1)).ok).toBe(false)
 expect(w.rows.size).toBe(1);w.failClears(false)
 const restarted=w.restart();expect((await restarted.founderAction(verb,'p:errors|run',1)).ok).toBe(true)
 expect(w.rows.size,'retry after reload must withdraw the original identity').toBe(0)
})
it.each(['dismiss','snooze'] as const)('%s cannot overwrite a recovery completed while withdrawal waits',async verb=>{
 const w=world();await w.step(0,'errors','ERROR');await w.step(20);w.hold()
 const action=w.svc.founderAction(verb,'p:errors|run',1)
 await w.step(21,'errors','OK');expect(w.state.records['p:errors'].incidents['p:errors|run'].state).toBe('resolved')
 w.release();await action
 expect(w.state.records['p:errors'].incidents['p:errors|run'].state,'successful OK run must remain resolved').toBe('resolved')
})
})

it.each(['dismiss','snooze','pause'] as const)('control: held %s withdrawal without a competing run completes',async verb=>{
 const w=world();await w.step(0,'errors','ERROR');await w.step(20);w.hold()
 let settled=false;const action=w.svc.founderAction(verb,'p:errors|run',1).then(r=>{settled=true;return r})
 await Promise.resolve();expect(settled).toBe(false);expect(w.rows.size).toBe(1)
 w.release();expect((await action).ok).toBe(true);expect(w.rows.size).toBe(0)
})

// 438 r4 (PM design after Quill's r3 review): each row action saves an intent, awaits the withdrawal, then commits against
// the CURRENT state and clears the intent in the same write. A failure leaves the intent pending (after a reload too).
const flush = () => new Promise((r) => setTimeout(r, 0))
const inc = (w: ReturnType<typeof world>) => w.state.records['p:errors'].incidents['p:errors|run']
const applied = (w: ReturnType<typeof world>, verb: 'dismiss' | 'snooze' | 'pause') =>
  verb === 'dismiss' ? !!inc(w).needsYou?.dismissed : verb === 'snooze' ? (inc(w).snoozedUntil ?? 0) > 0 : !!w.state.records['p:errors'].paused

describe('438 r4 · the row actions\' intent log', () => {
  for (const verb of ['dismiss', 'snooze', 'pause'] as const) {
    it(`${verb}: a failed withdrawal saves the intent and leaves the record as it was; a reload retries it by itself`, async () => {
      const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.failClears(true)
      expect(await w.svc.founderAction(verb, 'p:errors|run', 1)).toEqual({ ok: false, error: 'the row could not be withdrawn (attention clear failed)' })
      expect(w.rows.size).toBe(1)
      expect(Object.values(w.state.rowIntents ?? {})).toMatchObject([{ incidentId: 'p:errors|run', episode: 1, round: 0, rowId: 'p:errors|run#1', verb }])
      expect(inc(w).needsYou?.clearedAt).toBeUndefined() // the record is untouched: the row identity is not lost
      expect(applied(w, verb)).toBe(false)
      w.failClears(false)
      w.restart(); await flush(); await flush() // nobody clicks again: the start-up retry does it
      expect(w.rows.size).toBe(0)
      expect(w.clears.map((c) => c.id)).toEqual(['p:errors|run#1'])
      expect(w.state.rowIntents).toEqual({})
      expect(applied(w, verb)).toBe(true)
    })

    it(`${verb}: a reload while the withdrawal still fails keeps the intent pending and the row clearable`, async () => {
      const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.failClears(true)
      await w.svc.founderAction(verb, 'p:errors|run', 1)
      const again = w.restart(); await flush(); await flush()
      expect(w.rows.size).toBe(1)
      expect(Object.keys(w.state.rowIntents ?? {})).toEqual(['p:errors|run#1'])
      w.failClears(false)
      expect(await again.founderAction(verb, 'p:errors|run', 1)).toEqual({ ok: true })
      expect(w.rows.size).toBe(0)
      expect(w.clears.map((c) => c.id)).toEqual(['p:errors|run#1'])
      expect(w.state.rowIntents).toEqual({})
    })

    it(`${verb}: an intent whose save failed is not kept anywhere: the next save and a reload do not act on it`, async () => {
      const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20)
      w.failSaves('state.json: disk full')
      await expect(w.svc.founderAction(verb, 'p:errors|run', 1)).rejects.toThrow('state.json: disk full')
      w.failSaves(null)
      await w.step(30, 'errors', 'ERROR') // a run saves the state: no intent may ride along with it
      expect(w.state.rowIntents).toEqual({})
      w.restart(); await flush(); await flush()
      expect(w.rows.size).toBe(1) // the founder was told it failed: nothing acts on it behind their back
      expect(applied(w, verb)).toBe(false)
    })

    it(`${verb}: a recovery while the withdrawal waits is kept (the verb is not applied to a recovered incident)`, async () => {
      const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.hold()
      const action = w.svc.founderAction(verb, 'p:errors|run', 1)
      await w.step(21, 'errors', 'OK')
      expect(inc(w).state).toBe('resolved')
      w.release()
      expect(await action).toEqual({ ok: true })
      expect(inc(w).state).toBe('resolved')
      expect(inc(w).needsYou?.dismissed).toBeFalsy()
      expect(inc(w).snoozedUntil).toBeFalsy()
      expect(w.rows.size).toBe(0)
      expect(w.state.rowIntents).toEqual({})
      if (verb === 'pause') expect(w.state.records['p:errors'].paused).toBe(true) // the monitor pause itself still holds
    })

    it(`${verb}: a newer episode that starts while the withdrawal waits is not touched by the older action`, async () => {
      const w = world(); await w.step(0, 'errors', 'ERROR'); await w.step(20); w.hold()
      const action = w.svc.founderAction(verb, 'p:errors|run', 1)
      await w.step(21, 'errors', 'OK')
      await w.step(60, 'errors', 'ERROR') // past the 30-minute settling window: episode 2
      expect(inc(w)).toMatchObject({ episode: 2, state: 'open' })
      const episode2 = JSON.stringify(inc(w))
      w.release()
      expect(await action).toEqual({ ok: true })
      expect(JSON.stringify(inc(w))).toBe(episode2)
      expect(w.state.rowIntents).toEqual({})
      if (verb !== 'pause') { await w.step(80); expect([...w.rows.keys()]).toEqual(['p:errors|run#2']) }
    })
  }
})
