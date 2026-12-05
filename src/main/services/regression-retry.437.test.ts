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
vi.mock('./codex-launch-receipt', () => ({ watchCodexLaunchReceipt: vi.fn() }))
vi.mock('./tab-store', () => ({ tabStore: { findPaneBySessionId: () => ({ leaf: { codexSessionId: 'conversation', codexRolloutPath: '/rollout', cwd: '/test' } }) } }))
import { watchCodexLaunchReceipt } from './codex-launch-receipt'
import { agentResidencyObservation } from './claude-discovery'
const internal = ptyManager as any
const ids: string[] = []
const confirm = vi.fn()
const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
function ownership(owned: boolean) {
  observe.mockImplementation(async () => ({ owned, takenAt: Date.now() }))
  vi.mocked(agentResidencyObservation).mockImplementation(async () => ({ state: owned ? 'present' : 'absent', shellForeground: !owned, takenAt: Date.now() }))
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-30T08:00:00Z'))
  ownership(true)
  vi.mocked(readAgentLastMessage).mockResolvedValue({found:false,conversationId:null,reason:'fixture'})
  confirm.mockReset(); confirm.mockResolvedValue({ status: 'confirmed' })
  vi.mocked(watchCodexLaunchReceipt).mockResolvedValue({ confirm, retryAllowed:true, setTypedAt() {}, dispose() {} })
})
afterEach(async () => { ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over',0); vi.useRealTimers(); vi.clearAllMocks() })

// 445: a Codex resume now follows the Codex start rule (3 s / 10 s backoff, two relaunches, its own report); 437's
// once-only relaunch and its resume row stay Claude's, so the second probe runs on Claude.
function resumed(kind: 'codex' | 'claude' = 'codex') {
 const command=kind==='codex'?'codex resume conv-boundary --approve-for-me':'claude --resume conv-boundary --approve-for-me'
 const id=ptyManager.create({cwd:process.cwd(),kind,autoCommand:command}); ids.push(id)
 const pty=ptyInstances.at(-1)!
 const out=(s:string)=>pty.onData.mock.calls[0][0](s)
 out('\x1b]133;A\x07')
 return {s:internal.sessions.get(id),out,launches:()=>pty.write.mock.calls.filter(c=>String(c[0]).includes("--approve-for-me"))}
}
it.each([20000,59800])('MARTIN: exit at %d ms after resume must retry once',async age=>{
 const p=resumed(); await tick(500); p.out('Codex TUI\x1b[?2004h'); await tick(3000)
 expect(p.s.launchReady).toBe(true)
 await tick(p.s.launchWrittenAt+age-Date.now())
 ownership(false);p.out('\r\n\x1b]133;D;7\x07\x1b]133;A\x07$ ')
 await tick(4500) // 445: after Codex's 3 s backoff
 expect(p.launches(),`exit at ${age} ms was within 60 s`).toHaveLength(2)
})
it('MARTIN: second exit late in its own retry window reports code',async()=>{
 const exits:unknown[]=[];ptyManager.setResumeExitListener(e=>exits.push(e))
 try {
 const p=resumed('claude');await tick(500);p.out('Claude Code\x1b[?2004h');await tick(3000)
 ownership(false);p.out('\x1b]133;D;1\x07');await tick(3500)
 expect(p.launches()).toHaveLength(2)
 ownership(true);p.out('Claude Code\x1b[?2004h');await tick(3000)
 await tick(p.s.launchWrittenAt+59800-Date.now())
 ownership(false);p.out('\x1b]133;D;137\x07');await tick(3500)
 expect(exits,'second exit must surface its code').toEqual([expect.objectContaining({exitCode:137})])
 }finally{ptyManager.setResumeExitListener(null)}
})
