import { describe, expect, it } from 'vitest'
import { reportRuleKey, type ReportRules } from '../../../shared/reports'
import { applyRule, parsePublishInput, ReportsService, summarize, type ArrivalEvent, type MonitorPublishInput, type ReportCaller, type ReportsPorts, type ReportsState } from './service'

function rig(opts: { rules?: ReportRules; typing?: () => boolean; start?: Date } = {}) {
  let state: ReportsState = { reports: {}, rules: opts.rules ?? {} }
  let now = (opts.start ?? new Date(2026, 9, 5, 9, 0)).getTime()
  let id = 0
  const arrivals: ArrivalEvent[] = []
  const notes: string[] = []
  let broadcasts = 0
  let saves = 0
  const ports: ReportsPorts = {
    load: () => state,
    save: (s) => { saves++; state = JSON.parse(JSON.stringify(s)) },
    broadcastRules: () => {},
    typing: opts.typing ?? (() => false),
    broadcast: () => { broadcasts++ },
    arrival: (e) => { arrivals.push(e) },
    note: (code) => { notes.push(code) },
    now: () => now,
    newId: () => String(++id),
    log: { info: () => {}, warn: () => {} },
  }
  const svc = new ReportsService(ports)
  const at = (h: number, m = 0) => { now = new Date(2026, 9, 5, h, m).getTime() }
  return { svc, arrivals, notes, at, setNow: (d: Date) => { now = d.getTime() }, get broadcasts() { return broadcasts }, get saves() { return saves }, get state() { return state }, nowDate: () => new Date(now) }
}

const PM: ReportCaller = { paneId: 'pane-pm', projectId: 'robo', projectName: 'Roboshop', agentName: 'PM Roboshop', owner: 'pane:pane-pm' }
const OPS: ReportCaller = { paneId: 'pane-ops', projectId: 'robo', projectName: 'Roboshop', agentName: 'Ops Roboshop', owner: 'pane:pane-ops' }

function sales(r: ReturnType<typeof rig>, value: number, caller = PM) {
  return r.svc.publish(parsePublishInput({ name: 'sales.daily', period: 'day', title: 'Sales today', severity: 'good', headline: { value, unit: 'sales' }, secondary: { value: value * 49, unit: 'EUR', prefix: '+' } }, 'robo', r.nowDate()), caller)
}
function deploy(r: ReturnType<typeof rig>, severity: string, text: string) {
  return r.svc.publish(parsePublishInput({ name: 'deploy.prod', period: 'run', runId: 'deploy-0042', title: 'Production deploy', severity, headline: { text }, incident: 'deploy-0042' }, 'robo', r.nowDate()), OPS)
}

describe('ReportsService', () => {
  it('replays Roboshop 5 Oct: 3 sales updates + a deploy failure → exactly 2 arrival cards, one report per name', () => {
    const r = rig({ rules: { [reportRuleKey('robo', 'sales.daily')]: { rule: 'card', threshold: 3 } } })
    r.at(9, 12); expect(sales(r, 1)).toMatchObject({ ok: true, arrival: 'not-eligible' })
    r.at(13, 40); expect(sales(r, 2)).toMatchObject({ ok: true, arrival: 'not-eligible' })
    r.at(14, 22); expect(deploy(r, 'bad', 'Failed · rolled back')).toMatchObject({ ok: true, arrival: 'card' })
    r.at(14, 30); expect(deploy(r, 'bad', 'Failed · rolled back')).toMatchObject({ ok: true, arrival: 'not-eligible' })
    r.at(18, 5); expect(sales(r, 3)).toMatchObject({ ok: true, arrival: 'card', revision: 3 })
    r.at(21, 40); expect(sales(r, 4)).toMatchObject({ ok: true, arrival: 'not-eligible' })
    expect(r.arrivals.map((a) => `${a.name}:${a.revision.rev}`)).toEqual(['deploy.prod:1', 'sales.daily:3'])
    const list = r.svc.list()
    expect(list).toHaveLength(2)
    const s = list.find((x) => x.name === 'sales.daily')!
    expect(s.buckets).toHaveLength(1)
    expect(s.buckets[0].revisions.map((x) => x.headline.value)).toEqual([1, 2, 3, 4])
  })

  it('a new day is a new bucket with a delta vs yesterday', () => {
    const r = rig()
    r.at(21, 10); sales(r, 1)
    r.setNow(new Date(2026, 9, 6, 18, 5))
    const res = sales(r, 3)
    expect(res).toMatchObject({ ok: true, bucket: 'day:2026-10-06' })
    if (res.ok) expect(res.delta.vsPrev).toBe(2)
  })

  it('a bad incident arrives once across midnight and again only after it recovered', () => {
    const r = rig()
    r.at(23, 50); expect(deploy(r, 'bad', 'Failed')).toMatchObject({ arrival: 'card' })
    r.setNow(new Date(2026, 9, 6, 0, 10)); expect(deploy(r, 'bad', 'Failed')).toMatchObject({ arrival: 'not-eligible' })
    r.setNow(new Date(2026, 9, 6, 0, 40)); expect(deploy(r, 'bad', 'Failed (3rd check)')).toMatchObject({ arrival: 'not-eligible' })
    r.setNow(new Date(2026, 9, 6, 1, 0)); expect(deploy(r, 'good', 'Deployed v2.18.4')).toMatchObject({ arrival: 'reports-only' })
    r.setNow(new Date(2026, 9, 6, 2, 0)); expect(deploy(r, 'bad', 'Failed again')).toMatchObject({ arrival: 'card' })
  })

  it('typing holds the event and it never pops later, even after the typing window', () => {
    let typing = true
    const r = rig({ typing: () => typing })
    r.at(14, 22); expect(deploy(r, 'bad', 'Failed')).toMatchObject({ arrival: 'held-typing' })
    typing = false
    r.at(14, 31); expect(deploy(r, 'bad', 'Still failed')).toMatchObject({ arrival: 'not-eligible' })
    expect(r.arrivals).toHaveLength(0)
  })

  it('decisionPending suppresses the card (the Needs-you item is the alert)', () => {
    const r = rig()
    const res = r.svc.publish(parsePublishInput({ name: 'deploy.prod', period: 'none', title: 'Deploy', severity: 'bad', headline: { text: 'Failed twice' }, decisionPending: true }, 'robo', r.nowDate()), OPS)
    expect(res).toMatchObject({ arrival: 'suppressed-ask' })
    expect(r.arrivals).toHaveLength(0)
  })

  it('refuses another agent, keeps the owner pane, and hands over only after the founder releases it', () => {
    const r = rig()
    sales(r, 1)
    expect(sales(r, 2, OPS)).toMatchObject({ ok: false, code: 'not-owner' })
    expect(sales(r, 2, { ...PM, agentName: 'PM Roboshop (renamed)' })).toMatchObject({ ok: true })
    const id = r.svc.list()[0].id
    r.svc.releaseOwner(id)
    expect(sales(r, 3, OPS)).toMatchObject({ ok: true })
    expect(sales(r, 4, PM)).toMatchObject({ ok: false, code: 'not-owner' })
  })

  it('refuses a caller with no pane and a pane of another project', () => {
    const r = rig()
    expect(sales(r, 1, { ...PM, paneId: null, owner: null })).toMatchObject({ ok: false, code: 'no-caller' })
    expect(sales(r, 1, { ...PM, projectId: 'birdbite' })).toMatchObject({ ok: false, code: 'not-owner' })
  })

  it('a late post for yesterday lands in yesterday and does not interrupt', () => {
    const r = rig({ rules: { [reportRuleKey('robo', 'sales.daily')]: { rule: 'card' } } })
    r.at(9); sales(r, 1)
    r.setNow(new Date(2026, 9, 6, 9)); sales(r, 2)
    const late = r.svc.publish(parsePublishInput({ name: 'sales.daily', period: 'day', periodOf: '2026-10-05', title: 'Sales', severity: 'good', headline: { value: 5 } }, 'robo', r.nowDate()), PM)
    expect(late).toMatchObject({ ok: true, bucket: 'day:2026-10-05', arrival: 'not-eligible' })
    expect(r.svc.list()[0].buckets.map((b) => b.key)).toEqual(['day:2026-10-05', 'day:2026-10-06'])
  })

  it('folds revisions past the hourly budget and notes it once', () => {
    const r = rig()
    for (let i = 0; i < 70; i++) { r.at(10, Math.floor(i / 2)); sales(r, i) }
    const b = r.svc.list()[0].buckets[0]
    expect(b.revisions.length).toBeLessThanOrEqual(50)
    expect(b.revisions[b.revisions.length - 1].headline.value).toBe(69)
    expect(r.notes).toEqual(['reports-throttled'])
  })

  it('keeps 90 day buckets', () => {
    const r = rig()
    for (let d = 0; d < 95; d++) { r.setNow(new Date(2026, 6, 1 + d, 12)); sales(r, d) }
    expect(r.svc.list()[0].buckets).toHaveLength(90)
  })

  it('pushes a compact summary: older buckets carry only their latest revision', () => {
    const r = rig()
    r.at(9); sales(r, 1); r.at(10); sales(r, 2)
    r.setNow(new Date(2026, 9, 6, 9)); sales(r, 1); r.setNow(new Date(2026, 9, 6, 10)); sales(r, 2)
    const [s] = r.svc.summaries()
    expect(s.buckets[0].revisions).toHaveLength(1)
    expect(s.buckets[1].revisions).toHaveLength(2)
  })

  it('markSeen saves and pushes only when something was unread', () => {
    const r = rig()
    sales(r, 1)
    const id = r.svc.list()[0].id
    const before = r.broadcasts
    r.svc.markSeen(id); r.svc.markSeen(id)
    expect(r.broadcasts - before).toBe(1)
  })
})

describe('parsePublishInput', () => {
  const now = new Date(2026, 9, 5, 12)
  it('rejects what an agent can fix, with the reason', () => {
    expect(() => parsePublishInput({ name: 'Sales Daily', title: 't', headline: { value: 1 } }, 'p', now)).toThrow(/name/)
    expect(() => parsePublishInput({ name: 's', title: 't', headline: {} }, 'p', now)).toThrow(/headline/)
    expect(() => parsePublishInput({ name: 's', title: 't', headline: { value: 1, text: 'x' } }, 'p', now)).toThrow(/either/)
    expect(() => parsePublishInput({ name: 's', title: 't', headline: { value: 1 }, period: 'run' }, 'p', now)).toThrow(/runId/)
    expect(() => parsePublishInput({ name: 's', headline: { value: 1 } }, 'p', now)).toThrow(/title/)
    // r2 (the agent): a run id is a bucket key, so an oversized one is refused, never clipped into another run's bucket.
    expect(() => parsePublishInput({ name: 's', title: 't', headline: { value: 1 }, period: 'run', runId: 'x'.repeat(81) }, 'p', now)).toThrow(/runId/)
    expect(parsePublishInput({ name: 's', title: 't', headline: { value: 1 }, period: 'run', runId: 'x'.repeat(80) }, 'p', now).runId).toHaveLength(80)
  })
  it('caps distinct report names per project (r2): a new name past the cap is refused, existing ones still publish', () => {
    const r = rig()
    for (let i = 0; i < 100; i++) expect(r.svc.publish(parsePublishInput({ name: `n${i}`, title: 't', severity: 'info', headline: { value: i } }, 'robo', r.nowDate()), PM)).toMatchObject({ ok: true })
    expect(r.svc.publish(parsePublishInput({ name: 'n100', title: 't', severity: 'info', headline: { value: 1 } }, 'robo', r.nowDate()), PM)).toMatchObject({ ok: false, code: 'bad-input' })
    expect(r.svc.publish(parsePublishInput({ name: 'n7', title: 't', severity: 'info', headline: { value: 8 } }, 'robo', r.nowDate()), PM)).toMatchObject({ ok: true })
  })
  it('clamps a future `at` to now and caps tables and series', () => {
    const p = parsePublishInput({ name: 's', title: 't', headline: { value: 1 }, at: '2030-01-01T00:00:00Z', table: Array.from({ length: 20 }, (_, i) => [`r${i}`, i]), series: Array.from({ length: 100 }, (_, i) => i) }, 'p', now)
    expect(p.at.getTime()).toBe(now.getTime())
    expect(p.table).toHaveLength(8)
    expect(p.series).toHaveLength(60)
  })
})

describe('rules on the service', () => {
  it('persist with the reports and change the next decision', () => {
    const r = rig()
    r.svc.setRule({ projectId: 'robo', name: 'sales.daily' }, { rule: 'card' })
    expect(r.state.rules[reportRuleKey('robo', 'sales.daily')]).toEqual({ rule: 'card' })
    expect(sales(r, 1)).toMatchObject({ arrival: 'card' })
  })
})

describe('applyRule', () => {
  it('sets, thresholds only on report rules, clears with null, rejects unknown', () => {
    let rules = applyRule({}, { projectId: 'p', name: 'n' }, { rule: 'card', threshold: 3 })
    expect(rules[reportRuleKey('p', 'n')]).toEqual({ rule: 'card', threshold: 3 })
    rules = applyRule(rules, { projectId: 'p' }, { rule: 'card', threshold: 9 })
    expect(rules['p:p']).toEqual({ rule: 'card' })
    rules = applyRule(rules, { projectId: 'p', name: 'n' }, { rule: null })
    expect(rules[reportRuleKey('p', 'n')]).toBeUndefined()
    expect(() => applyRule({}, { projectId: 'p' }, { rule: 'loud' as never })).toThrow(/rule/)
  })
})

describe('ReportsService · monitors (lane 338 v2)', () => {
  const card = (over: Partial<MonitorPublishInput['card']> = {}): MonitorPublishInput['card'] => ({
    status: 'OK', summary: '3 vânzări · 147 lei', kpis: [{ key: 'sales', label: 'Vânzări', value: 3 }, { key: 'lei', label: 'Lei', value: 147, unit: 'lei' }], anomalies: [],
    tables: [{ title: 'Vânzări azi', columns: ['#', 'Lei'], rows: [[4817, 49], [4818, 49], [4819, 49]] }], runId: 'mr_1', durationMs: 2100, scheduledFor: '2026-10-05T15:00:00.000Z', ...over,
  })
  const pub = (r: ReturnType<typeof rig>, c = card()) => r.svc.publishFromMonitor({ projectId: 'robo', projectName: 'Roboshop', name: 'sales', title: 'Vânzări azi', period: 'day', periodOf: '2026-10-05', at: r.nowDate(), card: c })

  it('publishes as main (owner monitor:…, no pane); an unchanged run folds instead of minting a revision; a change is a new revision', () => {
    const r = rig()
    r.at(18, 0); expect(pub(r)).toMatchObject({ ok: true, revision: 1, folded: false })
    r.at(18, 15); expect(pub(r, card({ runId: 'mr_2' }))).toMatchObject({ ok: true, revision: 1, folded: true })
    r.at(18, 30); expect(pub(r, card({ runId: 'mr_3', kpis: [{ key: 'sales', label: 'Vânzări', value: 4 }] }))).toMatchObject({ ok: true, revision: 2, folded: false })
    const rep = r.svc.list()[0]
    expect(rep.owner).toBe('monitor:robo:sales')
    expect(rep.buckets[0].revisions.map((x) => [x.rev, x.monitor?.runs])).toEqual([[1, 2], [2, 1]])
    expect(rep.buckets[0].revisions[1]).toMatchObject({ arrival: 'not-eligible', publisher: { paneId: null, agentName: 'monitor sales' }, headline: { value: 4 } })
  })

  it('a monitor FAIL is silent for the founder: no arrival, no incident on the report (the lead hears first)', () => {
    const r = rig()
    r.at(9, 0); pub(r, card({ status: 'FAIL', kpis: [], summary: 'railway: not logged in' }))
    expect(r.arrivals).toHaveLength(0)
    expect(r.svc.list()[0]).toMatchObject({ incidents: {} })
    expect(r.svc.list()[0].buckets[0].revisions[0].severity).toBe('bad')
  })

  it('an agent cannot publish over a monitor report, and the founder cannot hand it to one', () => {
    const r = rig()
    r.at(9, 0); pub(r)
    const res = r.svc.publish(parsePublishInput({ name: 'sales', period: 'day', title: 'x', headline: { value: 1 } }, 'robo', r.nowDate()), PM)
    expect(res).toMatchObject({ ok: false, code: 'not-owner' })
    expect(r.svc.releaseOwner(r.svc.list()[0].id)).toBeNull()
  })

  it('event arrivals: card by default (the approved manifest declared them), quieted by an explicit rule, held while typing', () => {
    let typing = false
    const r = rig({ typing: () => typing })
    r.at(18, 0); pub(r)
    const e = { projectId: 'robo', name: 'sales', rule: 'new-sale', title: '49 lei · Lectura lunii', lines: ['49 lei · Lectura lunii · #4819 · tiktok · acces ✅'], eventIds: ['pay:4819'] }
    expect(r.svc.arriveFromMonitor(e)).toBe('card')
    expect(r.arrivals[0].event).toMatchObject({ title: '49 lei · Lectura lunii', eventIds: ['pay:4819'] })
    typing = true
    expect(r.svc.arriveFromMonitor(e)).toBe('held-typing')
    typing = false
    r.svc.setRule({ projectId: 'robo', name: 'sales' }, { rule: 'reports-only' })
    expect(r.svc.arriveFromMonitor(e)).toBe('reports-only')
    expect(r.arrivals).toHaveLength(1)
  })

  it('pushed summaries never carry monitor tables (the detail fetches them)', () => {
    const r = rig()
    r.at(18, 0); pub(r)
    const full = r.svc.list()[0]
    expect(full.buckets[0].revisions[0].monitor?.tables).toHaveLength(1)
    expect(summarize(full).buckets[0].revisions[0].monitor?.tables).toBeUndefined()
  })
})

describe('publishFromMain (lane 360 Pulse digests)', () => {
  const digest = (r: ReturnType<typeof rig>, runId: string, severity: string, by: { owner: `pulse:${string}`; agentName: string } = { owner: 'pulse:robo', agentName: 'Pulse' }) =>
    r.svc.publishFromMain(parsePublishInput({ name: 'pulse', period: 'run', runId, title: 'Pulse', severity, headline: { text: 'All quiet' }, table: [['Stalls', 'none']] }, 'robo', r.nowDate()), by)

  it('publishes with no pane, one bucket per digest run; bad pops a card, info stays in Reports', () => {
    const r = rig()
    r.at(9, 0); expect(digest(r, 'pulse-2026-10-05-0900', 'info')).toMatchObject({ ok: true, arrival: 'reports-only' })
    r.at(17, 30); expect(digest(r, 'pulse-2026-10-05-1730', 'bad')).toMatchObject({ ok: true, arrival: 'card' })
    const rep = r.svc.list()[0]
    expect(rep).toMatchObject({ owner: 'pulse:robo', name: 'pulse' })
    expect(rep.buckets.map((b) => b.key)).toEqual(['run:pulse-2026-10-05-0900', 'run:pulse-2026-10-05-1730'])
    expect(rep.buckets[1].revisions[0].publisher).toEqual({ paneId: null, agentName: 'Pulse' })
  })

  it('the pulse namespace is main-only: no agent pane holds or takes it over, the founder cannot release it, and the owner must match the project', () => {
    const r = rig()
    r.at(9, 0); digest(r, 'pulse-2026-10-05-0900', 'info')
    expect(r.svc.publish(parsePublishInput({ name: 'pulse', period: 'run', runId: 'x', title: 'Pulse', severity: 'info', headline: { text: 'mine now' } }, 'robo', r.nowDate()), PM)).toMatchObject({ ok: false, code: 'not-owner' })
    expect(r.svc.publish(parsePublishInput({ name: 'other', period: 'day', title: 'x', severity: 'info', headline: { text: 'x' } }, 'robo', r.nowDate()), { ...PM, owner: 'pulse:robo' })).toMatchObject({ ok: false, code: 'not-owner' })
    expect(r.svc.releaseOwner(r.svc.list()[0].id)).toBeNull()
    expect(digest(r, 'pulse-2026-10-05-1730', 'info', { owner: 'pulse:other', agentName: 'Pulse' })).toMatchObject({ ok: false, code: 'bad-input' })
  })
})
