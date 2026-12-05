import { describe, expect, it } from 'vitest'
import { HeavySlotsBroker, type HeavySlotsDeps } from './heavy-slots'
import type { HostProcess } from '../../shared/host-governor'

// 669c C4 (founder via ToneHill, 20 Nov): render-23/32/40 were GRANTED, then reclaimed "no live process observed for 60 s"
// 3, 1.5 and 20 min in while the Remotion render went on. Remotion 4 runs `node … remotion render`, which launches
// chrome-headless-shell `detached` (its own process group); the agent's shell wrapper (`zsh -c …`, the root a ticket
// adopts) can end first. 642 keeps the ticket on its recorded members, matched by pid AND start time, and the start was
// rebuilt as `now - etime`, with `now` read when the sample is FED, not when `ps` ran: a sample fed 8 s late on a loaded
// host shifts every start by 8 s, past the 5 s slack, and every member reads as another process.

const GREEN = { availableMem: 32 * 1024 ** 3, freeDisk: 400 * 1024 ** 3 }
const owner = { paneId: 'pane-tp', tabId: 'tab-tp', title: 'ToneHill promo' }

function makeBroker(over: Partial<HeavySlotsDeps> = {}) {
  let clock = 0
  const lines: string[] = []
  const deps: HeavySlotsDeps = { now: () => clock, cores: () => 12, log: (level, line) => lines.push(`${level}: ${line}`), ...over }
  return { broker: new HeavySlotsBroker(deps), lines, at: (ms: number) => { clock = ms } }
}

/** A process as `ps` saw it at `psAt` (its etime is measured then, from its start at `startedAt`). */
const proc = (pid: number, ppid: number, cls: HostProcess['cls'], command: string, startedAt: number, psAt: number, own: HostProcess['owner'], pgid?: number): HostProcess => ({
  pid, ppid, cls, command, owner: own, cpu: 80, rss: 300 * 1024 ** 2, ageSec: Math.floor((psAt - startedAt) / 1000), ...(pgid ? { pgid } : {}),
})

function renderRun(broker: HeavySlotsBroker, at: (ms: number) => void, skewMs: number) {
  broker.feedSample([], GREEN)
  const t = broker.take({ kind: 'render', owner: { role: 'tp', paneId: owner.paneId } })
  expect(t.granted).toBe(true)
  const shell = proc(50, 1, 'agent', 'claude', -600_000, 10_000, owner)
  const wrapper = (psAt: number) => proc(100, 50, 'other', "/bin/zsh -c 'npx remotion render src/index.ts T out.mp4'", 2_000, psAt, owner)
  const node = (psAt: number, ppid: number, own: HostProcess['owner']) => proc(101, ppid, 'node', 'node node_modules/.bin/remotion render src/index.ts T out.mp4', 3_000, psAt, own)
  const chrome = (psAt: number, own: HostProcess['owner']) => proc(102, 101, 'chromium', '/x/node_modules/.remotion/chrome-headless-shell/mac-arm64/chrome-headless-shell-mac-arm64/chrome-headless-shell --headless=new --remote-debugging-port=0', 4_000, psAt, own, 102)
  // Sample 1 (fed on time): the render as the pane started it; the ticket adopts its run.
  at(10_000); broker.feedSample([shell, wrapper(10_000), node(10_000, 100, owner), chrome(10_000, owner)], GREEN)
  expect(broker.current().granted.find((g) => g.id === t.ticket.id)?.pid).not.toBeNull()
  // Then the wrapper ends; node (and its chrome) re-parent to launchd and go on. The samples are fed `skewMs` after ps ran.
  for (const fedAt of [40_000, 70_000, 100_000]) {
    at(fedAt)
    const psAt = fedAt - skewMs
    broker.feedSample([shell, node(psAt, 1, null), chrome(psAt, null)], GREEN)
  }
  return t.ticket.id
}

describe('669c C4 · a render ticket is held while its run lives, however late the sample is fed', () => {
  it('control: a sample fed on time keeps the ticket on the re-parented node and chrome (642)', () => {
    const { broker, at } = makeBroker()
    const id = renderRun(broker, at, 0)
    expect(broker.current().granted.map((g) => g.id)).toContain(id)
    expect(broker.current().reclaimed).toBe(0)
  })

  it('RED on 1f5c26df: a sample fed 8 s after its ps (a loaded host) still matches the same processes: never reclaimed mid-render', () => {
    const { broker, at, lines } = makeBroker()
    const id = renderRun(broker, at, 8_000)
    expect(lines.filter((l) => /reclaimed/.test(l))).toEqual([])
    expect(broker.current().granted.map((g) => g.id)).toContain(id)
  })
})

// 669c C4 root cause (capture 3, render-123, 20 Nov): with the render detached (`nohup … &`, outside the pane's tree), the
// ticket ADOPTED `node …/hormesis-workspace/hook-toast.js poll`, Workspace's own wake-hook long-poll under `claude`; it
// exits and restarts with each poll, so two samples between polls reclaimed the ticket "no live process observed for
// 60 s; last pid N" while the render went on (ToneHill's render-23/32/40).
describe('669c C4 · Workspace\'s own helpers are never a ticket\'s run; a detached run is', () => {
  const claude = proc(50, 1, 'agent', 'claude --resume x', -600_000, 10_000, owner)
  const poll = (pid: number, startedAt: number, psAt: number) => proc(pid, 50, 'node', '/usr/local/bin/node /Users/a/Library/Application Support/hormesis-workspace/hook-toast.js poll', startedAt, psAt, owner)
  const mcp = (psAt: number) => proc(61, 50, 'node', '/usr/local/bin/node /Applications/Hormesis Workspace.app/Contents/Resources/app.asar.unpacked/dist/mcp-server/server.js', 2_000, psAt, owner)
  const caff = (psAt: number) => proc(62, 50, 'other', 'caffeinate -i -t 300', 2_500, psAt, owner)
  const node = (psAt: number) => proc(101, 1, 'node', 'node node_modules/.bin/remotion render src/index.tsx T out.mp4', 3_000, psAt, null)
  const chrome = (psAt: number) => proc(102, 101, 'chromium', '/x/node_modules/.remotion/chrome-headless-shell/mac-arm64/chrome-headless-shell-mac-arm64/chrome-headless-shell --headless=new --remote-debugging-port=0', 4_000, psAt, null, 102)

  it('RED on 1f5c26df: a render ticket never adopts the hook poll, the MCP server or caffeinate', () => {
    const { broker, at } = makeBroker()
    broker.feedSample([], GREEN)
    const t = broker.take({ kind: 'render', owner: { role: 'tp', paneId: owner.paneId } })
    at(10_000); broker.feedSample([claude, poll(60, 5_000, 10_000), mcp(10_000), caff(10_000)], GREEN)
    expect(broker.current().granted.find((g) => g.id === t.ticket.id)?.pid ?? null).toBeNull()
  })

  it('RED on 1f5c26df: the one detached render of the one ticket waiting for it is adopted and held through the whole render; it ends → reclaimed', () => {
    const { broker, at, lines } = makeBroker()
    broker.feedSample([], GREEN)
    const t = broker.take({ kind: 'render', owner: { role: 'tp', paneId: owner.paneId } })
    let pollPid = 60
    for (let s = 10_000; s <= 600_000; s += 30_000) {
      at(s)
      // The hook poll comes and goes between samples, as it does under an idle agent.
      broker.feedSample([claude, ...(s % 60_000 === 10_000 ? [poll(pollPid++, s - 2_000, s)] : []), node(s), chrome(s)], GREEN)
    }
    expect(lines.filter((l) => /reclaimed/.test(l))).toEqual([])
    expect(broker.current().granted.find((g) => g.id === t.ticket.id)?.pid).toBe(101)
    at(630_000); broker.feedSample([claude], GREEN)
    at(660_000); broker.feedSample([claude], GREEN)
    expect(broker.current().granted.find((g) => g.id === t.ticket.id)).toBeUndefined()
  })

  it('two render tickets waiting, one detached render: neither guesses (the warning stands), until a bind says whose it is', () => {
    const { broker, at } = makeBroker()
    broker.feedSample([], GREEN)
    const a = broker.take({ kind: 'render', owner: { role: 'a', paneId: owner.paneId } })
    const b = broker.take({ kind: 'render', owner: { role: 'b', paneId: 'pane-other' } })
    at(10_000); broker.feedSample([claude, node(10_000), chrome(10_000)], GREEN)
    const rows = broker.current().granted
    expect(rows.find((g) => g.id === a.ticket.id)?.pid ?? null).toBeNull()
    expect(rows.find((g) => g.id === b.ticket.id)?.pid ?? null).toBeNull()
  })
})

describe('669c C4 · the holder is told when its slot is taken back', () => {
  it('RED on 1f5c26df: the reclaim hands its reason to onReclaimed, and the notice names the ticket, the reason and the bind', async () => {
    const told: Array<{ id: string; reason?: string }> = []
    const { broker, at } = makeBroker({ onReclaimed: (tickets, _s, reasons) => { for (const t of tickets) told.push({ id: t.id, reason: reasons?.get(t.id) }) } })
    broker.feedSample([], GREEN)
    const t = broker.take({ kind: 'render', owner: { role: 'tp', paneId: owner.paneId }, pid: 500 })
    at(30_000); broker.feedSample([], GREEN)
    at(60_000); broker.feedSample([], GREEN)
    expect(told).toEqual([{ id: t.ticket.id, reason: expect.stringMatching(/no live process observed/) }])
    const { reclaimNotice } = await import('./heavy-slots')
    const line = reclaimNotice({ id: t.ticket.id, kind: 'render' }, told[0].reason!)
    expect(line).toContain(t.ticket.id)
    expect(line).toMatch(/no live process observed/)
    expect(line).toMatch(/workspace\.heavy\.bind/)
  })
})

// 669c C4: a simulator's processes are CoreSimulatorService's children (launchd_sim and the device's apps), never the pane's
// or the `simctl` caller's; ToneHill's bind of simulator-265 was refused "process tree does not match ticket kind simulator".
describe('669c C4 · a simulator ticket binds and follows the device it booted', () => {
  const coreSim = proc(300, 1, 'other', '/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/XPCServices/com.apple.CoreSimulator.CoreSimulatorService.xpc/Contents/MacOS/com.apple.CoreSimulator.CoreSimulatorService', -86_400_000, 10_000, null)
  const launchdSim = (psAt: number) => proc(301, 300, 'other', 'launchd_sim /Users/a/Library/Developer/CoreSimulator/Devices/ABC/data/var/run/launchd_bootstrap.plist', 3_000, psAt, null)

  it('RED on 1f5c26df: bind accepts the device\'s launchd_sim started after the grant; the old CoreSimulatorService never', () => {
    const { broker, at } = makeBroker()
    broker.feedSample([], GREEN)
    const t = broker.take({ kind: 'simulator', owner: { role: 'tp', paneId: owner.paneId } })
    broker.take({ kind: 'simulator', owner: { role: 'other', paneId: 'pane-other' } }) // two waiting: nothing adopted by itself
    at(10_000); broker.feedSample([coreSim, launchdSim(10_000)], GREEN)
    expect(broker.bindDetached(t.ticket.id, 300)).toMatch(/started before this ticket was granted|does not match/)
    expect(broker.bindDetached(t.ticket.id, 301)).toBeNull()
  })

  it('the one simulator ticket waiting adopts the device booted for it, and holds while it runs', () => {
    const { broker, at, lines } = makeBroker()
    broker.feedSample([], GREEN)
    const t = broker.take({ kind: 'simulator', owner: { role: 'tp', paneId: owner.paneId } })
    for (let s = 10_000; s <= 400_000; s += 30_000) { at(s); broker.feedSample([coreSim, launchdSim(s)], GREEN) }
    expect(lines.filter((l) => /reclaimed/.test(l))).toEqual([])
    expect(broker.current().granted.find((g) => g.id === t.ticket.id)?.pid).toBe(301)
  })
})

// 669c C4 r3 (the agent's rule, 20 Nov): over-holding a slot is fine, reclaiming a live run is not.
describe('669c C4 r3 · a render/browser/simulator ticket is held while ANY process of its kind started since its grant lives', () => {
  const chromeAt = (pid: number, startedAt: number, psAt: number) => proc(pid, 1, 'chromium', '/x/chrome-headless-shell/mac-arm64/chrome-headless-shell-mac-arm64/chrome-headless-shell about:blank --remote-debugging-pipe', startedAt, psAt, null, pid)
  it('RED on 05a99f01: two unowned headless shells (ambiguous, adopted by nobody) still hold the lone render ticket past every grace; none left → freed', () => {
    const { broker, at } = makeBroker()
    broker.feedSample([], GREEN)
    const t = broker.take({ kind: 'render', owner: { role: 'tp', paneId: owner.paneId } })
    for (let ms = 10_000; ms <= 700_000; ms += 30_000) { at(ms); broker.feedSample([chromeAt(201, 3_000, ms), chromeAt(202, 4_000, ms)], GREEN) }
    expect(broker.current().granted.map((g) => g.id)).toContain(t.ticket.id)
    expect(broker.current().reclaimed).toBe(0)
    at(730_000); broker.feedSample([], GREEN)
    at(760_000); broker.feedSample([], GREEN)
    expect(broker.current().granted.map((g) => g.id)).not.toContain(t.ticket.id)
  })
  it('its holder\'s pane gone: the rule no longer holds it', () => {
    const { broker, at } = makeBroker({ paneAlive: () => false })
    broker.feedSample([], GREEN)
    broker.take({ kind: 'render', owner: { role: 'tp', paneId: owner.paneId } })
    for (let ms = 10_000; ms <= 400_000; ms += 30_000) { at(ms); broker.feedSample([chromeAt(201, 3_000, ms), chromeAt(202, 4_000, ms)], GREEN) }
    expect(broker.current().reclaimed).toBe(1)
  })
})
