import { describe, expect, it } from 'vitest'
import { canonicalManifest, checkMonitorCard, parseMonitorManifest, renderTemplate } from './monitors'

const cronOk = (e: string) => (e.split(' ').length === 5 ? null : 'five fields')
const base = {
  name: 'sales', script: 'sales.sh', bundle: ['scripts/monitors/daily_report.py'], schedule: { every: '15m' }, tz: 'Europe/Bucharest',
  env: ['ROBOSHOP_DB_RO'], events: [{ id: 'new-sale', kind: 'new', title: '{lei} lei · {product}' }], conditions: [{ id: 'access', entity: 'payment' }],
}

describe('parseMonitorManifest', () => {
  it('parses the Roboshop sales manifest with defaults (20 min to Needs you, 2 h ack lease)', () => {
    const r = parseMonitorManifest(base, 'sales', cronOk)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.manifest).toMatchObject({ interpreter: 'sh', schedule: { kind: 'every', minutes: 15 }, timeoutSec: 60, period: 'day', fail: { to: 'lead', needsYouAfterMin: 20, ackLeaseMin: 120 } })
    expect(r.manifest.conditions[0].recheck).toBe(true)
  })

  it('cron with catch-up defaults to "once"; every and cron together are refused', () => {
    const r = parseMonitorManifest({ ...base, schedule: { cron: '0 9 * * *' } }, 'sales', cronOk)
    expect(r.ok && r.manifest.schedule).toEqual({ kind: 'cron', expr: '0 9 * * *', catchUp: 'once' })
    expect(parseMonitorManifest({ ...base, schedule: { cron: '0 9 * * *', every: '1h' } }, 'sales', cronOk).ok).toBe(false)
  })

  it('refuses paths that leave the project, env values, a bad zone and a name/file mismatch — every error at once', () => {
    const r = parseMonitorManifest({ ...base, name: 'Sales', bundle: ['../wt-daily-report/x.py', '/abs.py'], env: { KEY: 'v' }, tz: 'Mars/Base', timeoutSec: 900 }, 'sales', cronOk)
    expect(r.ok).toBe(false)
    if (r.ok) return
    const text = r.errors.join('\n')
    for (const s of ['name:', '../wt-daily-report', '/abs.py', 'NAMES only', 'tz:', 'timeoutSec']) expect(text).toContain(s)
  })

  it('canonical form ignores key order (formatting never invalidates an approval)', () => {
    const a = parseMonitorManifest(base, 'sales', cronOk), b = parseMonitorManifest(Object.fromEntries(Object.entries(base).reverse()), 'sales', cronOk)
    expect(a.ok && b.ok && canonicalManifest(a.manifest) === canonicalManifest(b.manifest)).toBe(true)
  })
})

describe('checkMonitorCard', () => {
  const m = { events: [{ id: 'new-sale', kind: 'new' as const, title: 't' }], conditions: [{ id: 'access', entity: 'payment', recheck: true }] }

  it('keeps only allowlisted fields, clips text and caps tables', () => {
    const rows = Array.from({ length: 80 }, (_, i) => [i, 'x'.repeat(500)])
    const r = checkMonitorCard({ status: 'OK', html: '<script>', kpis: [{ key: 'lei', label: 'Lei', value: 312, unit: 'lei' }], tables: [{ title: 'Vânzări', columns: ['#', 'Produs'], rows }],
      events: [{ rule: 'new-sale', id: 4817, lei: 49, nested: { a: 1 } }], nextCursor: 91044 }, m)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.card).not.toHaveProperty('html')
    expect(r.card.tables[0].rows).toHaveLength(50)
    expect(String(r.card.tables[0].rows[0][1]).length).toBe(80)
    expect(r.card.events[0]).toEqual({ rule: 'new-sale', id: '4817', fields: { lei: 49 } })
    expect(r.card.nextCursor).toBe('91044')
    expect(r.truncated.join()).toContain('rows: 80 → 50')
  })

  it('names the bad field: unknown event rule, bad status, duplicate KPI key, too many events', () => {
    expect(checkMonitorCard({ status: 'OK', events: [{ rule: 'other', id: 1 }] }, m)).toMatchObject({ ok: false, error: expect.stringContaining('events[0].rule') })
    expect(checkMonitorCard({ status: 'GREEN' }, m)).toMatchObject({ ok: false, error: expect.stringContaining('status') })
    expect(checkMonitorCard({ status: 'OK', kpis: [{ key: 'a', label: 'A', value: 1 }, { key: 'a', label: 'B', value: 2 }] }, m)).toMatchObject({ ok: false })
    expect(checkMonitorCard({ status: 'OK', events: Array.from({ length: 101 }, (_, i) => ({ rule: 'new-sale', id: i })) }, m)).toMatchObject({ ok: false, error: expect.stringContaining('complete') })
  })

  it('complete defaults to true; complete:false is kept', () => {
    expect(checkMonitorCard({ status: 'OK' }, m)).toMatchObject({ ok: true, card: { complete: true } })
    expect(checkMonitorCard({ status: 'OK', complete: false }, m)).toMatchObject({ ok: true, card: { complete: false } })
  })
})

describe('renderTemplate', () => {
  it('fills fields, shows — for missing ones and never evaluates', () => {
    expect(renderTemplate('{lei} lei · {product} · {missing} · ${constructor}', { id: '1', fields: { lei: 49, product: 'Lectura lunii' } })).toBe('49 lei · Lectura lunii · — · $—')
  })
})
