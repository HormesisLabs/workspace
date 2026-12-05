import { expect, it } from 'vitest'
import { HeavySlotsBroker } from './heavy-slots'
import { classifyCommand, type HostProcess } from '../../shared/host-governor'

const host = { availableMem: 32 * 1024 ** 3, freeDisk: 400 * 1024 ** 3 }
const pane = { paneId: 'tonehill', tabId: 'video', title: 'ToneHill' }
const render = 'node node_modules/.bin/remotion render src/index.tsx T out.mp4'
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --remote-debugging-port=0'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
// Read, not imported: tsconfig.node.json lists no .json, so an import fails `tsc --build` (TS6307; as host-governor.597.test.ts).
const remotionChrome = JSON.parse(readFileSync(join(__dirname, 'c4-r2-remotion-command.json'), 'utf8')) as string
const ffmpeg = '/usr/local/bin/ffmpeg -i in.mov out.mp4'

function setup() {
  let clock = 0
  const b = new HeavySlotsBroker({ now: () => clock, cores: () => 12, log: () => {} })
  type Row = [pid: number, ppid: number, command: string, born: number, owner?: HostProcess['owner']]
  const sample = (ms: number, ...rows: Row[]) => {
    clock = ms
    b.feedSample(rows.map(([pid, ppid, command, born, owner = null]) => ({
      pid, ppid, pgid: pid, command, cls: classifyCommand(command), ageSec: (ms - born) / 1000, owner, cpu: 80, rss: 80 * 1024 ** 2,
    })), host)
  }
  const take = (kind: 'browser' | 'render' | 'simulator', paneId = pane.paneId) => {
    const t = b.take({ kind, owner: { paneId, role: paneId } })
    expect(t.granted).toBe(true)
    return t.ticket.id
  }
  sample(0)
  return { b, take, sample, ticket: (id: string) => b.current().granted.find(t => t.id === id) }
}

it('follows the actual Remotion headless-shell executable when the sampled launcher exits', () => {
  const { take, b, sample, ticket } = setup()
  const id = take('render')
  sample(10_000, [50, 1, 'claude', -600_000, pane], [101, 50, render, 5_000, pane])
  expect(ticket(id)?.pid).toBe(101)
  for (const ms of [40_000, 70_000, 100_000]) sample(ms, [109, 1, remotionChrome, 15_000])
  expect({ classified: classifyCommand(remotionChrome), owned: ticket(id)?.pid, reclaimed: b.current().reclaimed })
    .toMatchObject({ owned: 109, reclaimed: 0 })
})

it('allows the holder to bind its surviving renderer when two compatible jobs follow a launcher exit', () => {
  const { take, b, sample, ticket } = setup()
  const id = take('render')
  sample(10_000, [50, 1, 'claude', -600_000, pane], [101, 50, render, 5_000, pane])
  sample(40_000, [109, 1, chrome, 15_000], [110, 1, ffmpeg, 17_000])
  const warning = ticket(id)?.ownershipWarning
  const binding = b.bindDetached(id, 109)
  sample(70_000, [109, 1, chrome, 15_000], [110, 1, ffmpeg, 17_000])
  expect({ warning: !!warning, binding, active: ticket(id)?.pid, reclaimed: b.current().reclaimed })
    .toEqual({ warning: true, binding: null, active: 109, reclaimed: 0 })
})

it('a Remotion parent and its Chrome child may not pay for two tickets', () => {
  const { take, sample, ticket } = setup()
  const video = take('render'), rig = take('browser', 'rig')
  sample(10_000, [80, 1, render, 2_000], [81, 80, chrome, 3_000])
  const roots = [ticket(video)?.pid, ticket(rig)?.pid]
  expect(roots.filter(pid => typeof pid === 'number').length, JSON.stringify(roots)).toBeLessThanOrEqual(1)
})

it('legitimate render wrapper can be named and an unrelated PID is refused', () => {
  const { take, b, sample, ticket } = setup()
  const id = take('render')
  sample(10_000, [80, 1, 'node /work/render.mjs', 2_000], [81, 80, chrome, 3_000], [90, 1, 'node /work/other.mjs', 5_000])
  expect(ticket(id)?.pid).toBe(81)
  expect(b.bindDetached(id, 90)).toEqual(expect.any(String))
  expect(b.bindDetached(id, 80)).toBeNull()
  expect(ticket(id)?.pid).toBe(80)
})

it('an explicit ancestor bind cannot replace the render root with caffeinate', () => {
  const { take, b, sample, ticket } = setup()
  const id = take('render')
  sample(10_000, [71, 1, '/usr/bin/caffeinate -i '+ffmpeg, 2_000], [72, 71, ffmpeg, 3_000])
  expect(ticket(id)?.pid).toBe(72)
  const result = b.bindDetached(id, 71)
  sample(40_000, [71, 1, '/usr/bin/caffeinate -i '+ffmpeg, 2_000])
  expect({ refused: !!result, pid: ticket(id)?.pid }).toEqual({ refused: true, pid: 72 })
})

it('an explicit bind cannot widen a single adopted run to a supervisor now hosting a second render', () => {
  const { take, b, sample, ticket } = setup()
  const id = take('render')
  sample(10_000, [70, 1, 'node /work/pool.mjs', 1_000], [71, 70, ffmpeg, 3_000])
  expect(ticket(id)?.pid).toBe(71)
  sample(40_000, [70, 1, 'node /work/pool.mjs', 1_000], [71, 70, ffmpeg, 3_000], [72, 70, render, 20_000])
  expect(b.bindDetached(id, 70)).toEqual(expect.any(String))
})

it('a file search for a simulator binary does not count as a booted device', () => {
  const { take, sample, ticket } = setup()
  const id = take('simulator')
  sample(10_000, [105, 1, '/usr/bin/find /Library/Developer -name launchd_sim', 5_000])
  expect(ticket(id)?.pid).toBeNull()
})
