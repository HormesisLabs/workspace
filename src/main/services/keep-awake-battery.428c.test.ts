import { describe, expect, it } from 'vitest'
import type { AgentPaneState } from '../../shared/agent-busy'
import { parsePmsetBatt } from './battery-level'
import {
  KEEP_AWAKE_BATTERY_FLOOR,
  KEEP_AWAKE_RELEASE_MS,
  KeepAwake,
  WAKE_SETTLE_MS,
  belowBatteryFloor,
  lowBatteryLine,
  type BatteryLevel,
  type FleetAgent,
  type SleepReport,
} from './keep-awake'

/**
 * Lane 428c: "mac shouldn't be left to go to sleep while agents are running" (the founder, 14 Oct). His Mac was on
 * battery, and 428 held it awake on AC only. Now the same lock and the same reasons hold on battery too, down to a
 * floor of 10 %: at or below it, not charging, the hold is given back (and he is told once); above it, or on AC, it
 * is taken again.
 */
const MIN = 60_000
const agent = (state: AgentPaneState, more: Partial<FleetAgent> = {}): FleetAgent => ({ paneId: `p${Math.random()}`, state, ...more })

function rig() {
  const fleet = { agents: [] as FleetAgent[] }
  const env = { now: 1_000_000, ac: true, enabled: true, battery: null as BatteryLevel | null }
  const log: string[] = []
  const notices: SleepReport[] = []
  const low: number[] = []
  const blocker = { next: 1, live: new Set<number>(), starts: 0 }
  const timers: Array<{ at: number; fn: () => void; off: boolean }> = []
  const ka = new KeepAwake({
    readers: { agents: () => fleet.agents, leadQuestions: () => 0, lanes: () => [], runs: () => 0 },
    blocker: { start: () => { blocker.starts++; blocker.live.add(blocker.next); return blocker.next++ }, stop: (id) => { blocker.live.delete(id) } },
    onAC: () => env.ac,
    battery: () => env.battery,
    enabled: () => env.enabled,
    now: () => env.now,
    log: (l) => log.push(l),
    notify: (r) => notices.push(r),
    lowBattery: (p) => low.push(p),
    setTimer: (fn, ms) => { const t = { at: env.now + ms, fn, off: false }; timers.push(t); return () => { t.off = true } },
  })
  const advance = (ms: number) => {
    env.now += ms
    for (const t of timers) if (!t.off && t.at <= env.now) { t.off = true; t.fn() }
  }
  const asleep = (ms: number) => { env.now += ms }
  const onBattery = (percent: number | null, charging = false) => { env.ac = false; env.battery = percent === null ? null : { percent, charging } }
  return { ka, fleet, env, log, notices, low, blocker, advance, asleep, onBattery }
}

describe('428c: the floor', () => {
  it('is 10 %, at or below and not charging', () => {
    expect(KEEP_AWAKE_BATTERY_FLOOR).toBe(10)
    expect(belowBatteryFloor({ percent: 11, charging: false })).toBe(false)
    expect(belowBatteryFloor({ percent: 10, charging: false })).toBe(true)
    expect(belowBatteryFloor({ percent: 3, charging: false })).toBe(true)
    expect(belowBatteryFloor({ percent: 3, charging: true })).toBe(false)
    expect(belowBatteryFloor(null)).toBe(false)
  })
})

describe('428c: holding the Mac awake on AC and on battery', () => {
  it('on AC it is held, whatever the battery says', () => {
    const r = rig()
    r.env.battery = { percent: 4, charging: false }
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    expect(r.low).toEqual([])
  })

  it('on battery above the floor it is held, with the same reasons as on AC', () => {
    const r = rig()
    r.onBattery(11)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    expect(r.blocker.live.size).toBe(1)
  })

  it('on battery the same reasons count: an idle fleet or a wakeup due later does not hold it', () => {
    const r = rig()
    r.onBattery(80)
    r.fleet.agents = [agent('idle'), agent('monitoring'), agent('blocked')]
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
  })

  it('on battery AT the floor it is not held, and the human is told once', () => {
    const r = rig()
    r.onBattery(10)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    expect(r.low).toEqual([10])
    r.advance(30_000)
    r.ka.tick()
    expect(r.low).toEqual([10])
  })

  it('at the floor but charging, it is held', () => {
    const r = rig()
    r.onBattery(10, true)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    expect(r.low).toEqual([])
  })

  it('on battery with the level unknown it is held (macOS still sleeps the Mac itself at a critical level)', () => {
    const r = rig()
    r.onBattery(null)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
  })

  it('nothing to hold for: no line at the floor', () => {
    const r = rig()
    r.onBattery(5)
    r.fleet.agents = [agent('idle')]
    r.ka.tick()
    expect(r.low).toEqual([])
  })

  it('switched off in Settings: not held on battery either, and no line', () => {
    const r = rig()
    r.env.enabled = false
    r.onBattery(5)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    expect(r.low).toEqual([])
  })
})

describe('428c: crossing the floor', () => {
  it('going down: held at 11 %, given back at 10 % at once (no five-minute tail), told once', () => {
    const r = rig()
    r.onBattery(11)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    r.onBattery(10)
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    expect(r.blocker.live.size).toBe(0)
    expect(r.low).toEqual([10])
    expect(r.log.at(-1)).toBe('[keep-awake] release: battery at 10 %')
  })

  it('going down in the five minutes after the last reason: given back too', () => {
    const r = rig()
    r.onBattery(50)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.fleet.agents = [agent('idle')]
    r.advance(MIN)
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    r.onBattery(9)
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    expect(r.low).toEqual([9])
  })

  it('going up: taken again above 10 %, and a second drop is told again', () => {
    const r = rig()
    r.onBattery(10)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    r.onBattery(11, true)
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    r.onBattery(10)
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    expect(r.low).toEqual([10, 10])
    expect(r.blocker.starts).toBe(1)
  })

  // Review r1 (the agent): an unreadable sample is not a recovery.
  it('9 % → unknown → 8 %: held while unknown (as declared), given back at 8 %, and the line is said ONCE', () => {
    const r = rig()
    r.onBattery(9)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    expect(r.low).toEqual([9])
    r.onBattery(null)
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    r.onBattery(8)
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    expect(r.low).toEqual([9])
  })

  it('control: 9 % → a level READ above the floor → 8 % is a recovery and a new drop, said twice', () => {
    const r = rig()
    r.onBattery(9)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.onBattery(11)
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    r.onBattery(8)
    r.ka.tick()
    expect(r.low).toEqual([9, 8])
  })

  it('control: AC between two low readings re-arms the line, even with no reading in between', () => {
    const r = rig()
    r.onBattery(9)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.env.ac = true
    r.env.battery = null
    r.ka.tick()
    r.onBattery(8)
    r.ka.tick()
    expect(r.low).toEqual([9, 8])
  })

  it('plugged in at the floor: taken again on AC at once', () => {
    const r = rig()
    r.onBattery(7)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    r.env.ac = true
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
  })

  it('starts charging at the floor while still on battery: taken again', () => {
    const r = rig()
    r.onBattery(8)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.onBattery(8, true)
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
  })

  it('dropping below the floor while unplugged from AC: given back at the switch', () => {
    const r = rig()
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    expect(r.ka.holding).toBe(true)
    r.onBattery(6)
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    expect(r.low).toEqual([6])
  })

  it('the release window still applies above the floor on battery', () => {
    const r = rig()
    r.onBattery(60)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.fleet.agents = []
    r.advance(KEEP_AWAKE_RELEASE_MS + 1)
    r.ka.tick()
    expect(r.ka.holding).toBe(false)
    expect(r.low).toEqual([])
  })
})

describe('428c: the after-sleep notice says when the floor let the Mac sleep', () => {
  it('a sleep that began below the floor carries the level', () => {
    const r = rig()
    r.onBattery(9)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.ka.suspend()
    r.asleep(30 * MIN)
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices).toHaveLength(1)
    expect(r.notices[0].lowBattery).toBe(9)
  })

  it('a sleep above the floor (a closed lid, say) does not', () => {
    const r = rig()
    r.onBattery(70)
    r.fleet.agents = [agent('working')]
    r.ka.tick()
    r.ka.suspend()
    r.asleep(30 * MIN)
    r.ka.resume()
    r.advance(WAKE_SETTLE_MS)
    expect(r.notices[0].lowBattery).toBeUndefined()
  })
})

describe('428c: the words', () => {
  it('one plain line, which never says a closed lid is kept awake', () => {
    expect(lowBatteryLine(10)).toBe('Battery at 10 %: Workspace stopped keeping the Mac awake, so agents pause if it sleeps.')
    expect(lowBatteryLine(10)).not.toMatch(/lid/i)
  })
})

describe('428c: reading the battery (pmset -g batt)', () => {
  it('reads the level and whether it charges', () => {
    expect(parsePmsetBatt("Now drawing from 'Battery Power'\n -InternalBattery-0 (id=24182883)\t100%; discharging; 2:19 remaining present: true\n")).toEqual({ percent: 100, charging: false })
    expect(parsePmsetBatt("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t9%; charging; 1:40 remaining present: true\n")).toEqual({ percent: 9, charging: true })
    expect(parsePmsetBatt("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t100%; charged; 0:00 remaining present: true\n")).toEqual({ percent: 100, charging: true })
    expect(parsePmsetBatt("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t80%; AC attached; not charging present: true\n")).toEqual({ percent: 80, charging: false })
    expect(parsePmsetBatt("Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t95%; finishing charge; 0:10 remaining present: true\n")).toEqual({ percent: 95, charging: true })
  })

  it('no battery, or anything it cannot read, is unknown', () => {
    expect(parsePmsetBatt("Now drawing from 'AC Power'\n")).toBeNull()
    expect(parsePmsetBatt('')).toBeNull()
    expect(parsePmsetBatt(' -InternalBattery-0 (id=1)\t140%; discharging; present: true')).toBeNull()
  })
})
