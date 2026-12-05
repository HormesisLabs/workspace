// 438 r3: Quill Z.'s independent real-service cases (r1 quill-lifecycle + r2 quill-save-retry), adopted in the tree and
// adapted only to typecheck and to the async founder actions; the diff against his files is r3/quill-cases.diff.
// 438 (founder, 17 Oct: "it's impossible to get rid of these"): a failing monitor's Needs-you row. Titled by the
// monitor, one row per incident (repeats update it), cleared by the next valid run at once, and by the founder's own
// Pause monitor / Snooze 2 h / Dismiss. Live delivery over inert recording ports (a durable ledger like delivery.json).
import { describe, expect, it } from 'vitest'
import { registerToastActionPrefix, runToastAction } from '../toast-actions'
import { emptyRecord, type RunResult } from './engine'
import { MonitorDelivery, type DeliveryPorts, type LeadLookup } from './delivery'
import { MonitorsService, type MonitorsPorts, type MonitorsState } from './service'
import { monitorIncidentAction, type MonitorIncidentNotice } from '../../../shared/monitor-incident'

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
    delivery: { dispatch: (r, i, u) => live.dispatch(r, i, u), tick: (r, m, n) => live.tick(r, m, n), ack: (r, m, id, ep, by, n) => live.ack(r, m, id, ep, by, n), leads: async () => leads },
    load: () => JSON.parse(JSON.stringify(state)), save: (s) => { if (saveFails) throw new Error(saveFails); state = JSON.parse(JSON.stringify(s)) },
    now: () => now, newId: () => String(now), clock: () => '09:00', periodOf: () => '2026-10-17', log: { info: () => {}, warn: () => {} },
  }
  for (const name of names) state.records['p:'+name] = { ...emptyRecord('p:'+name, 'p', name), approval: { bundleHash: 'h', state: 'approved', cardId: 'card', at: T0, generation: 1 } }
  const svc = new MonitorsService(ports)
  const flush = () => new Promise((r) => setTimeout(r, 0))
  return {
    svc, rows, raises, clears, updates,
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



describe('Quill independent 438 lifecycle review',()=>{
 it('multiple fail/ok/fail cycles inside 30 minutes leave exactly one current row',async()=>{
  const w=world();await w.step(0,'errors','ERROR');await w.step(20);expect(w.rows.size).toBe(1);
  for(const m of [21,23,25]){await w.step(m,'errors','OK');expect(w.rows.size).toBe(0);await w.step(m+1,'errors','ERROR');expect(w.rows.size).toBe(1)}
  expect([...w.rows.values()][0].monitor?.failures).toBe(4);expect(new Set(w.raises.map(r=>r.id)).size).toBe(4);
 });
 it('dismiss survives repeats but a new episode after recovery gets a new actionable identity',async()=>{
  const w=world();await w.step(0,'errors','ERROR');await w.step(20);await w.svc.founderAction('dismiss','p:errors|run',1);await w.step(21);expect(w.rows.size).toBe(0);
  await w.step(22,'errors','ERROR');expect(w.rows.size).toBe(0);await w.step(23,'errors','OK');await w.step(54,'errors','ERROR');await w.step(74);
  expect(w.rows.size).toBe(1);expect([...w.rows.values()][0].monitor?.episode).toBe(2);
  // r6 ruling (Quill's r5 probe): episode 1's own Dismiss clears episode 1's row by identity (already gone: ok), never episode 2's.
  expect((await w.svc.founderAction('dismiss','p:errors|run',1)).ok).toBe(true);expect(w.rows.size).toBe(1);
  expect((await w.svc.founderAction('dismiss','p:errors|run',2)).ok).toBe(true);await w.step(75);expect(w.rows.size).toBe(0);
 });
 it('two snoozes expire exactly and OK clears the latest round',async()=>{
  const w=world();await w.step(0,'errors','ERROR');await w.step(20);
  for(const m of [20,140]){expect((await w.svc.founderAction('snooze','p:errors|run',1)).ok).toBe(true);await w.step(m+119);expect(w.rows.size).toBe(0);await w.step(m+120);expect(w.rows.size).toBe(1)}
  await w.step(261,'errors','OK');expect(w.rows.size).toBe(0);
 });
 it('two monitors stay separate through pause, unpause, recovery and a new episode',async()=>{
  const w=world(['errors','sales']);for(const name of ['errors','sales'])await w.step(0,name,'ERROR');await w.step(20);expect(w.rows.size).toBe(2);
  expect((await w.svc.founderAction('pause','p:errors|run',1)).ok).toBe(true);await w.step(21);expect([...w.rows.values()].map(x=>x.monitor?.name)).toEqual(['sales']);
  w.svc.setPaused('p','errors',false);await w.step(22,'errors','OK');await w.step(53,'errors','ERROR');await w.step(73);expect(w.rows.size).toBe(2);
  await w.step(74,'sales','OK');expect([...w.rows.values()].map(x=>x.monitor?.name)).toEqual(['errors']);
 });
 it('a paused monitor does not raise its pending first row',async()=>{
 const w=world();await w.step(0,'errors','ERROR');w.svc.setPaused('p','errors',true);await w.step(20);expect(w.svc.list()[0].paused).toBe(true);expect(w.rows.size,'pause must not later escalate its pending incident').toBe(0);
 });
 it('a paused monitor stays hidden when its snooze expires',async()=>{
 const w=world();await w.step(0,'errors','ERROR');await w.step(20);await w.svc.founderAction('snooze','p:errors|run',1);await w.step(21);w.svc.setPaused('p','errors',true);await w.step(140);expect(w.rows.size,'snooze expiry must not resurrect a paused monitor').toBe(0);
 });
})

describe('Quill independent 438 r2 save/withdraw review', () => {
it.each(['dismiss','snooze'] as const)('retry after a failed %s state save must actually withdraw the visible row',async verb=>{
 const w=world();await w.play({0:'ERROR'},21);expect(w.rows.size).toBe(1)
 const handler=w.svc.founderActionHandler(()=>{});const action=monitorIncidentAction(verb,'p:errors|run',1)
 w.failSaves('state save unavailable');await expect(handler(action)).rejects.toThrow('state save unavailable');expect(w.rows.size).toBe(1)
 w.failSaves(null);expect(await handler(action)).toBe(true);await new Promise(r=>setTimeout(r,0))
 expect(w.rows.size,'successful retry must remove the original visible row, not strand it after acknowledging completion').toBe(0)
})

it('the registered action must not acknowledge success when the actual withdrawal fails',async()=>{
 const w=world();await w.play({0:'ERROR'},21);expect(w.rows.size).toBe(1);w.failClears(true)
 const off=registerToastActionPrefix('monitor-incident:',w.svc.founderActionHandler(()=>{}))
 try{
  const result=await runToastAction(monitorIncidentAction('dismiss','p:errors|run',1),'toast')
  await new Promise(r=>setTimeout(r,0));expect(w.rows.size).toBe(1)
  expect(result,'success must await the actual withdrawal and propagate its failure').toMatchObject({ok:false})
 }finally{off()}
})
})
