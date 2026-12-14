import { describe, expect, it } from 'vitest'
import { chipDashWhy, chipLeftText, chipName, chipResetText, chipShortName, chipTone, chipTooltip, fleetCounts, formatTokensPerMin, sparkPoints, untilText, wallText } from './statusbar-v2-model'
import type { AccountChip } from '../../../shared/accounts'
import type { AgentPaneRow } from '../../stores/agentPaneStates'

/** statusbar-v2: the bar's words are pure and shared with Settings. */
const now = 1_800_000_000_000
const chip = (over: Partial<AccountChip> = {}): AccountChip => ({ id: 'a', label: 'Default Claude (previous account)', isDefault: false, identity: 'verified', fpShort: 'ab', sameAs: null, quota: null, workers: { live: 3, working: 1 }, ...over })
const week = (left: number, hours: number) => ({ observedAt: now, stale: false, windows: [{ kind: 'seven_day' as const, usedPercent: 100 - left, leftPercent: left, resetsAt: Math.floor((now + hours * 3600_000) / 1000), expired: false }], binding: null })

describe('statusbar-v2 model', () => {
  it('names the chip by the email local part, else the label; truncation is the renderer\'s', () => {
    expect(chipName({ email: 'alexmo@example.com', label: 'x' })).toBe('alexmo')
    expect(chipName({ email: null, label: 'Team' })).toBe('Team')
  })
  it('264: the visible line says "% left"; the reset from watch up ("18% left · ↻ 2 d 14 h", short "↻ 2d")', () => {
    expect(chipLeftText(chip({ quota: week(57, 62) }), now)).toBe('57% left')
    const tight = chip({ quota: week(18, 62), capacityLevel: { level: 'tight', why: '', rotated: 0, paused: false, laneHold: true } })
    expect(chipLeftText(tight, now)).toBe('18% left · ↻ 2 d 14 h')
    expect(chipResetText(tight, now)).toEqual({ long: '↻ 2 d 14 h', short: '↻ 2d' })
    expect(chipLeftText(chip(), now)).toBe('—')
  })
  it('264: a "—" says why; the short name is the local part unless two accounts share it', () => {
    expect(chipDashWhy(chip())).toMatch(/no plan reading yet/)
    expect(chipDashWhy(chip({ identity: 'signed-out' }))).toMatch(/not signed in/)
    expect(chipDashWhy(chip({ quota: week(57, 62) }))).toBeNull()
    const a = { email: 'moss@mail.test', label: 'a' }, b = { email: 'moss@example-labs.com', label: 'b' }, c = { email: 'alexmo@mail.test', label: 'c' }
    expect(chipShortName(c, [a, c])).toBe('alexmo')
    expect(chipShortName(a, [a, b, c])).toBe('moss@mail.test')
  })
  it('264: red only when the week is actually low — a projected level with lots left is amber (watch)', () => {
    const lv = (level: 'tight' | 'wall') => ({ level, why: '', rotated: 0, paused: false, laneHold: false })
    expect(chipTone(chip({ quota: week(93, 146), capacityLevel: lv('tight') }))).toBe('watch')
    expect(chipTone(chip({ quota: week(93, 146), capacityLevel: lv('wall') }))).toBe('watch')
    expect(chipTone(chip({ quota: week(0, 13), capacityLevel: lv('wall') }))).toBe('wall')
    expect(chipTone(chip({ quota: week(6, 40), capacityLevel: lv('tight') }))).toBe('tight')
    expect(chipTone(chip({ quota: week(57, 62) }))).toBe('normal')
  })
  it('durations in words', () => {
    expect(untilText(Math.floor((now + 62 * 3600_000) / 1000), now)).toBe('2 d 14 h')
    expect(untilText(Math.floor((now + 3.5 * 3600_000) / 1000), now)).toBe('3 h 30 m')
    expect(untilText(Math.floor((now + 20 * 60_000) / 1000), now)).toBe('20 m')
    expect(untilText(Math.floor((now - 1) / 1000), now)).toBeNull()
    expect(wallText(now + 18 * 3600_000, now)).toBe('in 18 h 0 m')
  })
  it('the tooltip explains every glyph: who, plan, windows, level in words, wall, agents, what a click does', () => {
    const t = chipTooltip(chip({ email: 'alexmo@example.com', plan: 'Claude Max', isDefault: true, quota: week(18, 62), capacityLevel: { level: 'tight', why: '120 % projected', rotated: 3, paused: false, laneHold: true }, capacity: { pctPerHour: 4.3, wallAt: now + 18 * 3600_000, budgetTokens: null, confidence: 'low', text: '' } }), now)
    expect(t).toBe('alexmo@example.com · Claude Max · default for new agents · week: 18% left, resets in 2 d 14 h · tight — no new lane starts on it, running lanes finish; idle agents move to accounts with headroom (120 % projected) · wall in 18 h 0 m at the current burn · 3 agents, 1 working · click: capacity, move all agents, set as default')
    expect(chipTooltip(chip({ identity: 'signed-out', workers: { live: 0, working: 0 } }), now)).toMatch(/not signed in/)
  })
  it('the fleet chip counts working and waiting; Codex only when present', () => {
    const r = (state: AgentPaneRow['state'], provider: 'claude' | 'codex' = 'claude') => ({ state, provider } as AgentPaneRow)
    // 416: waiting on you = a pane with a Needs-you row; with none, a stopped pane waits on something else (onAgents).
    expect(fleetCounts([r('working'), r('awaiting'), r('blocked'), r('idle'), r('working', 'codex')], x => x.state === 'awaiting' || x.state === 'blocked')).toEqual({ working: 2, monitoring: 0, waiting: 2, onAgents: 0, claude: 4, codex: 1, antigravity: 0 })
    expect(fleetCounts([r('working'), r('awaiting'), r('blocked'), r('monitoring')])).toEqual({ working: 1, monitoring: 1, waiting: 0, onAgents: 2, claude: 4, codex: 0, antigravity: 0 })
    expect(formatTokensPerMin(1_234_000)).toBe('1.2M tok/min'); expect(formatTokensPerMin(null)).toBe('—')
    // N4 (359): the line's extent is centred in the 10 px box (its middle at 5, the bar's centre line); its shape is unchanged.
    expect(sparkPoints([1, 2])).toBe('0.0,7.3 40.0,2.8'); expect(sparkPoints([1])).toBe('')
    expect(sparkPoints([5, 5, 5])).toBe('0.0,5.0 20.0,5.0 40.0,5.0'); expect(sparkPoints([0, 10])).toBe('0.0,9.5 40.0,0.5')
  })
})
