import { describe, expect, it } from 'vitest'
import type { CodexUsageHome, CodexUsageWindow } from '../../../shared/codex-usage'
import { codexChipView, tightestWindow, windowName } from './codex-usage-model'

const NOW = Date.parse('2026-09-24T05:10:00Z')
const RESET = Math.floor(NOW / 1000) + 2 * 86400 + 3 * 3600
const week = (used: number, over: Partial<CodexUsageWindow> = {}): CodexUsageWindow => ({ windowMinutes: 10080, usedPercent: used, resetsAt: RESET, expired: false, ...over })
const five = (used: number, over: Partial<CodexUsageWindow> = {}): CodexUsageWindow => ({ windowMinutes: 300, usedPercent: used, resetsAt: Math.floor(NOW / 1000) + 7200, expired: false, ...over })
const home = (windows: CodexUsageWindow[], observedAt = NOW - 60_000, stale = false): CodexUsageHome => ({ label: 'codex', dir: '~/.codex', reading: { ok: true, source: 'codex-rollout-undocumented', observedAt, stale, planType: 'pro', limitId: 'codex', windows } })

describe('codex usage chip', () => {
  it('the tighter window leads: a 5-hour window at 91% outranks the week at 40%', () => {
    expect(tightestWindow([week(40), five(91)])?.windowMinutes).toBe(300)
    const v = codexChipView(home([week(40), five(91)]), NOW)
    expect([v.leftPercent, v.level, v.text]).toEqual([9, 'tight', '9% left · 5-hour'])
  })
  it('the week alone reads like a Claude chip: % left, level colour, and the title has % used, window and reset', () => {
    const v = codexChipView(home([week(57)]), NOW)
    expect([v.leftPercent, v.level, v.text, v.stale]).toEqual([43, 'normal', '43% left', false])
    expect(v.title).toContain('week: 57% used, 43% left, resets in 2 d 3 h')
    expect(v.title).toContain('undocumented by OpenAI')
  })
  it('a stale reading says how old it is, on the chip itself', () => {
    const v = codexChipView(home([week(57)], NOW - 3 * 3600_000, true), NOW)
    expect([v.stale, v.text]).toEqual([true, '43% left · 3 h ago'])
    expect(v.title).toContain('as of 3 h ago — not current')
  })
  it('a reset window shows no percentage at all', () => {
    const v = codexChipView(home([week(57, { expired: true })], NOW - 3 * 86400_000, true), NOW)
    expect([v.leftPercent, v.text]).toEqual([null, 'reset · 3 d ago'])
  })
  it('unknown is "unknown", with the reason in the title, never a number', () => {
    const v = codexChipView({ label: 'codex', dir: '~/.codex', reading: { ok: false, why: 'unparsable', observedAt: NOW - 120_000 } }, NOW)
    expect([v.leftPercent, v.text]).toEqual([null, 'unknown'])
    expect(v.title).toContain('shape this version does not know (2 m ago)')
  })
  it('names windows by what Codex reported', () => {
    expect([10080, 300, 1440, 60, 45].map(windowName)).toEqual(['week', '5-hour', 'day', '1-hour', '45-minute'])
  })
})
