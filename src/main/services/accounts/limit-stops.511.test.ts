import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTO_SWITCH_DEFAULTS, type AutoSwitchSettings } from '../../../shared/accounts'
import { AutoSwitchController, type AutoPane } from './autoswitch'
import { __resetLimitStops, clearLimitStop, limitStops, noteLimitStop } from './limit-stops'

afterEach(() => __resetLimitStops())

describe('511 review r1 · the limit-stop record', () => {
  it('keeps the latest stop per profile, and a clear retires only the stop it saw', () => {
    noteLimitStop('a', 100); noteLimitStop('a', 50)
    expect(limitStops().get('a')).toBe(100)
    noteLimitStop('a', 300)
    clearLimitStop('a', 100) // a reading after 100 but not after 300: the newer stop stays
    expect(limitStops().get('a')).toBe(300)
    clearLimitStop('a', 300)
    expect(limitStops().has('a')).toBe(false)
  })

  it('review r2: age alone never drops a record, whatever clock a caller passes (only clearLimitStop does)', () => {
    noteLimitStop('a', 100)
    const read = limitStops as (now?: number) => ReadonlyMap<string, number>
    for (const now of [101, 100 + 7 * 24 * 3600_000, 100 + 365 * 24 * 3600_000]) expect(read(now).get('a')).toBe(100)
  })
})

describe('511 review r1 · auto-switch reports every limit stop, its own setting on or off', () => {
  function controller(settings: Partial<AutoSwitchSettings>, onLimitStop: (id: string, at: number) => void) {
    const panes: AutoPane[] = [{ paneId: 'p1', sessionId: 's-p1', title: 'p1', accountProfileId: 'a2', state: 'idle', draft: false }]
    const move = vi.fn(async () => ({ ok: true }))
    return { move, c: new AutoSwitchController({
      settings: () => ({ ...AUTO_SWITCH_DEFAULTS, ...settings }), profiles: () => [], usable: () => true, quota: () => null,
      panes: () => panes, move, resend: async () => false, notify: () => {}, now: () => 7_000, onLimitStop,
    }) }
  }

  it('off: the stop is reported (by the pane’s own profile) and nothing else happens', async () => {
    const seen: Array<[string, number]> = []
    const { c, move } = controller({ enabled: false }, (id, at) => seen.push([id, at]))
    expect(await c.onStopFailure('s-p1', 'rate_limit')).toBeNull()
    expect(seen).toEqual([['a2', 7_000]])
    expect(move).not.toHaveBeenCalled()
  })

  it('a failure that is not the account limit is not a limit stop', async () => {
    const seen: string[] = []
    const { c } = controller({ enabled: false }, (id) => seen.push(id))
    await c.onStopFailure('s-p1', 'overloaded_error')
    await c.onStopFailure('s-p1', 'server_error')
    expect(seen).toEqual([])
  })
})
