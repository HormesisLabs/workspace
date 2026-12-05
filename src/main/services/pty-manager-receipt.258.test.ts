import { it, expect, vi, beforeEach, afterEach } from 'vitest'
// 278 r3: this file's fake Claude draws no screen. The Enter's composer evidence (claude-screen.ts) has its own tests
// (claude-screen.278, pty-manager-reassert.278); here it reads as present, so these tests keep testing their own gate.
vi.mock('./claude-screen', async (orig) => ({ ...(await orig<typeof import('./claude-screen')>()), screenBlock: () => ({ block: null, composer: '' }), composerShowsBrief: () => ({ ok: true, composer: '' }) }))

// founder.139: a graph node's brief was typed after zsh exec'd `claude` but
// before claude's input layer was live. The scrollback showed the bracketed
// paste echoed by the cooked tty between zsh's `?2004l` (command accepted) and
// claude's own `?2004h`. These tests drive the REAL create() → onData → gate
// path against a fake node-pty, with the foreground answer mocked.

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: vi.fn(() => []) } }))
vi.mock('node-pty', () => {
  const instances: Array<Record<string, unknown>> = []
  return {
    spawn: () => {
      const inst = { pid: 4242, write: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(), kill: vi.fn() }
      instances.push(inst)
      return inst
    },
    __ptyInstances: instances,
  }
})
import * as nodePty from 'node-pty'
type FakePty = { write: ReturnType<typeof vi.fn>; onData: ReturnType<typeof vi.fn> }
const ptyInstances = (nodePty as unknown as { __ptyInstances: FakePty[] }).__ptyInstances
vi.mock('./logger', () => ({
  getLogger: () => ({ info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }),
}))
vi.mock('./toast', () => ({ pushToast: () => {} }))
vi.mock('./scrollback-journal', () => ({
  appendScrollback: () => {},
  readScrollback: () => Promise.resolve({ data: '' }),
}))
vi.mock('./terminal-theme', () => ({ getColorScheme: () => 'dark', colorfgbgFor: () => '15;0' }))
vi.mock('./claude-discovery', () => ({
  findClaudeDescendantPid: vi.fn(async () => null),
  findAgentDescendantPid: vi.fn(async () => null),
  agentResidencyObservation: vi.fn(async () => ({ state: 'present', shellForeground: false, takenAt: Date.now() })),
  agentOwnsForeground: vi.fn(async () => false),
  agentForegroundObservation: vi.fn(async () => ({ owned: false, takenAt: Date.now() })),
}))
import { agentForegroundObservation } from './claude-discovery'
const observe = vi.mocked(agentForegroundObservation)
vi.mock('../../shared/claude', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/claude')>()),
  claudeEnvPrefix: () => '',
  claudeThemeFlag: () => '',
  claudeSpawnPromptFlag: () => '',
}))

import { ptyManager } from './pty-manager'


vi.mock('./agent-last-message', async original => ({ ...(await original<typeof import('./agent-last-message')>()), readAgentLastMessage: vi.fn(async () => ({found:false})) }))
import { readAgentLastMessage } from './agent-last-message'

const h=vi.hoisted(()=>({panes:new Map<string,any>(), candidates:[] as any[], binds:vi.fn()}))
vi.mock('./tab-store',()=>({tabStore:{
  findPaneBySessionId:(id:string)=>h.panes.get(id),
  listActiveAgentPanes:()=>[...h.panes.values()].map(p=>({sessionId:p.leaf.sessionId,cwd:p.leaf.cwd,codexSessionId:p.leaf.codexSessionId})),
  scheduleCodexSessionDetection:async (_tab:string,_pane:string,id:string)=>{
    h.binds(id)
    const candidate=h.candidates[0]
    if(candidate) Object.assign(h.panes.get(id).leaf,{codexSessionId:candidate.sessionId,codexRolloutPath:candidate.rolloutPath})
  },
}}))
vi.mock('./codex-discovery',async original=>({...await original<typeof import('./codex-discovery')>(),findCodexSessionsForCwd:async()=>h.candidates}))
import { mkdtempSync,writeFileSync,rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'


import { agentResidencyObservation } from './claude-discovery'
const internal = ptyManager as any
const ids: string[] = []
const confirm = vi.fn()
const tick = (ms = 2500) => new Promise(r=>setTimeout(r,ms))
function pane(kind: 'codex' | 'claude' = 'codex') {
  const id = ptyManager.create({ cwd: process.cwd(), kind, autoCommand: kind + ' --approve-for-me' }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (text: string) => pty.onData.mock.calls[0][0](text)
  out('\x1b]133;A\x07')
  return { id, s: internal.sessions.get(id), out, writes: () => pty.write.mock.calls.map(c => String(c[0])) }
}
function ownership(owned: boolean) {
  observe.mockImplementation(async () => ({ owned, takenAt: Date.now() }))
  vi.mocked(agentResidencyObservation).mockImplementation(async () => ({ state: owned ? 'present' : 'absent', shellForeground: !owned, takenAt: Date.now() }))
}
beforeEach(() => {
  vi.useRealTimers()
  ownership(true)
  vi.mocked(readAgentLastMessage).mockResolvedValue({found:false,conversationId:null,reason:'fixture'})
  confirm.mockReset(); confirm.mockResolvedValue({ status: 'confirmed' })
  h.panes.clear(); h.candidates=[]; h.binds.mockClear()
})
afterEach(() => { ids.splice(0).forEach(id => ptyManager.kill(id)); vi.useRealTimers(); vi.clearAllMocks() })

it.each(['different','identical'])('r3 A must not bind or confirm from B in the same cwd (%s)', async mode=>{
  const dir=mkdtempSync(join(tmpdir(),'hw-258-receipt-'))
  const uuid='11111111-1111-4111-8111-111111111111'
  const a=pane(), b=pane()
  for(const p of [a,b]) { h.panes.set(p.id,{tabId:p.id,leaf:{id:p.id,sessionId:p.id,cwd:dir}}); p.s.cwd=dir; p.out('Codex TUI\x1b[?2004h') }
  await tick(2500)
  const da=ptyManager.queueInput(a.id,'the brief').delivery
  const db=ptyManager.queueInput(b.id,mode==='identical'?'the brief':'B only').delivery
  await tick(1500)
  const file=join(dir,'rollout.jsonl')
  const text=mode==='identical'?'the brief':'B only'
  writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id:uuid,cwd:dir,source:'cli'}})+'\n'+JSON.stringify({type:'response_item',timestamp:Date.now(),payload:{type:'message',role:'user',content:[{type:'input_text',text}]}})+'\n')
  h.candidates=[{sessionId:uuid,rolloutPath:file,startedAtMs:Date.now()}]
  try {
    await tick(14000)
    expect(await da).toMatchObject({typed:true,submitted:false,reason:mode==='identical'?'unverifiable':'brief not taken'})
    expect(await db).toMatchObject(mode==='different'?{submitted:true}:{submitted:false,reason:'unverifiable'})
    if(mode==='identical') { expect(a.s.briefFailure).toBeUndefined();expect(b.s.briefFailure).toBeUndefined() }
    expect(h.binds).not.toHaveBeenCalled()
    expect(h.panes.get(a.id).leaf.codexSessionId).toBeUndefined()
    expect(h.panes.get(b.id).leaf.codexSessionId).toBeUndefined()
    expect(a.writes().filter(w=>w==='\r')).toHaveLength(1)
    expect(b.writes().filter(w=>w==='\r')).toHaveLength(1)
  } finally {rmSync(dir,{recursive:true,force:true})}
},30000)
