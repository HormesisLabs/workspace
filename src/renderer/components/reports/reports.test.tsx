import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localDay, type Report, type ReportArrival, type ReportRevision } from '../../../shared/reports'
import { reportsStore } from '../../stores/reports'
import { ReportCard } from './ReportCard'
import { ArrivalLane, mergeArrival } from './ArrivalLane'
import { ReportStrip } from './ReportStrip'

const now = new Date()
const rev = (over: Partial<ReportRevision> = {}): ReportRevision => ({
  rev: 1, at: now.toISOString(), runId: null, title: 'Sales today', severity: 'good', headline: { value: 3, unit: 'sales' },
  publisher: { paneId: 'p1', agentName: 'PM Roboshop' }, arrival: 'card', ...over,
})
function report(id: string, revs: ReportRevision[], over: Partial<Report> = {}): Report {
  return {
    id, projectId: 'robo', projectName: 'Roboshop', name: id, period: 'day', owner: 'pane:p1',
    buckets: [{ key: `day:${localDay(now)}`, period: 'day', arrived: false, revisions: revs }],
    incidents: {}, seenRev: 0, lastRev: revs[revs.length - 1].rev, createdAt: now.toISOString(), updatedAt: now.toISOString(), ...over,
  }
}

let arrive: ((e: ReportArrival) => void) | null = null
beforeEach(() => {
  reportsStore.reset()
  arrive = null
  ;(window as unknown as { workspace: Record<string, unknown> }).workspace = {
    reports: {
      list: vi.fn(async () => ({ reports: [], rules: {} })),
      seen: vi.fn(async () => ({ ok: true })),
      setRule: vi.fn(async () => ({ ok: true, rules: {} })),
      onUpdated: vi.fn(() => () => {}),
      onRules: vi.fn(() => () => {}),
      onArrival: vi.fn((cb: (e: ReportArrival) => void) => { arrive = cb; return () => {} }),
    },
  }
})
afterEach(() => { vi.useRealTimers() })

describe('ReportCard', () => {
  it('draws a text headline, the source and no delta', () => {
    render(<ReportCard report={report('deploy', [rev({ severity: 'bad', title: 'Production deploy', headline: { text: 'Failed · rolled back' }, line: 'migration 0042 timed out' })])} />)
    expect(screen.getByText('Failed · rolled back')).toBeTruthy()
    expect(screen.getByText('migration 0042 timed out')).toBeTruthy()
    expect(document.querySelector('.rp-delta')).toBeNull()
    expect(document.querySelector('.rp-card')?.getAttribute('data-sev')).toBe('bad')
  })
  it('colours the delta by better/worse, not by sign: fewer stalls is better', () => {
    const r: Report = {
      ...report('perf', [rev({ severity: 'info', headline: { value: 29, unit: 'stalls', better: 'down' } })]),
      buckets: [
        { key: 'day:2026-10-04', period: 'day', arrived: false, revisions: [rev({ headline: { value: 36, better: 'down' } })] },
        { key: `day:${localDay(now)}`, period: 'day', arrived: false, revisions: [rev({ severity: 'info', headline: { value: 29, unit: 'stalls', better: 'down' } })] },
      ],
    }
    render(<ReportCard report={r} />)
    const chip = document.querySelector('.rp-delta')!
    expect(chip.getAttribute('data-dir')).toBe('better')
    expect(chip.textContent).toContain('▼ 7')
  })
})

describe('ArrivalLane', () => {
  const event = (id: string, severity: ReportRevision['severity'] = 'good'): ReportArrival => ({
    reportId: id, projectId: 'robo', projectName: 'Roboshop', name: id, revision: rev({ severity, title: id }), delta: { vsPrev: 2, vsMean7: 1.7, prevValue: 1, mean7: 1.3 },
  })
  it('shows a good card, fades it after 8 s, and never moves focus', () => {
    vi.useFakeTimers()
    const focus = vi.spyOn(HTMLElement.prototype, 'focus')
    reportsStore.merge([report('sales.daily', [rev()])])
    render(<ArrivalLane />)
    act(() => arrive!(event('sales.daily')))
    expect(screen.getByTestId('report-arrival')).toBeTruthy()
    expect(focus).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(8_100) })
    expect(screen.queryByTestId('report-arrival')).toBeNull()
  })
  it('a bad card stays until dismissed', () => {
    vi.useFakeTimers()
    reportsStore.merge([report('deploy', [rev({ severity: 'bad', headline: { text: 'Failed' } })])])
    render(<ArrivalLane />)
    act(() => arrive!(event('deploy', 'bad')))
    act(() => { vi.advanceTimersByTime(60_000) })
    expect(screen.getByTestId('report-arrival')).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Dismiss'))
    expect(screen.queryByTestId('report-arrival')).toBeNull()
  })
  it('merges a burst within a minute into one card', () => {
    reportsStore.merge([report('a', [rev()]), report('b', [rev()]), report('c', [rev()])])
    render(<ArrivalLane />)
    act(() => { arrive!(event('a')); arrive!(event('b')); arrive!(event('c')) })
    expect(screen.getAllByTestId('report-arrival')).toHaveLength(1)
    expect(screen.getByText('3 new reports')).toBeTruthy()
  })
  it('"Keep in Reports" sets exactly that report to reports-only', () => {
    reportsStore.merge([report('sales.daily', [rev()])])
    render(<ArrivalLane />)
    act(() => arrive!(event('sales.daily')))
    fireEvent.click(screen.getByText('Keep in Reports'))
    const ws = (window as unknown as { workspace: { reports: { setRule: ReturnType<typeof vi.fn> } } }).workspace
    expect(ws.reports.setRule).toHaveBeenCalledWith({ projectId: 'robo', name: 'sales.daily', rule: 'reports-only', threshold: null })
  })
})

describe('ReportStrip', () => {
  it('renders nothing when there is nothing today', () => {
    render(<ReportStrip />)
    expect(screen.queryByTestId('statusbar-reports')).toBeNull()
  })
  it('shows good headlines and open bad news, never a hidden report', () => {
    reportsStore.merge([
      report('sales.daily', [rev()]),
      report('deploy', [rev({ severity: 'bad', title: 'Deploy', headline: { text: 'deploy failed' } })]),
      report('disk', [rev({ severity: 'good', headline: { value: 18, unit: 'GB' } })]),
    ])
    reportsStore.setRules({ 'r:robo:disk': { rule: 'hidden' } })
    render(<ReportStrip />)
    const strip = screen.getByTestId('statusbar-reports')
    expect(strip.textContent).toContain('3 sales')
    expect(strip.textContent).toContain('deploy failed')
    expect(strip.textContent).not.toContain('18 GB')
  })
})

describe('reports store', () => {
  it('an older summary never replaces a newer one, and an identical push emits nothing', () => {
    reportsStore.merge([report('s', [rev({ rev: 3 })])])
    const v = reportsStore.get().version
    reportsStore.merge([report('s', [rev({ rev: 2 })])])
    reportsStore.merge([report('s', [rev({ rev: 3 })])])
    expect(reportsStore.get().version).toBe(v)
    expect(reportsStore.get().byId.get('s')!.lastRev).toBe(3)
  })
})

describe('monitor cards (lane 338 v2)', () => {
  const mon = (kpis: Array<{ key: string; label: string; value: number; unit?: string; better?: 'up' | 'down' }>, over: Partial<NonNullable<ReportRevision['monitor']>> = {}) =>
    rev({ title: 'Raport zilnic', publisher: { paneId: null, agentName: 'monitor daily' }, arrival: 'not-eligible',
      monitor: { status: 'OK', summary: null, kpis, anomalies: [], runId: 'r', durationMs: 1400, scheduledFor: now.toISOString(), runs: 1, ...over } })

  it('draws KPI tiles with Workspace-computed change vs the previous period and the run in the footer', () => {
    const yday = { key: 'day:2026-10-03', period: 'day' as const, arrived: false, revisions: [mon([{ key: 'sales', label: 'Vânzări', value: 4 }, { key: 'lei', label: 'Lei', value: 198, unit: 'lei' }])] }
    const r = report('daily', [mon([{ key: 'sales', label: 'Vânzări', value: 6 }, { key: 'lei', label: 'Lei', value: 312, unit: 'lei' }], { anomalies: ['Checkout → plată 18% (media 7 zile 31%)'] })], { owner: 'monitor:robo:daily' })
    r.buckets.unshift(yday)
    render(<ReportCard report={r} />)
    expect(screen.getByText('▲ 2 vs prev')).toBeTruthy()
    expect(screen.getByText('▲ 114 vs prev')).toBeTruthy()
    expect(screen.getByText('Checkout → plată 18% (media 7 zile 31%)')).toBeTruthy()
    expect(screen.getByText(/monitor daily · ran 1\.4 s/)).toBeTruthy()
  })

  it('a monitor FAIL card says the lead is told first', () => {
    render(<ReportCard report={report('daily', [mon([], { status: 'FAIL' })].map((x) => ({ ...x, severity: 'bad' as const, line: 'railway: not logged in' })))} />)
    expect(screen.getByText('FAIL')).toBeTruthy()
    expect(screen.getByText(/the lead is told first/)).toBeTruthy()
  })

  it('a monitor event arrives as its own lines; a second batch within the window joins the same card', () => {
    const base = report('sales', [mon([{ key: 'sales', label: 'Vânzări', value: 3 }])])
    const ev = (ids: string[]): ReportArrival => ({ reportId: 'sales', projectId: 'robo', projectName: 'Roboshop', name: 'sales', revision: base.buckets[0].revisions[0], delta: { vsPrev: null, vsMean7: null, prevValue: null, mean7: null },
      event: { rule: 'new-sale', title: '49 lei · Lectura lunii', lines: ids.map((i) => `49 lei · Lectura lunii · #${i}`), eventIds: ids } })
    const merged = mergeArrival([ev(['4817'])], ev(['4818']))
    expect(merged).toHaveLength(1)
    expect(merged[0].event).toMatchObject({ eventIds: ['4817', '4818'], title: '2 new · sales' })
    act(() => { reportsStore.merge([base]) })
    render(<ArrivalLane />)
    act(() => { arrive!(ev(['4819'])) })
    expect(screen.getByText('49 lei · Lectura lunii')).toBeTruthy()
    expect(screen.getByText('49 lei · Lectura lunii · #4819')).toBeTruthy()
  })
})
