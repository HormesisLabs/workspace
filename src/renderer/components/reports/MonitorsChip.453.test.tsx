/** 453 r3 (the agent's Ruling 7): monitors get a chip of their own — "Monitors · 1 failing" and the failing monitor's
 *  name; several fold into one chip with a count; the raw error a run left only in the popover; a monitor's run never
 *  in the report strip (the notice segment). */
import { act, fireEvent, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { localDay, type MonitorRevision, type Report, type ReportRevision } from '../../../shared/reports'
import { reportsStore } from '../../stores/reports'
import { MonitorsChip } from './MonitorsChip'
import { ReportStrip } from './ReportStrip'
import { monitorsSummary } from './monitors-chip-model'

const now = new Date()
const RAILWAY = 'Nu pot citi conexiunea read-only (railway: 1: operation timed out)'
const monitor = (status: MonitorRevision['status'], over: Partial<MonitorRevision> = {}): MonitorRevision => ({ status, summary: null, kpis: [], anomalies: [], runId: 'r', durationMs: 1000, scheduledFor: now.toISOString(), runs: 1, ...over })
const rev = (over: Partial<ReportRevision> = {}): ReportRevision => ({ rev: 1, at: now.toISOString(), runId: null, title: 'DB read-only', severity: 'bad', headline: { text: RAILWAY }, publisher: { paneId: null, agentName: null }, arrival: 'card', ...over })
const report = (id: string, projectName: string, r: ReportRevision): Report => ({ id, projectId: id, projectName, name: id, period: 'day', owner: 'perma:x',
  buckets: [{ key: `day:${localDay(now)}`, period: 'day', arrived: false, revisions: [r] }], incidents: {}, seenRev: 0, lastRev: 1, createdAt: now.toISOString(), updatedAt: now.toISOString() })

beforeEach(() => {
  reportsStore.reset()
  ;(window as unknown as { workspace: unknown }).workspace = { reports: { list: vi.fn(async () => ({ reports: [], rules: {} })), onUpdated: () => () => {}, onRules: () => () => {}, onArrival: () => () => {}, seen: vi.fn(async () => ({ ok: true })) } }
})

describe('453 r3: the Monitors chip', () => {
  it('one failing monitor: "Monitors · 1 failing · Roboshop · DB read-only", red; the raw error only in its popover', () => {
    reportsStore.merge([report('db', 'Roboshop', rev({ monitor: monitor('FAIL') })), report('sales', 'Roboshop', rev({ severity: 'good', title: 'Sales', headline: { value: 3, unit: 'sales' }, monitor: monitor('OK') }))])
    const { container } = render(<MonitorsChip />)
    const chip = container.querySelector('.monitors-chip')!
    expect(chip.textContent).toBe('Monitors· 1 failing· Roboshop · DB read-only')
    expect(chip.getAttribute('data-tone')).toBe('fail')
    expect(container.textContent).not.toContain('railway')
    expect(chip.getAttribute('title')).not.toContain('railway')
    act(() => { fireEvent.click(chip) })
    const pop = document.querySelector('.monitors-pop')!
    expect(pop.textContent).toContain(RAILWAY)
    expect([...pop.querySelectorAll('.monitors-row')].map(r => r.getAttribute('data-tone'))).toEqual(['fail', 'ok'])
  })
  it('several failing fold into one chip with a count, the newest named; warnings counted; all passing is quiet', () => {
    const older = new Date(now.getTime() - 60_000).toISOString()
    const s = monitorsSummary([report('a', 'Roboshop', rev({ at: older, monitor: monitor('FAIL') })), report('b', 'Synthwavelab', rev({ title: 'Deploy', monitor: monitor('FAIL') })), report('c', 'HW', rev({ title: 'Disk', monitor: monitor('WARN') }))], {})
    expect([s.failing, s.warning, s.tone, s.lead?.name]).toEqual([2, 1, 'fail', 'Synthwavelab · Deploy'])
    reportsStore.merge([report('a', 'Roboshop', rev({ monitor: monitor('FAIL') })), report('b', 'Synthwavelab', rev({ title: 'Deploy', monitor: monitor('FAIL') }))])
    const { container, unmount } = render(<MonitorsChip />)
    expect(container.querySelectorAll('.monitors-chip')).toHaveLength(1)
    expect(container.querySelector('.monitors-chip-count')!.textContent).toBe('· 2 failing')
    unmount(); reportsStore.reset()
    reportsStore.merge([report('a', 'Roboshop', rev({ severity: 'good', monitor: monitor('OK') }))])
    const ok = render(<MonitorsChip />).container.querySelector('.monitors-chip')!
    expect([ok.textContent, ok.getAttribute('data-tone')]).toEqual(['Monitors· 1 ok', 'ok'])
  })
  it("no monitors: no chip; a monitor's run never in the report strip, an agent's report still is", () => {
    expect(render(<MonitorsChip />).container.innerHTML).toBe('')
    reportsStore.merge([report('db', 'Roboshop', rev({ monitor: monitor('FAIL') })), report('deploy', 'HW', rev({ title: 'Deploy', headline: { text: 'Failed · rolled back' } }))])
    const strip = render(<ReportStrip />).container
    expect(strip.textContent).toContain('Failed · rolled back')
    expect(strip.textContent).not.toContain('railway')
  })
})
