/**
 * 642: the governor drives the memory admission gate from its own samples: kernel pressure every 30 s and the Jetsam
 * watch. Heavy grants read the gate from the reading it pushes (`HostMemoryReading.admission`); agent-requested
 * starts read it through `onAdmission`. The recovery window is memory red too (idle agents keep sleeping).
 */
import { expect, it, vi } from 'vitest'
import { HostGovernor, type HostGovernorDeps, type HostMemoryReading } from './host-governor'
import { acquire, createState, reconcile } from '../../shared/heavy-slots'
import { agentAdmissionHolds, type AdmissionState } from '../../shared/memory-admission'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp/hw-governor-test' } }))
vi.mock('./logger', () => ({ getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }) }))
vi.mock('./database', () => ({ getDb: () => ({ select: () => ({ from: () => ({ where: () => ({ all: () => [] }) }) }) }), domains: {} }))
vi.mock('./tab-store', () => ({ tabStore: { listActiveAgentPanes: () => [], listLiveShellPanes: () => [] } }))
vi.mock('./pty-manager', () => ({ ptyManager: { getSessionRuntime: () => null } }))
vi.mock('./toast', () => ({ pushToast: () => {} }))

const GB = 1024 ** 3
const T0 = Date.parse('2026-11-14T10:50:00Z')

function rig(over: Partial<HostGovernorDeps> & { pressure: () => number; jetsam?: () => Promise<number | null> }) {
  let clock = T0
  let host!: HostMemoryReading
  const admissions: AdmissionState[] = []
  const levels: string[] = []
  const g = new HostGovernor({
    now: () => clock, ps: async () => '', vmStat: async () => '',
    memStats: async () => `total = 4096.00M used = 1024.00M\n${over.pressure()}`,
    kernelMemLevel: async () => '20',
    freeDisk: async () => 100 * GB, loadavg: () => 5, cores: () => 12,
    totalMem: () => 60 * GB, freeMem: () => 20 * GB, shells: () => new Map(),
    onRed: () => {}, onClear: () => {}, onProcs: (_p, h) => { host = h },
    onMemory: (level) => { levels.push(level) },
    onAdmission: (next) => { admissions.push(next) },
    ...(over.jetsam ? { lastJetsamAt: over.jetsam } : {}),
  })
  return {
    g, admissions, levels,
    host: () => host,
    async at(ms: number) { clock = ms; return g.sample() },
  }
}


import { createJetsamWatch } from './jetsam-watch'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { INITIAL_ADMISSION, nextAdmission, heavyAdmissionHolds } from '../../shared/memory-admission'

const MIN = 60000
function verdict(r: ReturnType<typeof rig>, minute: number) {
  const now = T0 + minute * MIN
  const slots = reconcile(createState({cores:12}), {host:r.host(), procs:[], now})
  return {
    heavy:acquire(slots.state,{kind:'test',owner:{role:'review'},memoryMb:256},now).result.granted,
    agent:agentAdmissionHolds(r.g.admission()).length === 0,
  }
}
const held = {heavy:false,agent:false}, open = {heavy:true,agent:true}
it('keeps a critical-opened window through a later Jetsam report and warn, then recovers after five normal minutes',async()=>{
  let minute=0, pressure=4
  const r=rig({pressure:()=>pressure,jetsam:async()=>minute===0?null:T0+MIN/2})
  const milestones = {}
  for(minute=0;minute<=16;minute+=0.5){
    pressure = minute===0?4:minute>=11?1:2
    await r.at(T0+minute*MIN)
    if([0,10,10.5,15.5,16].includes(minute)) milestones[minute]=verdict(r,minute)
  }
  expect(milestones).toEqual({0:held,10:held,10.5:held,15.5:held,16:open})
})

it.each(['readable','readdir failure','new report stat failure'])('checks the actual newer report before release with %s',async mode=>{
  let minute=0
  const old='JetsamEvent-first.ips', newer='JetsamEvent-second.ips'
  const watch=createJetsamWatch('/fixture',{
    readdir:async()=>{if(mode==='readdir failure' && minute>=9.5 && minute<11)throw Error('EACCES')
      return minute<9.5?[old]:[old,newer]},
    stat:async(path:string)=>{if(path.endsWith(newer) && mode==='new report stat failure' && minute<11)throw Error('EACCES')
      return {mtimeMs:path.endsWith(newer)?T0+9.5*MIN:T0}}
  } as never)
  const r=rig({pressure:()=>2,jetsam:()=>watch.latest()})
  const milestones={}
  for(minute=0;minute<=19.5;minute+=0.5){
    await r.at(T0+minute*MIN)
    if([9.5,10,10.5,11,19,19.5].includes(minute)) milestones[minute]=verdict(r,minute)
  }
  expect(milestones).toEqual({9.5:held,10:held,10.5:held,11:held,19:held,19.5:open})
})

it('closes through the recorded 642 panic with RAM explicitly supplied',()=>{
  const timeline=JSON.parse(readFileSync(join(__dirname,'../../shared/__fixtures__/memory-1411-timeline.json'),'utf8'))
  const reports=timeline.jetsam.map(Date.parse)
  let s=INITIAL_ADMISSION, seenCritical=false, checked=0
  for(const x of timeline.samples){
    const now=Date.parse(x.at)
    s=nextAdmission(s,{now,pressure:x.pressure,availableMem:13*GB,lastJetsamAt:reports.filter(t=>t<=now).at(-1)??null})
    if(x.pressure==='critical') seenCritical=true
    if(seenCritical){
      checked++
      expect(heavyAdmissionHolds(s,now,{ramHeadroom:12*GB}).length).toBeGreaterThan(0)
      expect(agentAdmissionHolds(s).length).toBeGreaterThan(0)
    }
  }
  expect(checked).toBe(69)
  expect(heavyAdmissionHolds(s,Date.parse(timeline.panicAt),{ramHeadroom:12*GB}).map(h=>h.signal)).toEqual(['stale-governor','pressure-critical','recovery-window'])
})
