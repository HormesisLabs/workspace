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
import { join } from 'node:path'
import { trackTempDir } from '../test-support/temp-dirs'

const MIN = 60000
function verdict(r: ReturnType<typeof rig>, minute: number) {
  const now = T0 + minute * MIN
  const slots = reconcile(createState({cores:12}), {host:r.host(), procs:[], now})
  return {
    heavy:acquire(slots.state,{kind:'test',owner:{role:'review'},memoryMb:256},now).result.granted,
    agent:agentAdmissionHolds(r.g.admission()).length === 0,
  }
}
const held = {heavy:false,agent:false}

import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
it('does not admit while a new dot report is renamed between listing and stat at the old quiet deadline', async()=>{
  const dir = trackTempDir(await fs.mkdtemp(join(tmpdir(),'681-dot-rename-')))
  const older=join(dir,'JetsamEvent-first.ips'), dot=join(dir,'.JetsamEvent-second.ips'), final=join(dir,'JetsamEvent-second.ips')
  await fs.writeFile(older,'{}'); await fs.utimes(older,T0/1000,T0/1000)
  let renamed=false
  const watch=createJetsamWatch(dir,{
    readdir:fs.readdir,
    stat:async(path:string)=>{if(path===dot&&!renamed){renamed=true;await fs.rename(dot,final)}return fs.stat(path)}
  } as never)
  const r=rig({pressure:()=>2,jetsam:()=>watch.latest()})
  for(let minute=0;minute<10;minute+=0.5)await r.at(T0+minute*MIN)
  await fs.writeFile(dot,'{}'); await fs.utimes(dot,(T0+599000)/1000,(T0+599000)/1000)
  await r.at(T0+10*MIN)
  const atDeadline=verdict(r,10)
  await r.at(T0+10.5*MIN)
  expect(renamed).toBe(true)
  expect(verdict(r,10.5)).toEqual(held)
  expect(atDeadline).toEqual(held)
})

it('a single normal reading with a failed scan cannot spend four minutes of healthy warn to reopen with a new kill still unread',async()=>{
  let minute=0
  const r=rig({pressure:()=>minute===10?1:2,jetsam:async()=>{
    if(minute===10)throw Error('EACCES')
    return minute>10?T0+9.9*MIN:T0
  }})
  for(minute=0;minute<10;minute+=0.5)await r.at(T0+minute*MIN)
  await r.at(T0+10*MIN)
  const atDeadline=verdict(r,10)
  minute=10.5;await r.at(T0+minute*MIN)
  expect(verdict(r,minute)).toEqual(held)
  expect(atDeadline).toEqual(held)
})
