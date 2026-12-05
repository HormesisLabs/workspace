import { describe, expect, it } from 'vitest'
import { usageGaugeFromMessage } from './idle-usage-reader'

/** The rows Claude Code 2.1.318 printed on 5 Nov (zero-token `/usage`), percent and dates as read. */
const WEEK = { kind: 'weekly_all', group: 'weekly', percent: 9, resets_at: '2026-11-12T04:59:59.654745+00:00', scope: null, severity: 'normal', is_active: true }
const FABLE = { kind: 'weekly_scoped', group: 'weekly', percent: 2, resets_at: '2026-11-12T04:59:59.654898+00:00', scope: { model: { display_name: 'Fable' }, surface: null }, severity: 'normal', is_active: false }
const message = (limits: unknown[]) => ({ type: 'assistant', local_command_run: { command: 'usage' }, usage_report: { rate_limits: { limits } } })
const fableOf = (rows: unknown[]) => { const g = usageGaugeFromMessage(message(rows)); return g ? { used: g.fableUsed, resetsAt: g.fableResetsAt } : null }

describe('576 the Fable row of /usage', () => {
  it('reads the real row', () => {
    expect(fableOf([WEEK, FABLE])).toEqual({ used: 2, resetsAt: Date.parse(FABLE.resets_at) })
  })

  it('leaves the plan windows as they were', () => {
    expect(usageGaugeFromMessage(message([WEEK, FABLE]))).toMatchObject({ sevenDayUsed: 9, sevenDayResetsAt: Date.parse(WEEK.resets_at), fiveHourUsed: null })
  })

  it('absent row: no Fable field at all', () => {
    expect(usageGaugeFromMessage(message([WEEK]))).toEqual({ sevenDayUsed: 9, fiveHourUsed: null, sevenDayResetsAt: Date.parse(WEEK.resets_at), fiveHourResetsAt: null })
  })

  it('a Fable row alone is not a plan reading', () => {
    expect(usageGaugeFromMessage(message([FABLE]))).toBeNull()
  })

  it.each([
    ['another model', { ...FABLE, scope: { model: { display_name: 'Opus' }, surface: null } }],
    ['a name that only contains Fable', { ...FABLE, scope: { model: { display_name: 'Fable Lite' }, surface: null } }],
    ['a surface scope', { ...FABLE, scope: { model: { display_name: 'Fable' }, surface: { display_name: 'Claude Code' } } }],
    ['no scope', { ...FABLE, scope: null }],
    ['another kind', { ...FABLE, kind: 'weekly_all' }],
    ['a percent over 100', { ...FABLE, percent: 101 }],
    ['a negative percent', { ...FABLE, percent: -1 }],
    ['a percent as text', { ...FABLE, percent: '2' }],
    ['no reset', { ...FABLE, resets_at: null }],
    ['an unreadable reset', { ...FABLE, resets_at: 'soon' }],
  ])('refuses %s', (_name, row) => {
    expect(fableOf([WEEK, row])).toEqual({ used: undefined, resetsAt: undefined })
  })

  it('two Fable rows name no single meter: neither is read', () => {
    expect(fableOf([WEEK, FABLE, { ...FABLE, percent: 40 }])).toEqual({ used: undefined, resetsAt: undefined })
  })

  it('matches the name as the CLI does, whatever its case', () => {
    expect(fableOf([WEEK, { ...FABLE, scope: { model: { display_name: 'FABLE' }, surface: null } }])?.used).toBe(2)
  })
})
