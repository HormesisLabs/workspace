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
import { visibleAgentStatus, AVAILABILITY_LABEL } from '../../shared/agent-visible-status'
import { ackStateOf, ACK_DEADLINE_MS } from './provider-availability'
import { queueInputOutcome } from './queue-input-confirm'
const internal = ptyManager as any
const ids: string[] = []
const confirm = vi.fn()
const tick = (ms = 2500) => vi.advanceTimersByTimeAsync(ms)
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
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-09-30T08:00:00Z'))
  ownership(true)
  vi.mocked(readAgentLastMessage).mockResolvedValue({found:false,conversationId:null,reason:'fixture'})
  confirm.mockReset(); confirm.mockResolvedValue({ status: 'confirmed' })
  vi.mocked(watchCodexLaunchReceipt).mockResolvedValue({ confirm, retryAllowed:true, setTypedAt() {}, dispose() {} })
})
afterEach(async () => { ids.splice(0).forEach(id => ptyManager.kill(id)); await internal.draftInbox.failAll('test over',0); vi.useRealTimers(); vi.clearAllMocks() })
it('updater child owning input is not Codex readiness', async () => {
  const p = pane(); await tick(500); observe.mockImplementation(async()=>({owned:false,takenAt:Date.now()})); p.out('Update available! brew upgrade --cask codex\x1b[?2004h')
  void ptyManager.queueInput(p.id, 'the brief').delivery.catch(() => {})
  await tick(5000)
  expect(p.writes().some(w => w.includes('the brief'))).toBe(false)
})
it('update exit relaunches its exact command once; parked brief lands only in second TUI', async () => {
  const p = pane(); await tick(500); observe.mockImplementation(async()=>({owned:false,takenAt:Date.now()})); p.out('Update available! brew upgrade --cask codex\x1b[?2004h'); await tick()
  const result = ptyManager.queueInput(p.id, 'the brief').delivery
  p.out('Update ran successfully! Please restart Codex.\x1b[?2004l'); ownership(false); await tick(3500)
  const launches = p.writes().filter(w => w.includes('--approve-for-me'))
  expect(launches).toHaveLength(2); expect(launches[1]).toBe(launches[0])
  expect(p.writes().some(w => w.includes('the brief'))).toBe(false)
  ownership(true); p.out('Codex TUI\x1b[?2004h'); await tick(3500)
  expect(await result).toMatchObject({ typed: true, submitted: true })
  expect(p.writes().filter(w => w.includes('the brief'))).toHaveLength(1)
})
it('two early exits fail cleanly and surface the reason', async () => {
  const p = pane(); await tick(500); p.out('Update available! brew upgrade --cask codex'); await tick()
  let error: Error | undefined
  void ptyManager.queueInput(p.id, 'the brief').delivery.catch(e => { error = e })
  p.out('Update ran successfully!'); ownership(false); await tick(3500)
  ownership(true); p.out('Update available! brew upgrade --cask codex'); await tick()
  ownership(false); p.out('Update ran successfully!'); await tick(3500)
  expect(error?.message).toContain('agent exited before ready')
  expect(p.writes().filter(w => w.includes('--approve-for-me'))).toHaveLength(2)
  expect(p.writes().some(w => w.includes('the brief'))).toBe(false)
  const status = visibleAgentStatus('idle', false, p.s)
  expect(AVAILABILITY_LABEL[status.availability!]).toBe('agent exited before ready')
})
it.each([false, true])('Claude early exit is guarded; restart requires update evidence (%s)', async update => {
  const p = pane('claude'); await tick(500); p.out(update ? 'Claude Code updated successfully. Please restart Claude.' : 'fatal startup error'); await tick()
  ownership(false); await tick(3500)
  expect(p.writes().filter(w => w.includes('--approve-for-me'))).toHaveLength(update ? 2 : 1)
  if (!update) expect(p.s.launchFailure).toBe('agent exited before ready')
})
it.each(['first', 'all', 'none'])('Codex drops %s Enters: paste once and confirm before reporting success', async drop => {
  const p = pane(); await tick(500); p.out('Codex TUI\x1b[?2004h')
  if (drop !== 'none') confirm.mockResolvedValueOnce({ status: 'unconfirmed', reason: 'missing' })
  if (drop === 'all') confirm.mockResolvedValue({ status: 'unconfirmed', reason: 'missing' })
  const result = ptyManager.queueInput(p.id, 'the brief').delivery; await tick(15000)
  const got = await result
  expect(p.writes().filter(w => w.includes('the brief'))).toHaveLength(1)
  expect(p.writes().filter(w => w === '\r')).toHaveLength(drop === 'none' ? 1 : 2)
  expect(got.submitted).toBe(drop !== 'all')
  if (drop === 'all') {
    expect(got).toMatchObject({ reason: 'brief not taken' })
    expect(queueInputOutcome('i', got, null).body).toMatchObject({ submitted: false, reason: 'brief not taken' })
    const status = visibleAgentStatus('idle', false, p.s)
    expect(AVAILABILITY_LABEL[status.availability!]).toBe('brief not taken')
  }
})
it('human draft stays parked, no paste or auto-Enter', async () => {
  const p = pane(); await tick(500); p.out('Codex TUI\x1b[?2004h'); await tick()
  ptyManager.write(p.id, 'human draft')
  const h = ptyManager.queueInput(p.id, 'the brief'); await tick(15000)
  expect(await h.decided).toMatchObject({ parked: true })
  expect(p.writes().some(w => w.includes('the brief'))).toBe(false)
  expect(p.writes().filter(w => w === '\r')).toHaveLength(0)
})

it('busy Codex queues with one Enter and never retries over its current turn', async () => {
  const p = pane(); await tick(500); p.out('Codex TUI\x1b[?2004h'); await tick()
  ptyManager.setCodexLifecycle(p.id, 'working', {event:'PostToolUse'})
  const result = ptyManager.queueInput(p.id, 'the brief').delivery; await tick(15000)
  // 595: Workspace never types into a running Codex turn on its own; the human's click still does, once.
  expect(p.writes().some(w => w.includes('the brief'))).toBe(false)
  const click = ptyManager.deliverInboxChecked(p.id); await tick(15000); await click
  expect(await result).toMatchObject({typed:true, submitted:false, queuedForAgent:true})
  expect(p.writes().filter(w => w === '\r')).toHaveLength(1)
  expect(confirm).not.toHaveBeenCalled()
})
it.each(['human', 'exit', 'dialog'])('no retry Enter after %s arrives during confirmation', async mode => {
  const p = pane(); await tick(500); p.out('Codex TUI\x1b[?2004h')
  confirm.mockImplementation(async () => {
    if (mode === 'human') ptyManager.write(p.id, 'my draft')
    if (mode === 'exit') { ownership(false); p.out('\x1b[?2004l') }
    if (mode === 'dialog') p.s.dialog = { current: {label:'permission'}, reset: () => null }
    return {status:'unconfirmed',reason:'missing'}
  })
  const result = ptyManager.queueInput(p.id, 'the brief').delivery; await tick(15000)
  expect(await result).toMatchObject({typed:true,submitted:false})
  expect(p.writes().filter(w => w === '\r')).toHaveLength(1)
})
// 517: the hook timer and the receipt end together; when the timer wins by a poll, the receipt's own answer still
// decides. A retry Enter sent before it answers is an Enter Codex never needed.
it('517: a receipt that answers just after the hook timer still confirms, with no retry Enter', async () => {
  const p = pane(); await tick(500); p.out('Codex TUI\x1b[?2004h')
  confirm.mockImplementationOnce(() => new Promise(r => setTimeout(() => r({ status: 'confirmed' }), 6_150)))
  confirm.mockResolvedValue({ status: 'unconfirmed', reason: 'already read' })
  const result = ptyManager.queueInput(p.id, 'the brief').delivery; await tick(15000)
  expect(await result).toMatchObject({ typed: true, submitted: true })
  expect(p.writes().filter(w => w === '\r')).toHaveLength(1)
  expect(confirm).toHaveBeenCalledTimes(1)
})
it('a split update banner and a fast exit missed by the census still recover', async () => {
  const p = pane(); await tick(500)
  p.out('Update ran suc'); p.out('cessfully!'); ownership(false)
  await tick(3500)
  expect(p.writes().filter(w => w.includes('--approve-for-me'))).toHaveLength(2)
})
it('a human key after updater launch prevents automatic relaunch', async () => {
  const p = pane(); await tick(500); p.out('Update ran successfully!'); await tick()
  ptyManager.write(p.id, 'my shell draft'); ownership(false); await tick(3500)
  expect(p.writes().filter(w => w.includes('--approve-for-me'))).toHaveLength(1)
  expect(p.s.launchFailure).toBe('agent exited before ready')
})

it('adopting an already-running Codex accepts live TUI input without a rollout', async () => {
  const id = ptyManager.create({cwd:process.cwd(),kind:'shell'}); ids.push(id)
  ptyManager.setSessionKind(id,'codex')
  const pty = ptyInstances.at(-1)!
  pty.onData.mock.calls[0][0]('Codex TUI\x1b[?2004h')
  const result = ptyManager.queueInput(id,'the brief').delivery
  await tick(5000)
  expect(await result).toMatchObject({submitted:true})
})

it.each([{reason:'brief not taken' as const}, {queuedForAgent:true}])('keeps the five-minute acknowledgement backstop for typed but unaccepted input: %j', extra => {
  const outcome = queueInputOutcome('assignment', {typed:true,submitted:false,method:'bracketed-paste',...extra}, null)
  expect(ackStateOf({id:'assignment', kind:'delegation', status:outcome.interaction, source:{sessionId:'lead',title:'Lead'}, target:{sessionId:'worker',title:'Worker'}, at:0, updatedAt:1000, confirmation:'unconfirmed'}, 1000+ACK_DEADLINE_MS)).toBe('unacked')
  expect(outcome.body).toMatchObject({ok:false,submitted:false,confirmation:'unconfirmed'})
})

it('busy Codex with a missing start hook uses current rollout evidence before deciding on Enter recovery', async () => {
  const p = pane(); await tick(500); p.out('Codex TUI\x1b[?2004h')
  vi.mocked(readAgentLastMessage).mockResolvedValue({found:true,conversationId:'conversation',text:null,timestamp:null,turnStartedAt:Date.now(),turnEnded:false,fromCurrentTurn:null,truncated:false,totalChars:0,codexTurn:{state:'working',at:Date.now(),turnId:'busy'}})
  const result = ptyManager.queueInput(p.id,'the brief').delivery; await tick(15000)
  // 595: the rollout says a turn runs: nothing typed on Workspace's own decision; the human's click types it, once.
  expect(p.writes().some(w => w.includes('the brief'))).toBe(false)
  const click = ptyManager.deliverInboxChecked(p.id); await tick(15000); await click
  expect(await result).toMatchObject({typed:true,submitted:false,queuedForAgent:true})
  expect(p.writes().filter(w => w === '\r')).toHaveLength(1)
  expect(confirm).not.toHaveBeenCalled()
})


it('r2 fresh foreground evidence clears an early-exit label and API preflight', async () => {
  const p = pane(); await tick(500); p.out('startup failed'); await tick()
  // 445: a dying Codex start is relaunched unless the human keyed in the pane; the key makes this exit stand.
  ptyManager.write(p.id, 'x')
  ownership(false); await tick(3500)
  expect(p.s.launchFailure).toBe('agent exited before ready')
  ownership(true); p.out('Codex TUI\x1b[?2004h'); await tick(3500)
  expect(await ptyManager.agentExitedNow(p.id)).toBe(false)
  expect(p.s.launchFailure).toBeUndefined()
  expect(visibleAgentStatus('idle',false,p.s).availability).not.toBe('launch-exited')
})
it('r2 advisory brew line alone never authorizes a relaunch', async () => {
  const p = pane(); await tick(500); p.out('Update available! Run brew upgrade --cask codex'); await tick()
  // 445: with a human key in the pane no start relaunch applies either, so only update evidence could relaunch it.
  ptyManager.write(p.id, 'x')
  ownership(false); await tick(3500)
  expect(p.writes().filter(w=>w.includes('--approve-for-me'))).toHaveLength(1)
  expect(p.s.launchFailure).toBe('agent exited before ready')
})
it.each([true,false])('r2 observer clears brief failure only for a current-run new turn (%s)', async fresh => {
  const p = pane(); await tick(500); p.out('Codex TUI\x1b[?2004h'); await tick()
  p.s.briefFailure='brief not taken'; p.s.lastBriefTypedAt=Date.now()
  const at=Date.now()+(fresh ? 100 : -10000)
  await tick(200)
  vi.mocked(readAgentLastMessage).mockResolvedValue({found:true,conversationId:'conversation',text:null,timestamp:null,turnStartedAt:at,turnEnded:false,fromCurrentTurn:null,truncated:false,totalChars:0,codexTurn:{state:'working',at,turnId:'new'}})
  p.s.codexTurnProbeAt=undefined
  internal.refreshCodexTurnEvidence(Date.now()); await tick(1)
  expect(p.s.briefFailure).toBe(fresh ? undefined : 'brief not taken')
})
// 298 supersedes r2's label: an unlaunched suspended Claude has no process and starts when shown, so it is asleep (270's
// moon), never a launch "waiting to start" — that read as 29 stuck launches after a restart.
it('r2 an unlaunched suspended Claude is visibly asleep', () => {
  const status=visibleAgentStatus('idle',false,{pendingAutoCommand:'claude',suspendedUntilReveal:true})
  expect(status).toEqual({state:'unknown',availability:'suspended'})
  expect(AVAILABILITY_LABEL[status.availability!]).toBe('Asleep')
})

it('r3 HW starts disable the startup update check',async()=>{
 const p=pane();await tick(500)
 expect(p.writes().find(w=>w.includes('--approve-for-me'))).toContain('-c check_for_update_on_startup=false')
})
it('r3 launch watcher survives a long update menu and a human-chosen update',async()=>{
 const p=pane();await tick(500)
 p.out('Update available! > 1. Update now (runs `brew upgrade --cask codex`)\x1b[?2004h')
 p.out('2. Skip 3. Skip until next version Press enter to continue')
 const pending=ptyManager.queueInput(p.id,'the brief').delivery
 await tick(90000)
 expect(p.writes().some(w=>w.includes('the brief'))).toBe(false)
 expect(p.s.launchReady).toBe(false)
 ptyManager.write(p.id,'\r')
 p.out('Updating Codex via brew\x1b[?2004l');await tick(500)
 p.out('Update ran successfully!');ownership(false);await tick(3500)
 expect(p.writes().filter(w=>w.includes('--approve-for-me'))).toHaveLength(2)
 ownership(true);p.out('Codex TUI\x1b[?2004h');await tick(5000)
 expect(p.writes().filter(w=>w.includes('the brief'))).toHaveLength(1)
 expect(await pending).toMatchObject({typed:true,submitted:true})
 expect(p.writes().filter(w=>w.includes('the brief'))).toHaveLength(1)
})

it('r3 a menu appearing during receipt IO is rechecked before any paste',async()=>{
 const p=pane();await tick(500);p.out('Codex TUI\x1b[?2004h');await tick()
 vi.mocked(watchCodexLaunchReceipt).mockImplementationOnce(async()=>{
  p.out('Update available! Update now (runs brew) Skip until next version Press enter to continue')
  return {confirm,retryAllowed:true,setTypedAt(){},dispose(){}}
 })
 const pending=ptyManager.queueInput(p.id,'the brief').delivery
 await tick(5000);expect(p.writes().some(w=>w.includes('the brief'))).toBe(false)
 ptyManager.write(p.id,'\x1b');p.out('Codex composer');await tick(5000)
 expect(await pending).toMatchObject({typed:true,submitted:true})
 expect(p.writes().filter(w=>w.includes('the brief'))).toHaveLength(1)
})

it.each(['human','exit','dialog','input-off'])('r3b no retry after %s during the final empty-rollout scan',async mode=>{
 const p=pane();await tick(500);p.out('Codex TUI\x1b[?2004h')
 let scans=0
 confirm.mockImplementation(async()=>{
  if(++scans===2) {
   if(mode==='human') ptyManager.write(p.id,'my draft')
   if(mode==='exit') { await new Promise(r=>setTimeout(r,1000)); ownership(false) }
   if(mode==='dialog') p.s.dialog={current:{label:'permission'},reset:()=>null}
   if(mode==='input-off') p.out('\x1b[?2004l')
  }
  return {status:'unconfirmed',reason:'missing'}
 })
 vi.mocked(watchCodexLaunchReceipt).mockResolvedValue({confirm,retryAllowed:true,retryNeedsScan:true,setTypedAt(){},dispose(){}})
 const result=ptyManager.queueInput(p.id,'the brief').delivery;await tick(15000)
 expect(await result).toMatchObject({typed:true,submitted:false})
 expect(scans).toBe(2);expect(p.writes().filter(w=>w==='\r')).toHaveLength(1)
})

// 437 (16 Oct restart): the agent's Codex was restored live mid-turn, its `codex resume` painted and exited ~25 s later,
// and nothing started it again (restart-resume refuses an exited pane). A RESUME (Codex or Claude) that exits within
// RESUME_RETRY_MS of its launch is relaunched once with the same line; a second exit is shown as exited and raised on
// Needs-you with the exit code the shell reported (the shim's OSC 133;D;<status>).
function resumePane(kind: 'codex' | 'claude', command: string) {
  const id = ptyManager.create({ cwd: process.cwd(), kind, autoCommand: command }); ids.push(id)
  const pty = ptyInstances.at(-1)!
  const out = (text: string) => pty.onData.mock.calls[0][0](text)
  out('\x1b]133;A\x07')
  return { id, s: internal.sessions.get(id), out, launches: () => pty.write.mock.calls.map(c => String(c[0])).filter(w => w.includes(command.split(' ')[0]) && w.includes('--approve-for-me')) }
}
const SHELL_BACK = (code: number) => `\r\n\x1b]133;D;${code}\x07\x1b]133;A\x07$ `
// 445: a Codex launch follows its own rule (pty-manager-codex-start.445: backoff, two relaunches, its own report).
it.each([
  ['claude', 'claude --resume conv-1 --approve-for-me'],
] as const)('437: a %s resume that exits after it was ready, within 60 s, is relaunched once; a second exit is exited, on Needs-you with its exit code', async (kind, command) => {
  const exits: unknown[] = []
  ptyManager.setResumeExitListener((e) => { exits.push(e) })
  try {
    const p = resumePane(kind, command); await tick(500); p.out('Claude Code\x1b[?2004h'); await tick(3000)
    expect(p.s.launchReady).toBe(true)
    await tick(15_000)
    ownership(false); p.out(SHELL_BACK(1)); await tick(3500)
    expect(p.launches()).toHaveLength(2)
    expect(p.launches()[1]).toBe(p.launches()[0])
    expect(p.s.launchFailure).toBeUndefined()
    expect(exits).toEqual([])
    ownership(true); p.out('Claude Code\x1b[?2004h'); await tick(3000)
    ownership(false); p.out(SHELL_BACK(137)); await tick(3500)
    expect(p.launches()).toHaveLength(2)
    expect(p.s.launchFailure).toBe('agent exited before ready')
    expect(visibleAgentStatus('idle', false, p.s).state).toBe('gone')
    expect(exits).toEqual([{ sessionId: p.id, kind, exitCode: 137 }])
  } finally { ptyManager.setResumeExitListener(null) }
})
it('437 → 445: a Codex resume that exits before it is ready is relaunched (twice, with backoff); no exit mark → exit code null', async () => {
  const exits: Array<{ exitCode: number | null }> = []
  const resumeExits: unknown[] = []
  ptyManager.setCodexStartFailedListener((e) => { exits.push(e) })
  ptyManager.setResumeExitListener((e) => { resumeExits.push(e) })
  try {
    const p = resumePane('codex', 'codex resume conv-1 --approve-for-me'); await tick(500); p.out('Error: rollout busy'); await tick()
    ownership(false); p.out('\r\n$ '); await tick(4500)
    expect(p.launches()).toHaveLength(2)
    ownership(true); p.out('Error: rollout busy'); await tick()
    ownership(false); p.out('\r\n$ '); await tick(11_500)
    expect(p.launches()).toHaveLength(3)
    ownership(true); p.out('Error: rollout busy'); await tick()
    ownership(false); p.out('\r\n$ '); await tick(4500)
    expect(exits).toEqual([expect.objectContaining({ exitCode: null })])
    expect(resumeExits).toEqual([])
  } finally { ptyManager.setCodexStartFailedListener(null); ptyManager.setResumeExitListener(null) }
})
it('437: no relaunch for a fresh start that took its first turn, for a resume that exits after its window, or after a human key', async () => {
  // 445: a fresh Codex start is relaunched only before its first turn.
  const fresh = resumePane('codex', 'codex -c x=1 --approve-for-me'); await tick(500); fresh.out('Codex TUI\x1b[?2004h'); await tick(3000)
  ptyManager.setCodexLifecycle(fresh.id, 'working', { event: 'UserPromptSubmit' }); await tick(1000)
  ownership(false); fresh.out(SHELL_BACK(1)); await tick(4500)
  expect(fresh.launches()).toHaveLength(1)

  ownership(true)
  const late = resumePane('codex', 'codex resume conv-1 --approve-for-me'); await tick(500); late.out('Codex TUI\x1b[?2004h'); await tick(3000)
  await tick(91_000) // past CODEX_START_WATCH_MS (437's 60 s applies to Claude)
  ownership(false); late.out(SHELL_BACK(1)); await tick(4500)
  expect(late.launches()).toHaveLength(1)

  ownership(true)
  const typed = resumePane('claude', 'claude --resume conv-2 --approve-for-me'); await tick(500); typed.out('Claude Code\x1b[?2004h'); await tick(3000)
  ptyManager.write(typed.id, 'x')
  ownership(false); typed.out(SHELL_BACK(1)); await tick(3500)
  expect(typed.launches()).toHaveLength(1)
})
it('437 r3: the window is judged at the exit mark; an in-window mark no census confirms stops the watch after 15 s, no relaunch', async () => {
  const p = resumePane('codex', 'codex resume conv-1 --approve-for-me'); await tick(500); p.out('Codex TUI\x1b[?2004h'); await tick(3000)
  await tick(p.s.launchWrittenAt + 59_000 - Date.now())
  // A 133;D inside the window, but the census still sees the agent own the pane (nothing exited after all).
  p.out('\x1b]133;D;0\x07')
  expect(p.s.lastExitAt - p.s.launchWrittenAt).toBe(59_000)
  await tick(16_000)
  ownership(false); p.out('\r\n$ '); await tick(3500)
  expect(p.launches()).toHaveLength(1)
  expect(p.s.launchFailure).toBeUndefined()
})
