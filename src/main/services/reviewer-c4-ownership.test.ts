import { expect, it } from 'vitest'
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


import { classifyCommand } from '../../shared/host-governor'
const row=(pid:number,ppid:number,cmd:string,born:number,now:number,own:HostProcess['owner']=null) =>
  proc(pid,ppid,classifyCommand(cmd),cmd,born,now,own,pid)
const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const headless=chrome+' --headless=new --remote-debugging-port=0'
const render='node /work/node_modules/.bin/remotion render src/index.tsx'
const ffmpeg='/usr/local/bin/ffmpeg -i take.mov -c:v h264 out.mp4'
const take=(b:HeavySlotsBroker,kind:'browser'|'render'|'simulator',paneId:string)=>{
  const r=b.take({kind,owner:{role:paneId,paneId}});expect(r.granted).toBe(true);return r.ticket.id
}
const root=(b:HeavySlotsBroker,id:string)=>b.current().granted.find(g=>g.id===id)?.pid
it.each([['render','browser'],['browser','render']] as const)('one Chrome process, waiting %s then %s: neither can claim it', (k1,k2)=>{
  const {broker:b,at}=makeBroker();b.feedSample([],GREEN)
  const a=take(b,k1,'a'), d=take(b,k2,'b')
  at(10000);b.feedSample([row(100,1,headless,2000,10000)],GREEN)
  expect([root(b,a),root(b,d)]).toEqual([null,null])
})
it('a run started minutes before grant cannot be adopted automatically',()=>{
  const {broker:b,at}=makeBroker()
  b.feedSample([],{...GREEN,memPressure:'critical'})
  const r=b.take({kind:'render',owner:{role:'worker',paneId:'p'}})
  expect(r.granted).toBe(false)
  for(const ms of [30000,60000,90000,120000,150000,180000]){
    at(ms);b.feedSample([row(101,1,render,10000,ms)],ms<120000?{...GREEN,memPressure:'critical'}:GREEN)
  }
  const t=b.current().granted.find(g=>g.id===r.ticket.id)
  expect(t?.grantedAt).toBeGreaterThanOrEqual(120000);expect(t?.pid).toBeNull()
})
it('two independent render commands under one new supervisor remain ambiguous',()=>{
  const {broker:b,at}=makeBroker();b.feedSample([],GREEN);const a=take(b,'render','a')
  at(10000);b.feedSample([row(70,1,'node /work/job-supervisor.js',1000,10000),row(80,70,render,2500,10000),row(90,70,render+' second',3000,10000)],GREEN)
  expect(root(b,a)).toBeNull()
})
it('two unrelated detached renders with separate roots remain ambiguous',()=>{
  const {broker:b,at}=makeBroker();b.feedSample([],GREEN);const a=take(b,'render','a')
  at(10000);b.feedSample([row(80,1,render,1500,10000),row(90,1,ffmpeg,3000,10000)],GREEN)
  expect(root(b,a)).toBeNull()
})
it('two devices under a newly started CoreSimulatorService must not bind their common service',()=>{
  const {broker:b,at}=makeBroker();b.feedSample([],GREEN);const a=take(b,'simulator','a')
  at(10000);b.feedSample([row(300,1,'/CoreSimulator.framework/com.apple.CoreSimulator.CoreSimulatorService',1000,10000),row(301,300,'launchd_sim /Devices/A/data/var/run/launchd_bootstrap.plist',3000,10000),row(302,300,'launchd_sim /Devices/B/data/var/run/launchd_bootstrap.plist',4000,10000)],GREEN)
  expect(root(b,a)).toBeNull()
})
it('a personal Chrome with no automation flags does not pay for a browser',()=>{
  const {broker:b,at}=makeBroker();b.feedSample([],GREEN);const a=take(b,'browser','a')
  at(10000);b.feedSample([row(101,1,chrome,2000,10000)],GREEN);expect(root(b,a)).toBeNull()
})
it('a file search mentioning ffmpeg is not a render',()=>{
  const {broker:b,at}=makeBroker();b.feedSample([],GREEN);const a=take(b,'render','a')
  at(10000);b.feedSample([row(111,1,'/usr/bin/find /Volumes/Media -name ffmpeg',2000,10000)],GREEN);expect(root(b,a)).toBeNull()
})
it('the hook installed under a Workspace userData override is still plumbing',()=>{
  const {broker:b,at}=makeBroker();b.feedSample([],GREEN);const a=take(b,'render',owner.paneId)
  at(10000);b.feedSample([row(50,1,'claude',-600000,10000,owner),row(61,50,'node /private/tmp/rig/userData/hook-toast.js poll',5000,10000,owner)],GREEN)
  expect(root(b,a)).toBeNull()
})
it('ancestor ascent must not turn caffeinate into the render root',()=>{
  const {broker:b,at}=makeBroker();b.feedSample([],GREEN);const a=take(b,'render','a')
  at(10000);b.feedSample([row(71,1,'/usr/bin/caffeinate -i '+ffmpeg,2000,10000),row(72,71,ffmpeg,3000,10000)],GREEN)
  expect(root(b,a)).toBe(72)
})
it('a sampled launcher exits before the next sample sees its detached render: the ticket follows the running job',()=>{
  const {broker:b,at}=makeBroker();b.feedSample([],GREEN);const a=take(b,'render',owner.paneId)
  at(10000);b.feedSample([row(50,1,'claude',-600000,10000,owner),row(101,50,render,5000,10000,owner)],GREEN)
  expect(root(b,a)).toBe(101)
  for(const ms of [40000,70000,100000]){at(ms);b.feedSample([row(109,1,headless,15000,ms)],GREEN)}
  expect({active:root(b,a),reclaimed:b.current().reclaimed}).toEqual({active:109,reclaimed:0})
})

const devicesAt = (now: number) => [
  row(300, 1, '/CoreSimulator.framework/com.apple.CoreSimulator.CoreSimulatorService', 1_000, now),
  row(301, 300, 'launchd_sim /Devices/A/data/var/run/launchd_bootstrap.plist', 3_000, now),
  row(302, 300, 'launchd_sim /Devices/B/data/var/run/launchd_bootstrap.plist', 4_000, now),
]

it('explicit device binding also refuses the newly started service shared by two devices', () => {
  const { broker, at } = makeBroker()
  broker.feedSample([], GREEN)
  const first = take(broker, 'simulator', 'a')
  take(broker, 'simulator', 'b')
  at(10_000)
  broker.feedSample(devicesAt(10_000), GREEN)
  expect(broker.bindDetached(first, 300)).toEqual(expect.any(String))
})

it('two waiting simulator holders see the ownership warning and receive the extended bind window', () => {
  const { broker, at } = makeBroker()
  broker.feedSample([], GREEN)
  take(broker, 'simulator', 'a')
  take(broker, 'simulator', 'b')
  at(10_000)
  broker.feedSample(devicesAt(10_000), GREEN)
  const warned = broker.current().granted.filter(t => t.ownershipWarning).length
  for (const ms of [40_000, 70_000, 100_000, 130_000]) {
    at(ms)
    broker.feedSample(devicesAt(ms), GREEN)
  }
  expect({ warned, reclaimed: broker.current().reclaimed }).toEqual({ warned: 2, reclaimed: 0 })
})
