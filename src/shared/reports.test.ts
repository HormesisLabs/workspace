import { describe, expect, it } from 'vitest'
import {
  bucketOf, decideArrival, deltaIsBetter, deltaOf, effectiveRule, formatHeadline, formatSecondary, isoWeek, nextIncidents,
  projectRuleKey, reportRuleKey, stripHighlights,
  type ArrivalInput, type Report, type ReportRevision,
} from './reports'

const base: ArrivalInput = {
  severity: 'good', headline: { value: 1 }, incidentKey: 'sales.daily', incident: undefined,
  bucketArrived: false, isFirstInBucket: true, prevValueInBucket: null,
  rule: { rule: 'card' }, typing: false, decisionPending: false,
}

describe('bucketOf', () => {
  it('uses the local day, ISO week and month', () => {
    const at = new Date(2026, 9, 5, 18, 5)
    expect(bucketOf('day', at)).toBe('day:2026-10-05')
    expect(bucketOf('week', at)).toBe('week:2026-W41')
    expect(bucketOf('month', at)).toBe('month:2026-10')
    expect(bucketOf('none', at)).toBe('none')
    expect(bucketOf('run', at, null, 'r_1')).toBe('run:r_1')
  })
  it('periodOf wins over at: a late post for yesterday stays yesterday', () => {
    expect(bucketOf('day', new Date(2026, 9, 6, 0, 20), '2026-10-05')).toBe('day:2026-10-05')
  })
  it('refuses a bad periodOf and a run without runId', () => {
    expect(() => bucketOf('day', new Date(), '2026-13-01')).toThrow(/periodOf/)
    expect(() => bucketOf('run', new Date())).toThrow(/runId/)
  })
  it('ISO week 53 and the year boundary', () => {
    expect(isoWeek(new Date(2026, 11, 31))).toBe('2026-W53')
    expect(isoWeek(new Date(2027, 0, 3))).toBe('2026-W53')
    expect(isoWeek(new Date(2027, 0, 4))).toBe('2027-W01')
  })
  it('a DST day is still one day', () => {
    expect(bucketOf('day', new Date(2026, 9, 25, 1, 30))).toBe(bucketOf('day', new Date(2026, 9, 25, 23, 30)))
  })
})

describe('decideArrival: ask → rule → eligible → delivery', () => {
  it('an open ask suppresses the card (the ask is the alert)', () => {
    expect(decideArrival({ ...base, severity: 'bad', decisionPending: true })).toBe('suppressed-ask')
  })
  it('hidden and reports-only never make a card', () => {
    expect(decideArrival({ ...base, rule: { rule: 'hidden' } })).toBe('hidden')
    expect(decideArrival({ ...base, rule: { rule: 'reports-only' } })).toBe('reports-only')
  })
  it('threshold: only the first crossing in a bucket arrives', () => {
    const r = { rule: 'card' as const, threshold: 3 }
    expect(decideArrival({ ...base, rule: r, headline: { value: 1 } })).toBe('not-eligible')
    expect(decideArrival({ ...base, rule: r, headline: { value: 2 }, isFirstInBucket: false, prevValueInBucket: 1 })).toBe('not-eligible')
    expect(decideArrival({ ...base, rule: r, headline: { value: 3 }, isFirstInBucket: false, prevValueInBucket: 2 })).toBe('card')
    expect(decideArrival({ ...base, rule: r, headline: { value: 4 }, isFirstInBucket: false, prevValueInBucket: 3, bucketArrived: true })).toBe('not-eligible')
  })
  it('no threshold: the first post of a bucket arrives, later ones do not', () => {
    expect(decideArrival(base)).toBe('card')
    expect(decideArrival({ ...base, isFirstInBucket: false })).toBe('not-eligible')
  })
  it('bad arrives once per unresolved incident', () => {
    expect(decideArrival({ ...base, severity: 'bad' })).toBe('card')
    const arrived = { openedAt: 'a', arrivedAt: 'a', resolvedAt: null }
    expect(decideArrival({ ...base, severity: 'bad', incident: arrived, isFirstInBucket: true })).toBe('not-eligible')
    expect(decideArrival({ ...base, severity: 'bad', incident: { ...arrived, resolvedAt: 'b' } })).toBe('card')
  })
  it('typing holds an eligible card; it never becomes a late pop', () => {
    expect(decideArrival({ ...base, typing: true })).toBe('held-typing')
    expect(decideArrival({ ...base, typing: true, isFirstInBucket: false })).toBe('not-eligible')
  })
})

describe('incidents', () => {
  it('bad opens, a repeat keeps it, good resolves, bad again re-opens', () => {
    let inc = nextIncidents({}, 'bad', 'deploy', 'card', 't1')
    expect(inc.deploy).toEqual({ openedAt: 't1', arrivedAt: 't1', resolvedAt: null })
    inc = nextIncidents(inc, 'bad', 'deploy', 'not-eligible', 't2')
    expect(inc.deploy.openedAt).toBe('t1')
    inc = nextIncidents(inc, 'good', 'deploy', 'reports-only', 't3')
    expect(inc.deploy.resolvedAt).toBe('t3')
    inc = nextIncidents(inc, 'bad', 'deploy', 'card', 't4')
    expect(inc.deploy).toEqual({ openedAt: 't4', arrivedAt: 't4', resolvedAt: null })
  })
  it('a backfill into an older bucket leaves today\'s incident alone', () => {
    const open = nextIncidents({}, 'bad', 'deploy', 'card', 't1')
    expect(nextIncidents(open, 'good', 'deploy', 'reports-only', 't2', false).deploy.resolvedAt).toBeNull()
  })
  it('held-typing counts as arrived, so it does not pop later', () => {
    expect(nextIncidents({}, 'bad', 'x', 'held-typing', 't').x.arrivedAt).toBe('t')
  })
})

describe('rules', () => {
  it('report > project > severity default', () => {
    expect(effectiveRule({}, 'p', 'n', 'good')).toEqual({ rule: 'reports-only' })
    expect(effectiveRule({}, 'p', 'n', 'bad')).toEqual({ rule: 'card' })
    expect(effectiveRule({ [projectRuleKey('p')]: { rule: 'hidden' } }, 'p', 'n', 'bad')).toEqual({ rule: 'hidden' })
    expect(effectiveRule({ [projectRuleKey('p')]: { rule: 'card' }, [reportRuleKey('p', 'n')]: { rule: 'reports-only' } }, 'p', 'n', 'good')).toEqual({ rule: 'reports-only' })
  })
  it('a project "Keep in Reports" keeps bad news loud', () => {
    expect(effectiveRule({ [projectRuleKey('p')]: { rule: 'reports-only' } }, 'p', 'n', 'bad')).toEqual({ rule: 'card' })
  })
})

const rev = (over: Partial<ReportRevision>): ReportRevision => ({
  rev: 1, at: new Date(2026, 9, 5, 12).toISOString(), runId: null, title: 't', severity: 'good', headline: { value: 1 },
  publisher: { paneId: null, agentName: null }, arrival: 'reports-only', ...over,
})
const report = (over: Partial<Report>): Report => ({
  id: 'r', projectId: 'p', projectName: 'P', name: 'n', period: 'day', owner: 'agent:p:x', buckets: [], incidents: {},
  seenRev: 0, lastRev: 0, createdAt: '', updatedAt: '', ...over,
})

describe('deltas', () => {
  it('vs the previous bucket and the 7-bucket mean', () => {
    const vals = [0, 1, 0, 2, 1, 0, 1, 3, 1, 3]
    const r = report({ buckets: vals.map((v, i) => ({ key: `day:2026-09-${pad(i + 1)}`, period: 'day' as const, arrived: false, revisions: [rev({ headline: { value: v } })] })) })
    const d = deltaOf(r, 'day:2026-09-10')
    expect(d.prevValue).toBe(1)
    expect(d.vsPrev).toBe(2)
    expect(d.mean7).toBeCloseTo(8 / 7)
  })
  it('text headlines have no delta', () => {
    const r = report({ buckets: [{ key: 'run:a', period: 'run', arrived: false, revisions: [rev({ headline: { text: 'Failed' } })] }] })
    expect(deltaOf(r, 'run:a').vsPrev).toBeNull()
  })
  it('better depends on direction, not sign', () => {
    expect(deltaIsBetter(-7, 'down')).toBe(true)
    expect(deltaIsBetter(-7, 'up')).toBe(false)
    expect(deltaIsBetter(0)).toBeNull()
  })
})

describe('stripHighlights', () => {
  it('top good (milestone first), every bad, never hidden', () => {
    const at = (h: number) => new Date(2026, 9, 5, h).toISOString()
    const mk = (id: string, sev: ReportRevision['severity'], h: number, milestone = false) =>
      report({ id, name: id, buckets: [{ key: 'day:2026-10-05', period: 'day', arrived: false, revisions: [rev({ severity: sev, at: at(h), milestone })] }] })
    const reports = [mk('a', 'good', 9), mk('b', 'good', 10), mk('c', 'good', 8, true), mk('d', 'bad', 11), mk('e', 'info', 12), mk('f', 'good', 13)]
    const s = stripHighlights(reports, '2026-10-05', { [reportRuleKey('p', 'f')]: { rule: 'hidden' } })
    expect(s.good.map((h) => h.reportId)).toEqual(['c', 'b'])
    expect(s.bad.map((h) => h.reportId)).toEqual(['d'])
    expect(s.more).toBe(2)
  })
})

describe('formatting', () => {
  it('headline and secondary', () => {
    expect(formatHeadline({ value: 3, unit: 'sales' })).toBe('3 sales')
    expect(formatHeadline({ value: 1284 })).toBe('1,284')
    expect(formatHeadline({ text: 'Failed · rolled back' })).toBe('Failed · rolled back')
    expect(formatSecondary({ value: 147, unit: 'EUR', prefix: '+' })).toBe('+€147')
    expect(formatSecondary({ value: 12, unit: 'GB' })).toBe('12 GB')
  })
})

function pad(n: number): string { return String(n).padStart(2, '0') }
