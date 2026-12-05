import { describe, expect, it } from 'vitest'
import { capacityLevel } from '../../../shared/capacity-levels'
import type { AccountFacts, WallCardInput } from './host'
import { wallCardText } from './wall-card'

const NOW = Date.parse('2026-10-20T16:24:00Z')
const account = (over: Partial<AccountFacts> = {}): AccountFacts => ({ id: 'acct_k3v9p2wd', label: 'fixture-inbox', tokensLeft: null, tokensPerHour: null, hoursToReset: 2.6, wallAt: null, weekLeftPercent: 0, pctPerHour: null, ...over })
const input = (over: Partial<WallCardInput> = {}): WallCardInput => {
  const a = over.account ?? account()
  return { account: a, level: capacityLevel(a, NOW), running: [], idle: [{ paneId: 'n1', name: 'Nils X. — Agent' }], attention: 'next-sitting', ...over }
}
const all = (c: ReturnType<typeof wallCardText>) => [c.title, c.question, c.text].join('\n')

describe('450: what the wall card says', () => {
  it('"budget unknown" never appears: an unknown budget is left out, a known one is said', () => {
    const unknown = wallCardText(input())
    expect(all(unknown)).not.toMatch(/budget unknown|unknown/i)
    expect(unknown.text).toMatch(/^\*\*fixture-inbox\*\* is at its wall: the week is used up \(0 % left\), reset in 2\.6 h\.$/m)
    expect(wallCardText(input({ account: account({ tokensLeft: 5_000_000, weekLeftPercent: 1 }) })).text).toMatch(/5\.0M weighted tokens left, reset in 2\.6 h\./)
    expect(wallCardText(input({ account: account({ hoursToReset: null }) })).text).toMatch(/^\*\*fixture-inbox\*\* is at its wall: the week is used up \(0 % left\)\.$/m)
  })

  it('no running lane: the question names the agents that wait, never "the 0 running lanes"', () => {
    const c = wallCardText(input({ idle: [{ paneId: 'n1', name: 'Nils X. — Agent' }, { paneId: 'n2', name: 'Ava V. — Agent' }] }))
    expect(all(c)).not.toMatch(/\b0 running lanes?\b|0 idle agents/)
    expect(c.question).toBe('fixture-inbox: the week is used up (0 % left). No lane runs on it; Nils X. and Ava V. wait for the reset. Let them wait (default in 30 min), or pause every agent on it now?')
    expect(c.picks).toEqual(['Let them wait for the reset', 'Pause now']); expect(c.defaultPick).toBe('Let them wait for the reset')
    expect(c.text).toMatch(/^- \*\*Let them wait for the reset\*\* \(default, applies in 30 min\): /m)
    const lane = wallCardText(input({ running: [{ paneId: 'n1', name: 'Nils X. — Agent', lanes: ['451/x'] }], idle: [] }))
    expect(lane.question).toBe('fixture-inbox: the week is used up (0 % left). Let the 1 running lane finish (default in 30 min), or pause every agent on it now?')
    expect(lane.text).toMatch(/Running lanes: Nils X\. \(451\/x\)/)
    expect(lane.picks).toEqual(['Let the running lanes finish', 'Pause now']); expect(lane.defaultPick).toBe('Let the running lanes finish')
  })
})
